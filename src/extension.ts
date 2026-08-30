import * as vscode from 'vscode';
import { decidePaste, FewerCursorsMode, MoreCursorsMode } from './core/decide';

/**
 * The selections captured for the most recent multi-cursor copy/cut.
 *
 * The OS clipboard is deliberately NOT read during copy/cut: the native
 * copy/cut command can resolve before the clipboard write actually lands, so
 * text read at that point may still be the PREVIOUS clipboard content.
 * Instead, the clipboard is read only on paste and verified against the
 * captured segments.
 */
interface CapturedCopy {
    /** Segments in document order — the order used when pasting. */
    segments: string[];
    /** Segments in cursor order — the order VS Code may have joined them in. */
    rawSegments: string[];
}

let lastCopy: CapturedCopy | undefined;

/**
 * Other extensions (IntelliJ keybindings, clipboard managers, ...) may own the
 * ctrl+x keybinding — extension keybinding conflicts are resolved by load
 * order, which we cannot control. A native multi-cursor cut is still
 * recognizable in the document afterwards: the previously-seen multi-selection
 * is deleted in one atomic edit batch (N content changes, all with empty
 * text). To be immune to event delivery order, a short HISTORY of selection
 * snapshots (tagged with the document version) is kept per document, and a
 * document change at version v+1 is matched against the snapshot taken at
 * version v.
 */
interface CutWatch {
    snapshots: { version: number; copy: CapturedCopy }[];
    lastChange: { version: number; count: number; allEmpty: boolean } | undefined;
    consumed: number[];
}

const cutWatchByUri = new Map<string, CutWatch>();

/** Diagnostic log — visible via "Output: Show Output Channel → Smart Multi-Cursor Paste". */
let log: vscode.OutputChannel | undefined;

export function activate(context: vscode.ExtensionContext): void {
    log = vscode.window.createOutputChannel('Smart Multi-Cursor Paste');
    log?.appendLine(
        `smart-multicursor-paste ${context.extension.packageJSON.version} active`
    );

    context.subscriptions.push(
        log,
        vscode.window.onDidChangeTextEditorSelection(e => {
            const snap = captureSelections(e.textEditor);
            if (!snap) {
                // Fewer than 2 selections: nothing to watch. Existing history
                // is kept — the document change of a pending cut may still arrive.
                return;
            }
            const uri = e.textEditor.document.uri.toString();
            const watch = cutWatchByUri.get(uri) ?? { snapshots: [], lastChange: undefined, consumed: [] };
            const version = e.textEditor.document.version;
            // A newer selection at the same version replaces the older one.
            watch.snapshots = watch.snapshots.filter(s => s.version !== version);
            watch.snapshots.push({ version, copy: snap });
            if (watch.snapshots.length > 4) {
                watch.snapshots.shift();
            }
            cutWatchByUri.set(uri, watch);
            resolveCut(uri);
        }),
        vscode.workspace.onDidChangeTextDocument(e => {
            const uri = e.document.uri.toString();
            const watch = cutWatchByUri.get(uri);
            if (!watch) {
                return;
            }
            watch.lastChange = {
                version: e.document.version,
                count: e.contentChanges.length,
                allEmpty:
                    e.contentChanges.length > 0 &&
                    e.contentChanges.every(change => change.text === ''),
            };
            resolveCut(uri);
        }),
        vscode.workspace.onDidCloseTextDocument(doc => {
            cutWatchByUri.delete(doc.uri.toString());
        }),
        vscode.commands.registerCommand('smartPaste.copy', () => copyOrCut(false)),
        vscode.commands.registerCommand('smartPaste.cut', () => copyOrCut(true)),
        vscode.commands.registerCommand('smartPaste.paste', () => paste())
    );
}

/** Declare a cut when the last change looks like the deletion of a recent multi-selection. */
function resolveCut(uri: string): void {
    const watch = cutWatchByUri.get(uri);
    const change = watch?.lastChange;
    if (!watch || !change || !change.allEmpty || change.count < 2) {
        return;
    }
    if (watch.consumed.includes(change.version)) {
        return;
    }
    const snapshot = watch.snapshots.find(
        s => s.version === change.version - 1 && s.copy.segments.length === change.count
    );
    if (!snapshot) {
        return;
    }
    lastCopy = snapshot.copy;
    watch.consumed.push(change.version);
    if (watch.consumed.length > 8) {
        watch.consumed.shift();
    }
    log?.appendLine(`cut: detected native cut of ${lastCopy.segments.length} selections`);
}

export function deactivate(): void {}

/** Selections sorted in document order. */
function sortedSelections(editor: vscode.TextEditor): vscode.Selection[] {
    return [...editor.selections].sort(
        (a, b) => a.start.line - b.start.line || a.start.character - b.start.character
    );
}

/** Segments of the editor's current selections, or undefined for fewer than 2. */
function captureSelections(editor: vscode.TextEditor): CapturedCopy | undefined {
    if (editor.selections.length <= 1) {
        return undefined;
    }
    const doc = editor.document;
    const textOf = (sel: vscode.Selection): string =>
        // An empty selection copies the whole line (VS Code behavior).
        sel.isEmpty ? doc.lineAt(sel.active.line).text : doc.getText(sel);
    return {
        segments: sortedSelections(editor).map(textOf),
        rawSegments: editor.selections.map(textOf),
    };
}

async function copyOrCut(cut: boolean): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    // Capture synchronously, BEFORE the native command runs, and never read
    // the clipboard here — its content may still be the previous one.
    lastCopy = (editor && captureSelections(editor)) ?? undefined;

    log?.appendLine(
        `${cut ? 'cut' : 'copy'}: captured ${lastCopy ? lastCopy.segments.length : 0} selections`
    );

    // Let VS Code perform the actual copy/cut (clipboard write, cut edits, ...).
    await vscode.commands.executeCommand(
        cut ? 'editor.action.clipboardCutAction' : 'editor.action.clipboardCopyAction'
    );
}

/** `\r`-insensitive so CRLF/LF differences can never break the comparison. */
function toLf(text: string): string {
    return text.replace(/\r\n/g, '\n');
}

/** One-line, escaped preview of a clipboard/segment value for the log. */
function preview(text: string | undefined): string {
    if (text === undefined) {
        return '(unreadable)';
    }
    const singleLine = text.replace(/\r\n|\n/g, '\\n');
    return JSON.stringify(singleLine.length > 60 ? singleLine.slice(0, 60) + '…' : singleLine);
}

/**
 * Whether the clipboard text is exactly what VS Code produces for the captured
 * segments: the segments joined with `\n` (multi-selection copies), optionally
 * with a trailing newline, or as whole lines each followed by `\n` (empty
 * selections copy their full line).
 */
function clipboardMatches(clip: string, copy: CapturedCopy): boolean {
    const text = toLf(clip);
    for (const segs of [copy.segments, copy.rawSegments]) {
        const joined = segs.map(toLf).join('\n');
        if (text === joined || text === joined + '\n') {
            return true;
        }
        if (text === segs.map(seg => toLf(seg) + '\n').join('')) {
            return true;
        }
    }
    return false;
}

async function paste(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
        return;
    }

    let clip: string | undefined;
    try {
        clip = await vscode.env.clipboard.readText();
    } catch {
        // Clipboard unreadable — fall through to VS Code's own paste below.
    }

    let segments: string[] | undefined;
    if (lastCopy && clip !== undefined && clipboardMatches(clip, lastCopy)) {
        segments = lastCopy.segments;
    }

    log?.appendLine(
        `paste: cursors=${editor.selections.length} clipboard=${preview(clip)} matched=${segments ? 'yes' : 'no'}`
    );

    const config = vscode.workspace.getConfiguration('smartPaste');
    const fewerCursorsMode = config.get<FewerCursorsMode>('mismatchBehavior', 'pasteFirstN');
    const moreCursorsMode = config.get<MoreCursorsMode>('moreCursorsBehavior', 'pasteSourceItems');

    let decision = decidePaste({
        segments,
        destCount: editor.selections.length,
        fewerCursorsMode,
        moreCursorsMode,
    });

    if (decision.kind === 'ask') {
        const n = editor.selections.length;
        const total = segments?.length ?? 0;
        const spreadCount = decision.spreadTexts.length;
        const pick = await vscode.window.showQuickPick(
            [
                {
                    label: `$(list-selection) Paste ${spreadCount} item${spreadCount === 1 ? '' : 's'} — one per cursor`,
                    description:
                        n > total
                            ? `${total} copied, extra cursor${n - total === 1 ? '' : 's'} left untouched — WebStorm`
                            : `first ${spreadCount} of ${total} copied — WebStorm`,
                    id: 'spread',
                },
                {
                    label: '$(clippy) Paste everything at each cursor',
                    description: 'VS Code default',
                    id: 'full',
                },
            ],
            { placeHolder: `${total} items copied, ${n} cursors — how should I paste?` }
        );
        if (!pick) return; // Esc — cancel the paste
        decision =
            (pick as { id?: string }).id === 'spread'
                ? { kind: 'spread', texts: decision.spreadTexts }
                : { kind: 'fullEach' };
    }

    if (decision.kind === 'default' || clip === undefined) {
        log?.appendLine('paste: deferring to VS Code default paste');
        await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
        return;
    }

    log?.appendLine(`paste: applying ${decision.kind}`);
    const clipText: string = clip;

    // Match VS Code's own paste: text is inserted with the destination
    // document's line endings.
    const eol = editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const toDocEol = (text: string): string => text.replace(/\r\n|\n/g, eol);

    const selections = sortedSelections(editor);
    const texts =
        decision.kind === 'spread'
            ? decision.texts.map(toDocEol)
            : selections.map(() => toDocEol(clipText));

    await editor.edit(builder => {
        selections.forEach((sel, i) => {
            const text = texts[i];
            // When there are more cursors than copied items, leave extras untouched.
            if (text !== undefined) builder.replace(sel, text);
        });
    });
}

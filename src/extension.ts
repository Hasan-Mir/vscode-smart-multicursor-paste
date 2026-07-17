import * as vscode from 'vscode';
import { decidePaste, FewerCursorsMode, MoreCursorsMode } from './core/decide';

/**
 * Metadata about the most recent copy/cut made through this extension.
 * When the clipboard text no longer matches (e.g. the user copied something
 * in another app), the metadata is considered stale and ignored.
 */
let lastCopy: { text: string; segments: string[] } | undefined;

export function activate(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
        vscode.commands.registerCommand('smartPaste.copy', () => copyOrCut(false)),
        vscode.commands.registerCommand('smartPaste.cut', () => copyOrCut(true)),
        vscode.commands.registerCommand('smartPaste.paste', () => paste())
    );
}

export function deactivate(): void {}

/** Selections sorted in document order (VS Code copies them in this order). */
function sortedSelections(editor: vscode.TextEditor): vscode.Selection[] {
    return [...editor.selections].sort(
        (a, b) => a.start.line - b.start.line || a.start.character - b.start.character
    );
}

async function copyOrCut(cut: boolean): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    let segments: string[] | undefined;

    if (editor && editor.selections.length > 1) {
        const doc = editor.document;
        segments = sortedSelections(editor).map(sel =>
            // An empty selection copies the whole line (VS Code behavior).
            sel.isEmpty ? doc.lineAt(sel.active.line).text : doc.getText(sel)
        );
    }

    // Let VS Code perform the actual copy/cut (clipboard, cut edits, etc.).
    await vscode.commands.executeCommand(
        cut ? 'editor.action.clipboardCutAction' : 'editor.action.clipboardCopyAction'
    );

    if (segments && segments.length > 1) {
        lastCopy = { text: await vscode.env.clipboard.readText(), segments };
    } else {
        lastCopy = undefined;
    }
}

async function paste(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
        return;
    }

    const clip = await vscode.env.clipboard.readText();
    const segments = lastCopy && lastCopy.text === clip ? lastCopy.segments : undefined;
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

    if (decision.kind === 'default') {
        await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
        return;
    }

    const selections = sortedSelections(editor);
    const texts = decision.kind === 'spread' ? decision.texts : selections.map(() => clip);

    await editor.edit(builder => {
        selections.forEach((sel, i) => {
            const text = texts[i];
            // When there are more cursors than copied items, leave extras untouched.
            if (text !== undefined) builder.replace(sel, text);
        });
    });
}

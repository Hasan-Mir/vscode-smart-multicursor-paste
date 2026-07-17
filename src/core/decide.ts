/**
 * Pure decision logic for multi-cursor paste (unit tested).
 */

/** Behavior when pasting with FEWER cursors than copied selections. */
export type FewerCursorsMode = 'pasteFirstN' | 'vscodeDefault' | 'ask';

/** Behavior when pasting with MORE cursors than copied selections. */
export type MoreCursorsMode = 'pasteSourceItems' | 'vscodeDefault' | 'ask';

export type PasteDecision =
    /** Defer to VS Code's built-in paste command. */
    | { kind: 'default' }
    /** Insert the whole clipboard text at every cursor. */
    | { kind: 'fullEach' }
    /**
     * Insert texts[i] at cursor i (cursors in document order).
     * When texts.length < destCount, the extra cursors are left untouched.
     */
    | { kind: 'spread'; texts: string[] }
    /** Ask the user to choose between `spread(spreadTexts)` and `fullEach`. */
    | { kind: 'ask'; spreadTexts: string[] };

export interface DecideArgs {
    /**
     * The individual selections captured at copy time, in document order —
     * or `undefined` when the clipboard didn't come from a multi-cursor copy
     * made through this extension (e.g. single-cursor copy, or copy from
     * another application).
     */
    segments: string[] | undefined;
    /** Number of cursors at the paste destination. */
    destCount: number;
    /** The `smartPaste.mismatchBehavior` setting (fewer cursors than items). */
    fewerCursorsMode: FewerCursorsMode;
    /** The `smartPaste.moreCursorsBehavior` setting (more cursors than items). */
    moreCursorsMode: MoreCursorsMode;
}

export function decidePaste({
    segments,
    destCount,
    fewerCursorsMode,
    moreCursorsMode,
}: DecideArgs): PasteDecision {
    const isMultiCursorCopy = segments !== undefined && segments.length > 1;

    if (destCount <= 1) {
        // Single destination cursor — VS Code already pastes the whole clipboard.
        return { kind: 'default' };
    }

    if (!isMultiCursorCopy) {
        // The copy was made with ONE cursor (possibly spanning many lines).
        // Requirement: ALWAYS paste the whole clipboard at every cursor.
        // (VS Code's built-in paste would line-split when line count happens to
        // equal cursor count, so we insert explicitly instead of deferring.)
        return { kind: 'fullEach' };
    }

    if (destCount === segments.length) {
        // Perfect match — one copied item per cursor.
        return { kind: 'spread', texts: segments };
    }

    if (destCount < segments.length) {
        // FEWER cursors than copied items — e.g. 4 copied, 3 cursors.
        switch (fewerCursorsMode) {
            case 'pasteFirstN':
                return { kind: 'spread', texts: segments.slice(0, destCount) };
            case 'vscodeDefault':
                return { kind: 'fullEach' };
            case 'ask':
                return { kind: 'ask', spreadTexts: segments.slice(0, destCount) };
        }
    }

    // MORE cursors than copied items — e.g. 3 copied, 4 cursors.
    switch (moreCursorsMode) {
        case 'pasteSourceItems':
            // Paste one item per cursor for the first `segments.length` cursors and
            // leave the extra cursors untouched (3 items → 3 items, never 12).
            return { kind: 'spread', texts: segments };
        case 'vscodeDefault':
            return { kind: 'fullEach' };
        case 'ask':
            return { kind: 'ask', spreadTexts: segments };
    }
}

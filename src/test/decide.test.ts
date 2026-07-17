import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decidePaste, DecideArgs } from '../core/decide';

const four = ['one', 'two', 'three', 'four'];

/** Convenience wrapper with default modes matching the extension defaults. */
function decide(args: Partial<DecideArgs> & Pick<DecideArgs, 'segments' | 'destCount'>) {
    return decidePaste({
        fewerCursorsMode: 'pasteFirstN',
        moreCursorsMode: 'pasteSourceItems',
        ...args,
    });
}

test('single destination cursor → defer to VS Code default paste', () => {
    assert.deepEqual(decide({ segments: four, destCount: 1 }), { kind: 'default' });
    assert.deepEqual(decide({ segments: undefined, destCount: 1 }), { kind: 'default' });
});

test('single-cursor copy (multi-line) + multiple cursors → whole clipboard at EVERY cursor', () => {
    // The user's example: 5 lines copied with ONE cursor, pasted with 2 cursors
    // → all 5 lines at each of the 2 cursors, never just the first 2 lines.
    for (const mode of ['pasteFirstN', 'vscodeDefault', 'ask'] as const) {
        assert.deepEqual(decide({ segments: undefined, destCount: 2, fewerCursorsMode: mode }), {
            kind: 'fullEach',
        });
    }
});

test('copy with 1 segment recorded behaves like a single-cursor copy', () => {
    assert.deepEqual(decide({ segments: ['only'], destCount: 3 }), { kind: 'fullEach' });
});

test('equal counts → spread one item per cursor', () => {
    assert.deepEqual(
        decide({
            segments: four,
            destCount: 4,
            fewerCursorsMode: 'vscodeDefault',
            moreCursorsMode: 'vscodeDefault',
        }),
        { kind: 'spread', texts: four }
    );
});

test('4 copied, 3 cursors, mismatchBehavior=pasteFirstN → first 3 items (WebStorm)', () => {
    assert.deepEqual(decide({ segments: four, destCount: 3, fewerCursorsMode: 'pasteFirstN' }), {
        kind: 'spread',
        texts: ['one', 'two', 'three'],
    });
});

test('4 copied, 3 cursors, mismatchBehavior=vscodeDefault → everything at each cursor', () => {
    assert.deepEqual(decide({ segments: four, destCount: 3, fewerCursorsMode: 'vscodeDefault' }), {
        kind: 'fullEach',
    });
});

test('4 copied, 3 cursors, mismatchBehavior=ask → ask with the first 3 prepared', () => {
    assert.deepEqual(decide({ segments: four, destCount: 3, fewerCursorsMode: 'ask' }), {
        kind: 'ask',
        spreadTexts: ['one', 'two', 'three'],
    });
});

test('3 copied, 4 cursors, moreCursorsBehavior=pasteSourceItems → 3 items, extra cursor untouched', () => {
    // The opposite direction: 3 items pasted at 4 cursors must yield 3 items,
    // never 12. The 4th cursor receives nothing.
    assert.deepEqual(
        decide({ segments: ['a', 'b', 'c'], destCount: 4, moreCursorsMode: 'pasteSourceItems' }),
        { kind: 'spread', texts: ['a', 'b', 'c'] }
    );
});

test('2 copied, 5 cursors, moreCursorsBehavior=vscodeDefault → whole clipboard at each cursor', () => {
    assert.deepEqual(
        decide({ segments: ['a', 'b'], destCount: 5, moreCursorsMode: 'vscodeDefault' }),
        { kind: 'fullEach' }
    );
});

test('3 copied, 4 cursors, moreCursorsBehavior=ask → ask with all 3 items prepared', () => {
    assert.deepEqual(decide({ segments: ['a', 'b', 'c'], destCount: 4, moreCursorsMode: 'ask' }), {
        kind: 'ask',
        spreadTexts: ['a', 'b', 'c'],
    });
});

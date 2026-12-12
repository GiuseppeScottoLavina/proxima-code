'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { push, mergeChanges, totals, dropNewest, forgetFile, forgetWindowFile, emptyStack, changeBytes, MAX_TURNS } = require('../src/turn-stack');

const change = (relativePath, kind, before, after, added = 0, removed = 0) =>
    ({ relativePath, kind, before, after, added, removed });
const turn = (prompt, changes) => ({ at: 1, prompt, messageCount: 2, changes });

test('the stack keeps the newest turns and stays inside its limits', () => {
    let stack = emptyStack();
    assert.deepEqual(stack.entries, []);
    for (let i = 0; i < 20; i++) stack = push(stack, turn('turn ' + i, [change('a.txt', 'modified', 'x'.repeat(100), 'y'.repeat(100))]));
    assert.equal(stack.entries.length, MAX_TURNS);
    assert.equal(stack.entries.at(-1).prompt, 'turn 19');
    assert.equal(stack.entries[0].prompt, 'turn ' + (20 - MAX_TURNS));
    assert.equal(stack.bytes, MAX_TURNS * 200);

    // A huge turn pushes the older ones out even below the turn limit, but the
    // newest turn always survives.
    const big = push(stack, turn('big', [change('b.txt', 'modified', 'x'.repeat(2000), 'y'.repeat(2000))]), { maxBytes: 1000 });
    assert.equal(big.entries.length, 1, 'the byte budget wins over the turn count');
    assert.equal(big.entries.at(-1).prompt, 'big');
    assert.equal(big.bytes, 4000);
    assert.ok(push(stack, turn('x', [])).bytes <= 32 * 1024 * 1024);

    // The limits are arguments, so a test or a small project can use less.
    const small = push(emptyStack(), turn('only', [change('a.txt', 'modified', 'a', 'b')]), { maxTurns: 1 });
    assert.equal(small.entries.length, 1);
    assert.equal(changeBytes([change('a.txt', 'modified', 'abc', 'de')]), 5);
});

test('a rewind across turns restores each file once, from the start of the window', () => {
    const first = turn('first', [change('a.txt', 'modified', 'one\n', 'two\n', 1, 1), change('new.txt', 'created', '', 'made\n', 1, 0)]);
    const second = turn('second', [change('a.txt', 'modified', 'two\n', 'three\n', 1, 1), change('gone.txt', 'deleted', 'kept\n', '', 0, 1)]);
    const merged = mergeChanges([first, second]);
    assert.deepEqual(merged.map(item => item.relativePath), ['a.txt', 'gone.txt', 'new.txt']);
    const a = merged.find(item => item.relativePath === 'a.txt');
    assert.equal(a.kind, 'modified');
    assert.equal(a.before, 'one\n', 'the text from before the whole window');
    assert.equal(a.after, 'three\n', 'what is on disk now is what the last turn wrote');
    assert.equal(merged.find(item => item.relativePath === 'gone.txt').kind, 'deleted');
    // A file only the older turn touched keeps its own kind and text.
    assert.deepEqual({ kind: merged.find(item => item.relativePath === 'new.txt').kind, after: merged.find(item => item.relativePath === 'new.txt').after },
        { kind: 'created', after: 'made\n' }, 'a created file goes to the Trash');
    assert.deepEqual(mergeChanges([]), []);
});

test('the merge follows where the file has to end up, not what each turn did', () => {
    const made = turn('made', [change('f.txt', 'created', '', 'v1\n')]);
    const edited = turn('edited', [change('f.txt', 'modified', 'v1\n', 'v2\n')]);
    const removed = turn('removed', [change('f.txt', 'deleted', 'v2\n', '')]);
    assert.equal(mergeChanges([made, edited])[0].kind, 'created', 'a file the window created is trashed');
    assert.equal(mergeChanges([made, edited])[0].before, '', 'a created file has no earlier text');
    assert.deepEqual(mergeChanges([made, removed]), [], 'created then deleted leaves nothing to restore');
    assert.deepEqual(mergeChanges([made, removed, made])[0], { relativePath: 'f.txt', kind: 'created', before: '', after: 'v1\n', added: 0, removed: 0 });

    const original = turn('original', [change('f.txt', 'deleted', 'original\n', '')]);
    const recreated = turn('recreated', [change('f.txt', 'created', '', 'new\n')]);
    const back = mergeChanges([original, recreated])[0];
    assert.deepEqual({ kind: back.kind, before: back.before, after: back.after }, { kind: 'modified', before: 'original\n', after: 'new\n' });

    const modified = turn('modified', [change('f.txt', 'modified', 'one\n', 'two\n')]);
    assert.equal(mergeChanges([modified, removed])[0].kind, 'deleted', 'the last turn deleted it, so it comes back');
    assert.equal(mergeChanges([modified, removed])[0].before, 'one\n');
});

test('totals follow the turns that are still on the stack', () => {
    const first = turn('first', [change('a.txt', 'modified', 'a', 'b', 4, 2), change('b.txt', 'created', '', 'c', 1, 0)]);
    const second = turn('second', [change('c.txt', 'modified', 'd', 'e', 3, 1)]);
    assert.deepEqual(totals([]), { added: 0, removed: 0 });
    assert.deepEqual(totals([first]), { added: 5, removed: 2 });
    assert.deepEqual(totals([first, second]), { added: 8, removed: 3 });
});

test('rewound turns and restored files leave the stack', () => {
    let stack = emptyStack();
    stack = push(stack, turn('first', [change('a.txt', 'modified', 'a', 'b')]));
    stack = push(stack, turn('second', [change('b.txt', 'modified', 'c', 'd')]));
    stack = push(stack, turn('third', [change('c.txt', 'modified', 'e', 'f')]));

    const after = dropNewest(stack, 2);
    assert.deepEqual(after.entries.map(entry => entry.prompt), ['first']);
    assert.deepEqual(dropNewest(stack, 0).entries.length, 3);
    assert.deepEqual(dropNewest(stack, 9).entries, []);

    // Restoring one file by hand takes it out of the newest turn that holds it,
    // so the same file is not offered again for a rewind.
    const forgotten = forgetFile(stack, 'b.txt');
    assert.deepEqual(forgotten.entries.at(-1).changes.map(change => change.relativePath), ['c.txt']);
    assert.deepEqual(forgotten.entries.at(-2).changes, [], 'the second turn no longer holds b.txt');
    assert.deepEqual(forgotten.entries.at(-3).changes.map(change => change.relativePath), ['a.txt']);
    assert.equal(forgotten.bytes, 4, 'the forgotten file stops counting against the budget');
    assert.equal(stack.entries.at(-2).changes.length, 1, 'the original stack is not changed');
    assert.equal(forgetFile(stack, 'zzz.txt'), stack);
});

test('a file restored by hand leaves the whole rewind window, not only its newest turn', () => {
    let stack = emptyStack();
    const both = (a, b) => [change('a.txt', 'modified', a, a + ' x'), change('b.txt', 'modified', b, b + ' x')];
    stack = push(stack, turn('first', both('a1', 'b1')));
    stack = push(stack, turn('second', both('a2', 'b2')));
    stack = push(stack, turn('third', both('a3', 'b3')));

    // The window is the two newest turns: a.txt went back to its text, b.txt
    // did not. a.txt has to leave both turns of the window, or the next attempt
    // offers it again with an `after` that no longer matches the disk.
    const window = 2;
    const after = forgetWindowFile(stack, 'a.txt', window);
    assert.deepEqual(after.entries.map(entry => entry.changes.map(change => change.relativePath)),
        [['a.txt', 'b.txt'], ['b.txt'], ['b.txt']], 'the turn before the window keeps its own record');
    assert.deepEqual(mergeChanges(after.entries.slice(-window)).map(change => change.relativePath), ['b.txt'],
        'the window now holds only the file that is still to restore');
    assert.equal(after.bytes, 24, 'the restored file stops counting against the budget');
    assert.deepEqual(stack.entries.at(-1).changes.map(change => change.relativePath), ['a.txt', 'b.txt'],
        'the original stack is not changed');

    // forgetFile keeps meaning what revertChange and revertAll need: the newest
    // turn that holds the file, nothing else.
    assert.deepEqual(forgetFile(stack, 'a.txt').entries.map(entry => entry.changes.map(change => change.relativePath)),
        [['a.txt', 'b.txt'], ['a.txt', 'b.txt'], ['b.txt']]);
});

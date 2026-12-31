'use strict';
// The messages written while the model works: their order, what goes together,
// and that a stop never loses one nor sends one by itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const { MessageQueue, isCommand, joined } = require('../src/message-queue');

const texts = items => items.map(item => item.text);
const queue = (...all) => { const line = new MessageQueue(); for (const text of all) line.add(text); return line; };

test('what waits goes together, in its order, and a command goes alone', () => {
    const line = queue('one', 'two', '/clear', 'three');
    assert.deepEqual(texts(line.next()), ['one', 'two']);
    line.leave(line.next());
    assert.deepEqual(line.next(), [], 'one group at a time');
    line.add('four');
    assert.deepEqual(texts(line.left()), ['one', 'two']);
    assert.deepEqual(line.next(), [], 'a command waits for the end of the turn');
    assert.deepEqual(texts(line.next(true)), ['/clear']);
    line.leave(line.next(true)); line.left();
    assert.deepEqual(texts(line.next(true)), ['three', 'four']);
    assert.equal(isCommand(' /compact '), true);
    assert.equal(isCommand('/compact the code'), false);
});

test('several messages are one prompt, in the words of the agent', () => {
    assert.equal(joined(['one']), 'one');
    assert.equal(joined(['one', 'two']), 'Queued user message 1:\none\n\nQueued user message 2:\ntwo');
});

test('a message taken back to be edited returns to its place', () => {
    const line = queue('one', 'two', 'three'), [one, two] = line.items;
    assert.equal(line.take(two.id).text, 'two');
    line.add('two, better');
    assert.deepEqual(line.texts(), ['one', 'two, better', 'three']);
    line.add('four');
    assert.deepEqual(line.texts(), ['one', 'two, better', 'three', 'four'], 'only that one');
    // The one after it left meanwhile: the place is gone.
    line.take(one.id); line.remove(line.items[0].id);
    line.add('one, late');
    assert.deepEqual(line.texts(), ['three', 'four', 'one, late']);
    assert.equal(line.take(99), undefined);
    assert.equal(line.remove(99), false);
});

test('one that cannot wait goes first, and without the others', () => {
    const line = queue('one', 'two');
    line.add('now', true);
    assert.deepEqual(line.texts(), ['now', 'one', 'two']);
    assert.deepEqual(texts(line.next()), ['now']);
    line.leave(line.next());
    assert.equal(line.take(line.items[0].id), undefined, 'the model is taking it');
    assert.equal(line.remove(line.items[0].id), false);
    line.left();
    // All of them at once: one prompt, up to a command.
    assert.equal(line.hurry(), true);
    assert.deepEqual(texts(line.next()), ['one', 'two']);
    line.add('/clear'); line.add('three');
    assert.deepEqual(texts(line.next()), ['one', 'two'], 'what is written later does not join them');
    line.hold();
    assert.deepEqual([line.hurry(), line.next(true)], [false, []], 'a paused one leaves only when resumed');
});

test('a stop holds what waits: it leaves when its user says so', () => {
    const line = queue('one', 'two', 'three');
    line.leave([line.items[0]]);
    line.hold();
    assert.deepEqual(line.items.map(item => item.held), [false, true, true], 'the agent has not answered yet for the first');
    line.back();
    assert.deepEqual(line.next(true), [], 'held, all of them');
    assert.deepEqual(line.texts(), ['one', 'two', 'three'], 'none is lost');
    line.add('four');
    assert.deepEqual(texts(line.next()), ['four'], 'a message written after the stop goes as usual');
    line.left();
    line.resume();
    assert.deepEqual(line.items.map(item => [item.held, item.now]), Array(4).fill([false, false]));
});

test('the queue of an earlier session comes back held, and says when it changes', () => {
    let changes = 0;
    const line = new MessageQueue(() => changes++);
    line.load(undefined); line.load(['one', '', 7, 'two']);
    assert.deepEqual([line.texts(), line.next(true), changes], [['one', 'two'], [], 0]);
    line.hold(); line.back(); line.left();
    assert.equal(changes, 0, 'nothing changed');
    line.resume(); line.add('three'); line.hold();
    assert.equal(changes, 3);
});

test('the chat gets the start of a message, and its files', () => {
    const line = queue('Look at\n  this', 'x'.repeat(900),
        'Attached images (open each one with view_image before answering):\n"/tmp/one.png"\n\nAttached local files (read from disk):\n"/tmp/two.txt"');
    assert.deepEqual(line.view().map(({ text, images, files }) => [text.slice(0, 20), text.length, images, files]),
        [['Look at\n  this', 14, [], []], ['x'.repeat(20), 600, [], []], ['', 0, ['/tmp/one.png'], ['/tmp/two.txt']]]);
    assert.deepEqual(line.view(names => names.length).at(-1).images, 1, 'what the panel needs of a file');
});

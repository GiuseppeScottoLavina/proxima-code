'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Outbox, TEXT_MS, USAGE_MS } = require('../src/outbox');

const word = (text, id = 1) => ({ type: 'append', id, role: 'assistant', text });
const usage = used => ({ type: 'usage', usage: { used } });
function box(t) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let now = 0;
    const sent = [], outbox = new Outbox(message => sent.push(message), () => now);
    return { sent, outbox, pass: ms => { now += ms; t.mock.timers.tick(ms); } };
}

test('the first word leaves at once and the next ones leave together', t => {
    const { sent, outbox, pass } = box(t);
    outbox.post(word('a'));
    assert.deepEqual(sent, [word('a')]);
    outbox.post(word('b')); outbox.post(word('c'));
    assert.equal(sent.length, 1);
    pass(TEXT_MS);
    assert.deepEqual(sent, [word('a'), word('bc')]);
});

test('any other message goes at once, after the words that were waiting', t => {
    const { sent, outbox } = box(t);
    outbox.post(word('a')); outbox.post(word('b')); outbox.post(usage(1)); outbox.post(usage(2)); outbox.post(usage(3));
    assert.deepEqual(sent, [word('a'), usage(1)]);
    outbox.post({ type: 'state' });
    assert.deepEqual(sent.map(m => m.text || m.usage?.used || m.type), ['a', 1, 'b', 3, 'state']);
    outbox.post(word('c')); outbox.post(word('d', 2));
    assert.deepEqual(sent.slice(5), [word('c')], 'two replies are never joined');
});

test('the speed keeps its last sample and its own pace, and never stays behind', t => {
    const { sent, outbox, pass } = box(t);
    outbox.post(usage(1));
    for (let i = 2; i < 12; i++) outbox.post(usage(i));
    assert.equal(sent.length, 1);
    pass(USAGE_MS);
    assert.deepEqual(sent, [usage(1), usage(11)]);
    outbox.post(word('x')); outbox.post(usage(12)); outbox.post(word('y')); pass(TEXT_MS);
    assert.deepEqual(sent.slice(2), [word('x'), word('y')], 'the speed does not leave with every group of words');
    pass(USAGE_MS);
    assert.deepEqual(sent.slice(4), [usage(12)]);
    outbox.post(word('a')); outbox.post(word('b')); outbox.dispose(); pass(USAGE_MS);
    assert.equal(sent.length, 6, 'a closed panel gets nothing more');
});

test('a prompt of the user is not held', t => {
    const { sent, outbox } = box(t);
    outbox.post(word('a')); outbox.post(word('b'));
    outbox.post({ type: 'append', id: 2, role: 'user', text: 'Ciao' });
    assert.deepEqual(sent.map(m => m.text), ['a', 'b', 'Ciao']);
});

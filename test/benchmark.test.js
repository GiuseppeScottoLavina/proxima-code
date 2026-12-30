'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { options, summary, part } = require('../scripts/benchmark');

test('the benchmark reads its options and refuses the ones it does not know', () => {
    const o = options(['--scenario', 'chat', '--agent', 'a=/x', '--agent', 'b=/y', '--samples', '2']);
    assert.deepEqual([o.scenario, o.agent, o.samples], ['chat', ['a=/x', 'b=/y'], '2']);
    assert.match(options([]).agent[0], /^agent=.*native\/proxima-agent$/);
    assert.throws(() => options(['--sample', '2']), /Unknown/);
    assert.throws(() => options(['--model']), /empty/);
});

test('a summary leaves out what was not measured, and has a p95 only from twenty values', () => {
    assert.deepEqual(summary([3, NaN, 1, undefined, 2]), { n: 3, median: 2, min: 1, max: 3 });
    assert.deepEqual(summary([4, 1, 3, 2]), { n: 4, median: 2.5, min: 1, max: 4 });
    assert.deepEqual(summary([]), { n: 0 });
    assert.equal(summary(Array.from({ length: 20 }, (_, i) => i + 1)).p95, 19);
});

test('the text of a part is the same at every run and holds its code once', () => {
    const a = part(3, 500), b = part(3, 500);
    assert.deepEqual(a, b);
    assert.equal(a.text.split(a.code).length, 2);
    assert.notEqual(part(4, 500).code, a.code);
});

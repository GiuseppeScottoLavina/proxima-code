'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LoadStages, LaunchTimes } = require('../src/load-stages');

const mistral = ['ds4: Mistral 5 built-in vision encoder loaded (30 layers)', 'ds4: Metal device Apple M1 Max, 64.00 GiB RAM',
    'ds4: Metal model views created in 2.2 ms, residency requested in 1784.4 ms', 'ds4: Metal model views created in 0.2 ms, residency requested in 1131.4 ms',
    'ds4: metal backend initialized for graph diagnostics', 'ds4: memory: KV 2.84 GiB (raw 2.25 + compressed 0.59)', 'ds4: memory detail: ctx=131072'];
const qwen = ['ds4: Metal device Apple M1 Max, 64.00 GiB RAM', 'ds4: Metal SSD streaming mode enabled; full model residency and warmup are skipped',
    'ds4: Metal SSD static weights locked 12.1 GiB; pageable 3.0 GiB', 'ds4: SSD streaming initial metal model map (4 spans, 9 GiB tensor span)',
    'ds4: metal backend initialized for graph diagnostics', 'ds4: memory: KV 1.00 GiB (raw 1 + compressed 0)'];

test('the lines of the engine move a launch through its stages', () => {
    const walk = lines => { const load = new LoadStages(); return lines.map(line => load.feed(line + '\n')); };
    assert.deepEqual(walk(mistral), [1, 2, 3, 3, 4, 5, 5]);
    assert.deepEqual(walk(qwen), [2, 2, 3, 3, 4, 5]);
});

test('a line cut between two chunks counts once it is whole, and an unknown engine stays at the start', () => {
    const load = new LoadStages();
    assert.equal(load.feed('ds4: Metal dev'), 1);
    assert.equal(load.feed('ice Apple M1 Max\nds4: metal backend'), 2);
    assert.equal(load.feed(' initialized for graph\n'), 4);
    assert.equal(load.feed('ds4: Metal device again\n'), 4, 'a stage never goes back');
    load.reset();
    assert.equal(load.feed('loading weights\nmemory: KV\n'), 1);
});

test('the usual launch is the median of the last five of that model', () => {
    const saved = {}, store = { get: key => saved[key], update: (key, value) => { saved[key] = value; } };
    const times = new LaunchTimes(store);
    assert.equal(times.usual('qwen'), undefined);
    for (const ms of [90000, 20000, 21000, 600, 19000, 22000]) times.add('qwen', ms);
    assert.equal(saved.launchTimes.qwen.length, 5);
    assert.equal(times.usual('qwen'), 20000);
    assert.equal(times.usual('mistral'), undefined);
    times.add('qwen', NaN);
    saved.launchTimes.mistral = 'broken';
    assert.equal(times.usual('mistral'), undefined);
    assert.equal(new LaunchTimes({ get: () => 'broken', update() {} }).usual('qwen'), undefined);
});

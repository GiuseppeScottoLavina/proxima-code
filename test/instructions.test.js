'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const { readInstructions, instructionPrompt, candidates, clamp } = require('../src/instructions');

test('the instruction setting gives candidates, one file, or none', () => {
    assert.deepEqual(candidates('auto'), ['PROXIMA.md', 'AGENTS.md', 'CLAUDE.md']);
    assert.deepEqual(candidates(undefined), ['PROXIMA.md', 'AGENTS.md', 'CLAUDE.md']);
    assert.deepEqual(candidates('off'), []);
    assert.deepEqual(candidates('docs/AGENT.md'), ['docs/AGENT.md']);
    assert.deepEqual(candidates('docs\\AGENT.md'), ['docs/AGENT.md']);
    // An absolute path or a path that leaves the project is not a candidate.
    assert.deepEqual(candidates('/tmp/AGENT.md'), []);
    assert.deepEqual(candidates('../AGENT.md'), []);
});

test('instructions are found in order, cut at the budget, and described', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-instructions-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    assert.equal(await readInstructions(root), undefined);
    await fs.writeFile(path.join(root, 'CLAUDE.md'), 'Use tabs.\r\n');
    const found = await readInstructions(root);
    assert.equal(found.name, 'CLAUDE.md');
    assert.equal(found.text, 'Use tabs.');
    assert.equal(found.bytes, 9);
    assert.equal(found.truncated, false);
    // The project's own name wins over the other conventions.
    await fs.writeFile(path.join(root, 'PROXIMA.md'), 'Run npm test before finishing.');
    assert.equal((await readInstructions(root)).name, 'PROXIMA.md');
    assert.match(instructionPrompt(found), /Project instructions from CLAUDE\.md[\s\S]*Use tabs\./);
    assert.equal(instructionPrompt(undefined), '');
    assert.equal(instructionPrompt({ text: '', name: 'AGENTS.md' }), '');
    // A file named by the setting must exist; auto mode stays quiet.
    await assert.rejects(readInstructions(root, { setting: 'missing.md' }), /not found: missing\.md/);
    assert.equal(await readInstructions(root, { setting: 'off' }), undefined);
});

test('long instruction files are cut on a line boundary', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-instructions-cut-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const lines = Array.from({ length: 200 }, (_, i) => `rule ${i} · use the local tools and stop at the budget`);
    await fs.writeFile(path.join(root, 'AGENTS.md'), lines.join('\n'));
    const small = await readInstructions(root, { maxBytes: 900 });
    assert.equal(small.truncated, true);
    assert.ok(Buffer.byteLength(small.text, 'utf8') <= 900, 'stays inside the budget');
    assert.ok(small.text.startsWith('rule 0'), 'keeps the beginning');
    assert.match(instructionPrompt(small), /only its beginning is included/);
    const whole = await readInstructions(root, { maxBytes: 0 });
    assert.equal(whole.truncated, false);
    assert.deepEqual(clamp('short', 100), { text: 'short', truncated: false });
});

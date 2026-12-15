'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const { readInstructions, instructionPrompt, candidates, clamp } = require('../src/instructions');

test('the instruction setting gives candidates, one file, or none', () => {
    assert.deepEqual(candidates('auto'), ['PROXIMA.md', 'AGENTS.md']);
    assert.deepEqual(candidates(undefined), ['PROXIMA.md', 'AGENTS.md']);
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
    // A file written for another agent is read only when the setting names it.
    await fs.writeFile(path.join(root, 'CLAUDE.md'), 'Use the Task tool.');
    assert.equal(await readInstructions(root), undefined);
    assert.equal((await readInstructions(root, { setting: 'CLAUDE.md' })).text, 'Use the Task tool.');
    await fs.writeFile(path.join(root, 'AGENTS.md'), 'Use tabs.\r\n');
    const found = await readInstructions(root);
    assert.equal(found.name, 'AGENTS.md');
    assert.equal(found.text, 'Use tabs.');
    assert.equal(found.bytes, 9);
    assert.equal(found.truncated, false);
    // The project's own name wins over the other conventions.
    await fs.writeFile(path.join(root, 'PROXIMA.md'), 'Run npm test before finishing.');
    assert.equal((await readInstructions(root)).name, 'PROXIMA.md');
    assert.match(instructionPrompt(found), /Project instructions from AGENTS\.md[\s\S]*Use tabs\./);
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

test('a folder named like an instruction file is skipped, not read', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-instructions-dir-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(root, 'PROXIMA.md'));
    await fs.writeFile(path.join(root, 'AGENTS.md'), 'Keep it small.');
    assert.equal((await readInstructions(root)).name, 'AGENTS.md');
    await assert.rejects(readInstructions(root, { setting: 'PROXIMA.md' }), /not found: PROXIMA\.md/);
    // An empty file is not an instruction file, and './name' is a valid setting.
    await assert.rejects(readInstructions(root, { setting: 'EMPTY.md' }), /not found/);
    await fs.writeFile(path.join(root, 'EMPTY.md'), '  \n');
    assert.equal((await readInstructions(root, { setting: 'EMPTY.md' })).text, '');
    assert.equal((await readInstructions(root, { setting: './AGENTS.md' })).text, 'Keep it small.');
});

test('the byte budget never exceeds the hard maximum', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-instructions-max-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.writeFile(path.join(root, 'AGENTS.md'), 'x'.repeat(300000));
    const huge = await readInstructions(root, { maxBytes: 9e6 });
    assert.equal(huge.bytes, 262144);
    assert.equal(huge.truncated, true);
    // A budget smaller than the minimum still cuts, and a multi-byte cut is clean.
    const accented = await readInstructions(root, { maxBytes: 256 });
    assert.doesNotMatch(accented.text, /\uFFFD/);
    await fs.writeFile(path.join(root, 'AGENTS.md'), 'righe con accenti: àéîõü · '.repeat(40) + 'end');
    const small = await readInstructions(root, { maxBytes: 60 });
    assert.ok(Buffer.byteLength(small.text, 'utf8') <= 60);
    assert.doesNotMatch(small.text, /\uFFFD/);
});

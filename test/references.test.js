'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveReference } = require('../src/references');
const { PromptHistory } = require('../src/prompt-history');

test('file references resolve only to files inside the allowed roots', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-ref-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const project = path.join(base, 'project');
  await fs.mkdir(path.join(project, 'src'), { recursive: true });
  await fs.writeFile(path.join(project, 'src', 'a.js'), 'x');
  await fs.writeFile(path.join(base, 'secret.txt'), 'x');
  await fs.symlink(path.join(base, 'secret.txt'), path.join(project, 'link.txt'));
  assert.equal(await resolveReference(project, [project], 'src/a.js'), path.join(project, 'src', 'a.js'));
  assert.equal(await resolveReference(project, [project], '../secret.txt'), undefined);
  assert.equal(await resolveReference(project, [project], 'link.txt'), undefined);
  assert.equal(await resolveReference(project, [project], 'src'), undefined);
  assert.equal(await resolveReference(project, [project], 'missing.js'), undefined);
});

test('prompt history keeps newest first within its budgets', () => {
  const history = new PromptHistory({ maxItems: 2, maxChars: 10 });
  history.load(['c', 'b', 'a']);
  assert.deepEqual(history.items, ['c', 'b']);
  history.remember('c'); history.remember('  ');
  assert.deepEqual(history.items, ['c', 'b']);
  history.remember('0123456789');
  assert.deepEqual(history.items, ['0123456789']);
});

test('a prompt taken out of the recall frees its room', () => {
  const history = new PromptHistory({ maxItems: 9, maxChars: 10 }), { items } = history;
  history.load(['cccc', 'bbb', 'aaa']);
  assert.equal(history.forget(text => text === 'x'), false);
  assert.equal(history.forget(text => text === 'bbb'), true);
  assert.deepEqual(items, ['cccc', 'aaa'], 'the list the extension holds is the same one');
  history.remember('ddd');
  assert.deepEqual(items, ['ddd', 'cccc', 'aaa']);
  assert.equal(history.forget(() => true), true);
  assert.deepEqual([items.length, history.chars], [0, 0]);
});

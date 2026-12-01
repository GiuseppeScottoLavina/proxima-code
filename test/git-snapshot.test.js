'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { captureWorkspace, compareWorkspace } = require('../src/diffs');

const uri = fsPath => ({ scheme: 'file', fsPath });

test('Git snapshots report complete changes without touching the real index', async t => {
  const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-git-')));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, '.gitignore'), 'ignored/\n');
  await fs.writeFile(path.join(repo, 'keep.txt'), 'one\n');
  await fs.writeFile(path.join(repo, 'gone.txt'), 'bye\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  await fs.writeFile(path.join(repo, 'staged.txt'), 'staged\n');
  git('add', 'staged.txt');
  const indexBefore = git('diff', '--cached', '--name-only');

  const before = await captureWorkspace(null, uri(repo));
  assert.equal(before.git, true);
  await fs.writeFile(path.join(repo, 'keep.txt'), 'two\n');
  await fs.rm(path.join(repo, 'gone.txt'));
  await fs.writeFile(path.join(repo, 'new.txt'), 'hello\n');
  await fs.mkdir(path.join(repo, 'ignored'));
  await fs.writeFile(path.join(repo, 'ignored', 'skip.txt'), 'x\n');
  await fs.writeFile(path.join(repo, 'huge.txt'), Buffer.alloc(2 * 1024 * 1024, 97));

  const { changes, partial } = await compareWorkspace(null, uri(repo), before);
  assert.deepEqual(changes.map(c => [c.relativePath, c.kind]),
    [['gone.txt', 'deleted'], ['keep.txt', 'modified'], ['new.txt', 'created']]);
  assert.equal(changes.find(c => c.kind === 'modified').before, 'one\n');
  assert.equal(partial, true, 'an oversized untracked file marks the comparison partial');
  assert.equal(git('diff', '--cached', '--name-only'), indexBefore);
});

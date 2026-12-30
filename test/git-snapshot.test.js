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

test('many files, folders inside a project, odd names, binaries, modules and large files are read in two calls', async t => {
  const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-git-')));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  // A folder of the repository is the project, and another holds a module.
  const project = path.join(repo, 'app');
  await fs.mkdir(path.join(project, 'src'), { recursive: true });
  const names = Array.from({ length: 120 }, (_, i) => 'src/file ' + i + ' è "x".txt');
  for (const name of names) await fs.writeFile(path.join(project, name), 'before ' + name + '\n');
  await fs.writeFile(path.join(project, 'empty.txt'), '');
  await fs.writeFile(path.join(project, 'image.bin'), Buffer.from([0, 1, 2, 10, 0]));
  await fs.writeFile(path.join(project, 'large.txt'), 'a'.repeat(1024 * 1024 + 1));
  await fs.writeFile(path.join(repo, 'outside.txt'), 'outside\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  const head = git('rev-parse', 'HEAD').trim();
  git('update-index', '--add', '--cacheinfo', '160000,' + head + ',app/module');
  git('commit', '-qm', 'module');

  const before = await captureWorkspace(null, uri(project));
  assert.equal(before.git, true);
  for (const name of names) await fs.writeFile(path.join(project, name), 'after ' + name + '\n\nblob 12\n');
  await fs.writeFile(path.join(project, 'empty.txt'), 'full\n');
  await fs.writeFile(path.join(repo, 'outside.txt'), 'changed\n');
  const whole = await compareWorkspace(null, uri(project), before);
  assert.equal(whole.partial, false);
  assert.equal(whole.changes.length, names.length + 1);
  for (const name of names) {
    const change = whole.changes.find(item => item.relativePath === name);
    assert.equal(change.before, 'before ' + name + '\n');
    assert.equal(change.after, 'after ' + name + '\n\nblob 12\n');
  }
  assert.deepEqual([whole.changes.find(item => item.relativePath === 'empty.txt')].map(change => [change.kind, change.before, change.after]), [['modified', '', 'full\n']]);

  await fs.writeFile(path.join(project, 'image.bin'), Buffer.from([0, 9, 9]));
  await fs.writeFile(path.join(project, 'large.txt'), 'b'.repeat(1024 * 1024 + 1));
  const partly = await compareWorkspace(null, uri(project), before);
  assert.equal(partly.partial, true, 'a binary and a very large file cannot be compared');
  assert.equal(partly.changes.length, names.length + 1, 'and the others still are');
});

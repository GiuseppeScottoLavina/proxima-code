'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { commitFiles, repositoryRoot } = require('../src/git-commit');

const call = promisify(execFile);
const git = (cwd, ...args) => call('git', ['-c', 'core.quotepath=off', ...args], { cwd }).then(result => result.stdout);

test('a turn commit takes only the turn files and leaves staged work alone', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-commit-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await git(root, 'init', '-q');
    await git(root, 'config', 'user.email', 'proxima@example.invalid');
    await git(root, 'config', 'user.name', 'Proxima test');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\n');
    await git(root, 'add', 'a.txt');
    await git(root, 'commit', '-q', '-m', 'initial');
    assert.equal(await repositoryRoot(root), root);

    // The turn changes one tracked and one new file. The user has other work
    // staged, which must stay out of the turn commit.
    await fs.writeFile(path.join(root, 'a.txt'), 'two\n');
    await fs.writeFile(path.join(root, 'b.txt'), 'new file\n');
    await fs.writeFile(path.join(root, 'c.txt'), 'staged by the user\n');
    await git(root, 'add', 'c.txt');

    const result = await commitFiles(root, ['a.txt', 'b.txt'], 'Fix the retry guard');
    assert.match(result.sha, /^[0-9a-f]{4,40}$/);
    assert.equal(result.paths, 2);
    const listed = (await git(root, 'show', '--name-only', '--format=', 'HEAD')).trim().split('\n').sort();
    assert.deepEqual(listed, ['a.txt', 'b.txt']);
    const subject = (await git(root, 'log', '-1', '--format=%s')).trim();
    assert.equal(subject, 'Fix the retry guard');
    // The user's staged file is still uncommitted, and the tree is clean for ours.
    assert.ok((await git(root, 'status', '--porcelain')).includes('c.txt'));
    assert.equal((await git(root, 'status', '--porcelain', '--', 'a.txt', 'b.txt')).trim(), '');

    await assert.rejects(commitFiles(root, [], 'empty'), /No files to commit/);
    await assert.rejects(commitFiles(root, ['a.txt'], 'again'), /already committed/);
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-no-git-'));
    t.after(() => fs.rm(outside, { recursive: true, force: true }));
    assert.equal(await repositoryRoot(outside), undefined);
    await assert.rejects(commitFiles(outside, ['a.txt'], 'x'), /not a Git repository/);
});

test('a turn commit works from a subfolder, stages deletions and skips gone files', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-commit-sub-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await git(root, 'init', '-q');
    await git(root, 'config', 'user.email', 'proxima@example.invalid');
    await git(root, 'config', 'user.name', 'Proxima test');
    await fs.mkdir(path.join(root, 'src'));
    await fs.writeFile(path.join(root, 'src', 'a.txt'), 'one\n');
    await fs.writeFile(path.join(root, 'src', 'gone.txt'), 'temp\n');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-q', '-m', 'initial');
    const sub = path.join(root, 'src');

    // The turn edits one file, deletes another and creates one whose name needs
    // quoting. ghost.txt was created by the turn and deleted by the user, and
    // ../outside.txt is outside the project: both drop out instead of failing.
    await fs.writeFile(path.join(sub, 'a.txt'), 'two\n');
    await fs.rm(path.join(sub, 'gone.txt'));
    await fs.writeFile(path.join(sub, 'con tene à.txt'), 'nuovo\n');

    const result = await commitFiles(sub, ['a.txt', 'gone.txt', 'con tene à.txt', 'ghost.txt', '../outside.txt'], 'Turn work');
    assert.equal(result.paths, 3);
    assert.equal(result.skipped, 1);
    const listed = (await git(sub, 'show', '--name-only', '--format=', 'HEAD')).trim().split('\n').sort();
    assert.deepEqual(listed, ['src/a.txt', 'src/con tene à.txt', 'src/gone.txt']);
    assert.equal((await git(sub, 'log', '-1', '--format=%s')).trim(), 'Turn work');

    await assert.rejects(commitFiles(sub, ['ghost.txt'], 'x'), /no longer in the project/);
});

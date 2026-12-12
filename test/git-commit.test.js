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

test('a turn commit matches a bracketed name as written, not as a pattern', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-commit-glob-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await git(root, 'init', '-q');
    await git(root, 'config', 'user.email', 'proxima@example.invalid');
    await git(root, 'config', 'user.name', 'Proxima test');
    await fs.writeFile(path.join(root, 'a.js'), 'one\n');
    await git(root, 'add', 'a.js');
    await git(root, 'commit', '-q', '-m', 'initial');

    // `[ab].js` is also the glob for a.js and b.js, so a plain pathspec would
    // take a.js along: only the file the turn wrote belongs to the commit.
    await fs.writeFile(path.join(root, '[ab].js'), 'bracket\n');
    await fs.writeFile(path.join(root, 'a.js'), 'two\n');
    const result = await commitFiles(root, ['[ab].js'], 'Bracket name');
    assert.equal(result.paths, 1);
    assert.deepEqual((await git(root, 'show', '--name-only', '--format=', 'HEAD')).trim().split('\n'), ['[ab].js']);
    assert.ok((await git(root, 'status', '--porcelain')).includes(' M a.js'), 'the sibling file stays out of the index');
});

test('a turn commit that fails leaves nothing of the turn staged', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-commit-hook-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await git(root, 'init', '-q');
    await git(root, 'config', 'user.email', 'proxima@example.invalid');
    await git(root, 'config', 'user.name', 'Proxima test');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\n');
    await git(root, 'add', 'a.txt');
    await git(root, 'commit', '-q', '-m', 'initial');
    await fs.mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
    await fs.writeFile(path.join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho refusing >&2\nexit 1\n', { mode: 0o755 });

    await fs.writeFile(path.join(root, 'a.txt'), 'two\n');
    await fs.writeFile(path.join(root, 'b.txt'), 'new\n');
    await assert.rejects(commitFiles(root, ['a.txt', 'b.txt'], 'Refused'), /refusing|hook|denied|not committed/i);
    // The turn staged these paths itself, so it takes them back out again.
    assert.equal((await git(root, 'diff', '--cached', '--name-only')).trim(), '');
    assert.ok((await git(root, 'status', '--porcelain')).includes(' M a.txt'));
    assert.ok((await git(root, 'status', '--porcelain')).includes('?? b.txt'));
});

test('a failed turn commit leaves the index exactly as the user left it', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-commit-index-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await git(root, 'init', '-q');
    await git(root, 'config', 'user.email', 'proxima@example.invalid');
    await git(root, 'config', 'user.name', 'Proxima test');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\n');
    await fs.writeFile(path.join(root, 'k.txt'), 'keep\n');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-q', '-m', 'initial');
    await fs.mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    await fs.writeFile(hook, '#!/bin/sh\necho refusing >&2\nexit 1\n', { mode: 0o755 });

    // The user stages a version of their own, then the turn edits the same file
    // and adds a new one. The turn commit is refused: none of that may move.
    await fs.writeFile(path.join(root, 'a.txt'), 'user staged\n');
    await git(root, 'add', 'a.txt');
    await fs.writeFile(path.join(root, 'a.txt'), 'turn version\n');
    await fs.writeFile(path.join(root, 'b.txt'), 'new file\n');
    await fs.rm(path.join(root, 'k.txt'));
    const before = await git(root, 'diff', '--cached');
    await assert.rejects(commitFiles(root, ['a.txt', 'b.txt', 'k.txt'], 'Refused'), /refusing|hook|denied/i);
    assert.equal(await git(root, 'diff', '--cached'), before, 'the staged version of the turn file survives');
    assert.equal((await git(root, 'show', ':a.txt')).trim(), 'user staged', 'the index keeps the user version');
    const status = await git(root, 'status', '--porcelain');
    assert.ok(status.includes('?? b.txt'), 'the new file is untracked again');
    assert.ok(status.includes(' D k.txt'), 'the deletion is back to unstaged');

    // A hook that runs past the timeout is the same story: the commit did not
    // happen, so the index is what it was.
    await fs.writeFile(hook, '#!/bin/sh\nsleep 5\nexit 1\n', { mode: 0o755 });
    await assert.rejects(commitFiles(root, ['a.txt', 'b.txt'], 'Slow hook', { timeout: 400 }), /did not answer in time/);
    assert.equal(await git(root, 'diff', '--cached'), before, 'a timed-out commit leaves the index alone');

    // The same turn commits once the hook stops refusing: the file the turn
    // wrote goes in as written, and the new file goes with it.
    await fs.writeFile(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const result = await commitFiles(root, ['a.txt', 'b.txt'], 'Accepted');
    assert.equal(result.paths, 2);
    assert.equal((await git(root, 'show', 'HEAD:a.txt')).trim(), 'turn version');
    assert.deepEqual((await git(root, 'show', '--name-only', '--format=', 'HEAD')).trim().split('\n').sort(),
        ['a.txt', 'b.txt']);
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

// A name git would quote — a double quote here — is still the file the turn
// wrote. Without -z, ls-files answers "we\"ird.txt" and a tracked file looks
// new: a refused commit loses the user's staging of it, and deleting it fails
// with "These files are no longer in the project".
test('a file name that git would quote is still the file of the turn', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-commit-quote-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await git(root, 'init', '-q');
    await git(root, 'config', 'user.email', 'proxima@example.invalid');
    await git(root, 'config', 'user.name', 'Proxima test');
    await fs.writeFile(path.join(root, 'we"ird.txt'), 'one\n');
    await fs.writeFile(path.join(root, 'gone"q.txt'), 'one\n');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-q', '-m', 'initial');
    await fs.mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    await fs.writeFile(hook, '#!/bin/sh\necho refusing >&2\nexit 1\n', { mode: 0o755 });

    // The user stages a version of their own of the quoted file, the turn edits
    // it again. The commit is refused, and the user's staging must stay.
    await fs.writeFile(path.join(root, 'we"ird.txt'), 'user staged\n');
    await git(root, 'add', '--', 'we"ird.txt');
    await fs.writeFile(path.join(root, 'we"ird.txt'), 'turn version\n');
    const before = await git(root, 'diff', '--cached');
    assert.match(before, /user staged/);
    await assert.rejects(commitFiles(root, ['we"ird.txt'], 'Refused'), /refusing|hook|denied/i);
    assert.equal(await git(root, 'diff', '--cached'), before, 'the staged version of the quoted file survives');

    // The same quoted name commits once the hook stops refusing, and a deletion
    // of a quoted name goes with it instead of being refused.
    await fs.writeFile(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await fs.writeFile(path.join(root, 'we"ird.txt'), 'turn version\n');
    await fs.rm(path.join(root, 'gone"q.txt'));
    const result = await commitFiles(root, ['we"ird.txt', 'gone"q.txt'], 'Quoted');
    assert.equal(result.paths, 2);
    assert.equal((await git(root, 'show', 'HEAD:we"ird.txt')).trim(), 'turn version');
    // -z here too, because git quotes these names in its own listings.
    assert.deepEqual((await git(root, 'show', '--name-only', '--format=', '-z', 'HEAD'))
        .split('\0').filter(Boolean).sort(), ['gone"q.txt', 'we"ird.txt']);
});

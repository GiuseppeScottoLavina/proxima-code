'use strict';

// Complete, .gitignore-aware turn snapshots for projects inside a Git work
// tree. Each snapshot is a tree object written through a temporary index, so
// the user's index, staging area and refs are never touched. Blob objects
// land in the repository object store and are garbage-collected by Git.

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { TextDecoder } = require('node:util');

const MAX_UNTRACKED_BYTES = 1024 * 1024;
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_CHANGES = 400;
const TIMEOUT_MS = 15000;
const binaryExtension = /\.(?:gguf|safetensors|pt|pth|onnx|npy|npz|bin|exe|dll|so|dylib|o|a|class|pyc|wasm|pak|zip|gz|bz2|xz|7z|tar|vsix|jar|pdf|png|jpe?g|gif|ico|webp|avif|heic|mp[34]|mov|mkv|wav|woff2?|ttf|otf|sqlite3?|db|dmg)$/i;

/** @param {string} cwd @param {string[]} args @param {{env?: Record<string,string>, input?: string, encoding?: string}} [options] @returns {Promise<any>} */
function git(cwd, args, { env, input, encoding = 'utf8' } = {}) {
    return new Promise((resolve, reject) => {
        const child = execFile('git', ['-c', 'core.quotepath=off', ...args], {
            cwd, env: { ...process.env, ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
            encoding, maxBuffer: 64 * 1024 * 1024, timeout: TIMEOUT_MS
        }, (error, stdout) => error ? reject(error) : resolve(stdout));
        if (input !== undefined) child.stdin.end(input); else child.stdin.end();
    });
}

async function gitRoot(cwd) {
    try {
        const [top, gitDir] = (await git(cwd, ['rev-parse', '--show-toplevel', '--absolute-git-dir'])).trim().split('\n');
        if (!top || !gitDir) return undefined;
        return { top: await fs.realpath(top), gitDir };
    } catch { return undefined; }
}

async function captureGit(cwd) {
    const repo = await gitRoot(cwd);
    if (!repo) return undefined;
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-index-'));
    try {
        const index = path.join(scratch, 'index');
        // Keep the index file's own times on the copy. Git trusts a cached
        // stat only for entries older than the index file ("racy git"); a
        // copy stamped now would hide a same-size rewrite made in the same
        // second as the cached stat.
        const source = path.join(repo.gitDir, 'index');
        await fs.copyFile(source, index).then(async () => {
            const { atime, mtime } = await fs.stat(source);
            await fs.utimes(index, atime, mtime);
        }, error => {
            if (error.code !== 'ENOENT') throw error;
        });
        const env = { GIT_INDEX_FILE: index };
        await git(cwd, ['add', '-u', '--', '.'], { env });
        let partial = false;
        const untracked = (await git(cwd, ['ls-files', '-z', '--others', '--exclude-standard', '--', '.'], { env }))
            .split('\0').filter(Boolean);
        const accepted = [];
        for (const name of untracked) {
            const stat = await fs.lstat(path.join(cwd, name)).catch(() => undefined);
            if (!stat?.isFile()) continue;
            if (stat.size > MAX_UNTRACKED_BYTES || binaryExtension.test(name)) { partial = true; continue; }
            accepted.push(name);
        }
        if (accepted.length)
            await git(cwd, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: accepted.join('\0') + '\0' });
        const tree = (await git(cwd, ['write-tree'], { env })).trim();
        if (!/^[a-f0-9]{40,64}$/.test(tree)) throw Error('Git did not return a tree.');
        return { git: true, root: cwd, top: repo.top, tree, partial };
    } finally {
        await fs.rm(scratch, { recursive: true, force: true });
    }
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function text(buffer) {
    if (buffer.length > MAX_TEXT_BYTES || buffer.includes(0)) return undefined;
    try { return decoder.decode(buffer); } catch { return undefined; }
}

// Submodule entries and other non-blobs yield undefined, marking the
// comparison partial instead of failing it.
async function blob(cwd, tree, relativePath) {
    try { return text(await git(cwd, ['cat-file', 'blob', tree + ':./' + relativePath], { encoding: 'buffer' })); }
    catch { return undefined; }
}

async function compareGit(before) {
    const after = await captureGit(before.root);
    if (!after || after.top !== before.top) throw Error('The Git repository changed during the comparison.');
    let partial = before.partial || after.partial;
    const changes = [];
    if (after.tree === before.tree) return { changes, partial };
    const fields = (await git(before.root, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', '--relative', before.tree, after.tree]))
        .split('\0').filter(Boolean);
    for (let i = 0; i + 1 < fields.length; i += 2) {
        const status = fields[i][0], relativePath = fields[i + 1];
        if (changes.length >= MAX_CHANGES) { partial = true; break; }
        const kind = status === 'A' ? 'created' : status === 'D' ? 'deleted' : 'modified';
        const oldText = kind === 'created' ? '' : await blob(before.root, before.tree, relativePath);
        const newText = kind === 'deleted' ? '' : await blob(before.root, after.tree, relativePath);
        if (oldText === undefined || newText === undefined) { partial = true; continue; }
        if (oldText === newText) continue; // Mode-only change.
        changes.push({ relativePath, before: oldText, after: newText, kind });
    }
    changes.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return { changes, partial };
}

module.exports = { captureGit, compareGit };

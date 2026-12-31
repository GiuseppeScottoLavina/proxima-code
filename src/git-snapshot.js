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
const MAX_BATCH_BYTES = 32 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const binaryExtension = /\.(?:gguf|safetensors|pt|pth|onnx|npy|npz|bin|exe|dll|so|dylib|o|a|class|pyc|wasm|pak|zip|gz|bz2|xz|7z|tar|vsix|jar|pdf|png|jpe?g|gif|ico|webp|avif|heic|mp[34]|mov|mkv|wav|woff2?|ttf|otf|sqlite3?|db|dmg)$/i;

// Git runs here outside the sandbox of the agent, at every turn and without
// anyone asking. It must not start a program the project names: the sandbox
// keeps the agent away from the configuration, and these two hold for one that
// was already there. The filters stay, or a project with LFS would look changed.
const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'safe.bareRepository=explicit', '-c', 'core.hooksPath=/dev/null'];

/** @param {string} cwd @param {string[]} args @param {{env?: Record<string,string>, input?: string, encoding?: string}} [options] @returns {Promise<any>} */
function git(cwd, args, { env, input, encoding = 'utf8' } = {}) {
    return new Promise((resolve, reject) => {
        const child = execFile('git', ['-c', 'core.quotepath=off', ...SAFE, ...args], {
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

// The texts of these objects, by name, from two Git processes however many
// files a turn changed. Submodule entries, other non-blobs, binary files and
// very large ones are missing from the result, which marks the comparison
// partial instead of failing it.
async function blobs(cwd, names) {
    const texts = new Map(), sizes = [];
    if (!names.size) return texts;
    const listed = await git(cwd, ['cat-file', '--batch-check'], { input: [...names].join('\n') + '\n' });
    for (const line of listed.split('\n')) {
        const [name, type, size] = line.split(' ');
        if (type === 'blob' && Number(size) <= MAX_TEXT_BYTES) sizes.push([name, Number(size)]);
    }
    while (sizes.length) {
        const batch = [];
        for (let total = 0; sizes.length && total <= MAX_BATCH_BYTES; total += batch.at(-1)[1]) batch.push(sizes.shift());
        const data = await git(cwd, ['cat-file', '--batch'], { encoding: 'buffer', input: batch.map(([name]) => name).join('\n') + '\n' });
        let at = 0;
        for (const [name, size] of batch) {
            const start = data.indexOf(10, at) + 1; // After "<name> blob <size>".
            if (!start || data.toString('latin1', at, start - 1) !== name + ' blob ' + size) throw Error('Git returned an unexpected object.');
            const content = text(data.subarray(start, start + size));
            if (content !== undefined) texts.set(name, content);
            at = start + size + 1;
        }
    }
    return texts;
}

async function compareGit(before) {
    const after = await captureGit(before.root);
    if (!after || after.top !== before.top) throw Error('The Git repository changed during the comparison.');
    let partial = before.partial || after.partial;
    const changes = [];
    if (after.tree === before.tree) return { changes, partial };
    const fields = (await git(before.root, ['diff-tree', '-r', '-z', '--no-renames', '--raw', '--no-abbrev', '--relative', before.tree, after.tree]))
        .split('\0').filter(Boolean);
    const found = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
        if (found.length >= MAX_CHANGES) { partial = true; break; }
        const [, , oldName, newName, status] = fields[i].split(' ');
        found.push({ oldName, newName, relativePath: fields[i + 1], kind: status[0] === 'A' ? 'created' : status[0] === 'D' ? 'deleted' : 'modified' });
    }
    const texts = await blobs(before.root, new Set(found.flatMap(({ kind, oldName, newName }) =>
        [...(kind === 'created' ? [] : [oldName]), ...(kind === 'deleted' ? [] : [newName])])));
    for (const { oldName, newName, relativePath, kind } of found) {
        const oldText = kind === 'created' ? '' : texts.get(oldName);
        const newText = kind === 'deleted' ? '' : texts.get(newName);
        if (oldText === undefined || newText === undefined) { partial = true; continue; }
        if (oldText === newText) continue; // Mode-only change.
        changes.push({ relativePath, before: oldText, after: newText, kind });
    }
    changes.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return { changes, partial };
}

module.exports = { captureGit, compareGit };

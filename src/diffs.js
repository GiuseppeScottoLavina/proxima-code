'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { TextDecoder } = require('node:util');
const { captureGit, compareGit } = require('./git-snapshot');

// These limits apply independently to each end of the turn. A partially
// captured tree must never make an unread file look newly created or deleted.
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_READS = 768;
const MAX_ENTRIES = 6000;
const MAX_SCAN_MS = 2500;
const excludedDirs = new Set([
    '.git', '.hg', '.svn', '.venv', 'venv', 'node_modules', '__pycache__',
    '.cache', '.next', '.nuxt', '.turbo', '.pytest_cache', '.mypy_cache',
    '.gradle', '.build', '.dart_tool', 'build', 'dist', 'out', 'target',
    'coverage', 'gguf'
]);
const binaryExtension = /\.(?:gguf|safetensors|pt|pth|onnx|npy|npz|bin|exe|dll|so|dylib|o|a|class|pyc|wasm|pak|zip|gz|bz2|xz|7z|tar|vsix|jar|pdf|png|jpe?g|gif|ico|webp|avif|heic|mp[34]|mov|mkv|wav|woff2?|ttf|otf|sqlite3?|db|dmg)$/i;

function newSnapshot(root) {
    return {
        root,
        texts: new Map(),
        versions: new Map(),
        entries: new Set(),
        listed: new Set(),
        partial: false
    };
}

async function readText(filename, snapshot, budget, relativePath, before) {
    if (budget.reads >= MAX_READS) {
        snapshot.partial = true;
        return;
    }
    // A concurrent replacement of the leaf with a symlink or FIFO should
    // neither follow the link nor block the VS Code extension host.
    budget.reads++;
    const handle = await fs.open(filename,
        constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
        const stat = await handle.stat();
        if (!stat.isFile()) {
            snapshot.partial = true;
            return;
        }
        if (stat.size > MAX_FILE_BYTES || budget.bytes + stat.size > MAX_TEXT_BYTES) {
            snapshot.partial = true;
            return;
        }
        const version = [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
        if (before?.versions.get(relativePath)===version && before.texts.has(relativePath)) {
            budget.bytes += stat.size;
            snapshot.versions.set(relativePath,version);
            return before.texts.get(relativePath);
        }
        // readFile() can exceed the cap when a writer grows the file after stat.
        const bytes = Buffer.alloc(stat.size);
        let offset = 0;
        while (offset < bytes.length) {
            const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
            if (!bytesRead) break;
            offset += bytesRead;
        }
        const finished = await handle.stat();
        if (offset !== stat.size || finished.size !== stat.size || finished.ctimeMs !== stat.ctimeMs) {
            snapshot.partial = true;
            return;
        }
        if (bytes.includes(0)) return;
        let text;
        try {
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
            return;
        }
        budget.bytes += bytes.length;
        snapshot.versions.set(relativePath,version);
        return text;
    } finally {
        await handle.close();
    }
}

async function captureWorkspace(_vscode, rootUri, before) {
    if (!rootUri || rootUri.scheme !== 'file' || !path.isAbsolute(rootUri.fsPath)) {
        throw new Error('Open a local folder to view changes.');
    }
    const root = await fs.realpath(rootUri.fsPath);
    if (!(await fs.lstat(rootUri.fsPath)).isDirectory()) {
        throw new Error('Choose a local directory rather than a symbolic link to view changes.');
    }
    // Prefer a complete Git snapshot; fall back to the bounded scan.
    if (!before) {
        const tracked = await captureGit(root).catch(() => undefined);
        if (tracked) return tracked;
    }
    const snapshot = newSnapshot(root);
    const budget = { reads: 0, bytes: 0 };
    const start = performance.now();
    const pending = [''];
    for (let dirIndex = 0; dirIndex < pending.length; dirIndex++) {
        const relativeDir = pending[dirIndex];
        const absoluteDir = path.join(root, relativeDir);
        try {
            if (await fs.realpath(absoluteDir) !== absoluteDir) {
                snapshot.partial = true;
                continue;
            }
            const handle = await fs.opendir(absoluteDir);
            for await (const entry of handle) {
                if (snapshot.entries.size >= MAX_ENTRIES || performance.now() - start > MAX_SCAN_MS) {
                    snapshot.partial = true;
                    return snapshot;
                }
                const rel = path.join(relativeDir, entry.name);
                snapshot.entries.add(rel);
                if (entry.isDirectory()) {
                    if (!excludedDirs.has(entry.name.toLowerCase())) pending.push(rel);
                    continue;
                }
                if (!entry.isFile() || binaryExtension.test(entry.name)) continue;
                const absoluteFile = path.join(root, rel);
                try {
                    // Guard parents as well: O_NOFOLLOW only guards the leaf.
                    if (await fs.realpath(absoluteFile) !== absoluteFile) {
                        snapshot.partial = true;
                        continue;
                    }
                    const text = await readText(absoluteFile, snapshot, budget, rel, before);
                    if (text !== undefined) snapshot.texts.set(rel, text);
                } catch {
                    snapshot.partial = true;
                }
            }
            // Only record completeness after iteration reached the end.
            snapshot.listed.add(relativeDir);
        } catch {
            snapshot.partial = true;
        }
    }
    return snapshot;
}

// A missing path counts only if a directory listing proves an ancestor or the
// leaf was absent. This also works when a whole directory is created/deleted.
function knownAbsent(snapshot, relativePath) {
    let rel = relativePath;
    while (rel && !snapshot.entries.has(rel)) {
        const parent = path.dirname(rel);
        const directory = parent === '.' ? '' : parent;
        if (snapshot.listed.has(directory)) return true;
        rel = directory;
    }
    return false;
}

// Added and removed lines, counted as a multiset difference: cheap, and
// exact for the usual edits even though it ignores line order.
function lineStats(before, after) {
    const lines = text => text ? text.replace(/\n$/, '').split('\n') : [];
    const counts = new Map();
    for (const line of lines(before)) counts.set(line, (counts.get(line) || 0) + 1);
    let added = 0, removed = 0;
    for (const line of lines(after)) {
        const left = counts.get(line);
        if (left) counts.set(line, left - 1); else added++;
    }
    for (const left of counts.values()) removed += left;
    return {added, removed};
}

async function compareWorkspace(vscode, rootUri, before) {
    if (before.git) return compareGit(before);
    const after = await captureWorkspace(vscode, rootUri, before);
    if (before.root !== after.root) {
        throw new Error('The active folder changed during the comparison.');
    }
    const changes = [];
    let partial = before.partial || after.partial;
    for (const [relativePath, oldText] of before.texts) {
        if (!after.texts.has(relativePath)) {
            if (knownAbsent(after, relativePath)) {
                changes.push({ relativePath, before: oldText, after: '', kind: 'deleted' });
            } else {
                partial = true;
            }
        } else {
            const newText = after.texts.get(relativePath);
            if (newText !== oldText) {
                changes.push({ relativePath, before: oldText, after: newText, kind: 'modified' });
            }
        }
    }
    for (const [relativePath, text] of after.texts) {
        if (before.texts.has(relativePath)) continue;
        if (knownAbsent(before, relativePath)) {
            changes.push({ relativePath, before: '', after: text, kind: 'created' });
        } else {
            partial = true;
        }
    }
    changes.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return { changes, partial };
}

module.exports = { captureWorkspace, compareWorkspace, lineStats };

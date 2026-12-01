'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const within = (parent, child) => {
    const rel = path.relative(parent, child);
    return !rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
};

// Resolve a model-written file reference to a real file inside one of roots.
async function resolveReference(base, roots, reference) {
    if (typeof reference !== 'string' || !reference || reference.length > 1024) return undefined;
    const candidate = path.resolve(base, reference.replace(/^~\//, os.homedir() + '/'));
    const file = await fs.realpath(candidate).catch(() => undefined);
    if (!file || !roots.some(root => within(root, file))) return undefined;
    return (await fs.stat(file)).isFile() ? file : undefined;
}

// Bounded, short-lived index of project files and folders for @ completion.
function referenceIndex(vscode) {
    let cached;
    return async function suggest(folder, query) {
        const root = folder.fsPath;
        if (cached?.root !== root || cached.expires < Date.now()) {
            cached = { root, expires: Date.now() + 8000, entries: (async () => {
                const results = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/*'), undefined, 2000);
                const entries = new Set();
                for (const file of results) {
                    const relative = path.relative(root, file.fsPath);
                    if (!relative || !within(root, file.fsPath)) continue;
                    entries.add(relative);
                    for (let dir = path.dirname(relative); dir !== '.'; dir = path.dirname(dir)) entries.add(dir + '/');
                }
                return [...entries];
            })() };
        }
        const needle = query.toLowerCase();
        const matches = (await cached.entries).filter(entry => entry.toLowerCase().includes(needle));
        matches.sort((a, b) => Number(b.toLowerCase().startsWith(needle)) - Number(a.toLowerCase().startsWith(needle)) ||
            a.length - b.length || a.localeCompare(b));
        return matches.slice(0, 12);
    };
}

module.exports = { within, resolveReference, referenceIndex };

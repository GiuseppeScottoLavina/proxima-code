'use strict';

// The turns of the current chat, oldest first, so the files can go back to any
// point of the session and not only to the last turn. Each entry holds the
// before/after text of the files that turn touched, which is what `restoreFile`
// needs. The stack is in memory: a reload starts a fresh rewind window, like the
// render cache, while the transcript itself is saved.

const MAX_TURNS = 12;
const MAX_BYTES = 32 * 1024 * 1024;

/**
 * @typedef {{relativePath:string, kind:string, before:string, after:string, added?:number, removed?:number}} Change
 * @typedef {{at:number, prompt:string, messageCount:number, changes:Change[], bytes:number, root?:string}} Entry
 * @typedef {{entries:Entry[], bytes:number}} Stack
 */

/** The size of the text a set of changes keeps in memory. */
function changeBytes(changes) {
    return changes.reduce((total, change) => total + (change.before ? change.before.length : 0) +
        (change.after ? change.after.length : 0), 0);
}

/**
 * Add one turn and drop the oldest entries when the stack grows too large. The
 * newest entry always stays: the turn that just ended must be rewindable even
 * when it alone is bigger than the budget.
 * @param {Stack} stack
 * @param {{at:number,prompt:string,messageCount:number,changes:Change[],root?:string}} turn
 * @param {{maxTurns?:number,maxBytes?:number}} [limits]
 * @returns {Stack}
 */
function push(stack, turn, limits = {}) {
    const maxTurns = limits.maxTurns || MAX_TURNS;
    const maxBytes = limits.maxBytes || MAX_BYTES;
    const bytes = changeBytes(turn.changes);
    const entries = [...stack.entries, { ...turn, bytes }];
    const size = list => list.reduce((total, entry) => total + entry.bytes, 0);
    while (entries.length > 1 && (entries.length > maxTurns || size(entries) > maxBytes)) entries.shift();
    return { entries, bytes: size(entries) };
}

const emptyStack = () => ({ entries: [], bytes: 0 });

// How a file's state in a later turn changes what an earlier turn did, so one
// rewind restores it correctly. `null` means the file is gone either way: the
// turn created it and it was deleted since, so there is nothing to restore.
const COMBINE = {
    'created+created': 'created', 'created+modified': 'created', 'created+deleted': null,
    'modified+created': 'modified', 'modified+modified': 'modified', 'modified+deleted': 'deleted',
    'deleted+created': 'modified', 'deleted+modified': 'modified', 'deleted+deleted': 'deleted'
};

/**
 * One change per file for a rewind across these turns: the earliest `before`
 * and the latest `after`, with the kind that describes where the file has to
 * end up. A file a turn created goes to the Trash; a file the last turn deleted
 * is recreated with the text from before the window.
 * @param {Entry[]} entries oldest first
 * @returns {Change[]} sorted by path
 */
function mergeChanges(entries) {
    const merged = new Map();
    for (const entry of entries) {
        for (const change of entry.changes) {
            const held = merged.get(change.relativePath);
            if (!held) { merged.set(change.relativePath, { ...change }); continue; }
            held.after = change.after;
            const kind = COMBINE[held.kind + '+' + change.kind];
            if (kind === null) { merged.delete(change.relativePath); continue; }
            // An unknown pair keeps the older kind, which is the safe guess.
            if (kind) held.kind = kind;
        }
    }
    return [...merged.values()].sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

/** Line totals of the turns still on the stack. */
function totals(entries) {
    return entries.reduce((total, entry) => entry.changes.reduce((sum, change) =>
        ({ added: sum.added + (change.added || 0), removed: sum.removed + (change.removed || 0) }), total),
    { added: 0, removed: 0 });
}

/**
 * Drop the turns the user rewound, so the stack describes where they are now.
 * @param {Stack} stack @param {number} count how many of the newest entries to drop
 * @returns {Stack}
 */
function dropNewest(stack, count) {
    const entries = stack.entries.slice(0, Math.max(0, stack.entries.length - count));
    return { entries, bytes: entries.reduce((total, entry) => total + entry.bytes, 0) };
}

/**
 * Remove one file from the newest entry that still holds it, so a file the
 * user restored by hand is not offered again for a rewind.
 * @param {Stack} stack @param {string} relativePath @returns {Stack}
 */
function forgetFile(stack, relativePath) {
    const entries = stack.entries.slice();
    for (let i = entries.length - 1; i >= 0; i--) {
        const changes = entries[i].changes.filter(change => change.relativePath !== relativePath);
        if (changes.length !== entries[i].changes.length) {
            entries[i] = { ...entries[i], changes, bytes: changeBytes(changes) };
            return { entries, bytes: entries.reduce((total, entry) => total + entry.bytes, 0) };
        }
    }
    return stack;
}

/**
 * Remove one file from every entry of the rewind window, so a file the user
 * restored by hand leaves the window that is being rewound instead of coming
 * back on the next attempt with an `after` that no longer matches the disk.
 * Entries older than the window keep the file: they describe a point where it
 * still was, and a rewind to them has to restore it again.
 * @param {Stack} stack @param {string} relativePath @param {number} count entries in the window
 * @returns {Stack}
 */
function forgetWindowFile(stack, relativePath, count) {
    const from = Math.max(0, stack.entries.length - count);
    const entries = stack.entries.map((entry, at) => {
        if (at < from) return entry;
        const changes = entry.changes.filter(change => change.relativePath !== relativePath);
        return changes.length === entry.changes.length ? entry : { ...entry, changes, bytes: changeBytes(changes) };
    });
    return { entries, bytes: entries.reduce((total, entry) => total + entry.bytes, 0) };
}

module.exports = { push, mergeChanges, totals, dropNewest, forgetFile, forgetWindowFile, emptyStack, changeBytes, MAX_TURNS, MAX_BYTES };

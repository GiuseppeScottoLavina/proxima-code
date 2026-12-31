'use strict';

// Commit the files of one turn. Proxima uses `git commit --only` with explicit
// pathspecs, so a turn's commit never picks up changes the user staged earlier.
// Files already tracked go in from the working tree without being staged first,
// which is what keeps the user's own staged version of the same file intact.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MAX_BUFFER = 8 * 1024 * 1024;
const TIMEOUT_MS = 15000;
// A pre-commit hook belongs to the commit: a lint or a test suite can run for
// minutes, and cutting it at fifteen seconds would report a failed commit for
// a repository that was only slow.
const COMMIT_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * A path git has to match as written. Without it a name like `[ab].js` is a
 * pattern, and `git add` would take `a.js` with it when that file also changed.
 */
const literal = file => ':(literal)' + file;

/** @param {string} cwd @param {string[]} args @param {number} [timeout] @returns {Promise<string>} */
function run(cwd, args, timeout = TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        execFile('git', ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', '-c', 'safe.bareRepository=explicit', ...args], {
            cwd,
            env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
            maxBuffer: MAX_BUFFER,
            timeout
        }, (error, stdout, stderr) => {
            if (error) {
                // A killed git says nothing useful; say what happened instead.
                // A timeout is the only thing that kills these commands.
                if (error.code === 'ETIMEDOUT' || (error.killed && error.code === null))
                    return reject(Error(`git ${args[0]} did not answer in time.`));
                // git writes its advice to stdout, so both streams are needed.
                const detail = [stderr, stdout].filter(Boolean).join('\n').trim().split('\n').pop();
                reject(Error(detail || error.message));
            }
            else resolve(stdout);
        });
    });
}

/** The work tree root, or undefined when cwd is not inside one. */
async function repositoryRoot(cwd) {
    try {
        const top = (await run(cwd, ['rev-parse', '--show-toplevel'])).trim();
        return top || undefined;
    } catch { return undefined; }
}

/**
 * The paths git can still match, split by what git has to do with them: a path
 * already in the index is committed as it stands, one that is only on disk has
 * to be added first because `commit --only` ignores untracked files. A path
 * that matches nothing cancels the whole `git add`, so a file the turn created
 * and the user then deleted has to drop out before git is called.
 * @param {string} cwd @param {string[]} files
 * @returns {Promise<{tracked:string[],fresh:string[]}>}
 */
async function matchable(cwd, files) {
    // `git ls-files` prints paths relative to the working directory, not the root.
    // -z matters: git always quotes a name holding a double quote, a backslash,
    // a tab or a newline, and a tracked file that comes back quoted looks new.
    const listed = new Set((await run(cwd, ['ls-files', '-z', '--', ...files.map(literal)]))
        .split('\0').filter(Boolean).map(line => path.resolve(cwd, line)));
    const tracked = [], fresh = [];
    for (const file of files) {
        if (listed.has(path.resolve(cwd, file))) tracked.push(file);
        else if (fs.existsSync(path.join(cwd, file))) fresh.push(file);
    }
    return { tracked, fresh };
}

/**
 * Stage and commit exactly these paths.
 * @param {string} cwd @param {string[]} paths @param {string} message
 * @param {{timeout?:number}} [limits] commit timeout, for a test or a slow hook
 * @returns {Promise<{root: string, sha: string, paths: number, skipped: number}>}
 */
async function commitFiles(cwd, paths, message, limits = {}) {
    const files = [...new Set(paths.filter(file => file && !file.startsWith('../')))];
    if (!files.length) throw Error('No files to commit.');
    const root = await repositoryRoot(cwd);
    if (!root) throw Error('This project is not a Git repository.');
    const { tracked, fresh } = await matchable(cwd, files);
    const staged = [...tracked, ...fresh];
    if (!staged.length) throw Error('These files are no longer in the project.');
    // Only the new files go into the index. `commit --only` takes the tracked
    // ones from the working tree by itself, and staging them here would replace
    // the version the user had staged with the one the turn wrote.
    if (fresh.length) await run(cwd, ['add', '-A', '--', ...fresh.map(literal)]);
    try {
        await run(cwd, ['commit', '--only', '-q', '-m', message, '--', ...staged.map(literal)],
            limits.timeout || COMMIT_TIMEOUT_MS);
    } catch (error) {
        if (/nothing to commit|nothing added to commit|no changes added to commit/i.test(error.message))
            throw Error('These files are already committed.');
        // The commit did not happen. The new files go back to being untracked
        // and the tracked ones were never touched, so the index is what the
        // user left behind: their own staged version, not HEAD and not the turn.
        if (fresh.length) await run(cwd, ['reset', '-q', '--', ...fresh.map(literal)]).catch(() => {});
        throw error;
    }
    const sha = (await run(cwd, ['rev-parse', '--short', 'HEAD'])).trim();
    return { root, sha, paths: staged.length, skipped: files.length - staged.length };
}

module.exports = { commitFiles, repositoryRoot };

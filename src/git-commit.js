'use strict';

// Commit the files of one turn. Proxima uses `git commit --only` with explicit
// pathspecs, so a turn's commit never picks up changes the user staged earlier:
// the index is staged for these paths and nothing else is committed.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MAX_BUFFER = 8 * 1024 * 1024;
const TIMEOUT_MS = 15000;

/** @param {string} cwd @param {string[]} args @returns {Promise<string>} */
function run(cwd, args) {
    return new Promise((resolve, reject) => {
        execFile('git', ['-c', 'core.quotepath=off', ...args], {
            cwd,
            env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
            maxBuffer: MAX_BUFFER,
            timeout: TIMEOUT_MS
        }, (error, stdout, stderr) => {
            if (error) {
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
 * The paths git can still match: tracked in the index, or present on disk. A
 * pathspec that matches nothing cancels the whole `git add`, so a file the turn
 * created and the user then deleted has to drop out before git is called.
 * @param {string} cwd @param {string[]} files @returns {Promise<string[]>}
 */
async function matchable(cwd, files) {
    // `git ls-files` prints paths relative to the working directory, not the root.
    const listed = new Set((await run(cwd, ['ls-files', '--', ...files]))
        .trim().split('\n').filter(Boolean).map(line => path.resolve(cwd, line)));
    return files.filter(file => listed.has(path.resolve(cwd, file)) || fs.existsSync(path.join(cwd, file)));
}

/**
 * Stage and commit exactly these paths.
 * @param {string} cwd @param {string[]} paths @param {string} message
 * @returns {Promise<{root: string, sha: string, paths: number, skipped: number}>}
 */
async function commitFiles(cwd, paths, message) {
    const files = [...new Set(paths.filter(file => file && !file.startsWith('../')))];
    if (!files.length) throw Error('No files to commit.');
    const root = await repositoryRoot(cwd);
    if (!root) throw Error('This project is not a Git repository.');
    const staged = await matchable(cwd, files);
    if (!staged.length) throw Error('These files are no longer in the project.');
    await run(cwd, ['add', '-A', '--', ...staged]);
    try {
        await run(cwd, ['commit', '--only', '-q', '-m', message, '--', ...staged]);
    } catch (error) {
        if (/nothing to commit|nothing added to commit|no changes added to commit/i.test(error.message))
            throw Error('These files are already committed.');
        throw error;
    }
    const sha = (await run(cwd, ['rev-parse', '--short', 'HEAD'])).trim();
    return { root, sha, paths: staged.length, skipped: files.length - staged.length };
}

module.exports = { commitFiles, repositoryRoot };

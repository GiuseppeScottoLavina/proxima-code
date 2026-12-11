'use strict';

// Commit the files of one turn. Proxima uses `git commit --only` with explicit
// pathspecs, so a turn's commit never picks up changes the user staged earlier:
// the index is staged for these paths and nothing else is committed.

const { execFile } = require('node:child_process');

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
 * Stage and commit exactly these paths.
 * @param {string} cwd @param {string[]} paths @param {string} message
 * @returns {Promise<{root: string, sha: string, paths: number}>}
 */
async function commitFiles(cwd, paths, message) {
    const files = [...new Set(paths.filter(path => path && !path.startsWith('../')))];
    if (!files.length) throw Error('No files to commit.');
    const root = await repositoryRoot(cwd);
    if (!root) throw Error('This project is not a Git repository.');
    await run(cwd, ['add', '-A', '--', ...files]);
    try {
        await run(cwd, ['commit', '--only', '-q', '-m', message, '--', ...files]);
    } catch (error) {
        if (/nothing to commit|nothing added to commit|no changes added to commit/i.test(error.message))
            throw Error('These files are already committed.');
        throw error;
    }
    const sha = (await run(cwd, ['rev-parse', '--short', 'HEAD'])).trim();
    return { root, sha, paths: files.length };
}

module.exports = { commitFiles, repositoryRoot };

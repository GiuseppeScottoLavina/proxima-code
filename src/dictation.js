'use strict';
const { spawn } = require('node:child_process');

/**
 * Runs the dictation program, voice/main.swift. On stderr it says how far its
 * start is, a line with "@" for each step; the rest of stderr is an error, and
 * stdout is the text. macOS ends it with SIGABRT when it asks for a permission
 * that the app it runs in does not describe.
 * @param {string} program
 * @param {string} language
 * @param {{ step: (name: string) => void, done: (end: { text: string, error: string, refused: boolean }) => void }} on
 */
function startDictation(program, language, on) {
    const child = spawn(program, [language], { stdio: 'pipe' });
    let text = '', error = '', line = '', ended = false;
    const end = failed => {
        if (ended) return;
        ended = true;
        on.done({ text: text.trim(), ...failed });
    };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', part => text += part);
    child.stderr.on('data', part => {
        const lines = (line + part).split('\n');
        line = /** @type {string} */ (lines.pop());
        for (const said of lines) if (said.startsWith('@')) on.step(said.slice(1)); else error += said + '\n';
    });
    child.stdin.on('error', () => {});
    child.on('error', problem => end({ error: problem.message, refused: false }));
    child.on('close', (code, signal) => end({ refused: signal === 'SIGABRT', error: code === 0 ? '' : (error + line).trim() || 'Dictation interrupted.' }));
    return { finish: () => child.stdin.end('\n'), kill: () => child.kill() };
}

module.exports = { startDictation };

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startDictation } = require('../src/dictation');

const root = path.resolve(__dirname, '..');
const folder = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-voice-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('the panel hears when to speak, what was said and why dictation ended', async t => {
    const dir = folder(t);
    const run = (body, act) => new Promise(resolve => {
        const file = path.join(dir, 'fake'), steps = [];
        fs.writeFileSync(file, '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
        const voice = startDictation(file, 'it', { step: name => { steps.push(name); if (act === name) voice.finish(); }, done: end => resolve({ steps, ...end }) });
    });
    assert.deepEqual(await run('printf "@down" >&2; sleep .1; printf "load\\n@listening\\n" >&2; read line; echo " Ciao $1 "', 'listening'),
        { steps: ['download', 'listening'], text: 'Ciao it', error: '', refused: false });
    assert.deepEqual(await run('echo "No microphone." >&2; exit 1'), { steps: [], text: '', error: 'No microphone.', refused: false });
    assert.deepEqual(await run('exit 3'), { steps: [], text: '', error: 'Dictation interrupted.', refused: false });
    // How macOS ends a program that asks for a permission its app does not describe.
    assert.equal((await run('kill -ABRT $$')).refused, true);
    const gone = await new Promise(done => startDictation(path.join(dir, 'missing'), 'it', { step() {}, done }));
    assert.match(gone.error, /ENOENT/);
});

const major = process.platform === 'darwin' ? Number(execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).split('.')[0]) : 0;
test('the dictation program writes what it hears, without the speech recognition permission', { skip: major < 26 && 'needs macOS 26' }, async t => {
    const dir = folder(t), program = path.join(dir, 'dictate'), audio = path.join(dir, 'en.aiff');
    execFileSync('xcrun', ['swiftc', '-target', 'arm64-apple-macos13.0', path.join(root, 'voice/main.swift'), '-o', program], { stdio: 'ignore' });
    execFileSync('say', ['-o', audio, 'Add a button that exports the shopping list']);
    // With no Info.plist the program dies at once if it asks for that permission.
    // Its input stays open, as in the panel: a line there, or its end, means "finish".
    const heard = await new Promise(resolve => {
        const child = spawn(program, ['en', '--file', audio], { timeout: 90000 }), said = { stdout: '', stderr: '' };
        for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', part => said[name] += part);
        child.on('close', (code, signal) => resolve({ ...said, code, signal }));
    });
    if (/could not download/.test(heard.stderr)) return t.skip('the speech model is not on this Mac');
    assert.deepEqual([heard.code, heard.signal], [0, null], heard.stderr);
    assert.match(heard.stderr, /^(@download\n)?@listening\n$/);
    assert.match(heard.stdout, /button.*shopping list/i);
});

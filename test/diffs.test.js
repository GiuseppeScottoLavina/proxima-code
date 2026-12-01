'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const {captureWorkspace, compareWorkspace} = require('../src/diffs');

async function workspace(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ds4-diffs-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return {scheme: 'file', fsPath: dir};
}

test('detects file creation, deletion and edits with accurate paths and contents', async t => {
    const uri = await workspace(t);
    const loc = (...parts) => path.join(uri.fsPath, ...parts);
    await fs.mkdir(loc('old'));
    await fs.writeFile(loc('old','old.txt'), 'remove me');
    await fs.writeFile(loc('main.js'), 'before');
    await fs.writeFile(loc('empty'), '');
    const before = await captureWorkspace(null, uri);
    await fs.writeFile(loc('main.js'), 'after');
    await fs.rm(loc('old'), { recursive: true });
    await fs.mkdir(loc('new'));
    await fs.writeFile(loc('new','new.txt'), 'text');
    const { changes, partial } = await compareWorkspace(null, uri, before);
    assert.equal(partial, false);
    assert.deepEqual(changes, [
        { relativePath: 'main.js', before: 'before', after: 'after', kind: 'modified' },
        { relativePath: path.join('new','new.txt'), before: '', after: 'text', kind: 'created' },
        { relativePath: path.join('old','old.txt'), before: 'remove me', after: '', kind: 'deleted' }
    ]);
});

test('transitions across the snapshot size limit avoid false diffs', async t => {
    const uri = await workspace(t);
    const loc = name => path.join(uri.fsPath, name);
    const large = Buffer.alloc(256 * 1024 + 1, 'x');
    await fs.writeFile(loc('large.txt'), large);
    await fs.writeFile(loc('small.txt'), 'small');
    const before = await captureWorkspace(null, uri);
    assert.equal(before.partial, true);
    await fs.writeFile(loc('large.txt'), 'small');
    await fs.writeFile(loc('small.txt'), large);
    await fs.writeFile(loc('real.txt'), 'new');
    const result = await compareWorkspace(null, uri, before);
    assert.deepEqual(result, {
        partial: true, changes: [{relativePath:'real.txt', before:'', after:'new', kind:'created'}]
    });
});

test('ignores symlinks, dependencies, models and binary content', async t => {
    const uri = await workspace(t);
    const outside = await workspace(t);
    const loc = (...parts) => path.join(uri.fsPath, ...parts);
    const before = await captureWorkspace(null, uri);
    for (const dir of ['.git', 'node_modules', '.venv', 'build','gguf']) {
        await fs.mkdir(loc(dir));
        await fs.writeFile(loc(dir,'test.txt'), 'ignored');
    }
    await fs.writeFile(path.join(outside.fsPath, 'secret.txt'), 'external');
    await fs.symlink(outside.fsPath, loc('external-directory'));
    await fs.symlink(path.join(outside.fsPath, 'secret.txt'), loc('external.txt'));
    await fs.writeFile(loc('model.gguf'), 'small mock model');
    await fs.writeFile(loc('binary'), Buffer.from([0xff, 0xab]));
    assert.deepEqual(await compareWorkspace(null, uri, before), {partial:false,changes:[]});
});

test('replacing a file with a symlink does not report a deletion', async t => {
    const uri = await workspace(t);
    const other = await workspace(t);
    const file = path.join(uri.fsPath,'file.txt');
    await fs.writeFile(file,'before');
    const before = await captureWorkspace(null,uri);
    await fs.unlink(file);
    await fs.symlink(other.fsPath,file);
    assert.deepEqual(await compareWorkspace(null,uri,before), {partial:true,changes:[]});
});

test('detects deletion of an empty file', async t => {
    const uri = await workspace(t);
    const file = path.join(uri.fsPath,'empty.md');
    await fs.writeFile(file,'');
    const before = await captureWorkspace(null,uri);
    await fs.unlink(file);
    const {changes} = await compareWorkspace(null,uri,before);
    assert.deepEqual(changes,[{relativePath:'empty.md', before:'', after:'', kind:'deleted'}]);
});

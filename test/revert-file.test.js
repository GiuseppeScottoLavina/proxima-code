'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const {restoreFile} = require('../src/revert-file');

test('file restore preserves text, rejects newer edits, and checks absence on recreation', async t=>{
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'proxima-revert-')));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const file=path.join(root,'note.txt');
    const change={relativePath:'note.txt',before:'original',after:'agent edit',kind:'modified'};
    const trash=filename=>fs.rename(filename,path.join(root,'trash'));
    const allowed=()=>{};
    await fs.writeFile(file,'newer edit');
    await assert.rejects(restoreFile(root,change,trash,allowed),/changed after/);
    await fs.writeFile(file,'agent edit');
    await restoreFile(root,change,trash,allowed);
    assert.equal(await fs.readFile(file,'utf8'),'original');
    await assert.rejects(restoreFile(root,{...change,kind:'deleted'},trash,allowed),{code:'EEXIST'});
    await restoreFile(root,{...change,kind:'created',after:'original'},trash,allowed);
    assert.equal(await fs.readFile(path.join(root,'trash'),'utf8'),'original');
    await restoreFile(root,{...change,kind:'deleted'},trash,allowed);
    assert.equal(await fs.readFile(file,'utf8'),'original');
    await fs.symlink(file,path.join(root,'link'));
    await assert.rejects(restoreFile(root,{...change,relativePath:'link'},trash,allowed),{code:'ELOOP'});
});

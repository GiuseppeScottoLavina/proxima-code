'use strict';

const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const path = require('node:path');

function changed() {
    return Error('The file changed after this turn. Open the diff to review it.');
}

async function currentVersion(filename, expected) {
    const handle = await fs.open(filename,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const before = await handle.stat();
        if (!before.isFile() || before.size !== expected.length) throw changed();
        const actual = Buffer.alloc(expected.length);
        let offset=0;
        while (offset<actual.length) {
            const {bytesRead}=await handle.read(actual,offset,actual.length-offset,offset);
            if (!bytesRead) throw changed();
            offset+=bytesRead;
        }
        const after=await handle.stat();
        if (!actual.equals(expected) || after.ctimeMs!==before.ctimeMs || after.size!==before.size)
            throw changed();
        return after;
    } finally { await handle.close(); }
}

async function restoreFile(root, change, trashFile, assertWritable) {
    const filename=path.resolve(root,change.relativePath);
    const relative=path.relative(root,filename);
    const parent=path.dirname(filename);
    if (!relative || relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative) ||
        await fs.realpath(parent)!==parent) throw changed();
    assertWritable(filename);

    if (change.kind==='deleted') {
        // Exclusive creation refuses to overwrite a file created since the turn.
        await fs.writeFile(filename,change.before,{flag:'wx'});
        return;
    }

    const expected=Buffer.from(change.after);
    const original=await currentVersion(filename,expected);
    if (change.kind==='created') {
        const leaf=await fs.lstat(filename);
        if (leaf.ino!==original.ino || leaf.dev!==original.dev || leaf.ctimeMs!==original.ctimeMs) throw changed();
        assertWritable(filename);
        await trashFile(filename);
        return;
    }

    const stage=await fs.mkdtemp(path.join(parent,'.proxima-restore-'));
    const held=path.join(stage,'original');
    try {
        await fs.writeFile(held,change.before,{flag:'wx',mode:original.mode & 0o777});
        await fs.chmod(held,original.mode & 0o777);
        if (await fs.realpath(parent)!==parent) throw changed();
        const latest=await currentVersion(filename,expected);
        if (latest.ino!==original.ino || latest.dev!==original.dev || latest.ctimeMs!==original.ctimeMs) throw changed();
        assertWritable(filename);
        await fs.rename(held,filename);
    } finally { await fs.rm(stage,{recursive:true,force:true}); }
}

module.exports={restoreFile};

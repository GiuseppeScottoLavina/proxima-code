'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const test = require('node:test');
const {RenderCache} = require('../src/render-cache');

test('render cache stores and rereads blocks, then removes temporary files', async t=>{
    const cache = new RenderCache();
    t.after(()=>cache.reset());
    const id = 'render-1-2-3';
    const html = '<p>Retained answer</p>';
    const writing = cache.store(id,html);
    assert.equal(await cache.read(id),html);
    await writing;
    assert.equal((await fs.stat(cache.directory)).mode & 0o777,0o700);
    const directory = cache.directory;
    await cache.reset();
    await assert.rejects(fs.stat(directory),{code:'ENOENT'});
    await assert.rejects(cache.read(id),/unavailable/);
});

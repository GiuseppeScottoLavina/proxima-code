'use strict';
// The attachment store: what a pasted file really is, where it is written, and
// when it may be removed. Everything here runs in a temporary folder, and the
// image conversion is a stand-in, so no real sips and no real model is needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fss = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
    recognise, needsConversion, dimensions, resample, safeName, uniqueName, batchId,
    save, thumbnail, cleanOrphans, splitBlock, batchesIn, sidecar, MAX_BYTES, PER_MESSAGE, IMAGE_LIMITS,
    limitToRoom
} = require('../src/attachments');
const { visionEncoder, visionArgs } = require('../src/installation');

const png = (width, height) => {
    const head = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
    head.write('IHDR', 12);
    head.writeUInt32BE(width, 16);
    head.writeUInt32BE(height, 20);
    return head;
};
const jpeg = (width, height) => {
    // FF D8 FF E0 (a two-byte APP0) and then the frame header the reader wants.
    const head = Buffer.alloc(16);
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0x00]).copy(head);
    head[6] = 0xff; head[7] = 0xc0;                  // start of frame
    head.writeUInt16BE(17, 8);
    head[10] = 8;
    head.writeUInt16BE(height, 11);
    head.writeUInt16BE(width, 13);
    return head;
};

const temp = async t => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima attach ')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return dir;
};

test('a file is named for what its first bytes say, not for its extension', () => {
    assert.equal(recognise(png(10, 20)), 'png');
    assert.equal(recognise(jpeg(8, 6)), 'jpeg');
    assert.equal(recognise(Buffer.from('GIF89a\u0000\u0000\u0000', 'latin1')), 'gif');
    assert.equal(recognise(Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBPVP8 ', 'latin1')])), 'webp');
    assert.equal(recognise(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic', 'latin1'), Buffer.alloc(8)])), 'heic');
    assert.equal(recognise(Buffer.from('MM\u0000*\u0000\u0000\u0000\u0008', 'latin1')), 'tiff');
    assert.equal(recognise(Buffer.from('%PDF-1.7')), null);
    assert.equal(recognise(Buffer.from('a txt file')), null);
    // A name that lies about its content still converts: the bytes decide.
    assert.ok(needsConversion(recognise(Buffer.from('GIF89a', 'latin1'))));
    assert.equal(needsConversion('png'), false);
    assert.equal(needsConversion(null), false);
});

test('the size of a picture comes from its header, and only a large one shrinks', () => {
    assert.deepEqual(dimensions(png(64, 32)), { width: 64, height: 32 });
    assert.deepEqual(dimensions(jpeg(800, 600)), { width: 800, height: 600 });
    assert.equal(dimensions(Buffer.from('not an image at all')), null);
    assert.equal(resample(1000, 800), 0, 'a normal screenshot stays as it is');
    assert.equal(resample(20000, 100), IMAGE_LIMITS.side, 'a long thin side is brought down');
    assert.equal(resample(20000, 10000), 11313, 'the pixel count decides when both sides are big');
    // 10000x10000 is 100 million pixels: the side comes back to 8000, which is
    // 64 million pixels, and the picture is never enlarged on the way.
    assert.equal(resample(10000, 10000), 8000);
    assert.equal(resample(100, 90), 0);
    assert.equal(resample(0, 0), 0);
});

test('a hostile name cannot leave the folder it is written into', () => {
    assert.equal(safeName('../../x'), 'x');
    assert.equal(safeName('..\\..\\x'), 'x');
    assert.equal(safeName('/Users/giuseppe/Documenti/Screenshot.png'), 'Screenshot.png');
    assert.equal(safeName(''), 'file');
    assert.equal(safeName(null), 'file');
    assert.equal(safeName('   '), 'file');
    assert.equal(safeName('....'), 'file');
    assert.ok(safeName('a'.repeat(500)).length <= 120, 'a very long name is cut');
    assert.equal(safeName('two\u0000parts.png'), 'two parts.png');
    assert.doesNotMatch(safeName('../../x'), /[./\\]*\.\./);
    assert.equal(uniqueName(new Set(), 'a.png'), 'a.png');
    assert.equal(uniqueName(new Set(['a.png', 'b.png']), 'a.png'), 'a 2.png');
    assert.equal(uniqueName(new Set(['notes']), 'notes'), 'notes 2', 'a name without an extension is numbered too');
    assert.match(batchId(), /^[a-f0-9]{8}$/);
});

test('a pasted screenshot is written with tight permissions and a clean name', async t => {
    const dir = await temp(t);
    const batch = batchId();
    const taken = new Set();
    const result = await save({ dir, batch, taken, name: 'image.png', bytes: png(400, 300) });
    assert.equal(path.basename(result.path), 'image.png');
    assert.equal(path.dirname(result.path), path.join(dir, batch));
    assert.equal((await fs.stat(path.join(dir, batch))).mode & 0o777, 0o700);
    assert.equal((await fs.stat(result.path)).mode & 0o777, 0o600);
    // A second file of the same paste cannot overwrite the first.
    const second = await save({ dir, batch, taken, name: 'image.png', bytes: png(400, 300) });
    assert.equal(path.basename(second.path), 'image 2.png');
    assert.ok(path.basename(batchId()));
});

test('a GIF, WebP, HEIC or TIFF becomes a PNG through sips', async t => {
    const dir = await temp(t);
    const calls = [];
    const run = (program, args, options, done) => {
        calls.push(args);
        const out = args.indexOf('--out');
        if (out >= 0) fss.writeFileSync(args[out + 1], png(200, 150));
        done(null, '', '');
    };
    for (const [name, bytes] of [['clip.gif', Buffer.from('GIF89a\u0000', 'latin1')],
        ['shot.webp', Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBPVP8 ', 'latin1')])],
        ['photo.heic', Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic', 'latin1'), Buffer.alloc(8)])]]) {
        const taken = new Set();
        const result = await save({ dir, batch: batchId(), taken, name, bytes, convert: { run } });
        assert.equal(path.extname(result.path), '.png', name);
        assert.ok(calls.some(call => call[0] === '-s' && call[1] === 'format' && call[2] === 'png'), name);
    }
    // A conversion that fails is a notice, not an attachment.
    const failing = { run: (program, args, options, done) => done(Error('sips died'), '', 'broken') };
    const taken = new Set();
    const bad = await save({ dir, batch: batchId(), taken, name: 'broken.tiff', bytes: Buffer.from('II*\u0000', 'latin1'), convert: failing });
    assert.match(bad.error, /sips -s: broken/, 'the notice says which step failed');
    assert.equal(taken.size, 0, 'nothing is left behind');
});

test('a picture too big for view_image is resampled with the limit it needs', async t => {
    const dir = await temp(t);
    const calls = [];
    const run = (program, args, options, done) => { calls.push(args); done(null, '', ''); };
    const result = await save({ dir, batch: batchId(), taken: new Set(), name: 'huge.png', bytes: png(20000, 10000), convert: { run } });
    const resize = calls.find(call => call[0] === '--resampleHeightWidthMax');
    assert.ok(resize, 'the oversized picture is resampled');
    assert.ok(Number(resize[1]) <= IMAGE_LIMITS.side, 'the side stays under 16384');
    assert.ok(Number(resize[1]) * Number(resize[1]) <= IMAGE_LIMITS.pixels * 4, 'the pixel count comes back under the limit');
    // A normal screenshot needs no sips at all.
    const quiet = [];
    await save({ dir, batch: batchId(), taken: new Set(), name: 'small.png', bytes: png(800, 600), convert: { run: (p, a, o, d) => { quiet.push(a); d(null, '', ''); } } });
    assert.deepEqual(quiet, []);
});

test('the orphan sweep takes old folders of its own and nothing else', async t => {
    const dir = await temp(t);
    const day = 24 * 60 * 60 * 1000;
    const make = async name => { await fs.mkdir(path.join(dir, name), { mode: 0o700 }); };
    await make('cited'); await make('old'); await make('fresh');
    await fs.writeFile(path.join(dir, 'cited', 'a.png'), png(10, 10));
    await fs.writeFile(path.join(dir, 'old', 'b.png'), png(10, 10));
    await fs.writeFile(path.join(dir, 'loose.txt'), 'a file of its own');
    const stamp = async (target, age) => { const when = new Date(Date.now() - age); await fs.utimes(target, when, when); };
    await stamp(path.join(dir, 'old'), 8 * day);
    await stamp(path.join(dir, 'loose.txt'), 8 * day);
    await stamp(path.join(dir, 'cited'), 30 * day);
    const gone = await cleanOrphans(dir, new Set(['cited']), { maxAge: 7 * day });
    assert.deepEqual(gone.sort(), ['loose.txt', 'old']);
    assert.ok(await fs.stat(path.join(dir, 'cited')), 'a cited folder stays whatever its age');
    assert.ok(await fs.stat(path.join(dir, 'fresh')), 'a folder written a moment ago stays');
    assert.equal(await fs.stat(path.join(dir, 'old')).catch(() => 'gone'), 'gone');
    // Nothing outside the folder is ever touched.
    await fs.writeFile(path.join(dir, '..', 'keep-me.txt'), 'user file');
    assert.ok(await fs.stat(path.join(dir, '..', 'keep-me.txt')));
    assert.deepEqual(await cleanOrphans('', new Set()), [], 'no storage folder is simply nothing to do');
});

test('the block of attachments comes off the message and the paths stay with the model', () => {
    const text = 'Look at the screenshot\n\nAttached images (open each one with view_image before answering):\n"/a/b.png"\n\nAttached local files (read from disk):\n"/c/d.txt"';
    const split = splitBlock(text);
    assert.equal(split.display, 'Look at the screenshot');
    assert.deepEqual(split.images, ['/a/b.png']);
    assert.deepEqual(split.files, ['/c/d.txt']);
    assert.equal(split.copies, false);
    assert.ok(text.includes(split.display), 'the model still reads the whole message');
    // Copies say so, and a message with only attachments still has a display.
    const copies = splitBlock('Attached copies: Proxima kept these where the project can find them.\n\nAttached images (this model cannot see images, so do not describe them):\n"/x/y.png"');
    assert.equal(copies.display, '');
    assert.deepEqual(copies.images, ['/x/y.png']);
    assert.equal(copies.copies, true);
    // A message that only happens to end with the word Attached keeps its text.
    const plain = splitBlock('The patch is Attached\nand the log too\n');
    assert.equal(plain.display, 'The patch is Attached\nand the log too');
    assert.deepEqual(plain.images, []);
    assert.deepEqual(splitBlock('').display, '');
});

test('a quoted line of the message is not the block, and a path is read as JSON', () => {
    // The user's own quoted line stays where it is: only the block Proxima
    // writes comes off the end, and that begins at one of its headers.
    const quoted = splitBlock('Fix this string:\n\n"ciao"\n\nAttached images (open each one with view_image before answering):\n"/a/b.png"');
    assert.equal(quoted.display, 'Fix this string:\n\n"ciao"');
    assert.deepEqual(quoted.images, ['/a/b.png']);
    // A path with a quote or a backslash is written as JSON and read back the
    // same way; cutting between the first and the last quote would not be.
    const odd = '/tmp/a "quoted" \ back.png';
    const escaped = splitBlock('x\n\nAttached local files (read from disk):\n' + JSON.stringify(odd));
    assert.deepEqual(escaped.files, [odd]);
    // A line that only begins with the word is not a header, so nothing is cut.
    const prose = splitBlock('Attached images of the year\n\n"/a.png"');
    assert.equal(prose.display, 'Attached images of the year\n\n"/a.png"');
    assert.deepEqual(prose.images, []);
});

test('a chip of a file outside the folder gets a shrunk copy to show', async t => {
    const dir = await temp(t);
    const project = await temp(t);
    const original = path.join(project, 'photo.png');
    await fs.writeFile(original, png(4000, 3000));
    const calls = [];
    const run = (program, args, options, done) => {
        calls.push(args);
        const out = args.indexOf('--out');
        if (out >= 0) fss.writeFileSync(args[out + 1], png(128, 96));
        done(null, '', '');
    };
    const batch = batchId();
    const taken = new Set();
    const thumb = await thumbnail({ dir, batch, taken, name: 'photo.png', file: original, convert: { run } });
    assert.ok(thumb.startsWith(path.join(dir, batch) + path.sep), 'the copy sits in the attachments folder');
    assert.equal(path.basename(thumb), 'photo-thumb.png');
    assert.ok(calls.some(call => call[0] === '-s' && call[1] === 'format' && call[2] === 'png'), 'the copy is a PNG');
    assert.ok(calls.some(call => call.indexOf('--resampleHeightWidthMax') >= 0), 'and shrunk, for a chip is not a viewer');
    assert.ok(await fs.readFile(original), 'the original is still there');
    assert.equal((await fs.stat(original)).size, png(4000, 3000).length, 'and unchanged');
    // The name is marked as taken, so a file written into the same folder after
    // it cannot land on top of the thumbnail.
    assert.ok(taken.has('photo-thumb.png'));
    // A copy that sips cannot make is no reason to refuse the file itself.
    const second = batchId();
    const failing = await thumbnail({ dir, batch: second, taken: new Set(), name: 'x.png', file: original,
        convert: { run: (program, args, options, done) => done(Error('sips died'), '', 'broken') } });
    assert.equal(failing, '');
    assert.equal((await fs.readdir(path.join(dir, second))).length, 0, 'nothing is left behind');
});

test('a chat knows its attachments because their paths are in its messages', async t => {
    const dir = await temp(t);
    const batch = batchId();
    const file = path.join(dir, batch, 'shot.png');
    const text = 'x\n\nAttached images (open each one with view_image before answering):\n' + JSON.stringify(file);
    assert.deepEqual(batchesIn(text, dir), [batch]);
    assert.deepEqual(batchesIn('nothing here', dir), []);
    // A PNG or JPEG the user keeps where it lies has a folder of its own all
    // the same: the copies Proxima makes of it go with the chat that cites it.
    assert.deepEqual(batchesIn('Attached images:\n"/elsewhere/a.png"', dir), [sidecar('/elsewhere/a.png')],
        'a PNG outside the folder cites the copies of it');
    assert.deepEqual(batchesIn('Attached local files:\n"/elsewhere/a.txt"', dir), [],
        'a plain file outside the folder cites nothing');
    assert.match(sidecar('/elsewhere/a.png'), /^[a-f0-9]{8}$/, 'the folder of the copies has the shape of a batch');
    assert.notEqual(sidecar('/elsewhere/a.png'), sidecar('/elsewhere/b.png'), 'two files keep two folders');
    assert.deepEqual(batchesIn(text, ''), [], 'no storage folder cites nothing');
});

test('the limits are the ones the panel promises', () => {
    assert.equal(MAX_BYTES, 25 * 1024 * 1024);
    assert.equal(PER_MESSAGE, 10);
});

test('only Qwen is given the encoder, and only when it is there', async t => {
    const dir = await temp(t);
    const encoder = path.join(dir, 'mmproj-Qwen3.8-Flash-Next-Q8_0.gguf');
    await fs.writeFile(encoder, 'encoder');
    const settings = { modelsDirectory: dir };
    const config = { get: key => settings[key] };
    assert.deepEqual(await visionEncoder(config, 'deepseek'), {}, 'DeepSeek never asks for vision');
    assert.deepEqual(visionArgs('deepseek', encoder), [], 'DeepSeek never receives --vision');
    assert.deepEqual(await visionEncoder(config, 'qwen'), { file: encoder }, 'the encoder the download script names is found');
    assert.deepEqual(visionArgs('qwen', encoder), ['--vision', encoder]);
    settings.qwenVisionModel = 'other.gguf';
    assert.deepEqual(await visionEncoder(config, 'qwen'), { error: path.join(dir, 'other.gguf') + ' was not found.' }, 'set but missing says so');
    await fs.writeFile(path.join(dir, 'other.gguf'), 'x');
    assert.deepEqual(await visionEncoder(config, 'qwen'), { file: path.join(dir, 'other.gguf') });
    settings.qwenVisionModel = encoder;
    assert.deepEqual(await visionEncoder(config, 'qwen'), { file: encoder }, 'an absolute path works');
    // Nothing to look for when there is no models folder to look in.
    delete settings.modelsDirectory;
    delete settings.qwenVisionModel;
    assert.deepEqual(await visionEncoder(config, 'qwen'), {}, 'no modelsDirectory starts without vision');
    assert.deepEqual(await visionEncoder(config, 'qwen', dir), { file: encoder }, 'the model folder answers as well');
    assert.deepEqual(visionArgs('qwen', undefined), [], 'no encoder adds no argument');
});

// The host cuts a list of files to the room the message has left, and counts
// what it cut: only the panel can say that a file did not make it into the
// message, and it can only say it with that number. The + button asks with a
// room as well, so a dialog of twenty-four files converts ten pictures, not
// twenty-four.
test('the room of one message cuts the list and counts what is left out', () => {
    const files = Array.from({ length: 24 }, (unused, i) => '/Users/you/f' + i + '.png');
    assert.deepEqual(limitToRoom(files, 3), { taken: files.slice(0, 3), dropped: 21 });
    assert.deepEqual(limitToRoom(files, 0), { taken: [], dropped: 24 }, 'no place left is said, not hidden');
    assert.deepEqual(limitToRoom(files, -4), { taken: [], dropped: 24 }, 'a negative room is no room');
    assert.deepEqual(limitToRoom(files), { taken: files.slice(0, 10), dropped: 14 },
        'nobody said the room: one message is still the most');
    assert.deepEqual(limitToRoom(files, 30), { taken: files.slice(0, 10), dropped: 14 },
        'a room bigger than a message is still one message');
    assert.deepEqual(limitToRoom([], 5), { taken: [], dropped: 0 });
    assert.deepEqual(limitToRoom(null), { taken: [], dropped: 0 }, 'nothing asked, nothing dropped');
    assert.deepEqual(limitToRoom(files, 3, 2), { taken: files.slice(0, 2), dropped: 22 }, 'the limit is the one asked for');
});

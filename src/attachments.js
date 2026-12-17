'use strict';
// A screenshot from the clipboard has no path: the webview only has its bytes.
// So the bytes come to the host, which writes them into a folder of its own
// under the extension's storage, never into the project, and hands the path
// back. Files dropped from the Explorer or an editor already have a path and
// are never copied.

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');

// One pasted file, and how many of them one message may carry.
const MAX_BYTES = 25 * 1024 * 1024;
const PER_MESSAGE = 10;
// A folder nothing cites any more is removed at startup after this much time.
const ORPHAN_AGE = 7 * 24 * 60 * 60 * 1000;
const SIPS = '/usr/bin/sips';
const SIPS_TIMEOUT = 30_000;
// What view_image is able to read: PNG or JPEG, at most 64 MiB, 16384 px for a
// side and 64 million pixels in total.
const IMAGE_LIMITS = { bytes: 64 * 1024 * 1024, side: 16384, pixels: 64_000_000 };
const ENCODER = 'mmproj-Qwen3.8-Flash-Next-Q8_0.gguf';

/**
 * What a file really is, from its first bytes. The name is never trusted: a
 * screenshot arrives as image.png and a Word copy names itself .docx.
 * @param {Buffer|Uint8Array} bytes
 * @returns {'png'|'jpeg'|'gif'|'webp'|'heic'|'tiff'|null}
 */
function recognise(bytes) {
    const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 16));
    const text = (at, length) => head.subarray(at, at + length).toString('latin1');
    if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
    if (head.length >= 6 && (text(0, 6) === 'GIF89a' || text(0, 6) === 'GIF87a')) return 'gif';
    if (head.length >= 12 && text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') return 'webp';
    if (head.length >= 12 && text(4, 4) === 'ftyp' && ['heic', 'heix', 'hevc', 'hevm', 'hevs', 'mif1', 'msf1', 'heif']
        .includes(text(8, 4).replace(/ /g, '').toLowerCase())) return 'heic';
    if (head.length >= 4 && (text(0, 4) === 'II*\0' || text(0, 4) === 'MM\0*')) return 'tiff';
    return null;
}

/** True for the image formats view_image cannot read, which go to sips. */
const needsConversion = kind => kind === 'gif' || kind === 'webp' || kind === 'heic' || kind === 'tiff';

/**
 * Width and height of a PNG or JPEG, from the header alone.
 * @returns {{width:number,height:number}|null}
 */
function dimensions(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const at = (offset, count) => {
        let out = '';
        for (let i = 0; i < count; i++) out += String.fromCharCode(view.getUint8(offset + i));
        return out;
    };
    if (recognise(bytes) === 'png') return view.byteLength >= 24 && at(12, 4) === 'IHDR'
        ? { width: view.getUint32(16), height: view.getUint32(20) } : null;
    if (recognise(bytes) !== 'jpeg' || view.byteLength < 4 || view.getUint8(0) !== 0xff) return null;
    let offset = 2;
    while (offset + 9 < view.byteLength) {
        if (view.getUint8(offset) !== 0xff) { offset++; continue; }
        const marker = view.getUint8(offset + 1);
        // A frame header: 0xC0..0xCF, but not C4 (DHT), C8 or CC.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
            return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
        const length = view.getUint16(offset + 2);
        if (length < 2) return null;
        offset += 2 + length;
    }
    return null;
}

/**
 * The longest side to resample to, or 0 when the picture already fits. Never
 * enlarges: a small screenshot stays as it is.
 * @param {number} width @param {number} height
 * @param {{bytes:number,side:number,pixels:number}} [limits]
 * @returns {number}
 */
function resample(width, height, limits = IMAGE_LIMITS) {
    if (!width || !height) return 0;
    const side = Math.max(width, height);
    const pixels = width * height;
    if (side <= limits.side && pixels <= limits.pixels) return 0;
    // The longest side that brings the pixel count back under the limit: the
    // other side shrinks with it, so the picture keeps its shape.
    const byPixels = Math.floor(side * Math.sqrt(limits.pixels / pixels));
    return Math.max(1, Math.min(side, limits.side, byPixels || 1));
}

/**
 * A name that cannot leave the folder it is written into: no separators, no
 * `..`, no control characters, and a length a filesystem will take.
 */
function safeName(name) {
    const last = String(name == null ? '' : name).split(/[\\/]/).pop();
    const clean = last.replace(/[\u0000-\u001f<>:"|?*]+/g, ' ').replace(/^\.+/, '').replace(/\s+/g, ' ').trim();
    return (clean.length > 120 ? clean.slice(0, 120) : clean) || 'file';
}

/** A fresh folder for one paste or drop, so two of them never collide. */
const batchId = () => randomBytes(4).toString('hex');

/**
 * The folder of the copies Proxima makes of a file the user keeps where it
 * lies: named for the file itself, so a chat that cites the file cites the
 * copies too and nothing else has to be remembered. The name is the shape a
 * batch id has, so the folders of a paste and the folders of a + are removed
 * the same way.
 * @param {string} file an absolute path outside the attachments folder
 * @returns {string} eight hexadecimal characters
 */
const sidecar = file => createHash('sha256').update(file).digest('hex').slice(0, 8);

/** The files a copy of which the webview can show: what `thumbnail` accepts. */
const COPYABLE = /\.(png|jpe?g)$/i;

/** `name.png` with a number before the dot, for a name already taken. */
function uniqueName(taken, name) {
    if (!taken.has(name)) { taken.add(name); return name; }
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    for (let n = 2; n < 1000; n++) {
        const candidate = `${stem} ${n}${extension}`;
        if (!taken.has(candidate)) { taken.add(candidate); return candidate; }
    }
    return safeName(stem + ' ' + Date.now() + extension);
}

/**
 * sips, with a timeout: a broken HEIC must not hold the panel open.
 * @param {string[]} args
 * @param {{run?:Function,program?:string,timeout?:number}} [options]
 */
function sips(args, { run = execFile, program = SIPS, timeout = SIPS_TIMEOUT } = {}) {
    return new Promise((done, fail) => {
        run(program, args, { timeout, maxBuffer: 64 * 1024 }, (error, stdout, stderr) =>
            error ? fail(Error('sips ' + args[0] + ': ' + (String(stderr) || error.message))) : done(String(stdout)));
    });
}

/**
 * Write one received file into the attachments folder, converting and resizing
 * an image so that view_image is able to open it.
 * @param {{dir:string, batch:string, taken:Set<string>, name:string, bytes:Uint8Array,
 *   convert?:{run?:Function,program?:string,timeout?:number},
 *   limits?:{bytes:number,side:number,pixels:number}}} options
 * @returns {Promise<{path?:string, kind?:string|null, error?:string}>}
 */
async function save({ dir, batch, taken, name, bytes, convert, limits = IMAGE_LIMITS }) {
    const folder = path.join(dir, batch);
    const clean = safeName(name);
    const kind = recognise(bytes);
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const write = async (filename, data) => {
        await fs.writeFile(path.join(folder, filename), data, { mode: 0o600 });
        taken.add(filename);
        return path.join(folder, filename);
    };
    let filename = uniqueName(taken, clean);
    let target = await write(filename, bytes);
    if (needsConversion(kind)) {
        const png = uniqueName(taken, filename.replace(/\.[^.]+$/, '') + '.png');
        try {
            await sips(['-s', 'format', 'png', target, '--out', path.join(folder, png)], convert);
        } catch (error) {
            await fs.rm(target, { force: true });
            taken.delete(filename); taken.delete(png);
            return { error: String(error.message || error) };
        }
        await fs.rm(target, { force: true });
        filename = png;
        target = path.join(folder, png);
    }
    // An image that is too big for view_image is brought inside the limits.
    if (kind === 'png' || kind === 'jpeg' || filename.endsWith('.png')) {
        const handle = await fs.open(target, 'r');
        let size;
        try {
            const stat = await handle.stat();
            const buffer = Buffer.alloc(Math.min(stat.size, 1024 * 1024));
            await handle.read(buffer, 0, buffer.length, 0);
            size = dimensions(buffer);
        } finally { await handle.close(); }
        const side = size && resample(size.width, size.height, limits);
        if (side) await sips(['--resampleHeightWidthMax', String(side), target], convert);
    }
    return { path: target, kind };
}

/**
 * Remove the folders nothing cites any more. Only folders inside the
 * attachments folder are ever touched: a file added with the + button is a
 * file of the user and stays where it is.
 * @param {string} dir
 * @param {Set<string>} cited batch names some chat still refers to
 * @param {{now?:number, maxAge?:number, rm?:Function}} [options]
 * @returns {Promise<string[]>} the names removed
 */
async function cleanOrphans(dir, cited, { now = Date.now(), maxAge = ORPHAN_AGE, rm = p => fs.rm(p, { recursive: true, force: true }) } = {}) {
    if (!dir) return [];
    let names;
    try { names = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
    const gone = [];
    for (const entry of names) {
        if (!entry.isDirectory() && !entry.isFile()) continue;
        if (cited.has(entry.name)) continue;
        const target = path.join(dir, entry.name);
        let stat;
        try { stat = await fs.stat(target); } catch { continue; }
        // A folder from a chat that is gone but was written a moment ago may
        // still be on its way into a message: only old orphans are removed.
        if (now - stat.mtimeMs < maxAge) continue;
        await rm(target);
        gone.push(entry.name);
    }
    return gone;
}

const QUOTED = /^"(.*)"$/;
/** A header Proxima writes: a list ends with a colon, the note about copies
    names itself. Anything else that merely begins with the word is the user's. */
const HEADER = line => /^Attached (images|local files)\b.*:\s*$/.test(line) || /^Attached copies\b/.test(line);

/**
 * A small PNG of an image, for the webview to show on a chip. The webview may
 * only read files of the extension's own folders, so a file of the project or
 * of the Desktop needs a copy of itself shrunk to fit: the original is only
 * read here, and nothing outside the attachments folder is ever written.
 * @param {{dir:string, batch:string, taken?:Set<string>, name:string, file:string,
 *   size?:number, convert?:{run?:Function,program?:string,timeout?:number}}} options
 * @returns {Promise<string>} the path of the thumbnail, or '' when sips cannot make one
 */
async function thumbnail({ dir, batch, taken = new Set(), name, file, size = 128, convert }) {
    if (!dir || !batch || !file) return '';
    const folder = path.join(dir, batch);
    const filename = uniqueName(taken, safeName(name).replace(/\.[^.]+$/, '') + '-thumb.png');
    const target = path.join(folder, filename);
    try {
        await fs.mkdir(folder, { recursive: true, mode: 0o700 });
        await sips(['-s', 'format', 'png', '--resampleHeightWidthMax', String(size), file, '--out', target], convert);
        await fs.chmod(target, 0o600);
        return target;
    } catch {
        await fs.rm(target, { force: true }).catch(() => {});
        return '';
    }
}

/**
 * Take the attachment block off the end of a message. The model reads the
 * paths, but the chat, its title and its Markdown export show thumbnails
 * instead, so they need the text without the block.
 *
 * Only the block Proxima writes is taken off: it begins at a header flush
 * against an empty line, runs to the end of the message, and holds nothing but
 * headers, paths written as JSON and empty lines. A message that ends with a
 * quoted path of its own keeps it, because there is no header above it.
 * @returns {{display:string, images:string[], files:string[], copies:boolean}}
 */
function splitBlock(text) {
    const raw = String(text == null ? '' : text);
    const lines = raw.split('\n');
    const plain = { display: raw.replace(/\s+$/, ''), images: [], files: [], copies: false };
    /** Read the block from `start` on, or say the lines are not one. */
    const block = start => {
        const images = [], files = [];
        let list = null, header = false, copies = false, paths = 0;
        for (const line of lines.slice(start)) {
            if (HEADER(line)) {
                list = /^Attached images\b/.test(line) ? images : /^Attached local files\b/.test(line) ? files : null;
                if (/^Attached copies\b/.test(line)) copies = true;
                header = true;
                continue;
            }
            if (!line.trim()) continue;
            if (!QUOTED.test(line) || !list) return null;
            let file;
            try { file = JSON.parse(line); } catch { return null; }
            if (typeof file !== 'string' || !file) return null;
            list.push(file);
            paths++;
        }
        if (!header || !paths) return null;
        return { display: lines.slice(0, start).join('\n').replace(/\s+$/, ''), images, files, copies };
    };
    for (let i = 0; i < lines.length; i++) {
        if (!HEADER(lines[i])) continue;
        // The block is set off from the text by an empty line of its own.
        if (i && lines[i - 1].trim()) continue;
        const found = block(i);
        if (found) return found;
    }
    return plain;
}

/**
 * How many files of a list the host may take for one message, and how many it
 * has to throw away for the limit. `room` is what the panel says it still has
 * place for; it is left out when nobody said, and then a whole message is
 * still on the table. The host cuts the list before it converts anything, and
 * the panel needs the count it left out to say so: a file that went away
 * without a word is a file the user thinks he sent.
 * @param {string[]} paths
 * @param {number} [room] how many the message still has place for
 * @param {number} [perMessage] the most one message carries
 * @returns {{taken:string[], dropped:number}}
 */
function limitToRoom(paths, room, perMessage = PER_MESSAGE) {
    const list = Array.isArray(paths) ? paths : [];
    const limit = Math.min(perMessage, room === undefined ? list.length : Math.max(0, Math.trunc(room)));
    return { taken: list.slice(0, limit), dropped: Math.max(0, list.length - limit) };
}

/**
 * The batch folders a text cites, which is how a chat knows which attachments
 * belong to it: the paths are in its messages, so nothing else has to be kept.
 * A path of the attachments folder names its own batch; a path of a PNG or a
 * JPEG somewhere else names the folder of the copies Proxima keeps of it,
 * because those are the files of ours that go with the chat.
 * @param {string} text
 * @param {string} dir the attachments folder
 * @returns {string[]} batch names, without duplicates
 */
function batchesIn(text, dir) {
    if (!dir) return [];
    const root = dir.endsWith(path.sep) ? dir : dir + path.sep;
    const found = new Set();
    for (const { images, files } of [splitBlock(text)])
        for (const file of [...images, ...files]) {
            if (file.startsWith(root)) {
                const batch = file.slice(root.length).split(path.sep)[0];
                if (batch && batch !== '.' && batch !== '..') found.add(batch);
                continue;
            }
            if (COPYABLE.test(file)) found.add(sidecar(file));
        }
    return [...found];
}

module.exports = {
    MAX_BYTES, PER_MESSAGE, ORPHAN_AGE, IMAGE_LIMITS, ENCODER, SIPS,
    recognise, needsConversion, dimensions, resample, safeName, batchId, uniqueName,
    sips, save, thumbnail, cleanOrphans, splitBlock, batchesIn, sidecar, COPYABLE,
    limitToRoom
};

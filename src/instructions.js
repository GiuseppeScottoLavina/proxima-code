'use strict';

// Persistent project instructions, like AGENTS.md in other agents. The file is
// read once at launch and appended to the agent's system prompt, so the model
// sees the project's conventions in every turn without the user repeating them.

const fs = require('node:fs/promises');
const path = require('node:path');
const { within } = require('./references');

// Auto order: Proxima's own name, then the cross-tool standard. The first file
// that exists wins. A file written for one other agent, like CLAUDE.md, is read
// only when the setting names it.
const AUTO_NAMES = ['PROXIMA.md', 'AGENTS.md'];
const DEFAULT_BYTES = 8192;
const MAX_BYTES = 262144;

/**
 * Candidate file names for a setting value.
 * `auto` gives the ordered list, `off` gives none, anything else is one path.
 * @param {string} setting @returns {string[]}
 */
function candidates(setting) {
    const value = String(setting ?? 'auto').trim();
    if (value === 'off') return [];
    if (!value || value === 'auto') return AUTO_NAMES.slice();
    const name = value.replaceAll('\\', '/');
    if (path.isAbsolute(name) || name.split('/').some(part => part === '..')) return [];
    return [name];
}

/**
 * Cut the instructions at the byte budget, on a line boundary.
 * @param {string} text @param {number} budget @returns {{text: string, truncated: boolean}}
 */
function clamp(text, budget) {
    if (!budget || Buffer.byteLength(text, 'utf8') <= budget) return { text, truncated: false };
    const buffer = Buffer.from(text, 'utf8');
    // Cut the bytes, then drop a partial character and retreat to a line break.
    let cut = buffer.toString('utf8', 0, Math.min(buffer.length, budget));
    if (cut.endsWith('\uFFFD')) cut = cut.slice(0, -1);
    const line = cut.lastIndexOf('\n');
    if (line > budget * 0.4) cut = cut.slice(0, line);
    return { text: cut.trimEnd(), truncated: true };
}

/**
 * Read the project's instruction file. Returns undefined when the feature is
 * off or, in auto mode, no candidate exists. A file named by the setting that
 * is missing is an error, because that is always a mistake worth reporting.
 * @param {string} dir
 * @param {{setting?: string, maxBytes?: number}} [options]
 * @returns {Promise<{name: string, text: string, bytes: number, truncated: boolean} | undefined>}
 */
async function readInstructions(dir, { setting = 'auto', maxBytes = DEFAULT_BYTES } = {}) {
    const names = candidates(setting);
    if (!dir || !names.length) return undefined;
    const budget = Math.max(0, Math.min(MAX_BYTES, Number(maxBytes) || 0));
    const missing = [];
    for (const name of names) {
        const file = path.resolve(dir, name);
        if (!within(dir, file)) continue;
        let text;
        try {
            text = await fs.readFile(file, 'utf8');
        } catch (error) {
            if (['ENOENT', 'EISDIR', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) { missing.push(name); continue; }
            throw error;
        }
        if (!Buffer.byteLength(text, 'utf8')) continue;
        const clamped = clamp(text.replace(/\r\n/g, '\n').trim(), budget);
        return { name, text: clamped.text, bytes: Buffer.byteLength(clamped.text, 'utf8'), truncated: clamped.truncated };
    }
    if (setting !== 'auto' && missing.length) throw Error('Instructions file not found: ' + missing[0]);
    return undefined;
}

/** Text appended to the agent's system prompt. */
function instructionPrompt(instructions) {
    if (!instructions?.text) return '';
    const head = `Project instructions from ${instructions.name} follow. They apply to this session.` +
        (instructions.truncated ? ' The file is long, so only its beginning is included.' : '');
    return `${head}\n\n${instructions.text}`;
}

module.exports = { readInstructions, instructionPrompt, candidates, clamp, AUTO_NAMES, DEFAULT_BYTES };

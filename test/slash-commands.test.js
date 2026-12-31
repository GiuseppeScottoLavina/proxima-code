'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SLASH_COMMANDS } = require('../src/slash-commands');
const { translations } = require('../src/localization');

// The composer lists what the panel runs: the same names, in the actions of
// handleInput. A command added there and not here, or the other way, fails.
test('the composer lists exactly the commands the panel runs', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/extension.js'), 'utf8');
    const body = /async function handleInput\(text[^)]*\) \{[\s\S]*?const actions=\{([\s\S]*?)\n\s*\};/.exec(source);
    assert.ok(body, 'handleInput and its actions were not found');
    const handled = [...body[1].matchAll(/'(\/[a-z]+)':/g)].map(m => m[1]).sort();
    assert.deepEqual(SLASH_COMMANDS.map(([name]) => name).sort(), handled);
});

test('every command description has its Italian', () => {
    const italian = translations('it');
    for (const [name, text] of SLASH_COMMANDS) assert.ok(Object.hasOwn(italian, text), name + ': ' + text);
    assert.ok(Object.hasOwn(italian, 'Commands'));
});

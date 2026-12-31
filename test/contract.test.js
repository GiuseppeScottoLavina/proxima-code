'use strict';

// Static checks over the sources. These catch the mistakes a unit test never
// sees: a webview button with no handler, a command in the manifest that the
// extension never registers, or an English string with no Italian translation.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const panel = read('media/panel.js');
const html = read('src/panel.js');
const extension = read('src/extension.js');
const manifest = JSON.parse(read('package.json'));
const english = JSON.parse(read('package.nls.json'));
const italian = JSON.parse(read('package.nls.it.json'));

const literals = (source, pattern) => {
    const found = new Set();
    for (const match of source.matchAll(pattern)) found.add(match[1]);
    return found;
};

// The action table is the command list and the webview dispatch at once. Keys
// sit after `{` or after a comma, and several share one line.
const actionNames = () => {
    const from = extension.lastIndexOf('const actions={');
    const tail = extension.slice(from);
    const table = tail.slice(0, tail.indexOf('\n    };'));
    return new Set([...table.matchAll(/[{,]\s*([a-zA-Z][a-zA-Z]+):/g)].map(match => match[1]));
};

test('every message the webview posts is handled by the extension', () => {
    const posted = literals(panel, /\bpost\(\s*'([a-zA-Z][a-zA-Z]+)'/g);
    const handled = new Set([
        ...[...extension.matchAll(/\bcase '([a-zA-Z][a-zA-Z]+)':/g)].map(match => match[1]),
        // The actions object is both the command table and the fallback dispatch.
        ...actionNames()
    ]);
    const missing = [...posted].filter(name => !handled.has(name));
    assert.deepEqual(missing, [], 'unhandled webview messages: ' + missing.join(', '));
    assert.ok(posted.size > 25, 'the scan found ' + posted.size + ' posted messages');
});

test('every button the panel wires exists in the HTML', () => {
    const ids = new Set([...html.matchAll(/id="([a-z][a-z0-9-]*)"/g)].map(match => match[1]));
    const wired = literals(panel, /\bbutton\(\s*'([a-z][a-z0-9-]+)'/g);
    const missing = [...wired].filter(id => !ids.has(id));
    assert.deepEqual(missing, [], 'buttons with no element: ' + missing.join(', '));
    assert.ok(wired.size > 15, 'the scan found ' + wired.size + ' buttons');
});

test('the manifest commands and the extension actions are the same set', () => {
    const declared = new Set(manifest.contributes.commands.map(command => command.command.replace('proxima.', '')));
    const actions = actionNames();
    assert.ok(actions.size > 20, 'the action table has ' + actions.size + ' entries');
    assert.deepEqual([...declared].filter(name => !actions.has(name)), [], 'commands the extension does not register');
    // `transcript`, `history`, `attachBytes`, `attachPaths`, `saveTuning`, `quickTuning` and `messageQueue` are API commands
    // for tests and other extensions, with no palette entry: the chat list and
    // the files of a message live in the webview, which talks to the host with
    // messages of its own.
    const internal = new Set(['transcript', 'history', 'attachBytes', 'attachPaths', 'saveTuning', 'quickTuning', 'messageQueue']);
    assert.deepEqual([...actions].filter(name => !declared.has(name) && !internal.has(name)), [], 'actions missing from the manifest');
    assert.ok(declared.size > 20, 'the manifest declares ' + declared.size + ' commands');
});

test('the manifest placeholders, keybindings and settings are complete', () => {
    const strip = value => value.startsWith('%') && value.endsWith('%') ? value.slice(1, -1) : value;
    const keys = (catalog, key) => assert.ok(catalog[key] !== undefined, 'missing nls key: ' + key);
    for (const command of manifest.contributes.commands) {
        keys(english, strip(command.title)); keys(italian, strip(command.title));
    }
    const declared = new Set(manifest.contributes.commands.map(command => command.command));
    // Ctrl+V in the panel forwards a command of the workbench itself, which the
    // manifest does not declare: it is how a paste reaches the webview at all.
    const builtin = new Set(['editor.action.clipboardPasteAction']);
    for (const binding of manifest.contributes.keybindings || []) {
        assert.ok(declared.has(binding.command) || builtin.has(binding.command), 'keybinding for an unknown command: ' + binding.command);
        assert.ok(binding.mac, 'a macOS-only extension needs a mac key: ' + binding.command);
        assert.match(binding.when, /isWorkspaceTrusted/, binding.command + ' should wait for a trusted workspace');
    }
    const properties = manifest.contributes.configuration.properties;
    for (const [name, setting] of Object.entries(properties)) {
        const description = setting.markdownDescription || setting.description;
        assert.ok(description, name + ' has no description');
        keys(english, strip(description)); keys(italian, strip(description));
        if (name === 'proxima.instructions') assert.equal(setting.default, 'auto');
        if (name === 'proxima.instructionsBytes') assert.ok(setting.minimum >= 256);
        if (name === 'proxima.hideHomeFromAgent') assert.equal(setting.default, false);
    }
    assert.deepEqual(Object.keys(english).sort(), Object.keys(italian).sort(), 'the two catalogs differ');
});

test('every English string the extension can translate has an Italian entry', () => {
    const catalog = read('src/localization.js');
    const body = catalog.split('const italian', 2)[1].split('\n};', 1)[0];
    const keys = new Set([...body.matchAll(/^\s{4}"((?:[^"\\]|\\.)*)":/gm)]
        .map(match => JSON.parse('"' + match[1] + '"')));
    const files = fs.readdirSync(path.join(root, 'src')).filter(name => name.endsWith('.js') && name !== 'localization.js')
        .map(name => 'src/' + name).concat(['media/panel.js']);
    const used = new Set();
    for (const file of files) {
        const source = read(file);
        for (const match of source.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) used.add(JSON.parse('"' + match[1] + '"'));
        for (const match of source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) used.add(JSON.parse('"' + match[1] + '"'));
    }
    // The approval labels are plain strings in their own module, and the panel
    // translates them by key, so they need entries like any other message.
    for (const match of read('src/approvals.js').matchAll(/'((?:Allow|Deny)[^']*)'/g)) used.add(match[1]);
    const missing = [...used].filter(text => !keys.has(text));
    assert.deepEqual(missing, [], 'no Italian translation: ' + missing.join(' | '));
    assert.ok(used.size > 250, 'the scan found ' + used.size + ' strings');
});

test('a permission request offers the session choice and forgets it on stop', () => {
    assert.match(extension, /approvalChoices\(false\)/, 'the options must come from the shared choices module');
    assert.match(extension, /approvals\.remembered\(kind\)/, 'an allowed kind must answer without asking again');
    assert.match(extension, /if \(selection\?\.remember\) approvals\.remember\(kind\);/, 'the session choice must be remembered');
    assert.match(extension, /\['stopped','error','stopping'\]\.includes\(s\.phase\)\)[^\n]*approvals\.clear\(\)/,
        'a stopped or failed run must ask again');
});

test('a large file a reply mentions is not opened in the editor', () => {
    const start = extension.indexOf('async function openReference');
    const body = extension.slice(start, extension.indexOf('\n    }', start));
    assert.match(body, /size > MAX_REFERENCE_BYTES/, 'the size of the file must be checked');
    assert.ok(body.indexOf('MAX_REFERENCE_BYTES') < body.indexOf('openTextDocument'),
        'the guard must run before the editor opens the file');
});

test('the packaged file list covers every module a packaged script requires', () => {
    const script = read('scripts/package.py');
    const start = script.indexOf('included = (');
    const body = script.slice(script.indexOf('(', start) + 1, script.indexOf('\n#', start));
    const packaged = new Set([...body.matchAll(/"([^"]+\.js)"/g)].map(match => match[1]));
    const gaps = [];
    for (const name of packaged) {
        if (name.startsWith('media/')) continue;
        const source = read(name);
        for (const match of source.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)) {
            const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), match[1] + '.js'));
            if (!packaged.has(target)) gaps.push(name + ' -> ' + target);
        }
    }
    assert.deepEqual(gaps, [], 'not packaged: ' + gaps.join(', '));
    assert.ok(packaged.has('src/instructions.js') && packaged.has('src/git-commit.js'));
});

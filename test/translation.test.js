'use strict';
// What the user reads is in their language, wherever it was written. The
// literals of t('…') are checked in contract.test.js; here are the sentences
// that arrive whole from other modules, and the panel as it is drawn.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkSetup } = require('../src/setup');
const localization = require('../src/localization');
const { stepWords } = require('../src/activity');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const italian = localization.explainer('it');

/** The string that starts at `at`, a name standing for each part that is not a literal. */
function sentence(source, at) {
    let text = '', names = 0, rest = source.slice(at);
    for (;;) {
        const literal = /^\s*'((?:[^'\\]|\\.)*)'/.exec(rest) || /^\s*`((?:[^`\\]|\\.)*)`/.exec(rest);
        const other = literal || /^\s*(?:[\w$.]+(?:\[[^\]]*\])?(?:\([^()]*\))?|\((?:[^()]|\([^()]*\))*\))/.exec(rest);
        if (!other) return text;
        text += literal ? literal[1].replace(/\$\{[^}]*\}/g, 'X').replace(/\\(.)/g, '$1') : 'X' + ++names;
        rest = rest.slice(other[0].length);
        const more = /^\s*\+/.exec(rest);
        if (!more) return text;
        rest = rest.slice(more[0].length);
    }
}

test('the errors of every module have their Italian', () => {
    // Reasons that a caller catches and never shows.
    const inside = new Set(['not a file', 'no shaders', 'Render cache unavailable', 'no DevTools']);
    const missing = [];
    let seen = 0;
    for (const file of fs.readdirSync(path.join(root, 'src')).filter(name => name.endsWith('.js'))) {
        const source = read('src/' + file);
        for (const match of source.matchAll(/\bError\((?=['`])/g)) {
            const text = sentence(source, match.index + match[0].length);
            if (inside.has(text) || text.startsWith('sips ')) continue;
            seen++;
            if (italian(text) === text) missing.push(file + ': ' + text);
        }
    }
    assert.deepEqual(missing, []);
    assert.ok(seen > 45, 'the scan found ' + seen);
});

test('the setup check speaks the language of the panel', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-words-'));
    const put = (name, text, mode) => { const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode: mode || 0o644 }); return file; };
    const full = put('full/proxima-agent', '+PROXIMA_CANCEL_SUPPORTED +PROXIMA_EVENTS_SUPPORTED', 0o755);
    const old = put('old/proxima-agent', '+PROXIMA_CANCEL_SUPPORTED', 0o755), stock = put('stock/ds4-agent', 'stock', 0o755);
    put('full/metal/dense.metal', ''); put('q.gguf', 'weights');
    const seen = new Set(), missing = new Set();
    try {
        for (const values of [{}, { launcherDirectory: dir }, { agentPath: 'relative' }, { agentPath: path.join(dir, 'none') },
            { agentPath: full, modelsDirectory: dir, qwenModel: 'q.gguf', deepseekModel: 'none.gguf', deepseekDsparkModel: 'none.gguf', qwenVisionModel: 'none.gguf' },
            { agentPath: old, engineDirectory: 'relative', qwenModel: 'q.gguf' }, { agentPath: stock }])
            for (const memory of [64 * 1024 ** 3, 8]) {
                const items = await checkSetup({ get: key => values[key] }, { platform: 'darwin', arch: 'arm64', memory, sandbox: process.execPath, home: dir });
                for (const { label, detail } of items) {
                    if (italian(label) === label) missing.add(label);
                    seen.add(detail);
                    // A path, a size or a count is the same in every language.
                    if (italian(detail) === detail && !/^(?:[\d.,]+ (?:\S+ · |in ))?\/\S*$/.test(detail)) missing.add(detail);
                }
            }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    assert.deepEqual([...missing], []);
    assert.ok(seen.size > 15, 'the check said ' + seen.size);
    assert.equal(italian('/models/qwen.gguf was not found. Without it Qwen answers in text only. Run ./download_model.sh qwen38-vision in /ds4.'),
        '/models/qwen.gguf non è stato trovato. Senza, Qwen risponde solo a testo. Esegui ./download_model.sh qwen38-vision in /ds4.');
});

test('dictation explains itself in Italian', () => {
    const source = read('voice/main.swift');
    const said = [...source.matchAll(/fail\("([^"]+)"\)/g)].map(match => match[1]);
    assert.ok(said.length >= 4);
    for (const text of said) assert.notEqual(italian(text), text, text);
});

test('the end of a session is told part by part, and the words of the engine stay as they are', () => {
    assert.equal(italian('Exit code 3 · GPU out of memory · ds4: no room'), 'Codice di uscita 3 · Memoria della GPU esaurita · ds4: no room');
    assert.equal(italian('ds4: another ds4 process is already running (pid 7)'), 'ds4: another ds4 process is already running (pid 7)');
    assert.equal(italian('Invalid value for Context window · tokens'), 'Valore non valido per Finestra di contesto · token');
    assert.equal(localization.explainer('en')('Exit code 3 · GPU out of memory'), 'Exit code 3 · GPU out of memory');
    assert.equal(italian(''), '');
    // An entry with names keeps as many of them in Italian.
    for (const [key, value] of Object.entries(localization.translations('it')))
        assert.equal(value.split('{}').length, key.split('{}').length, key);
});

test('the status bar says a step in words', () => {
    const say = label => { const [verb, what] = stepWords(label); return (localization.translator('it')(verb) + ' ' + what).trim(); };
    assert.deepEqual(['Reading src/a.js 1:200', '$ npm test', 'edit path=src/a.js', 'search query=foo path=src', 'list path=src', 'visit url=https://example.com', 'bash_status job=2', 'web_fetch x', '$'].map(say),
        ['Legge src/a.js 1:200', 'Esegue npm test', 'Modifica src/a.js', 'Cerca foo src', 'Elenca src', 'Consulta https://example.com', 'Stato del comando job=2', 'Esegue web_fetch x', 'Esegue']);
});

test('no entry of the dictionary is left without a use', () => {
    const files = fs.readdirSync(path.join(root, 'src')).filter(name => name.endsWith('.js') && name !== 'localization.js').map(name => 'src/' + name)
        .concat('media/panel.js', 'voice/main.swift');
    const code = files.map(read).join('\n').replace(/\\(['"])/g, '$1').replace(/\\n/g, '\n');
    const unused = Object.keys(localization.translations('it')).filter(key => !key.includes('{') && !/^1(?:m|h|d|mo|y)$/.test(key) &&
        !["'", '"', '`'].some(quote => code.includes(quote + key + quote) || code.includes(quote + ' · ' + key + quote)));
    // What ds4 asks, which no file of ours says.
    assert.deepEqual(unused.filter(key => !key.startsWith('The web tool wants')), []);
});

// Every translation in marks: a text of the page without them never went
// through the dictionary.
const chromePath = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test('the panel shows nothing that escaped the dictionary', { skip: fs.existsSync(chromePath) ? false : 'headless Chrome is not installed' }, async () => {
    const { translations, translator } = localization;
    const marked = Object.fromEntries(Object.entries(translations('it')).map(([key, value]) => [key, '⟦' + value + '⟧']));
    localization.translations = language => language === 'it' ? marked : {};
    localization.translator = language => text => (language === 'it' && Object.hasOwn(marked, text) ? marked[text] : text);
    for (const name of ['../src/panel', '../scripts/panel-ui.js']) delete require.cache[require.resolve(name)];
    const { withPage } = require('../scripts/panel-ui.js');
    localization.translations = translations;
    localization.translator = translator;
    const { fieldsFor } = require('../src/tuning');
    const escaped = new Set();
    const event = name => '\x1b]7770;' + name + '\x07';
    const steps = [['Reading src/a.js 1:9...', 'read', 'read=1-2 part'], ['list path=src/...', 'list', 'entries=2 more'], ['search query=q1...', 'search', 'matches=0'], ['more 3...', 'more', 'read=3-9 file=src/a.js'],
        ['$ npm test', 'bash', 'err why=exit 7'], ['bash_status job=2...', 'bash_status', ''], ['edit path=src/a.js...', 'edit', 'err why=interrupted'], ['google query=q1...', 'google_search', ''],
        ['visit url=https://example.com...', 'visit_page', 'err why=user denied Chrome browser start'], ['view_image a.png...', 'view_image', 'err why=Tool unavailable in this panel mode']]
        .concat(['read', 'bash', 'list', 'search', 'write', 'more', 'view_image', 'google_search', 'visit_page', 'bash_stop'].map(name => ['', name, '']));
    const reply = event('events') + event('think') + '1\n' + event('think-tool') + event('/think') +
        steps.map(([head, name, end]) => (head ? '🛠️ ' + head + '\n' : '') + event('run 1 ' + name) + '1\n' + event('done 1 b=6 ' + end) + '2\n').join('') +
        ['compacted', 'compacted 9000 2000', 'loop', 'loop-round', 'loop-stop', 'allowed browser.start by=full', 'denied browser.start why=expired', 'interrupted'].map(name => event(name) + '3\n').join('');
    // Names, code and units, which are the same in every language.
    const same = /Qwen3\.8 Flash Next|DeepSeek V4 Flash|Mistral 5 Nano|DeepSeek|Qwen|Nano|MTP|DSpark|Proxima|English|Italiano|tok\/s|\b(?:[MK]B\/s|GB|KB|GiB|min|ms|tok)\b|\/Users\/you\S*|\S*src\/\S*|npm|test|\bq1\b|\$|job=2|\S+\.(?:js|png|txt)\b|example\.com|https?:\S+|docs|cli\.md|Refactor the export command|exporter|Add a --json[^.]*\.|I added a|\bflag to the export command\b|parses the flag|is a new formatter|All |42 tests|pass\b/g;
    const collect = `(() => {
        const out = [], walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) if (!walk.currentNode.parentElement.closest('script,style,#history-list,.command-name')) out.push(walk.currentNode.textContent);
        for (const node of document.body.querySelectorAll('*')) { if (node.closest('#history-list')) continue;
            for (const name of ['title','aria-label','placeholder','data-tip','alt']) if (node.getAttribute(name)) out.push(node.getAttribute(name)); }
        return out; })()`;
    await withPage({ language: 'it', theme: 'dark', width: 460, height: 900, reply }, async page => {
        const send = message => page.evaluate('window.dispatchEvent(new MessageEvent("message",{data:' + JSON.stringify(message) + '})),1');
        const look = async () => {
            await page.settled();
            for (const text of await page.evaluate(collect)) {
                let rest = text;
                while (/⟦[^⟦⟧]*⟧/.test(rest)) rest = rest.replace(/⟦[^⟦⟧]*⟧/g, ' ');
                // The name of a setting and its unit are the two halves of one entry.
                rest = rest.replace(/^[^⟦]*⟧|⟦[^⟧]*$/g, ' ');
                if (/\p{L}{2}/u.test(rest.replace(same, ' '))) escaped.add(text.replace(/\s+/g, ' ').slice(0, 200));
            }
        };
        await page.waitFor('the chat', 'document.querySelectorAll("#messages article").length >= 3');
        await page.evaluate('document.querySelectorAll("details").forEach(node => node.open = true),1');
        await look();
        const values = key => Object.fromEntries(fieldsFor(key).map(field => [field.key, field.initial]));
        const profiles = Object.fromEntries(['qwen', 'deepseek', 'mistral'].map(key =>
            [key, { values: values(key), efforts: fieldsFor(key).find(field => field.key === 'effort')?.choices || [], launch: 65000, speed: 21, tight: key === 'qwen' }]));
        const state = { cwd: '/Users/you/p', pid: 1, turns: 2, visionBy: { qwen: false, deepseek: false, mistral: true }, selectedMode: 'edit', mode: 'edit', canCancel: true, canQueue: true, canEvents: true, canNew: true, compactFrom: 16000,
            usage: { used: 17310, capacity: 32768, metrics: { stage: 'generation', round: 2, prompt: 6890, cached: 6120, generated: 420, generationTps: 21.4, currentTps: 20, prefillTps: 310 } } };
        const system = { pressure: 'warn', ram: 2 ** 36, footprint: 2 ** 35, read: 2 ** 34, firstRead: 0, swap: 2 ** 32, swapStart: 0, readRate: 2 ** 28, thermal: 'fair', throttledShare: 0.5, lowPower: true };
        for (const model of ['qwen', 'deepseek', 'mistral']) {
            for (const phase of ['stopped', 'loading', 'ready', 'busy', 'error', 'terminal']) {
                await send({ type: 'state', model, profiles, state: { ...state, model, phase, ...(phase === 'error' ? { detail: 'Exit code 1', says: '⟦…⟧' } : {}) } });
                if (phase === 'busy') await send({ type: 'system', system: model === 'mistral' ? { ...system, pressure: 'critical', thermal: 'critical' } : system });
                for (const menu of ['mode', 'model', 'context']) { await send({ type: 'openMenu', menu }); await look(); await page.key('Escape'); }
            }
            await page.evaluate('document.getElementById("tune").click(),1');
            await send({ type: 'tuning', model, fields: fieldsFor(model), values: {}, running: undefined });
            await look();
            await page.evaluate('document.querySelector("dialog[open]")?.close(),1');
        }
        await send({ type: 'state', model: 'mistral', state: { ...state, model: 'mistral', phase: 'busy' } });
        for (const activity of [{ kind: 'compacting' }, { kind: 'finalizing' }, ...steps.map(([head, name]) => ({ kind: 'tool', label: head.replace(/\.\.\.$/, '') || name }))]) {
            await send({ type: 'activity', activity: { ...activity, since: Date.now() - 9000, turnStarted: Date.now() - 20000 } });
            await look();
        }
        await send({ type: 'queue', items: [{ id: 1, text: '1', files: [] }, { id: 2, text: '2', files: [], held: true }] });
        await look();
    });
    assert.deepEqual([...escaped], []);
});

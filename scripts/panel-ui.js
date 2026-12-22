'use strict';
// Measure the real sidebar in headless Chrome and check how the new surfaces
// behave: the chat list, its keyboard, the inline rename, the changes bar and
// the grouped options menu. Usage:
//   node scripts/panel-ui.js                 the report for both languages
//   node scripts/panel-ui.js --shots         also write the screenshots
//   LANGUAGE=it THEME=light WIDTH=280 STOP_AT=menu node scripts/panel-ui.js
// WIDTH accepts a comma separated list, SHOTS names the directory.

const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { panelHtml } = require('../src/panel');
// The mock host of the harness cuts a list of files with the very function the
// extension uses, so a test of the composer walks the whole road to the host.
const { PER_MESSAGE, limitToRoom } = require('../src/attachments');

const root = path.resolve(__dirname, '..');
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// The two VS Code themes, only the tokens the panel actually reads.
const themes = {
    dark: {
        'font-family': '-apple-system, BlinkMacSystemFont, sans-serif', 'font-size': '13px',
        'editor-font-family': 'Menlo, monospace', 'editor-font-size': '12px',
        foreground: '#cccccc', 'sideBar-background': '#181818', 'sideBar-foreground': '#cccccc',
        'sideBarSectionHeader-border': '#2b2b2b', 'panel-border': '#2b2b2b', descriptionForeground: '#9d9d9d',
        'button-background': '#0078d4', 'button-foreground': '#ffffff', 'button-hoverBackground': '#026ec1',
        'button-secondaryBackground': '#313131', 'button-secondaryForeground': '#cccccc', 'button-secondaryHoverBackground': '#3c3c3c',
        'dropdown-background': '#313131', 'dropdown-border': '#3c3c3c', 'dropdown-foreground': '#cccccc',
        'input-background': '#313131', 'input-border': '#3c3c3c', 'input-foreground': '#cccccc', 'input-placeholderForeground': '#989898',
        focusBorder: '#0078d4', 'progressBar-background': '#0078d4', errorForeground: '#f85149', 'editorWarning-foreground': '#cca700',
        'testing-iconPassed': '#73c991', 'charts-green': '#89d185', 'textBlockQuote-border': '#616161', 'textCodeBlock-background': '#2b2b2b',
        'textLink-foreground': '#4daafc', 'textLink-activeForeground': '#4daafc', 'toolbar-hoverBackground': '#5a5d5e50',
        'editorHoverWidget-background': '#202020', 'editorHoverWidget-border': '#454545', 'editorHoverWidget-foreground': '#cccccc',
        'editorWidget-background': '#202020', 'editorWidget-border': '#313131', 'menu-background': '#1f1f1f',
        'debugTokenExpression-boolean': '#4e94ce', 'debugTokenExpression-string': '#ce9178', 'debugTokenExpression-number': '#b5cea8',
        'symbolIcon-functionForeground': '#b180d7', 'gitDecoration-addedResourceForeground': '#81b88b', 'gitDecoration-deletedResourceForeground': '#c74e39',
        'gitDecoration-modifiedResourceForeground': '#e2c08d', 'gitDecoration-untrackedResourceForeground': '#73c991',
        'list-activeSelectionBackground': '#04395e', 'list-activeSelectionForeground': '#ffffff',
        'list-hoverBackground': '#2a2d2e', 'widget-shadow': '#0000005c'
    },
    light: {
        'font-family': '-apple-system, BlinkMacSystemFont, sans-serif', 'font-size': '13px',
        'editor-font-family': 'Menlo, monospace', 'editor-font-size': '12px',
        foreground: '#1f1f1f', 'sideBar-background': '#f3f3f3', 'sideBar-foreground': '#1f1f1f',
        'sideBarSectionHeader-border': '#d4d4d4', 'panel-border': '#d4d4d4', descriptionForeground: '#5a5a5a',
        'button-background': '#0067c0', 'button-foreground': '#ffffff', 'button-hoverBackground': '#005fb2',
        'button-secondaryBackground': '#e1e1e1', 'button-secondaryForeground': '#1f1f1f', 'button-secondaryHoverBackground': '#cccccc',
        'dropdown-background': '#e1e1e1', 'dropdown-border': '#cccccc', 'dropdown-foreground': '#1f1f1f',
        'input-background': '#ffffff', 'input-border': '#cccccc', 'input-foreground': '#1f1f1f', 'input-placeholderForeground': '#6b6b6b',
        focusBorder: '#0067c0', 'progressBar-background': '#0067c0', errorForeground: '#c72e2e', 'editorWarning-foreground': '#8a6d1c',
        'testing-iconPassed': '#0d7a3f', 'charts-green': '#1a7f37', 'textBlockQuote-border': '#c8c8c8', 'textCodeBlock-background': '#eaeaea',
        'textLink-foreground': '#006ab1', 'textLink-activeForeground': '#00538c', 'toolbar-hoverBackground': '#b8b8b850',
        'editorHoverWidget-background': '#f3f3f3', 'editorHoverWidget-border': '#c8c8c8', 'editorHoverWidget-foreground': '#1f1f1f',
        'editorWidget-background': '#f3f3f3', 'editorWidget-border': '#c8c8c8', 'menu-background': '#f6f6f6',
        'debugTokenExpression-boolean': '#0e639c', 'debugTokenExpression-string': '#a31515', 'debugTokenExpression-number': '#098658',
        'symbolIcon-functionForeground': '#7a3d9e', 'gitDecoration-addedResourceForeground': '#0d7a3f', 'gitDecoration-deletedResourceForeground': '#b5302a',
        'gitDecoration-modifiedResourceForeground': '#8a6d1c', 'gitDecoration-untrackedResourceForeground': '#0d7a3f',
        'list-activeSelectionBackground': '#0068c5', 'list-activeSelectionForeground': '#ffffff',
        'list-hoverBackground': '#e8e8e8', 'widget-shadow': '#00000026'
    }
};
const highContrast = (base, light = false) => ({
    ...base,
    foreground: light ? '#000000' : '#ffffff', 'sideBar-background': light ? '#ffffff' : '#000000',
    'sideBar-foreground': light ? '#000000' : '#ffffff', 'panel-border': light ? '#000000' : '#ffffff',
    contrastBorder: light ? '#000000' : '#ffffff', descriptionForeground: light ? '#000000' : '#ffffff',
    'editorWarning-foreground': light ? '#000000' : '#ffffff', errorForeground: light ? '#000000' : '#ffffff',
    'testing-iconPassed': light ? '#000000' : '#ffffff', 'charts-green': light ? '#000000' : '#ffffff'
});
themes['vscode-high-contrast'] = highContrast(themes.dark);
themes['vscode-high-contrast-light'] = highContrast(themes.light, true);

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const chats = () => [
    { id: 'chat-current', title: 'Refactor the export command', time: Date.now() - 30_000, model: 'qwen' },
    { id: 'chat-two', title: 'Add a --json flag to the export command and keep the old CSV writer working', time: Date.now() - 5 * minute, model: 'qwen' },
    { id: 'chat-three', title: 'Rewind', time: Date.now() - 2 * hour, model: 'deepseek' },
    { id: 'chat-four', title: 'Prova italiana con un titolo molto lungo che non entra nella riga', time: Date.now() - 3 * day, model: 'qwen' },
    { id: 'chat-five', title: 'Four months back', time: Date.now() - 130 * day, model: 'qwen' },
    { id: 'chat-six', title: 'Old chat', time: Date.now() - 400 * day, model: 'qwen' }
];

const now = Date.now();
const flowReply = () => [
    '\x1b]7770;events\x07', 'Before\n',
    '\x1b]7770;think\x07', 'Reasoning\n', '\x1b]7770;think-tool\x07', '\x1b]7770;/think\x07',
    '🛠️ Reading src/a.js 1:200...\n', '\x1b]7770;run 1 read\x07', 'one\ntwo\n', '\x1b]7770;done 1 b=6\x07',
    '\x1b]7770;run 2 bash\x07', 'ok\n', '\x1b]7770;done 2 b=2 err why=exit 7\x07',
    '\x1b]7770;run 3 read\x07', '\x1b]7770;done 3 b=0 err why=interrupted\x07',
    'After\n'
].join('') + Array.from({ length: 240 }, (_, i) => 'Line ' + (i + 1)).join('\n') + '\n';
const richPath = '/Users/you/projects/exporter/src/a very long directory with a file name that will wrap.js';
const toolReply = () => [
    '\x1b]7770;events\x07',
    '🛠️ Reading ' + richPath + ' 1:200...\n',
    '\x1b]7770;run 1 read\x07',
    ...Array.from({ length: 6 }, (_, i) => 'line ' + (i + 1) + '\n'),
    '\x1b]7770;done 1 b=120 read=1-6\x07',
    'After\n'
].join('');
// `reply` is a whole assistant transcript of a test's own, as the agent wrote it.
const syncFor = (count, flow = false, toolRows = false, reply = '') => ({
    type: 'sync', scrollToEnd: true, dynamicRendering: flow || toolRows || !!reply, maxResponseCharacters: 0,
    configured: true, model: 'deepseek', partial: false,
    state: {
        phase: 'ready', model: 'deepseek', mode: 'edit', selectedMode: 'edit', cwd: '/Users/you/projects/exporter',
        pid: 4242, canCancel: true, canQueue: true, chatId: 'chat-current', title: 'Refactor the export command', named: true, chats: 6,
        vision: false, visionBy: { qwen: true, deepseek: false },
        usage: { used: 7310, capacity: 16384, metrics: { stage: 'finished', round: 2, prompt: 6890, cached: 6120, generated: 420, generationTps: 21.4, prefillTps: 310 } }
    },
    activity: { kind: 'idle', summary: { duration: 48200, firstOutput: 1400, tools: 3, tokens: 812 } },
    system: { pressure: 'normal', ram: 64 * 2 ** 30, footprint: 41.3 * 2 ** 30, read: 0, firstRead: 0, swap: 0, swapStart: 0, readRate: 0, thermal: 'nominal' },
    messages: [
        { id: 1, role: 'user', text: 'Add a --json flag to the export command and document it.' },
        { id: 2, role: 'assistant', text: 'I added a `--json` flag to the export command.\n\n- `src/commands/export.js:18` parses the flag\n- `src/format/json.js` is a new formatter\n\nAll **42 tests** pass.' },
        ...(flow || toolRows || reply ? [{ id: 3, role: 'assistant', text: reply || (toolRows ? toolReply() : flowReply()) }] : [])
    ],
    changes: Array.from({ length: count }, (_, i) => i % 3 === 0
        ? { relativePath: 'docs/cli.md', kind: 'modified', added: 9, removed: 1 }
        : i % 3 === 1 ? { relativePath: 'src/commands/export.js', kind: 'modified', added: 4, removed: 1 }
            : { relativePath: 'src/format/json.js', kind: 'created', added: 7, removed: 0 })
});

// Headless Chrome will not open a window narrower than 500 px, so a narrow
// sidebar is simulated by constraining the document. The two popovers measure
// themselves against the viewport, and those lengths get the same width.
function narrow(width) {
    return '<style>html{width:' + width + 'px}#tools .actions{width:min(240px,94%)}' +
        '#history-pop{width:min(330px,calc(100% - 16px))}#tuning-dialog{width:min(340px,calc(100% - 16px))}</style>';
}

function page({ language, theme, width = 0, changes = 3, driver = true, flow = false, toolRows = false, reply = '' }) {
    const sync = syncFor(changes, flow, toolRows, reply);
    const vscode = { Uri: { joinPath: (base, name) => base + '/' + name } };
    const webview = { cspSource: 'file:', asWebviewUri: uri => ({ toString: () => String(uri) }) };
    const media = pathToFileURL(path.join(root, 'media')).href;
    const tokens = '<style>:root{' + Object.entries(themes[theme]).map(([k, v]) => '--vscode-' + k + ':' + v + ';').join('') + '}</style>';
    const mock = `<script>
const chats = ${JSON.stringify(chats())};
const PER_MESSAGE = ${PER_MESSAGE};
const limitToRoom = ${limitToRoom.toString()};
window.__posted = [];
// The panel reads a pasted file with arrayBuffer(), and a browser answers that
// from a thread of its own, in real time, while every wait below counts on the
// virtual clock Chrome runs this page with. Under load the read takes longer
// than a wait and the measure is then taken on a chip that is still saving:
// the two clocks are not the same clock. The bytes are already in memory here,
// so the harness answers them itself. The read stays a promise, with the chip
// drawn twice as it is for real; only the thread is left out.
const pastedBytes = new ArrayBuffer(13);
File.prototype.arrayBuffer = () => Promise.resolve(pastedBytes);
window.acquireVsCodeApi = () => {
    let first = true;
    const send = data => window.dispatchEvent(new MessageEvent('message', { data }));
    const listMessage = () => ({ type: 'historyList', items: chats.map(({ id, title, time, model }) => ({ id, title, time, model })), chatId: 'chat-current' });
    window.__chats = chats;
    window.__send = () => send(listMessage());
    // A reload has to find the composer as the user left it, which is what the
    // real host keeps across a webview reload.
    const saved = (() => { try { return JSON.parse(sessionStorage.getItem('proxima-ui') || 'null'); } catch { return null; } })();
    const state = { current: saved };
    const picture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    window.__picture = picture;
    window.__gone = [];
    const renderCache = new Map();
    window.__cacheStores = 0;
    window.__cacheReads = 0;
    // A second sync, for a test that wants to see what the panel asks then.
    window.__sync = () => send(${JSON.stringify(sync)});
    return { getState: () => state.current, setState(value) { state.current = value; sessionStorage.setItem('proxima-ui', JSON.stringify(value)); }, postMessage(m) {
        window.__posted.push(m);
        if (m.type === 'ready' && first) { first = false; setTimeout(() => send(${JSON.stringify(sync)}), 0); }
        // The host writes the bytes away and answers with the path it chose.
        if (m.type === 'attachBytes') setTimeout(() => send({ type: 'attachmentSaved', id: m.id, name: m.name,
            path: '/Users/you/Library/Proxima/attachments/ab12cd34/' + m.name, image: /\.(png|jpe?g|gif|webp|heic|tiff)$/i.test(m.name || ''), uri: picture }), 20);
        const isImage = f => ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'tiff'].includes(String(f).split('.').pop().toLowerCase());
        const itemFor = file => ({ path: file, name: file.split('/').pop(), image: isImage(file),
            uri: isImage(file) ? picture : '', copy: false });
        // The host cuts the list to the room the message has left, with the very
        // function the extension uses, and answers with what it left out too:
        // only the panel can say that a file did not make it into the message.
        const answerPaths = (paths, room) => {
            const { taken, dropped } = limitToRoom(paths, room);
            if (!taken.length && !dropped) return;
            send({ type: 'files', items: taken.map(itemFor), dropped });
        };
        if (m.type === 'attachPaths') setTimeout(() => answerPaths(m.paths, m.room), 20);
        // The + button hands the ask to the host, which answers with the files
        // of its own dialog: a test puts those files in window.__dialog.
        if (m.type === 'files') setTimeout(() => answerPaths(window.__dialog, m.room), 20);
        // A chip can outlive its file. The host answers only with what is gone;
        // a test marks a path as gone by naming it so.
        if (m.type === 'checkAttachments') setTimeout(() => {
            const gone = (m.paths || []).filter(p => (window.__gone || []).includes(p) || p.includes('/gone'));
            if (gone.length) send({ type: 'attachmentsGone', paths: gone });
        }, 20);
        // The extension answers the same way for the list, a rename and a delete.
        if (m.type === 'history' && !m.id) setTimeout(() => send(listMessage()), 0);
        if (m.type === 'renameChat') { const chat = chats.find(item => item.id === m.id); if (chat) { chat.title = m.title; chat.named = true; } setTimeout(() => send(listMessage()), 0); }
        if (m.type === 'deleteChat') { const at = chats.findIndex(item => item.id === m.id); if (at >= 0) chats.splice(at, 1); setTimeout(() => send(listMessage()), 0); }
        if (m.type === 'renderCacheStore') {
            renderCache.set(m.id, m.html); window.__cacheStores++;
            setTimeout(() => send({ type: 'renderCacheResult', id: m.id, storing: true }), 0);
        }
        if (m.type === 'renderCacheRead') {
            window.__cacheReads++;
            const html = renderCache.get(m.id);
            setTimeout(() => send({ type: 'renderCacheResult', id: m.id, html: html || '', storing: false, failed: !html }), 0);
        }
        if (m.type === 'renderCacheReset') renderCache.clear();
    } };
};</script>`;
    const driverScript = `<script>(function () {
const $ = id => document.getElementById(id);
const wait = ms => new Promise(done => setTimeout(done, ms));
const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.x), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
// A fixed wait only says how long the harness waited, not that the page is
// there: the panel answers a paste, a dialog, a list, and it measures a folded
// prompt when the bubble is laid out again. Wait for the thing a measurement
// reads, with a timeout so a wrong page fails instead of hanging, and say which
// wait ran out: a report that timed out is a different fault than a measure.
// A wait that runs out is not a slow page, it is a page that never answered,
// and every number read after it is worth nothing: the report stops there,
// with the name of the wait in it, instead of going on into a TypeError over
// the chip or the row that is not there yet. maybe() is the wait that asks
// whether the page moved on its own, where not moving is the answer itself.
const until = async (what, check, ms) => {
    for (let left = ms || 1500; left > 0; left -= 20) { if (check()) return true; await wait(20); }
    if (check()) return true;
    (window.__waits = window.__waits || []).push(what);
    throw Error('the wait for ' + what + ' ran out');
};
const maybe = async (what, check, ms) => {
    try { return await until(what, check, ms); }
    catch (e) { (window.__waits = window.__waits || []).pop(); return false; }
};
// A thumbnail is worth its box only once its picture has decoded: an img whose
// bytes have not arrived has a box of nothing, and the row it sits in changes
// size the moment they do. Existence is not enough to measure a size.
const decoded = inWhat => [...inWhat.querySelectorAll('.chip-thumb img, .message-thumb img')]
    .every(img => img.complete && img.naturalWidth > 0);
// The message the harness posted, by its own id, and its fold agreeing with
// what the text really costs: that is the invariant updatePromptFold keeps, so
// the measure below is taken on a bubble that has finished deciding.
const folded = id => until('folded message ' + id, () => {
    const article = document.querySelector('article[data-message="' + id + '"]');
    if (!article) return false;
    const body = article.querySelector('.render-block');
    if (!body || !body.clientHeight) return false;
    const over = body.scrollHeight > body.clientHeight + 1;
    return article.hasAttribute('data-prompt-long') === over &&
        article.querySelector('.prompt-fold').hidden === !over && decoded(article);
}, 2000).then(() => document.querySelector('article[data-message="' + id + '"]'));
// The host answers a list, a rename, a delete with a message of its own, and
// the panel throws away every row to draw what it answers with: wait for the
// rows a measure reads, which are new elements and not the ones already there.
const refresh = async what => {
    const drawn = [...document.querySelectorAll('.history-row')];
    window.__send();
    await until('the list redrawn ' + what, () => {
        const now = document.querySelector('.history-row');
        return !!now && !drawn.includes(now);
    });
};
// A message that is not a prompt: there to read, with its text in it.
const shown = async id => {
    await until('message ' + id, () => {
        const article = document.querySelector('article[data-message="' + id + '"]');
        return !!article && !!article.querySelector('.render-block').textContent.trim();
    });
    return document.querySelector('article[data-message="' + id + '"]');
};
const style = (el, prop) => getComputedStyle(el)[prop];
const posted = type => window.__posted.filter(m => m.type === type);
const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const report = {};
async function flowMain() {
    await until('the flow transcript', () => {
        const article = document.querySelector('article[data-message="3"]');
        return !!article?.querySelector('.message-actions') && article.querySelectorAll('.step-mark').length >= 5;
    }, 3000);
    await wait(30);
    const article = document.querySelector('article[data-message="3"]');
    article.scrollIntoView({ block: 'start' }); await wait(30);
    const visible = el => el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
    const measure = () => {
        const articleBox = box(article);
        const rail = getComputedStyle(article, '::before');
        const marks = [...article.querySelectorAll('.step-mark')].filter(visible);
        const labels = [...article.querySelectorAll('.tool-label, .tool-name')].filter(visible);
        const firstMark = marks[0], firstLabel = labels[0];
        const markBox = firstMark ? box(firstMark) : null, labelBox = firstLabel ? box(firstLabel) : null;
        const lineHeight = firstLabel ? parseFloat(getComputedStyle(firstLabel).lineHeight) || 18 : 18;
        const outside = [...article.querySelectorAll('summary, .tool-label, .tool-result, .ignored-call, .step-mark')]
            .filter(visible).filter(el => {
                const r = el.getBoundingClientRect();
                return r.right > articleBox.right + 1 || r.left < articleBox.left - 1;
            }).map(el => el.className || el.tagName);
        const overlaps = marks.filter(mark => labels.some(label => {
            const a = mark.getBoundingClientRect(), b = label.getBoundingClientRect();
            return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        })).length;
        return {
            article: articleBox, rail: { left: rail.left, width: rail.width, color: rail.backgroundColor },
            paddingLeft: getComputedStyle(article).paddingLeft,
            mark: markBox, label: labelBox,
            summary: firstMark ? box(firstMark.parentElement) : null,
            markStyle: firstMark ? { background: getComputedStyle(firstMark).backgroundColor, border: getComputedStyle(firstMark).border } : null,
            alignment: markBox && labelBox ? Math.round(((markBox.y + markBox.h / 2) - (labelBox.y + Math.min(labelBox.h, lineHeight) / 2)) * 100) / 100 : null,
            outside, overlaps, marks: marks.length, labels: labels.length,
            // Every mark on one vertical line, each on the first line of its row:
            // rows are 22 px high on their first line, a tool-call line is one line.
            centers: [...new Set(marks.map(mark => Math.round((box(mark).x + box(mark).w / 2 - articleBox.x) * 10) / 10))],
            firstLine: marks.map(mark => {
                const row = mark.parentElement, top = row.getBoundingClientRect().top;
                const first = row.matches('p.tool-call') ? parseFloat(getComputedStyle(row).lineHeight) / 2 : 11;
                return Math.round((box(mark).y + box(mark).h / 2 - top - first) * 10) / 10;
            })
        };
    };
    // Follow the same visible block through both transitions. A closed tool
    // can also have an empty render block, even at the top of the transcript.
    const first = article.querySelector(':scope > .render-block');
    const conversation = $('conversation');
    await until('the first line visible', () => first.textContent.includes('Before'), 4000);
    const flat = measure();
    conversation.scrollTop = conversation.scrollHeight;
    await until('the first block unloaded', () => !first.hasChildNodes() && first.style.height, 4000);
    const reads = window.__cacheReads;
    conversation.scrollTop = 0;
    await until('the first block restored', () => window.__cacheReads > reads && first.textContent.includes('Before'), 4000);
    article.scrollIntoView({ block: 'start' });
    const afterScroll = measure();
    const steps = [...article.querySelectorAll('details.tool, details.thinking, div.ignored-call')];
    report.flow = {
        bodyClass: document.body.className, turnFlow: article.closest('.chat-turn').classList.contains('flow'),
        flat, afterScroll, groups: article.querySelectorAll('details.steps').length,
        steps: steps.map(step => ({ kind: step.className, state: step.dataset.state,
            mark: step.querySelector('.step-mark')?.dataset.label,
            aria: step.querySelector('.step-mark')?.getAttribute('aria-label') })),
        marks: [...article.querySelectorAll('.step-mark')].map(mark => ({ state: mark.dataset.state, label: mark.dataset.label, aria: mark.getAttribute('aria-label') })),
        cache: { stores: window.__cacheStores, reads: window.__cacheReads,
            blocks: article.querySelectorAll('.render-block').length,
            empty: article.querySelectorAll('.render-block:empty').length,
            scrollTop: conversation.scrollTop, scrollHeight: conversation.scrollHeight, clientHeight: conversation.clientHeight }
    };
    return finish();
}
async function toolRowsMain() {
    await until('the rich tool row', () => {
        const preview = document.querySelector('article[data-message="3"] details.tool .tool-preview');
        return !!preview && preview.textContent.includes('line 6');
    }, 3000);
    const article = document.querySelector('article[data-message="3"]');
    const tool = article.querySelector('details.tool');
    const summary = tool.querySelector(':scope > summary');
    const label = summary.querySelector('.tool-label');
    const preview = summary.querySelector('.tool-preview');
    const visible = el => el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
    const measure = () => {
        const articleBox = box(article), previewBox = box(preview);
        const dir = label.querySelector('.tool-dir'), name = label.querySelector('.tool-name');
        const extra = label.querySelector('.tool-extra');
        const outside = [summary, name, preview].filter(visible).filter(el => {
            const r = el.getBoundingClientRect();
            return r.right > articleBox.right + 1 || r.left < articleBox.left - 1;
        }).map(el => el.className || el.tagName);
        return {
            dir: dir?.textContent || '', name: name?.textContent || '', extra: extra?.textContent || '',
            fullPath: label.title, labelText: label.textContent,
            // The head is one line: the name stays on the line of its icon, and
            // the folder gives way before the name is cut.
            nameWhiteSpace: style(name,'whiteSpace'), nameHeight: box(name).h,
            nameCut: name.scrollWidth > name.clientWidth + 1, dirWidth: dir ? box(dir).w : 0,
            headOverflow: summary.querySelector('.tool-head').scrollWidth > summary.querySelector('.tool-head').clientWidth + 1,
            dirWeight: style(dir,'fontWeight'), nameWeight: style(name,'fontWeight'),
            dirColor: style(dir,'color'), nameColor: style(name,'color'), extraFamily: style(extra,'fontFamily'),
            summaryWrap: style(summary,'flexWrap'), summaryWidth: box(summary).w, articleWidth: articleBox.w,
            outside, labelTop: box(name).y + box(name).h / 2, glyphTop: box(summary.querySelector('svg')).y + box(summary.querySelector('svg')).h / 2, previewTop: previewBox.y,
            previewText: preview.textContent, previewLines: preview.textContent.split('\\n').length,
            previewHidden: preview.hidden, previewDisplay: style(preview,'display'), previewHeight: previewBox.h,
            previewClientHeight: preview.clientHeight, previewScrollHeight: preview.scrollHeight,
            previewLineHeight: parseFloat(style(preview,'lineHeight')) || 0,
            previewMask: style(preview,'maskImage') || 'none', previewLong: preview.hasAttribute('data-long'),
            bodyText: tool.querySelector('.tool-body').textContent
        };
    };
    const measured = () => preview.clientHeight > 0 && preview.hasAttribute('data-long');
    await until('the long preview measured', measured, 3000);
    const closed = measure();
    tool.open = true;
    await until('the preview hidden on expansion', () => !preview.clientHeight && !preview.hasAttribute('data-long'), 3000);
    const expanded = measure();
    tool.open = false;
    await until('the long preview measured again', measured, 3000);
    const afterClose = measure();
    report.toolRows = { closed, expanded, afterClose };
    return finish();
}
function finish() {
    report.waits = window.__waits || [];
    const pre = document.createElement('pre'); pre.id = 'report';
    document.body.append(pre); pre.textContent = JSON.stringify(report);
}
async function main() {
    if (window.__toolRowsMode) return toolRowsMain();
    if (window.__flowMode) return flowMain();
    const stopAt = window.__stopAt || 'end';
    // The page draws itself from the first state the host sends, and the host
    // answers when the panel says it is ready: wait for the bar the measures
    // below read, not for a minute of a clock that says nothing about it.
    await until('the changes bar', () => document.querySelector('.changes-head'), 3000);
    await wait(30);
    report.window = { width: innerWidth, height: innerHeight };
    const head = document.querySelector('.changes-head'), toggle = $('changes-toggle'), title = $('change-title'),
        actions$ = document.querySelector('.change-actions'), eye = $('review-all'), commit = $('commit-turn'),
        undo = $('undo-all'), keep = $('keep-all');
    const parts = [toggle, actions$, eye, commit, undo, keep].map(box);
    report.changes = {
        head: box(head), toggle: box(toggle), actions: box(actions$), title: box(title), eye: box(eye),
        commit: box(commit), undo: box(undo), keep: box(keep), text: title.textContent,
        // One row means nothing wrapped; the title clearing the icons means it
        // did not slide under them; the right edge keeps the bar inside the panel.
        singleRow: Math.max(box(head).h, ...parts.map(part => part.h)) <= 28,
        clearsIcons: box(toggle).right <= box(actions$).x + 0.5,
        inside: Math.max(...[...document.querySelectorAll('.changes-head *')].map(el => box(el).right)) <= box(head).right + 0.5,
        titleTruncated: title.scrollWidth > title.clientWidth + 1,
        commitLabelHidden: commit.querySelector('span') ? box(commit.querySelector('span')).w <= 1 : true,
        keepLabelHidden: keep.querySelector('span') ? box(keep.querySelector('span')).w <= 1 : true,
        diffbar: document.querySelectorAll('#change-stats i').length ? box($('change-stats')).w : 0
    };
    if (stopAt === 'changes') return finish();
    $('tools').open = true; await wait(30);
    const actions = document.querySelector('#tools .actions'), item = $('rewind'), header = document.querySelector('.menu-header');
    const controls = [...actions.querySelectorAll('button,select,label')];
    const fits = el => { const r = box(el); return r.right <= box(actions).right + 0.5 && r.left >= box(actions).left - 0.5; };
    report.menu = {
        popupH: box(actions).h, maxHeight: style(actions, 'maxHeight'), scrollable: actions.scrollHeight > actions.clientHeight,
        scrollW: actions.scrollWidth, clientW: actions.clientWidth, scrollH: actions.scrollHeight, clientH: actions.clientHeight,
        itemH: box(item).h, itemBg: style(item, 'backgroundColor'), headerOpacity: style(header, 'opacity'),
        groups: document.querySelectorAll('#tools .actions .menu-group').length, headers: [...document.querySelectorAll('.menu-header')].map(el => el.textContent),
        // One column means every group starts at the same x; nothing may stick
        // out sideways, and the last control has to answer to a vertical scroll.
        columns: new Set([...document.querySelectorAll('.menu-group')].map(el => box(el).x)).size,
        cutSideways: controls.filter(el => !fits(el)).length,
        probe: { count: controls.length, popup: box(actions), bad: controls.filter(el => !fits(el)).map(el => el.tagName + ':' + box(el).x + '-' + box(el).right).slice(0, 6) },
        lastVisible: (() => { const last = controls[controls.length - 1]; return box(last).bottom <= box(actions).bottom + 0.5; })(),
        lastAfterScroll: (() => { const last = controls[controls.length - 1]; actions.scrollTop = actions.scrollHeight;
            const seen = box(last).bottom <= box(actions).bottom + 0.5; actions.scrollTop = 0; return seen; })()
    };
    $('tools').open = false; await wait(10);
    if (stopAt === 'menu') { $('tools').open = true; await wait(20); return finish(); }
    $('history').click();
    await until('the list of chats', () => document.querySelector('.history-row'));
    const rows = [...document.querySelectorAll('.history-row')];
    const first = rows[0], age = first.querySelector('.history-age'), rowActions = first.querySelector('.history-actions');
    report.history = {
        count: rows.length, popoverW: box($('history-pop')).w, listMax: style($('history-list'), 'maxHeight'),
        rowH: box(first).h, radius: style(first, 'borderRadius'), gap: rows.length > 1 ? box(rows[1]).y - box(first).y - box(first).h : null,
        titleW: box(first.querySelector('.history-title')).w, rowW: box(first).w,
        ageVisible: style(age, 'visibility'), actionsVisible: style(rowActions, 'visibility'),
        ageBox: box(age), actionsBox: box(rowActions),
        // The age and the actions sit in one grid cell: same area, same right edge.
        sameCell: style(age, 'gridArea') === style(rowActions, 'gridArea') && Math.abs(box(age).right - box(rowActions).right) < 1,
        atRest: (() => { const last = rows[rows.length - 1]; return {
            ageVisible: style(last.querySelector('.history-age'), 'visibility'),
            actionsVisible: style(last.querySelector('.history-actions'), 'visibility') }; })(),
        activeRow: (document.querySelector('.history-row[data-active]') || {}).id || null,
        activeAria: !!document.querySelector('.history-row[aria-current]'),
        ages: rows.map(row => row.querySelector('.history-age').textContent),
        searchPadLeft: style($('history-search'), 'paddingLeft'), searchPadRight: style($('history-search'), 'paddingRight'),
        iconW: box(document.querySelector('.search-box > svg:first-child')).w, clearVisible: !$('history-clear').hidden
    };
    const search = $('history-search');
    report.beforeEnter = search.getAttribute('aria-activedescendant');
    key(search, 'ArrowDown'); await wait(20);
    report.afterDown = search.getAttribute('aria-activedescendant');
    key(search, 'ArrowDown'); await wait(20);
    report.afterSecondDown = search.getAttribute('aria-activedescendant');
    key(search, 'ArrowUp'); await wait(20);
    report.afterUp = search.getAttribute('aria-activedescendant');
    key(search, 'Enter'); await wait(30);
    report.opened = posted('history').slice(-1)[0] || null;
    report.closedAfterEnter = $('history-pop').hidden;
    $('history').click();
    await until('the list open', () => !$('history-pop').hidden);
    if (stopAt === 'history') return finish();
    // The editor has to look like the row it replaces, not like a browser input.
    const editRow = $('history-row-chat-three');
    const titleRoom = box(editRow.querySelector('.history-open')).w;
    editRow.querySelector('.history-actions button').click(); await wait(20);
    const editor = document.querySelector('.history-edit');
    report.editing = !!editor;
    if (editor) {
        report.editor = {
            font: style(editor, 'fontFamily'), size: style(editor, 'fontSize'),
            background: style(editor, 'backgroundColor'), color: style(editor, 'color'),
            border: style(editor, 'borderStyle') + ' ' + style(editor, 'borderWidth'),
            outline: style(editor, 'outlineWidth'), width: box(editor).w, titleRoom,
            rowH: box(editor.closest('.history-row')).h
        };
        editor.value = 'Nuo'; editor.dispatchEvent(new Event('input'));
        editor.setSelectionRange(3, 3); editor.dispatchEvent(new Event('keyup'));
        await wait(10);
        if (stopAt === 'editing') return finish();
        // A list that arrives while the title is half written keeps the field,
        // the text and the cursor: typing goes on where it stopped.
        await refresh('typing');
        const kept = document.querySelector('.history-edit');
        report.throughRefresh = { kept: !!kept, value: kept ? kept.value : null, focused: document.activeElement === kept,
            start: kept ? kept.selectionStart : null, end: kept ? kept.selectionEnd : null };
        if (kept) {
            document.execCommand('insertText', false, 'vo');
            kept.dispatchEvent(new Event('input')); await wait(10);
            report.throughRefresh.typed = kept.value;
            // And a cursor in the middle of the word is put back there.
            kept.setSelectionRange(2, 2); kept.dispatchEvent(new Event('keyup'));
            await refresh('cursor');
            const again = document.querySelector('.history-edit');
            report.throughRefresh.midStart = again ? again.selectionStart : null;
            again.setSelectionRange(3, 3);
            key(again, 'Enter'); await wait(40);
        }
    }
    report.renamed = posted('renameChat').slice(-1)[0] || null;
    report.titleAfterEnter = (document.querySelector('#history-row-chat-three .history-title') || {}).textContent;
    report.focusAfterEnter = document.activeElement.id;
    report.highlightAfterEnter = search.getAttribute('aria-activedescendant');
    // A save that failed answers with the old title, and the row takes it back.
    window.__chats.find(chat => chat.id === 'chat-three').title = 'Rewind';
    await refresh('a failed save');
    report.titleAfterRefresh = (document.querySelector('#history-row-chat-three .history-title') || {}).textContent;
    // Escape cancels: nothing is posted and the list stays open.
    const before = posted('renameChat').length;
    const row2 = $('history-row-chat-four');
    row2.querySelector('.history-actions button').click(); await wait(20);
    const editor2 = document.querySelector('.history-edit');
    if (editor2) { editor2.value = 'Not this one'; key(editor2, 'Escape'); await wait(30); }
    report.cancelled = posted('renameChat').length === before;
    report.popoverStillOpen = !$('history-pop').hidden;
    report.editGone = !document.querySelector('.history-edit');
    report.focusAfterEscape = document.activeElement.id;
    // A delete keeps the list open and only drops the row.
    const rowsBefore = document.querySelectorAll('.history-row').length;
    $('history-row-chat-five').querySelectorAll('.history-actions button')[1].click();
    await until('the row deleted', () => !document.getElementById('history-row-chat-five'));
    report.delete = {
        posted: posted('deleteChat').slice(-1)[0] || null, open: !$('history-pop').hidden,
        rowsBefore, rowsAfter: document.querySelectorAll('.history-row').length,
        gone: !document.getElementById('history-row-chat-five'), focus: document.activeElement.id
    };
    // The arrows answer again, without a click to get the focus back.
    key(search, 'ArrowDown'); await wait(20);
    report.afterDeleteArrow = $('history-search').getAttribute('aria-activedescendant');
    // A refresh does not take the focus out of the prompt.
    $('draft').focus(); await wait(10);
    await refresh('the prompt focused');
    report.promptFocus = document.activeElement.id;
    // A list nobody asked for stays closed, and keeps the focus where it was.
    key(search, 'Escape'); await wait(20);
    const focusBefore = document.activeElement.id;
    // Nobody asked for this list and the popover is closed, so the panel draws
    // nothing: there is no answer to wait for, only the moment in which the
    // panel could open the popover on its own and take the focus away.
    window.__send(); await wait(60);
    report.refreshClosed = { open: !$('history-pop').hidden, focus: document.activeElement.id, focusBefore };
    $('history').click();
    await until('the list open', () => !$('history-pop').hidden);
    // The clear button appears with a query and gives the full list back.
    $('history-search').value = 'export'; $('history-search').dispatchEvent(new Event('input')); await wait(20);
    report.filtered = document.querySelectorAll('.history-row').length;
    report.clearVisible = !$('history-clear').hidden;
    // Nothing matches: the field stops pointing at a row that is not there.
    $('history-search').value = 'zzz'; $('history-search').dispatchEvent(new Event('input')); await wait(20);
    report.noMatch = {
        text: $('history-list').textContent, onSearch: $('history-search').getAttribute('aria-activedescendant'),
        onList: $('history-list').getAttribute('aria-activedescendant')
    };
    $('history-clear').click(); await wait(20);
    report.afterClear = document.querySelectorAll('.history-row').length;
    // Attachments: what a paste does, what a chip looks like, what a × does.
    const chipBox = $('attachments');
    const draft$ = $('draft');
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 13]);
    const file = (name, type) => new File([bytes], name, { type });
    const paste = (files, text, html) => {
        const dt = new DataTransfer();
        for (const one of files) dt.items.add(one);
        if (text !== undefined) dt.setData('text/plain', text);
        if (html !== undefined) dt.setData('text/html', html);
        const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        draft$.dispatchEvent(event);
        return event;
    };
    const chips = () => [...chipBox.querySelectorAll('.chip')];
    // A chip can arrive after the click that seemed to empty the box: the host
    // answers a drop with the files it chose, and that answer draws a chip of its
    // own. Empty the box, give an answer on its way the time to land, empty it
    // again if it did, and only then say the box is empty.
    const removeAll = async () => {
        for (let tries = 0; tries < 4; tries++) {
            for (const chip of chips()) chip.querySelector('.chip-remove').click();
            await maybe('the chips removed', () => chips().length === 0, 400);
            await wait(60);
            // An answer that was on its way draws a chip of its own: the box is
            // empty when it stayed empty, not when it looked that way.
            if (!chips().length) { await wait(60); if (!chips().length) return; }
        }
    };
    report.paste = {};
    report.paste.image = paste([file('screenshot.png', 'image/png')]).defaultPrevented;
    // A chip is drawn twice: once for the bytes the panel hands over, once when
    // the host answers with the path it chose. The measures below read the
    // second one, where the picture has its thumbnail and the saving is over.
    await until('the chip of a pasted picture', () => chips().length === 1 &&
        !!chips()[0].querySelector('.chip-thumb') && chips()[0].dataset.saving !== 'true' &&
        decoded(chips()[0]));
    report.paste.chips = chips().length;
    report.paste.bytes = (window.__posted.filter(m => m.type === 'attachBytes').slice(-1)[0] || {}).bytes instanceof ArrayBuffer;
    report.paste.saving = chips().some(chip => chip.dataset.saving === 'true');
    const shot = chips()[0];
    report.attach = {
        chipH: box(shot).h, chipW: box(shot).w,
        thumb: box(shot.querySelector('.chip-thumb')),
        thumbLabel: shot.querySelector('.chip-thumb').getAttribute('aria-label'),
        removeLabel: shot.querySelector('.chip-remove').getAttribute('aria-label'),
        name: shot.querySelector('.chip-name').textContent,
        nameFits: shot.querySelector('.chip-name').scrollWidth <= shot.querySelector('.chip-name').clientWidth + 1,
        inside: box(shot).right <= box(chipBox).right + 0.5,
        // A message with nothing but an attachment is still a message.
        sendEnabled: !$('send').disabled,
        boxHidden: chipBox.hidden
    };
    await removeAll();
    report.attach.afterRemove = chips().length;
    report.attach.emptyHidden = chipBox.hidden;
    report.attach.sendDisabled = $('send').disabled;
    // Only text is left to the browser, which is what keeps undo working.
    report.paste.text = paste([], 'hello there').defaultPrevented;
    // Excel and Word also hand over a picture of the selection: the cells are
    // what the user asked for, so the text wins and no chip appears.
    report.paste.excel = paste([file('clip.png', 'image/png')], 'A1' + String.fromCharCode(9) + 'B1', '<table><tr><td>A1</td></tr></table>').defaultPrevented;
    report.paste.word = paste([file('clip.png', 'image/png')], 'a word', '<html xmlns:w="urn:schemas-microsoft-com:office:word"><body>x</body></html>').defaultPrevented;
    // A picture inside the markup is a real image, not a screenshot of text.
    report.paste.richImage = paste([file('clip.png', 'image/png')], 'a word', '<p><img src="x.png"></p>').defaultPrevented;
    await until('the chip of a picture inside the markup', () => chips().length === 1);
    report.paste.chipsAfterText = chips().length;
    await removeAll();
    // Two files at once: a picture gets a thumbnail, the other an icon and a name.
    paste([file('shot.png', 'image/png'), file('notes.md', 'text/markdown')]);
    await until('the chips of two pasted files', () => {
        const picture = chips().find(chip => chip.querySelector('.chip-name').textContent === 'shot.png');
        const note = chips().find(chip => chip.querySelector('.chip-name').textContent === 'notes.md');
        return !!picture?.querySelector('.chip-thumb') && !!note?.querySelector('.chip-icon') &&
            decoded(picture);
    });
    const pair = chips().filter(chip => ['shot.png', 'notes.md'].includes(chip.querySelector('.chip-name').textContent));
    report.pair = { count: pair.length, firstThumb: !!pair[0].querySelector('.chip-thumb'),
        secondIcon: !!pair[1].querySelector('.chip-icon'), secondThumb: !!pair[1].querySelector('.chip-thumb'),
        sendEnabled: !$('send').disabled };
    await removeAll();
    report.pair.emptyHidden = chipBox.hidden;
    // A drag over the panel says what has to be held for the drop to land here.
    const drag = (type, shift, data) => {
        const dt = new DataTransfer();
        dt.items.add(file('notes.md', 'text/markdown'));
        for (const [kind, value] of Object.entries(data || {})) dt.setData(kind, value);
        return new DragEvent(type, { dataTransfer: dt, shiftKey: !!shift, bubbles: true, cancelable: true });
    };
    document.dispatchEvent(drag('dragenter', false));
    document.dispatchEvent(drag('dragover', false));
    await wait(20);
    report.drag = { hintShown: !$('drop-hint').hidden, highlighted: document.body.classList.contains('dropping') };
    document.dispatchEvent(drag('dragover', true));
    await wait(20);
    report.drag.hintWithShift = !$('drop-hint').hidden;
    report.drag.highlightedWithShift = document.body.classList.contains('dropping');
    document.dispatchEvent(drag('drop', true));
    await until('the bytes of a file from the Finder', () => window.__posted.some(m => m.type === 'attachBytes'));
    report.drag.filesPosted = window.__posted.some(m => m.type === 'attachBytes');
    document.dispatchEvent(drag('dragenter', false));
    document.dispatchEvent(drag('drop', true, { 'application/vnd.code.uri-list': 'file:///Users/you/project/notes.md' + String.fromCharCode(10) + 'file:///Users/you/project/other.txt' }));
    await until('the paths of a drop from the Explorer', () => posted('attachPaths').length > 0);
    report.drag.postedPaths = (window.__posted.filter(m => m.type === 'attachPaths').slice(-1)[0] || {}).paths || null;
    report.drag.afterDrop = { hintShown: !$('drop-hint').hidden, highlighted: document.body.classList.contains('dropping') };

    // What the host really sends when a prompt with an attachment goes out. The
    // thumbnails have to be there at once, not after a reload of the chat, and a
    // short message with attachments has to be seen whole: the fold that hides
    // a long prompt clips the body, so the row of thumbnails is not in it.
    const receive = data => window.dispatchEvent(new MessageEvent('message', { data }));
    const shotPath = '/Users/you/Library/Proxima/attachments/ab12cd34/shot.png';
    const nl = String.fromCharCode(10);
    const blockText = 'Look at the picture' + nl + nl +
        'Attached copies: Proxima saved these in its own folder.' + nl + nl +
        'Attached images (open each one with view_image before answering):' + nl + JSON.stringify(shotPath);
    receive({ type: 'append', id: 71, role: 'user', text: blockText, display: 'Look at the picture',
        images: [{ path: shotPath, uri: window.__picture }], files: [] });
    const sentMsg = await folded(71);
    const msgBody = sentMsg.querySelector('.render-block');
    report.append = {
        thumb: !!sentMsg.querySelector('.message-thumb img'),
        text: msgBody.textContent.trim(),
        pathsShown: msgBody.textContent.includes('Attached copies'),
        foldHidden: sentMsg.querySelector('.prompt-fold').hidden,
        long: sentMsg.hasAttribute('data-prompt-long'),
        noLimitNotice: !sentMsg.querySelector('small'),
        // A chip and the box it sits above are not allowed to touch each other.
        gap: Math.round(box($('draft')).y - box($('attachments')).bottom)
    };
    // A long prompt with attachments still folds, and its thumbnails stay put.
    const longText = 'A long prompt to fold the body of the message. '.repeat(12).trim();
    receive({ type: 'append', id: 72, role: 'user', text: longText + nl + nl + blockText, display: longText,
        images: [{ path: shotPath, uri: window.__picture }], files: [] });
    const longMsg = await folded(72);
    const foldRow = longMsg.querySelector('.prompt-fold button');
    const chipRow = longMsg.querySelector('.message-files');
    const over = foldRow.getBoundingClientRect(), under = chipRow.getBoundingClientRect();
    report.append.longFold = { long: longMsg.hasAttribute('data-prompt-long'),
        thumb: !!longMsg.querySelector('.message-thumb img'),
        foldHidden: longMsg.querySelector('.prompt-fold').hidden === false,
        covers: over.top < under.bottom };
    // The same prompt without attachments, which is the ordinary one: three lines
    // of text at most, the fade drawn over the third and no earlier, and the
    // button of the fold keeping the same air below itself as on its right.
    receive({ type: 'append', id: 73, role: 'user', text: longText, display: longText, images: [], files: [] });
    const plainMsg = await folded(73);
    const plainBody = plainMsg.querySelector('.render-block');
    const plainBubble = box(plainMsg), plainText = box(plainBody);
    const plainButton = box(plainMsg.querySelector('.prompt-toggle'));
    report.plainFold = {
        long: plainMsg.hasAttribute('data-prompt-long'),
        foldHidden: plainMsg.querySelector('.prompt-fold').hidden,
        bubbleH: plainBubble.h, textH: plainText.h,
        lineH: parseFloat(getComputedStyle(plainBody.querySelector('p')).lineHeight),
        textGap: (plainBubble.bottom - 8) - plainText.bottom,
        fade: (getComputedStyle(plainBody).maskImage || 'none') !== 'none',
        cap: getComputedStyle(plainMsg).maxHeight,
        room: document.querySelector('#conversation').clientHeight,
        gaps: { bottom: plainBubble.bottom - plainButton.bottom, right: plainBubble.right - plainButton.right }
    };

    // A folded prompt in every shape a panel can have: two, three, four or forty
    // lines of text, with no attachment, with two and with ten. Three lines is
    // the most the preview ever shows, the fade covers the third one only, and
    // nothing but the bubble's own padding lies under the text — or the row of
    // thumbnails, which is the part that gives way above it.
    const pictureName = n => Array.from({ length: n }, (unused, i) =>
        '/Users/you/Library/Proxima/attachments/ab12cd34/Immagine incollata' + (i ? ' ' + (i + 1) : '') + '.png');
    const pictureRow = n => pictureName(n).map(path => ({ path, uri: window.__picture }));
    const foldCases = [];
    for (const lines of [2, 3, 4, 40]) for (const images of [0, 2, 10]) {
        const id = 120 + foldCases.length;
        receive({ type: 'append', id, role: 'user',
            text: Array.from({ length: lines }, (unused, i) => 'Line ' + (i + 1) + ' of the prompt').join(nl),
            images: pictureRow(images), files: [] });
        const article = await folded(id);
        const bubble = box(article), body = article.querySelector('.render-block'), text = box(body);
        const fold = article.querySelector('.prompt-fold'), row = article.querySelector('.message-files');
        const button = article.querySelector('.prompt-toggle');
        const lineH = parseFloat(getComputedStyle(body.querySelector('p')).lineHeight);
        const mask = getComputedStyle(body).maskImage || 'none';
        // How long the fade is and where it begins: the mask is one line long,
        // so it begins where the third line begins and every line above it keeps
        // its colour; the room the block shows is never more than three lines.
        const stop = /min\\(([0-9.]+)px, *([0-9.]+)%\\)/.exec(mask);
        const fadeLen = stop ? Math.min(parseFloat(stop[1]), text.h * parseFloat(stop[2]) / 100) : 0;
        const buttonBox = button && !fold.hidden ? box(button) : null;
        const rowBox = row ? box(row) : null;
        // How tall the row of thumbnails really shows, and whether the last of
        // its chips comes with a scroll along it: the row of a folded prompt is
        // one row of chips tall in every panel and scrolls the others sideways,
        // so the chip that goes out of sight to the right is the one to look for.
        const rowVisible = rowBox ? Math.round(Math.min(rowBox.bottom, bubble.bottom) - Math.max(rowBox.y, bubble.y)) : null;
        let rowScrolls = null, rowReach = null;
        let chipH = null, rowShown = null, pictureShown = null;
        if (row) {
            // The height of the row's own box says nothing about a drawn bar,
            // because a bar is taken out of what the row shows and not out of
            // the bubble: what matters is the room the row keeps for its chips
            // and whether the picture of a chip fits in it whole, or is cut off
            // above and below by a bar eleven pixels tall.
            const first = row.querySelector('.message-file');
            const picture = row.querySelector('.message-thumb img');
            const pictureBox = picture ? box(picture) : null;
            chipH = first ? box(first).h : null;
            rowShown = row.clientHeight;
            pictureShown = pictureBox ? pictureBox.y >= rowBox.y - 0.5
                && pictureBox.bottom <= rowBox.y + rowShown + 0.5 : null;
            rowScrolls = row.scrollWidth > row.clientWidth + 1 || row.scrollHeight > row.clientHeight + 1;
            row.scrollLeft = row.scrollWidth;
            const lastBox = box(row.lastElementChild);
            rowReach = lastBox.right <= rowBox.right + 0.5 && lastBox.x >= rowBox.x - 0.5;
            row.scrollLeft = 0;
        }
        foldCases.push({ lines, images, lineH: Math.round(lineH * 100) / 100,
            roomLines: Math.round((text.h / lineH) * 100) / 100, textH: text.h,
            scrollH: body.scrollHeight, rowH: rowBox ? rowBox.h : null,
            rowVisible, rowScrolls, rowReach, chipH, rowShown, pictureShown,
            long: article.hasAttribute('data-prompt-long'), foldHidden: fold.hidden,
            fade: mask !== 'none', fadeLen: Math.round(fadeLen * 100) / 100,
            fadeStart: stop ? Math.round((text.h - fadeLen) * 100) / 100 : null,
            bubbleH: bubble.h,
            underText: Math.round(bubble.bottom - text.bottom),
            rowTop: rowBox ? Math.round(rowBox.y - text.bottom) : null,
            rowBottom: rowBox ? Math.round(bubble.bottom - rowBox.bottom) : null,
            buttonLine: buttonBox ? Math.round(text.bottom - buttonBox.y) : null,
            gaps: buttonBox ? { bottom: Math.round(bubble.bottom - buttonBox.bottom),
                right: Math.round(bubble.right - buttonBox.right) } : null });
    }
    report.folds = foldCases;
    // A measure of a row with its scrollbar shown is only worth something when
    // a bar is really shown: the harness runs Chrome with the bars hidden
    // otherwise, and every row would look whole on a page that draws none. The
    // chat itself is the witness, because a long chat has something to scroll
    // in either case, and the width a bar takes out of it is the bar.
    const scroller = document.querySelector('main');
    report.bars = { taken: scroller.offsetWidth - scroller.clientWidth,
        over: scroller.scrollHeight - scroller.clientHeight };
    if (stopAt === 'folds') return finish();

    // A file from the Explorer keeps its own path; an image arrives with a copy
    // the webview may show, and a file that is not an image keeps its icon.
    await removeAll();
    document.dispatchEvent(drag('dragenter', false));
    document.dispatchEvent(drag('drop', true, { 'application/vnd.code.uri-list':
        'file:///Users/you/project/photo.HEIC' + nl + 'file:///Users/you/project/notes.md' }));
    await until('the chips of a dropped file', () => {
        const picture = chips().find(chip => chip.querySelector('.chip-name').textContent === 'photo.HEIC');
        const note = chips().find(chip => chip.querySelector('.chip-name').textContent === 'notes.md');
        return !!picture?.querySelector('.chip-thumb img') && !!note?.querySelector('.chip-icon') &&
            decoded(picture);
    });
    const dropped = chips().filter(chip => ['photo.HEIC', 'notes.md'].includes(chip.querySelector('.chip-name').textContent));
    report.drop = {
        count: dropped.length,
        firstThumb: !!dropped[0].querySelector('.chip-thumb img'),
        firstName: dropped[0].querySelector('.chip-name').textContent,
        secondIcon: !!dropped[1].querySelector('.chip-icon'),
        secondThumb: !!dropped[1].querySelector('.chip-thumb'),
        paths: (posted('attachPaths').slice(-1)[0] || {}).paths || null,
        room: (posted('attachPaths').slice(-1)[0] || {}).room ?? null
    };
    // The other shapes a drop from the workbench can take.
    const alt = (type, data) => {
        const dt = new DataTransfer();
        dt.items.add(file('notes.md', 'text/markdown'));
        dt.setData(type, data);
        document.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
        document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, shiftKey: true, bubbles: true, cancelable: true }));
    };
    await removeAll();
    alt('resourceurls', JSON.stringify(['file:///Users/you/project/a.md', 'file:///Users/you/project/b.md']));
    await until('the paths of a resourceurls drop', () => posted('attachPaths').length > 0);
    report.drop.resourceurls = (posted('attachPaths').slice(-1)[0] || {}).paths || null;
    await removeAll();
    alt('codeeditors', JSON.stringify([
        { resource: { \$mid: 1, fsPath: '/Users/you/project/c.md', path: '/Users/you/project/c.md', scheme: 'file' } },
        { resource: { \$mid: 1, fsPath: '/Users/you/project/100% done #1.md', path: '/Users/you/project/100%20done%20%231.md', scheme: 'file' } },
        { resource: { \$mid: 1, fsPath: 'untitled:Untitled-1', path: '/1', scheme: 'untitled' } }]));
    await until('the paths of a tab drop', () => posted('attachPaths').length > 0);
    report.drop.codeeditors = (posted('attachPaths').slice(-1)[0] || {}).paths || null;
    // One message carries ten attachments, whether they were pasted or dropped.
    await removeAll();
    alt('resourceurls', JSON.stringify(Array.from({ length: 12 }, (unused, i) => 'file:///Users/you/project/f' + i + '.md')));
    await until('ten chips of a long drop', () => chips().length === 10);
    report.drop.capped = chips().length;
    // Two screenshots from the clipboard are not both named image.png.
    await removeAll();
    paste([file('image.png', 'image/png'), file('image.png', 'image/png')]);
    await until('the chips of two pasted pictures', () => chips().length === 2);
    report.paste.named = chips().map(chip => chip.querySelector('.chip-name').textContent);
    await removeAll();
    // A chip whose file went away is taken off when the host says so.
    document.dispatchEvent(drag('dragenter', false));
    document.dispatchEvent(drag('drop', true, { 'application/vnd.code.uri-list':
        'file:///Users/you/project/gone.png' + nl + 'file:///Users/you/project/keep.md' }));
    await until('the chips of the dropped pair', () => chips().length === 2);
    receive({ type: 'attachmentsGone', paths: ['/Users/you/project/gone.png'] });
    await until('the chip whose file went away', () => chips().length === 1);
    report.gone = { names: chips().map(chip => chip.querySelector('.chip-name').textContent) };
    // A row of thumbnails shares the bubble of its message with the text and
    // the button of the fold, and that bubble is capped at a part of the panel.
    // Nothing may spill out of it: the text keeps a line of its own, the row
    // scrolls the chips it cannot show, and the button stays on the edge.
    await removeAll();
    const clearNotice = () => { $('notice').textContent = ''; $('notice').hidden = true; };
    const measure = article => {
        const bubble = box(article);
        const row = article.querySelector('.message-files');
        const text = article.querySelector('.render-block');
        const button = article.querySelector('.prompt-toggle');
        const fold = article.querySelector('.prompt-fold');
        const chips = [...row.querySelectorAll('.message-file')];
        const last = chips[chips.length - 1];
        const inside = (el, at) => {
            const r = box(el);
            return r.y >= at.y - 0.5 && r.bottom <= at.bottom + 0.5 &&
                r.x >= at.x - 0.5 && r.right <= at.right + 0.5;
        };
        // A chip inside the box of the row is a chip the reader sees and can
        // click; the rest of them come with a scroll, along the row or, when
        // the prompt is open, of the bubble itself. Everything is scrolled to
        // its end, because the last attachment is the one that goes out of
        // sight: the row of a folded prompt only ever shows one row of chips
        // and scrolls the others sideways, so the scroll to look for is the one
        // that goes to the right.
        article.scrollTop = article.scrollHeight;
        row.scrollTop = row.scrollHeight;
        row.scrollLeft = row.scrollWidth;
        const lastBox = box(last);
        const reached = lastBox.bottom <= bubble.bottom + 0.5 && lastBox.y >= bubble.y - 0.5 &&
            lastBox.right <= bubble.right + 0.5 && lastBox.x >= bubble.x - 0.5;
        const rowBox = box(row);
        row.scrollTop = 0;
        row.scrollLeft = 0;
        // How far the text reaches down, and how much air the button of the fold
        // keeps below itself and on its right: the button is tucked into the
        // corner of the bubble, and the two gaps are meant to be the same air.
        const buttonBox = button ? box(button) : null;
        const under = row ? rowBox.y : bubble.bottom - 8;
        return {
            textH: Math.round(box(text).h),
            textGap: Math.round(under - box(text).bottom),
            fade: (getComputedStyle(text).maskImage || 'none') !== 'none',
            gaps: buttonBox ? { bottom: Math.round(bubble.bottom - buttonBox.bottom),
                right: Math.round(bubble.right - buttonBox.right) } : null,
            textShown: text.textContent.trim().length > 0 && box(text).h > 0,
            firstInside: inside(chips[0], bubble),
            rowInside: inside(row, bubble),
            rowVisible: Math.round(Math.min(rowBox.bottom, bubble.bottom) - Math.max(rowBox.y, bubble.y)),
            buttonInside: !button || box(button).bottom <= bubble.bottom + 0.5,
            reachable: reached,
            scrollable: row.scrollHeight > row.clientHeight + 1 || row.scrollWidth > row.clientWidth + 1,
            bubbleScrolls: article.scrollHeight > article.clientHeight + 1,
            count: chips.length,
            long: article.hasAttribute('data-prompt-long'),
            foldHidden: fold.hidden,
            where: { bubble: bubble.y + '-' + bubble.bottom, row: rowBox.y + '-' + rowBox.bottom,
                last: lastBox.y + '-' + lastBox.bottom, textH: box(text).h,
                rowScroll: row.scrollWidth + '/' + row.clientWidth + 'x' + row.scrollHeight + '/' + row.clientHeight }
        };
    };
    const geometry = [];
    for (const count of [1, 2, 4, 10]) {
        for (const long of [false, true]) {
            const id = 90 + geometry.length;
            const display = long ? longText : 'Guarda';
            receive({ type: 'append', id, role: 'user', text: display + nl + nl + blockText, display,
                images: pictureRow(count), files: [] });
            const article = await folded(id);
            geometry.push(Object.assign({ count, long }, measure(article)));
        }
    }
    // The last of them with its prompt open: the bubble itself scrolls, and the
    // row of thumbnails is shown whole inside it.
    const opened = [...document.querySelectorAll('#messages article[data-role="user"]')].slice(-1)[0];
    opened.querySelector('.prompt-toggle').click();
    await until('the prompt open', () => opened.classList.contains('prompt-expanded'));
    opened.scrollTop = opened.scrollHeight;
    // The bubble of an open prompt is what scrolls, and a bubble short enough
    // to hold its own answer has nothing to scroll: either way it ends at the
    // last thing it has room for, which is what the measure below looks for.
    await until('the open prompt scrolled down', () => opened.scrollTop > 0 ||
        opened.scrollTop + opened.clientHeight >= opened.scrollHeight - 1);
    report.geometry = { cases: geometry, expanded: measure(opened),
        expandedClass: opened.classList.contains('prompt-expanded') };
    // A row of thumbnails is never painted over the answer that follows the
    // prompt: that is where the chips used to land, below the bubble's edge.
    receive({ type: 'append', id: 99, role: 'assistant', text: 'The answer under the prompt with ten pictures.' });
    const reply = await shown(99);
    opened.scrollTop = 0;
    report.geometry.overlap = { bubbleBottom: Math.round(box(opened).bottom), replyTop: Math.round(box(reply).y) };

    // The host cuts a list of files to the room the message has left, and the
    // panel says so: a file thrown away for the limit is a file the user would
    // otherwise think he sent. The + button asks with that room as well.
    await removeAll();
    window.__dialog = Array.from({ length: 24 }, (unused, i) => '/Users/you/project/p' + i + '.png');
    clearNotice();
    $('files').click();
    await until('the files of the dialog', () => chips().length === 10);
    report.limit = { chips: chips().length, notice: $('notice').textContent,
        room: (posted('files').slice(-1)[0] || {}).room ?? null };
    // Eight chips already there: the + asks for the two places that are left.
    for (const chip of chips().slice(8)) chip.querySelector('.chip-remove').click();
    await until('eight chips left in the message', () => chips().length === 8);
    clearNotice();
    window.__dialog = Array.from({ length: 24 }, (unused, i) => '/Users/you/project/q' + i + '.png');
    $('files').click();
    await until('the two files that still fit', () => chips().length === 10);
    report.limit.afterEight = { chips: chips().length, notice: $('notice').textContent,
        room: (posted('files').slice(-1)[0] || {}).room ?? null };
    // A full message and a drop on top of it: nothing lands, and that is said.
    clearNotice();
    alt('resourceurls', JSON.stringify(['file:///Users/you/project/one.md', 'file:///Users/you/project/two.md']));
    await until('the notice of a message already full', () => $('notice').textContent.length > 0);
    report.limit.full = { chips: chips().length, notice: $('notice').textContent,
        room: (posted('attachPaths').slice(-1)[0] || {}).room ?? null };
    finish();
}
main().catch(e => { report.error = String((e && e.stack) || e); finish(); });
})()</script>`;
    const bodyClass = theme.startsWith('vscode-') ? theme : 'vscode-' + theme;
    return panelHtml(vscode, webview, media, language, 'auto')
        .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
        .replace('<body ', '<body class="' + bodyClass + '" ')
        .replace(/<script type="module" src="([^"]+)"><\/script>/, () => '<script>' + fs.readFileSync(path.join(root, 'media/panel.js'), 'utf8') + '</script>')
        .replace(/<link rel="stylesheet" href="([^"]+)">/, () => '<style>' + fs.readFileSync(path.join(root, 'media/panel.css'), 'utf8') + '</style>')
        .replace('</head>', tokens + (width && width < 500 ? narrow(width) : '') + mock + '</head>')
        .replace('</body>', driver ? '<script>window.__stopAt = ' + JSON.stringify(process.env.STOP_AT || 'end') + ';window.__flowMode = ' + JSON.stringify(flow) + ';window.__toolRowsMode = ' + JSON.stringify(toolRows) + ';</script>' + driverScript + '</body>' : '</body>');
}

// The bars are hidden by default, which is also how the harness hides a row of
// thumbnails that gives its room to a bar: on a Mac with a mouse connected, or
// with "Show scroll bars: Always", the bar is drawn and takes its eleven pixels
// out of the row instead of out of the bubble. `scrollbars: true` asks for the
// drawn ones, the wide kind that occupy the layout instead of floating over it.
const barsOf = options => options.scrollbars
    ? ['--disable-features=OverlayScrollbar'] : ['--hide-scrollbars'];

function run(options) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-ui-'));
    const file = path.join(dir, 'panel.html');
    fs.writeFileSync(file, page(options));
    const args = ['--headless=new', '--disable-gpu', ...barsOf(options), '--force-device-scale-factor=2',
        // The virtual time is the page's clock: the harness finishes when the
        // measures are taken, but Chrome only dumps the report when that clock
        // runs out, so a budget too small loses the report of a slow page.
        '--window-size=' + Math.max(options.width, 500) + ',' + (options.height || 860), '--virtual-time-budget=' + (options.budget || 12000),
        '--allow-file-access-from-files', '--user-data-dir=' + path.join(dir, 'profile')];
    if (options.shot) args.push('--screenshot=' + options.shot);
    // Chrome writes the report into the DOM it dumps and then its own teardown
    // decides the code it leaves behind: on a loaded machine that teardown can
    // fire before Chrome is done, and the dump is there all the same. The
    // report is the witness, not the code; a page that really never answered
    // has no report to find, and says so below.
    let dumped = '';
    try {
        dumped = execFileSync(chrome, [...args.filter(arg => !arg.startsWith('--screenshot')), '--dump-dom', pathToFileURL(file).href],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) { dumped = String((e && e.stdout) || ''); }
    const found = [...dumped.matchAll(/<pre id="report">([^<]*)<\/pre>/g)];
    const report = found.length ? JSON.parse(found[found.length - 1][1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')) : { error: 'no report' };
    if (options.shot) execFileSync(chrome, [...args, pathToFileURL(file).href], { stdio: 'ignore' });
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch (e) { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 30, maxRetryTime: 4000 }); }
    return report;
}

// A live page over the DevTools protocol: real mouse and keyboard events, which
// is the only way to see a click that the panel pulls out from under the cursor.
async function connectCdp(port) {
    const url = 'http://127.0.0.1:' + port + '/json/list';
    let target = null;
    for (let tries = 0; tries < 60 && !target; tries++) {
        await new Promise(done => setTimeout(done, 100));
        try {
            const list = await (await fetch(url)).json();
            target = list.find(item => item.type === 'page' && item.webSocketDebuggerUrl);
        } catch (e) { /* Chrome is still answering the first time */ }
    }
    if (!target) throw Error('no DevTools target on port ' + port);
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    let id = 0;
    const waiting = new Map();
    socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (waiting.has(message.id)) { waiting.get(message.id)(message); waiting.delete(message.id); }
    };
    return (method, params = {}) => new Promise((done, fail) => {
        const number = ++id;
        waiting.set(number, message => message.error ? fail(Error(method + ': ' + message.error.message)) : done(message.result));
        socket.send(JSON.stringify({ id: number, method, params }));
    });
}

async function withPage(options, fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-cdp-'));
    const file = path.join(dir, 'panel.html');
    fs.writeFileSync(file, page(Object.assign({ driver: false }, options)));
    // Chrome is asked for a port it finds free itself: ten of these running at
    // once, as the panel suite does when two of them share a machine, is more
    // than a port chosen from the process number can promise to itself.
    const child = spawn(chrome, ['--headless=new', '--disable-gpu', ...barsOf(options), '--force-device-scale-factor=2',
        '--window-size=' + Math.max(options.width, 500) + ',' + (options.height || 860), '--allow-file-access-from-files',
        '--remote-debugging-port=0', '--user-data-dir=' + path.join(dir, 'profile'), pathToFileURL(file).href],
        { stdio: ['ignore', 'ignore', 'pipe'] });
    let logs = '';
    child.stderr.on('data', chunk => { logs += chunk; });
    const port = await new Promise((done, fail) => {
        const asked = setInterval(() => {
            const found = /ws:\/\/127\.0\.0\.1:(\d+)\/devtools\//.exec(logs);
            if (!found) return;
            clearInterval(asked); clearTimeout(never); done(found[1]);
        }, 40);
        const never = setTimeout(() => {
            clearInterval(asked);
            fail(Error('no DevTools port in ' + JSON.stringify(logs.slice(0, 200))));
        }, 20000);
    }).catch(e => { child.kill(); throw e; });
    const send = await connectCdp(port).catch(e => { child.kill(); throw e; });
    const sleep = ms => new Promise(done => setTimeout(done, ms));
    const view = {
        evaluate: async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value,
        rect: async expression => (await send('Runtime.evaluate', { expression: '(() => { const r = ' + expression + '.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()', returnByValue: true })).result.value,
        // The actions of a row only show on hover, so a click has to move the
        // pointer there first: without it the hit test walks past a control
        // that is still invisible. The button is also held down for the time a
        // hand holds it, because a press and release in the same tick answers
        // every time, whether the page is right or wrong.
        click: async (x, y) => {
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
            await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
            await sleep(90);
            await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        },
        // A wheel of an ordinary mouse, with the pointer over the page: the
        // only way to ask a page what it does with a scroll wheel, because a
        // wheel built on the element itself says nothing about the scroll a
        // browser would have done on its own, or about who answers it.
        wheel: async (x, y, deltaY, deltaX = 0) => {
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
            await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY });
        },
        key: async key => {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key });
        },
        // A live page has no virtual clock to run out, but it has the same
        // trouble the driver has: a measure taken before the page answered is
        // a measure of nothing at all. Wait for the thing the measure reads,
        // and say what never arrived instead of reading a null.
        waitFor: async (what, expression, ms) => {
            for (let left = ms || 10000; left > 0; left -= 60) {
                const answer = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
                if ((answer.result || {}).value) return true;
                await sleep(60);
            }
            throw Error('the page never answered with ' + what);
        },
        sleep, send
    };;
    // Two frames of the page: the input it was handed has been answered, and
    // the page has drawn what it answers with. The honest moment to read a
    // state that a click, a key or a paste is meant to have changed.
    view.settled = () => view.evaluate('(() => { window.__frames = 0;' +
        ' requestAnimationFrame(() => requestAnimationFrame(() => { window.__frames = 2; })); return true; })()')
        .then(() => view.waitFor('two frames of the page', 'window.__frames === 2'));
    try {
        return await fn(view);
    } finally {
        // Chrome is told to go and the profile is left behind: on a loaded
        // machine Chrome can still be writing into it when the removal asks
        // for it, and a directory it is not done with is not a failure of the
        // page, only a moment too early.
        child.kill();
        await sleep(120);
        try { fs.rmSync(dir, { recursive: true, force: true }); }
        catch (e) { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 30, maxRetryTime: 4000 }); }
    }
}

if (require.main === module) {
    const languages = process.env.LANGUAGE ? process.env.LANGUAGE.split(',') : ['en', 'it'];
    const theme = process.env.THEME || 'dark';
    const widths = (process.env.WIDTH || '460').split(',').map(Number);
    const height = Number(process.env.HEIGHT || 860);
    const changes = Number(process.env.CHANGES || 3);
    const shots = process.argv.includes('--shots');
    const out = path.resolve(process.env.SHOTS || path.join(root, 'dist', 'panel-ui'));
    fs.mkdirSync(out, { recursive: true });
    const stops = process.env.STOP_AT ? process.env.STOP_AT.split(',') : shots ? ['changes', 'menu', 'editing', 'end'] : ['end'];
    for (const language of languages) for (const width of widths) for (const stop of stops) {
        process.env.STOP_AT = stop;
        const report = run({ language, theme, width, height, changes, shot: shots ? path.join(out, language + '-' + theme + '-' + width + (stop === 'end' ? '' : '-' + stop) + '.png') : '' });
        console.log('== ' + language + ' ' + theme + ' ' + width + 'x' + height + ' ' + stop);
        console.log(JSON.stringify(report, null, 1));
    }
}

module.exports = { run, page, themes, withPage };

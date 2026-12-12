'use strict';
// Measure the real sidebar in headless Chrome and check how the new surfaces
// behave: the chat list, its keyboard, the inline rename, the changes bar and
// the grouped options menu. Usage:
//   node scripts/panel-ui.js                 the report for both languages
//   node scripts/panel-ui.js --shots         also write the screenshots
//   LANGUAGE=it THEME=light WIDTH=280 STOP_AT=menu node scripts/panel-ui.js
// WIDTH accepts a comma separated list, SHOTS names the directory.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { panelHtml } = require('../src/panel');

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
const sync = {
    type: 'sync', scrollToEnd: true, dynamicRendering: false, maxResponseCharacters: 0,
    configured: true, model: 'deepseek', partial: false,
    state: {
        phase: 'ready', model: 'deepseek', mode: 'edit', selectedMode: 'edit', cwd: '/Users/you/projects/exporter',
        pid: 4242, canCancel: true, canQueue: true, chatId: 'chat-current', title: 'Refactor the export command', named: true, chats: 6,
        usage: { used: 7310, capacity: 16384, metrics: { stage: 'finished', round: 2, prompt: 6890, cached: 6120, generated: 420, generationTps: 21.4, prefillTps: 310 } }
    },
    activity: { kind: 'idle', summary: { duration: 48200, firstOutput: 1400, tools: 3, tokens: 812 } },
    system: { pressure: 'normal', ram: 64 * 2 ** 30, footprint: 41.3 * 2 ** 30, read: 0, firstRead: 0, swap: 0, swapStart: 0, readRate: 0, thermal: 'nominal' },
    messages: [
        { id: 1, role: 'user', text: 'Add a --json flag to the export command and document it.' },
        { id: 2, role: 'assistant', text: 'I added a `--json` flag to the export command.\n\n- `src/commands/export.js:18` parses the flag\n- `src/format/json.js` is a new formatter\n\nAll **42 tests** pass.' }
    ],
    changes: [
        { relativePath: 'docs/cli.md', kind: 'modified', added: 9, removed: 1 },
        { relativePath: 'src/commands/export.js', kind: 'modified', added: 4, removed: 1 },
        { relativePath: 'src/format/json.js', kind: 'created', added: 7, removed: 0 }
    ]
};

// Headless Chrome will not open a window narrower than 500 px, so a narrow
// sidebar is simulated by constraining the document. The two popovers measure
// themselves against the viewport, and those lengths get the same width.
function narrow(width) {
    return '<style>html{width:' + width + 'px}#tools .actions{width:min(240px,94%)}' +
        '#history-pop{width:min(330px,calc(100% - 16px))}#tuning-dialog{width:min(340px,calc(100% - 16px))}</style>';
}

function page({ language, theme, width = 0 }) {
    const vscode = { Uri: { joinPath: (base, name) => base + '/' + name } };
    const webview = { cspSource: 'file:', asWebviewUri: uri => ({ toString: () => String(uri) }) };
    const media = pathToFileURL(path.join(root, 'media')).href;
    const tokens = '<style>:root{' + Object.entries(themes[theme]).map(([k, v]) => '--vscode-' + k + ':' + v + ';').join('') + '}</style>';
    const mock = `<script>
const chats = ${JSON.stringify(chats())};
window.__posted = [];
window.acquireVsCodeApi = () => {
    let first = true;
    const send = data => window.dispatchEvent(new MessageEvent('message', { data }));
    return { getState: () => ({}), setState() {}, postMessage(m) {
        window.__posted.push(m);
        if (m.type === 'ready' && first) { first = false; setTimeout(() => send(${JSON.stringify(sync)}), 0); }
        if (m.type === 'history' && !m.id) setTimeout(() => send({ type: 'historyList', items: chats.map(({ id, title, time, model }) => ({ id, title, time, model })), chatId: 'chat-current' }), 0);
    } };
};</script>`;
    const driver = `<script>(function () {
const $ = id => document.getElementById(id);
const wait = ms => new Promise(done => setTimeout(done, ms));
const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) }; };
const style = (el, prop) => getComputedStyle(el)[prop];
const posted = type => window.__posted.filter(m => m.type === type);
const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const report = {};
function finish() {
    const pre = document.createElement('pre'); pre.id = 'report';
    document.body.append(pre); pre.textContent = JSON.stringify(report);
}
async function main() {
    const stopAt = window.__stopAt || 'end';
    await wait(120);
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
    const actions = document.querySelector('#tools .actions'), item = $('compact'), header = document.querySelector('.menu-header');
    report.menu = {
        popupH: box(actions).h, maxHeight: style(actions, 'maxHeight'), scrollable: actions.scrollHeight > actions.clientHeight,
        itemH: box(item).h, itemBg: style(item, 'backgroundColor'), headerOpacity: style(header, 'opacity'),
        groups: document.querySelectorAll('#tools .actions .menu-group').length, headers: [...document.querySelectorAll('.menu-header')].map(el => el.textContent)
    };
    $('tools').open = false; await wait(10);
    if (stopAt === 'menu') { $('tools').open = true; await wait(20); return finish(); }
    $('history').click(); await wait(40);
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
    $('history').click(); await wait(40);
    if (stopAt === 'history') return finish();
    const row = $(report.beforeEnter);
    row.querySelector('.history-actions button').click(); await wait(20);
    const editor = row.querySelector('.history-edit');
    report.editing = !!editor;
    report.editorOutline = editor ? style(editor, 'outlineWidth') : 'none';
    if (editor) { editor.value = 'Renamed chat'; key(editor, 'Enter'); await wait(30); }
    report.renamed = posted('renameChat').slice(-1)[0] || null;
    const before = posted('renameChat').length;
    const row2 = document.querySelector('.history-row');
    row2.querySelector('.history-actions button').click(); await wait(20);
    const editor2 = row2.querySelector('.history-edit');
    if (editor2) { editor2.value = 'Not this one'; key(editor2, 'Escape'); await wait(30); }
    report.cancelled = posted('renameChat').length === before;
    report.popoverStillOpen = !$('history-pop').hidden;
    report.editGone = !document.querySelector('.history-edit');
    $('history-search').value = 'export'; $('history-search').dispatchEvent(new Event('input')); await wait(20);
    report.filtered = document.querySelectorAll('.history-row').length;
    report.clearVisible = !$('history-clear').hidden;
    $('history-clear').click(); await wait(20);
    report.afterClear = document.querySelectorAll('.history-row').length;
    finish();
}
main().catch(e => { report.error = String((e && e.stack) || e); finish(); });
})()</script>`;
    return panelHtml(vscode, webview, media, language, 'auto')
        .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
        .replace(/<script type="module" src="([^"]+)"><\/script>/, () => '<script>' + fs.readFileSync(path.join(root, 'media/panel.js'), 'utf8') + '</script>')
        .replace(/<link rel="stylesheet" href="([^"]+)">/, () => '<style>' + fs.readFileSync(path.join(root, 'media/panel.css'), 'utf8') + '</style>')
        .replace('</head>', tokens + (width && width < 500 ? narrow(width) : '') + mock + '</head>')
        .replace('</body>', '<script>window.__stopAt = ' + JSON.stringify(process.env.STOP_AT || 'end') + ';</script>' + driver + '</body>');
}

function run(options) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-ui-'));
    const file = path.join(dir, 'panel.html');
    fs.writeFileSync(file, page(options));
    const args = ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2',
        '--window-size=' + Math.max(options.width, 500) + ',' + (options.height || 860), '--virtual-time-budget=6000',
        '--allow-file-access-from-files', '--user-data-dir=' + path.join(dir, 'profile')];
    if (options.shot) args.push('--screenshot=' + options.shot);
    const dumped = execFileSync(chrome, [...args.filter(arg => !arg.startsWith('--screenshot')), '--dump-dom', pathToFileURL(file).href],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const found = [...dumped.matchAll(/<pre id="report">([^<]*)<\/pre>/g)];
    const report = found.length ? JSON.parse(found[found.length - 1][1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')) : { error: 'no report' };
    if (options.shot) execFileSync(chrome, [...args, pathToFileURL(file).href], { stdio: 'ignore' });
    fs.rmSync(dir, { recursive: true, force: true });
    return report;
}

if (require.main === module) {
    const languages = process.env.LANGUAGE ? process.env.LANGUAGE.split(',') : ['en', 'it'];
    const theme = process.env.THEME || 'dark';
    const widths = (process.env.WIDTH || '460').split(',').map(Number);
    const shots = process.argv.includes('--shots');
    const out = path.resolve(process.env.SHOTS || path.join(root, 'dist', 'panel-ui'));
    fs.mkdirSync(out, { recursive: true });
    const stops = process.env.STOP_AT ? [process.env.STOP_AT] : shots ? ['changes', 'menu', 'end'] : ['end'];
    for (const language of languages) for (const width of widths) for (const stop of stops) {
        process.env.STOP_AT = stop;
        const report = run({ language, theme, width, shot: shots ? path.join(out, language + '-' + theme + '-' + width + (stop === 'end' ? '' : '-' + stop) + '.png') : '' });
        console.log('== ' + language + ' ' + theme + ' ' + width + 'px ' + stop);
        console.log(JSON.stringify(report, null, 1));
    }
}

module.exports = { run, page, themes };

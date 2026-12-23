'use strict';
// Render the real sidebar webview (panel.js, media/panel.js, media/panel.css)
// with VS Code's Dark Modern colours and a sample conversation, then capture
// it with headless Chrome. Usage: node scripts/screenshot.js [out.png]
// COMPACT=1 leaves the code block out of the reply; LONG_THINK=1 makes the reasoning long.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { panelHtml } = require('../src/panel');

const root = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'dist', 'panel.png'));
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const theme = {
  'font-family': '-apple-system, BlinkMacSystemFont, sans-serif', 'font-size': '13px',
  'editor-font-family': 'Menlo, monospace', 'editor-font-size': '12px',
  'foreground': '#cccccc', 'sideBar-background': '#181818', 'sideBar-foreground': '#cccccc',
  'sideBarSectionHeader-border': '#2b2b2b', 'panel-border': '#2b2b2b', 'descriptionForeground': '#9d9d9d',
  'button-background': '#0078d4', 'button-foreground': '#ffffff', 'button-hoverBackground': '#026ec1',
  'button-secondaryBackground': '#313131', 'button-secondaryForeground': '#cccccc', 'button-secondaryHoverBackground': '#3c3c3c',
  'dropdown-background': '#313131', 'dropdown-border': '#3c3c3c', 'dropdown-foreground': '#cccccc',
  'input-background': '#313131', 'input-border': '#3c3c3c', 'input-foreground': '#cccccc', 'input-placeholderForeground': '#989898',
  'focusBorder': '#0078d4', 'progressBar-background': '#0078d4', 'errorForeground': '#f85149', 'editorWarning-foreground': '#cca700',
  'testing-iconPassed': '#73c991', 'charts-green': '#89d185', 'textBlockQuote-border': '#616161', 'textCodeBlock-background': '#2b2b2b',
  'textLink-foreground': '#4daafc', 'textLink-activeForeground': '#4daafc', 'toolbar-hoverBackground': '#5a5d5e50',
  'editorHoverWidget-background': '#202020', 'editorHoverWidget-border': '#454545', 'editorHoverWidget-foreground': '#cccccc',
  'editorWidget-background': '#202020', 'editorWidget-border': '#313131', 'menu-background': '#1f1f1f',
  'debugTokenExpression-boolean': '#4e94ce', 'debugTokenExpression-string': '#ce9178', 'debugTokenExpression-number': '#b5cea8',
  'symbolIcon-functionForeground': '#b180d7', 'gitDecoration-addedResourceForeground': '#81b88b', 'gitDecoration-deletedResourceForeground': '#c74e39',
  'gitDecoration-modifiedResourceForeground': '#e2c08d', 'gitDecoration-untrackedResourceForeground': '#73c991',
  'list-activeSelectionBackground': '#04395e', 'list-activeSelectionForeground': '#ffffff', 'widget-shadow': '#0000005c'
};

const E = event => '\x1b]7770;' + event + '\x07';
const live = ['live', 'pressure', 'hot'].includes(process.env.SCENARIO);
const work = E('events') + E('think') + (process.env.COMPACT ? 'Read export.js, add the branch, run the tests.\n' : 'The flag belongs in src/commands/export.js. I will read it, add the branch, then run the tests.\n').repeat(process.env.LONG_THINK ? 80 : 1) + E('/think') +
  '🛠️ Reading src/commands/export.js 1:200...\n' + E('run 1 read') + E('done 1') +
  // COMPACT (the README hero) keeps the edit to one change, so the whole turn
  // fits under the pinned prompt.
  '🛠️ edit src/commands/export.js\n' + (process.env.COMPACT ? '- // TODO: support more formats\n+ if (options.json) return writeJson();\n'
    : '- if (options.csv) {\n+ if (options.json) {\n+   return writeJson(records, output);\n+ }\n+ if (options.csv) {\n') + E('run 1 edit') + E('done 1') +
  '🛠️ $ npm test\n' + E('run 1 bash') + 'ok 42 tests passed\n' + (live ? '' : E('done 1'));
const reply = [
  'I added a `--json` flag to the export command.',
  '',
  '## Changes',
  // The hero's panel is short: one line per change keeps the turn in view.
  process.env.COMPACT ? '- `src/commands/export.js:18` parses the flag' : '- `src/commands/export.js:18` parses the flag and selects the formatter',
  process.env.COMPACT ? '- `src/format/json.js` writes one object per record' : '- `src/format/json.js` is a new formatter that writes one object per record',
  '- `docs/cli.md` documents the flag with an example',
  '',
  ...(process.env.COMPACT ? [] : ['```js',
    '// One JSON object per line',
    'if (options.json) {',
    "  return writeJson(records, output, { indent: 0 });",
    '}',
    '```',
    '']),
  'All **42 tests** pass. Run `npm test` to check them again.'
].join('\n');

const now = Date.now();
const sync = {
  activity: live ? { kind: 'tool', label: '$ npm test', since: now - 4000, turnStarted: now - 27000 }
    : { kind: 'idle', summary: { duration: 48200, firstOutput: 1400, tools: 3, tokens: 812 } },
  system: { pressure: process.env.SCENARIO === 'pressure' ? 'warning' : 'normal', ram: 64 * 2 ** 30, footprint: (process.env.SCENARIO === 'pressure' ? 58.2 : 41.3) * 2 ** 30, read: 0, firstRead: 0, swap: 0, swapStart: 0, readRate: live ? 1.4 * 2 ** 30 : 0, thermal: process.env.SCENARIO === 'hot' ? 'serious' : 'nominal' },
  configured: true, type: 'sync', scrollToEnd: true, dynamicRendering: false, maxResponseCharacters: 0, model: 'deepseek', partial: false,
  state: { phase: live ? 'busy' : 'ready', model: 'deepseek', mode: 'edit', selectedMode: 'edit', cwd: '/Users/you/projects/exporter', pid: 4242,
    canCancel: true, canQueue: true,
    usage: { used: 7310, capacity: 16384, metrics: { stage: 'finished', round: 2, prompt: 6890, cached: 6120, generated: 420, generationTps: 21.4, prefillTps: 310 } } },
  messages: [
    { id: 1, role: 'user', text: 'Add a --json flag to the export command and document it.' },
    { id: 2, role: 'assistant', text: work + (live ? '' : reply) }
  ],
  changes: [
    { relativePath: 'docs/cli.md', kind: 'modified', added: 9, removed: 1 },
    { relativePath: 'src/commands/export.js', kind: 'modified', added: 4, removed: 1 },
    { relativePath: 'src/format/json.js', kind: 'created', added: 7, removed: 0 }
  ]
};

// SCENARIO=load: a model that starts in an empty chat, at the STAGE (1 to 5).
if (process.env.SCENARIO === 'load') Object.assign(sync, { messages: [], changes: [], state: { phase: 'loading', model: 'deepseek' },
  system: { ...sync.system, pressure: 'normal', read: 12.3 * 2 ** 30, firstRead: 0 },
  activity: { kind: 'loading', stage: Number(process.env.STAGE || 2), label: 'Metal device Apple M1 Max', since: Date.now() - 8000, usual: 21000 } });
// SCENARIO=setup: first launch, before any path is configured. AGENT=1 and
// MODEL=1 mark those steps of the setup as done.
if (process.env.SCENARIO === 'setup') Object.assign(sync, { setup: { agent: !!process.env.AGENT, models: { deepseek: !!process.env.MODEL } }, messages: [], changes: [], system: undefined, activity: undefined, state: { phase: 'stopped' } });

const media = pathToFileURL(path.join(root, 'media')).href;
const vscode = { Uri: { joinPath: (base, name) => base + '/' + name } };
const webview = { cspSource: 'file:', asWebviewUri: uri => uri };
let html = panelHtml(vscode, webview, media, 'en', 'auto').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
const css = ':root{' + Object.entries(theme).map(([k, v]) => '--vscode-' + k + ':' + v).join(';') + '}';
const mock = `<style>${css}</style><script>
window.acquireVsCodeApi = () => ({
  getState: () => ({ review: ${!process.env.COMPACT} }), setState() {},
  postMessage(m) { (window.__posted ||= []).push(m.type); if (m.type === 'ready') setTimeout(() => window.postMessage(${JSON.stringify(sync)}, '*'), 0);${process.env.OPEN_TOOLS ? " setTimeout(() => document.querySelectorAll('details').forEach(d => d.open = true), 200);" : ''} }
});</script>`;
html = html.replace('</head>', mock + '</head>');

/** Write the panel page into `dir` and return its path. */
function writePanel(dir) {
  const page = path.join(dir, 'panel.html');
  fs.writeFileSync(page, html);
  return page;
}
module.exports = { writePanel, chrome };
if (require.main !== module) return;

fs.mkdirSync(path.dirname(out), { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-shot-'));
try {
  const page = writePanel(dir);
  execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2',
    '--window-size=520,860', '--virtual-time-budget=3000', '--allow-file-access-from-files',
    '--user-data-dir=' + path.join(dir, 'profile'), '--screenshot=' + out, pathToFileURL(page).href], { stdio: 'ignore' });
  console.log(out);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

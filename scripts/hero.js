'use strict';
// Render the README hero: the Proxima mark above a VS Code window with the
// multi-diff editor of a turn and the real Proxima panel in the secondary
// sidebar. Usage: node scripts/hero.js [out.png]

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
process.env.COMPACT = '1';
const { writePanel, chrome } = require('./screenshot');

const root = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'media', 'hero.png'));
const media = pathToFileURL(path.join(root, 'media')).href;

// One file of the multi-diff editor: [kind, old line, new line, code].
const files = [
  { name: 'export.js', dir: 'src/commands', added: 4, removed: 1, lines: [
    [' ', 1, 1, "import { writeCsv } from '../format/csv.js';"],
    ['+', 0, 2, "import { writeJson } from '../format/json.js';"],
    [' ', 2, 3, ''],
    [' ', 3, 4, 'export async function exportRecords(records, output, options) {'],
    ['-', 4, 0, '  // TODO: support more formats'],
    ['+', 0, 5, '  if (options.json) {'],
    ['+', 0, 6, '    return writeJson(records, output, { indent: 0 });'],
    ['+', 0, 7, '  }'],
    [' ', 5, 8, '  if (options.csv) {'],
    [' ', 6, 9, '    return writeCsv(records, output);'],
    [' ', 7, 10, '  }']
  ] },
  { name: 'json.js', dir: 'src/format', added: 7, removed: 0, lines: [
    ['+', 0, 1, '// Write one JSON object per line (JSON Lines).'],
    ['+', 0, 2, 'export async function writeJson(records, output, { indent = 0 } = {}) {'],
    ['+', 0, 3, '  for (const record of records) {'],
    ['+', 0, 4, '    await output.write(JSON.stringify(record, null, indent) + "\\n");'],
    ['+', 0, 5, '  }'],
    ['+', 0, 6, '  return records.length;'],
    ['+', 0, 7, '}']
  ] },
  { name: 'cli.md', dir: 'docs', badge: 'MD', added: 9, removed: 1, lines: [
    [' ', 14, 14, '## export'],
    [' ', 15, 15, ''],
    ['-', 16, 0, 'Writes the records as CSV.'],
    ['+', 0, 16, 'Writes the records as CSV, or as JSON Lines with `--json`.'],
    ['+', 0, 17, ''],
    ['+', 0, 18, '    exporter export --json > records.jsonl'],
    [' ', 17, 19, ''],
    [' ', 18, 20, '## import'],
    [' ', 19, 21, ''],
    [' ', 20, 22, 'Reads records from a CSV file and validates every row.']
  ] }
];

const icon = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
// Deterministic star field.
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const diffRows = file => file.lines.map(([kind, before, after, code]) =>
  `<div class="row ${kind === '+' ? 'add' : kind === '-' ? 'del' : ''}"><span class="num">${before || ''}</span><span class="num">${after || ''}</span><span class="sign">${kind.trim()}</span><code class="hl">${escape(code)}</code></div>`).join('');
const sections = files.map(file => `
  <div class="file">
    <div class="file-head"><span class="chev">⌄</span><span class="badge ${file.badge ? 'md' : ''}">${file.badge || 'JS'}</span><b>${file.name}</b><span class="dim">${file.dir}</span><span class="stat"><i class="plus">+${file.added}</i> <i class="minus">−${file.removed}</i></span></div>
    ${diffRows(file)}
  </div>`).join('');

const glyph = `<svg viewBox="0 0 24 24" width="16" height="16"><mask id="g"><rect width="24" height="24" fill="#fff"/><circle cx="15.9" cy="5.1" r="2.7"/></mask><path d="M7 4.2V20.6M12.2 4.2a4.9 4.9 0 1 1 0 9.8a4.9 4.9 0 1 1 0-9.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" mask="url(#g)"/><circle cx="12.2" cy="9.1" r="1.45" fill="currentColor"/><circle cx="15.9" cy="5.1" r="1.45" fill="currentColor"/></svg>`;

const page = (panel) => `<!doctype html><html><head><meta charset="utf-8">
<script src="${media}/highlight.js"></script>
<style>
*{box-sizing:border-box;margin:0}
html,body{width:1280px;height:1110px;background:transparent;overflow:hidden}
body{font:13px -apple-system,BlinkMacSystemFont,sans-serif;color:#cccccc}
.canvas{position:absolute;inset:0;border-radius:28px;overflow:hidden;
  background:radial-gradient(60% 50% at 50% 8%,#2a1844 0%,transparent 70%),radial-gradient(45% 40% at 12% 92%,rgba(122,46,140,.45),transparent 70%),radial-gradient(40% 35% at 92% 20%,rgba(208,68,58,.28),transparent 70%),#07050d}
.sky{position:absolute;inset:0}
.brand{position:absolute;top:36px;left:0;right:0;display:flex;flex-direction:column;align-items:center}
.lockup{display:flex;align-items:center;gap:22px}
.lockup img{width:92px;height:92px;filter:drop-shadow(0 14px 30px rgba(0,0,0,.55))}
.word{font:600 84px/1 -apple-system,BlinkMacSystemFont,sans-serif;letter-spacing:-.045em;background:linear-gradient(#fff,#ffd3b8);-webkit-background-clip:text;color:transparent;padding-bottom:6px}
.tag{margin-top:16px;font-size:22px;color:#ffcfb0;letter-spacing:-.01em}
.caps{margin-top:10px;font-size:12px;font-weight:600;letter-spacing:.24em;color:#a99bbd}
.window{position:absolute;left:50px;right:50px;top:244px;bottom:44px;border-radius:12px;overflow:hidden;background:#1f1f1f;
  border:1px solid rgba(255,255,255,.14);box-shadow:0 50px 120px rgba(0,0,0,.65),0 0 0 1px rgba(0,0,0,.6),0 0 90px rgba(255,90,54,.10);display:grid;grid-template-rows:34px 1fr 22px}
.title{background:#181818;border-bottom:1px solid #2b2b2b;display:flex;align-items:center;justify-content:center;position:relative;color:#9d9d9d;font-size:12.5px}
.lights{position:absolute;left:14px;display:flex;gap:8px}.lights i{width:12px;height:12px;border-radius:50%;display:block}
.search{width:340px;height:22px;border:1px solid #3c3c3c;border-radius:6px;background:#242424;display:flex;align-items:center;justify-content:center;gap:6px}
.main{display:grid;grid-template-columns:48px 1fr 410px;min-height:0}
.activity{background:#181818;border-right:1px solid #2b2b2b;display:flex;flex-direction:column;align-items:center;padding-top:8px;gap:20px;color:#868686}
.activity svg{width:24px;height:24px}.activity .on{color:#d7d7d7;position:relative}
.activity .count{position:absolute;right:-7px;bottom:-5px;background:#0078d4;color:#fff;font-size:9px;border-radius:8px;padding:1px 4px;font-weight:600}
.editor{background:#1f1f1f;min-width:0;display:grid;grid-template-rows:35px 1fr;overflow:hidden}
.tabs{background:#181818;border-bottom:1px solid #2b2b2b;display:flex}
.tab{display:flex;align-items:center;gap:6px;padding:0 14px;border-right:1px solid #2b2b2b;color:#9d9d9d;font-size:12.5px}
.tab.active{background:#1f1f1f;color:#fff;border-top:1px solid #0078d4;margin-bottom:-1px}
.tab svg{width:14px;height:14px;color:#ff8a50}
.diff{overflow:hidden;padding:6px 0}
.file{margin-bottom:6px}
.file-head{display:flex;align-items:center;gap:7px;height:28px;padding:0 12px;background:#252526;border-top:1px solid #2b2b2b;border-bottom:1px solid #2b2b2b;font-size:12.5px}
.file-head b{font-weight:500;color:#e6e6e6}.dim{color:#8b8b8b}.chev{color:#9d9d9d;width:10px}
.badge{font:700 8px/1 Menlo,monospace;color:#1f1f1f;background:#e8c547;border-radius:2px;padding:2px 2px}.badge.md{background:#519aba}
.stat{margin-left:auto;font:12px Menlo,monospace}.stat i{font-style:normal}.plus{color:#81b88b}.minus{color:#c74e39}
.row{display:grid;grid-template-columns:34px 34px 18px 1fr;font:12px/19px Menlo,monospace;color:#d4d4d4;white-space:pre}
.row .num{color:#6e7681;text-align:right;padding-right:8px}.row .sign{color:#8b8b8b;text-align:center}
.row.add{background:rgba(46,160,67,.16)}.row.add .sign{color:#81b88b}.row.add code{background:transparent}
.row.del{background:rgba(248,81,73,.15)}.row.del .sign{color:#f85149}
code{font:inherit}
.hl .tok-k{color:#569cd6}.hl .tok-s{color:#ce9178}.hl .tok-n{color:#b5cea8}.hl .tok-f{color:#dcdcaa}.hl .tok-c{color:#6a9955;font-style:italic}
.side{background:#181818;border-left:1px solid #2b2b2b;display:grid;grid-template-rows:30px 1fr;min-height:0}
.side-head{display:flex;align-items:center;gap:7px;padding:0 12px;font-size:11px;font-weight:600;letter-spacing:.06em;color:#bbbbbb}
.side-head svg{color:#ff8a50}
iframe{border:0;width:410px;height:100%;display:block}
.status{background:#181818;border-top:1px solid #2b2b2b;display:flex;align-items:center;gap:14px;padding:0 10px;font-size:11.5px;color:#9d9d9d}
.status span{display:flex;align-items:center;gap:5px}.status svg{width:13px;height:13px}
.status .px{color:#d7d7d7}.status .right{margin-left:auto}
</style></head><body>
<div class="canvas">
<svg class="sky" viewBox="0 0 1280 1110"><g fill="none" stroke="#ffd9c2"><circle cx="640" cy="92" r="250" stroke-opacity=".07"/><circle cx="640" cy="92" r="250" stroke-opacity=".14" stroke-width="4" stroke-dasharray="1 25.2"/><circle cx="640" cy="92" r="420" stroke-opacity=".05" stroke-dasharray="4 7"/><circle cx="640" cy="92" r="620" stroke-opacity=".04"/></g>
<g fill="#fff">${Array.from({ length: 70 }, (_, i) => { const x = random() * 1280, y = random() * 230; if (x > 260 && x < 1020 && y > 20 && y < 215) return ''; return `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${[.6, .8, 1, 1.3][i % 4]}" opacity="${(.25 + (i % 5) * .12).toFixed(2)}"/>`; }).join('')}</g>
<circle cx="${640 + 420 * .866}" cy="${92 + 420 * .5}" r="3" fill="#ffd9c2" fill-opacity=".45"/><circle cx="${640 - 250 * .982}" cy="${92 - 250 * .187}" r="2.6" fill="#a9d2ff" fill-opacity=".7"/></svg>
<div class="brand"><div class="lockup"><img src="${media}/icon.svg" alt=""><div class="word">Proxima</div></div>
<div class="tag">A local coding agent for VS Code on Apple silicon</div>
<div class="caps">DEEPSEEK V4 FLASH · QWEN3.8 FLASH NEXT · SANDBOXED · 100% ON-DEVICE</div></div>
<div class="window">
  <div class="title"><div class="lights"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div>
    <div class="search">${icon('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>', 'width="12" height="12"')}exporter</div></div>
  <div class="main">
    <div class="activity">
      <span>${icon('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>')}</span>
      <span>${icon('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>')}</span>
      <span class="on">${icon('<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 4-6 3-11.5 7.5"/>')}<b class="count">3</b></span>
      <span>${icon('<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/><path d="M14 4h6v6"/>')}</span>
    </div>
    <div class="editor">
      <div class="tabs"><div class="tab active">${glyph} Proxima: 3 files changed</div><div class="tab">export.js</div></div>
      <div class="diff">${sections}</div>
    </div>
    <div class="side"><div class="side-head">${glyph}PROXIMA</div><iframe src="${pathToFileURL(panel).href}"></iframe></div>
  </div>
  <div class="status">
    <span>${icon('<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 4-6 3-11.5 7.5"/>')}main*</span>
    <span>${icon('<circle cx="12" cy="12" r="8"/><path d="m9 9 6 6M15 9l-6 6"/>')}0 ${icon('<path d="M12 4 3 20h18z"/><path d="M12 10v4"/>')}0</span>
    <span class="px">${icon('<rect x="5" y="8" width="14" height="10" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/>')}DeepSeek V4 Flash · Ready</span>
    <span class="right">Ln 6, Col 52</span><span>UTF-8</span><span>JavaScript</span>
  </div>
</div></div>
<script>document.querySelectorAll('.file:not(:last-child) code.hl').forEach(c => window.highlightCodeBlock(c, 'js'));</script>
</body></html>`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-hero-'));
try {
  const panel = writePanel(dir);
  const file = path.join(dir, 'hero.html');
  fs.writeFileSync(file, page(panel));
  execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2',
    '--default-background-color=00000000', '--window-size=1280,1110', '--virtual-time-budget=4000',
    '--allow-file-access-from-files', '--user-data-dir=' + path.join(dir, 'profile'), '--screenshot=' + out,
    pathToFileURL(file).href], { stdio: 'ignore' });
  console.log(out);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

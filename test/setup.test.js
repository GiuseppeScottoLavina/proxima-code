'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkSetup, isConfigured } = require('../src/setup');
const { parseSample } = require('../src/monitor');
const { lineStats } = require('../src/diffs');
const { answerText } = require('../src/activity');

const config = values => ({ get: key => values[key] });
const host = { platform: 'darwin', arch: 'arm64', memory: 64 * 1024 ** 3, sandbox: process.execPath };

test('setup check reports a complete companion installation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-setup-'));
  const agent = path.join(dir, 'proxima-agent');
  fs.writeFileSync(agent, 'binary +PROXIMA_CANCEL_SUPPORTED +PROXIMA_EVENTS_SUPPORTED', { mode: 0o755 });
  fs.mkdirSync(path.join(dir, 'metal'));
  fs.writeFileSync(path.join(dir, 'metal', 'dense.metal'), '');
  fs.writeFileSync(path.join(dir, 'q.gguf'), 'weights');
  const items = await checkSetup(config({ agentPath: agent, modelsDirectory: dir, qwenModel: 'q.gguf' }), { ...host, home: dir });
  const byLabel = Object.fromEntries(items.map(item => [item.label, item]));
  assert.equal(byLabel['Agent executable'].status, 'ok');
  assert.equal(byLabel['Panel-enabled agent'].status, 'ok');
  assert.equal(byLabel['Metal shaders'].status, 'ok');
  assert.equal(byLabel['Qwen3.8 Flash Next model'].status, 'ok');
  assert.equal(byLabel['DeepSeek V4 Flash model'].status, 'warn');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('setup check flags a missing agent and models', async () => {
  assert.equal(isConfigured(config({})), false);
  const items = await checkSetup(config({}), host);
  assert.equal(items.find(item => item.label === 'Agent executable').status, 'error');
  const stock = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-setup-'));
  const agent = path.join(stock, 'ds4-agent');
  fs.writeFileSync(agent, 'stock', { mode: 0o755 });
  const result = await checkSetup(config({ agentPath: agent }), host);
  assert.equal(result.find(item => item.label === 'Stock agent').status, 'warn');
  assert.equal(result.find(item => item.label === 'Metal shaders').status, 'error');
  assert.ok(result.filter(item => item.label.endsWith(' model')).every(item => item.status === 'error'));
  fs.rmSync(stock, { recursive: true, force: true });
});

test('monitor samples carry pressure, read rate and peaks', () => {
  const first = parseSample('1 1000 5000 0', undefined, 0);
  const second = parseSample('2 800 9000 100', first, 2000);
  assert.equal(second.pressure, 'warning');
  assert.equal(second.readRate, 2000);
  assert.equal(second.peak, 1000);
  assert.equal(second.read - second.firstRead, 4000);
  assert.equal(parseSample('garbage', first), undefined);
  const busy = parseSample('1 1 1 1 0 100', undefined, 0);
  assert.equal(parseSample('1 1 1 1 30 200', busy, 2000).throttledShare, 0.3);
  // Thermal state and Low Power Mode, added after the CPU times.
  assert.equal(busy.thermal, 'nominal');
  assert.equal(busy.lowPower, false);
  const hot = parseSample('1 1 1 1 30 200 2 1', busy, 2000);
  assert.equal(hot.thermal, 'serious');
  assert.equal(hot.lowPower, true);
  assert.equal(parseSample('1 1 1 1 30 200 3 0', hot, 4000).thermal, 'critical');
});

test('line stats count added and removed lines', () => {
  assert.deepEqual(lineStats('a\nb\nc\n', 'a\nB\nc\nd\n'), { added: 2, removed: 1 });
  assert.deepEqual(lineStats('', 'x\n'), { added: 1, removed: 0 });
  assert.deepEqual(lineStats('x\ny', ''), { added: 0, removed: 2 });
});

test('copied answers leave out reasoning and tools', () => {
  const E = event => '\x1b]7770;' + event + '\x07';
  const reply = E('events') + E('think') + 'hmm' + E('/think') + '🛠️ $ npm test\n' + E('run 1 bash') + 'ok\n' + E('done 1') + 'All good.\n';
  assert.equal(answerText(reply), 'All good.');
  assert.equal(answerText('🛠️ edit a.js\n- x\n+ y\nDone.'), 'Done.');
});

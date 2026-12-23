'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkSetup, isConfigured, setupSteps } = require('../src/setup');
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

test('setup check warns about a missing vision encoder instead of failing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-setup-'));
  const agent = path.join(dir, 'proxima-agent');
  fs.writeFileSync(agent, 'binary +PROXIMA_CANCEL_SUPPORTED', { mode: 0o755 });
  fs.mkdirSync(path.join(dir, 'metal'));
  fs.writeFileSync(path.join(dir, 'metal', 'dense.metal'), '');
  fs.writeFileSync(path.join(dir, 'q.gguf'), 'weights');
  const values = { agentPath: agent, modelsDirectory: dir, qwenModel: 'q.gguf' };
  const one = async extra => checkSetup(config({ ...values, ...extra }), { ...host, home: dir });
  const encoder = items => items.find(item => item.label === 'Qwen vision encoder');

  // Nothing was asked for and nothing is there: the model starts as it always
  // did, in text only, so the check says what to run and moves on.
  const absent = encoder(await one({}));
  assert.equal(absent.status, 'warn');
  assert.match(absent.detail, /download_model\.sh qwen38-vision/);
  assert.equal(absent.setting, 'qwenVisionModel');

  // The file the setup script would have left behind is found on its own.
  fs.writeFileSync(path.join(dir, 'mmproj-Qwen3.8-Flash-Next-Q8_0.gguf'), 'encoder');
  const found = encoder(await one({}));
  assert.equal(found.status, 'ok');
  assert.ok(found.detail.includes('mmproj-Qwen3.8-Flash-Next-Q8_0.gguf'), found.detail);

  // A name that points at nothing is a clear error, not a silent absence, and it
  // stays a warning: a model that cannot see images is still a working model.
  const wrong = encoder(await one({ qwenVisionModel: path.join(dir, 'nope.gguf') }));
  assert.equal(wrong.status, 'warn');
  assert.ok(wrong.detail.includes('was not found.'), wrong.detail);
  assert.ok(wrong.detail.includes('nope.gguf'), wrong.detail);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('the setup steps are done only when their files are on the disk', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-steps-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const agent = path.join(dir, 'proxima-agent');
  fs.writeFileSync(agent, '');
  fs.writeFileSync(path.join(dir, 'q.gguf'), '');
  assert.deepEqual(setupSteps(config({})), { agent: false, models: { qwen: false, deepseek: false, mistral: false } });
  assert.deepEqual(setupSteps(config({ agentPath: agent, modelsDirectory: dir, qwenModel: 'q.gguf', deepseekModel: 'gone.gguf', mistralModel: 'relative/no-dir' })),
    { agent: true, models: { qwen: true, deepseek: false, mistral: false } });
  assert.deepEqual(setupSteps(config({ agentPath: path.join(dir, 'gone') })).agent, false);
  assert.deepEqual(setupSteps(config({ launcherDirectory: dir })), { agent: true, models: {} });
});

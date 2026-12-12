const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

const call = (name, ...args) => vscode.commands.executeCommand('proxima.' + name, ...args);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// The extension host shares this `vscode` object with the extension, so a test
// can answer a picker or a modal without a human at the keyboard.
function stub(target, name, value) {
  const previous = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { value, configurable: true, writable: true });
  return () => { if (previous) Object.defineProperty(target, name, previous); };
}

function requireTempDirectory(dir) {
  const roots = [os.tmpdir(), '/tmp'].filter(fs.existsSync).map(p => fs.realpathSync(p));
  const actual = fs.realpathSync(dir);
  assert(roots.some(base => actual.startsWith(base + path.sep)),
    'The test requires a dedicated directory below the system temp directory');
  return actual;
}

async function waitFor(label, timeout, check) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  const status = await call('status', false);
  throw new Error(label + ' timed out (model=' + status.model + ', phase=' + status.phase + ')');
}

async function waitReady(model, timeout, matches = () => true) {
  return waitFor('Ready ' + model, timeout, async () => {
    const s = await call('status', false);
    if (s.phase === 'error') throw new Error('Agent error while waiting for ' + model);
    if (s.model === model && s.phase === 'ready' && await matches()) return s;
    return false;
  });
}

async function waitExited(pid) {
  return waitFor('Exit of the previous launcher', 15_000, () => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      if (error.code === 'ESRCH') return true;
      throw error;
    }
  });
}

// Executed by Node in a fixture process. It only accepts a request to create
// one new file inside the isolated working directory.
function fakeAgent() {
  const fs = require('node:fs');
  const path = require('node:path');
  const readline = require('node:readline');
  const [model, ...args] = process.argv.slice(2);
  if (!args.includes('--non-interactive') ||
      (model === 'qwen' ? args[0] !== '--fast-code' : args.includes('--fast-code'))) {
    console.error('Unexpected launcher arguments for ' + model);
    process.exit(2);
  }
  const trace = fs.openSync(args[args.indexOf('--trace')+1], 'a');
  const capacity = model==='qwen'?8192:16384;
  fs.writeSync(trace,'2026-11-25 12:00:00.001 agent worker start ctx='+capacity+' backend=metal\n2026-11-25 12:00:00.002 tokens label=initial_system_prompt start=0 len=412\n');
  const ready = () => process.stderr.write('+DWARFSTAR_WAITING\n');
  ready();
  readline.createInterface({ input: process.stdin }).on('line', line => {
    // A prompt that carries a resume excerpt arrives as several lines, and the
    // approval answer is a bare control byte: only the JSON request is a task.
    if (!line.startsWith('{')) {
      // A plain prompt is the compaction summary or a resumed chat: answer it,
      // or the panel would wait for a reply that never comes.
      if (line.trim()) process.stdout.write('Compacted summary\n', () => setTimeout(ready, 75));
      return;
    }
    const task = JSON.parse(line);
    if (typeof task.file !== 'string' || path.basename(task.file) !== task.file ||
        !task.file.startsWith('smoke-')) throw new Error('Unsupported fixture filename');
    fs.writeFileSync(task.file, task.body, { flag: 'wx' });
    // Two Chrome permission requests in one turn: the panel answers the first,
    // and one answered "for this session" must answer the second as well.
    if (task.approve) {
      process.stderr.write('+PROXIMA_WEB_APPROVAL\n');
      setTimeout(() => process.stderr.write('+PROXIMA_WEB_APPROVAL\n'), 250);
    }
    process.stdout.write('Saved ' + task.reply + '\n', () => setTimeout(ready, 75));
  });
}

function writeNew(p, body, mode, owned) {
  fs.writeFileSync(p, body, { flag: 'wx', mode });
  owned.push(p);
}

function setUpLaunchers(dir, owned) {
  const shellArg = a => "'" + a.replace(/'/g, "'\\''") + "'";
  const node = process.env.PROXIMA_SMOKE_NODE || 'node';
  const file = path.join(dir, 'smoke-fake-' + randomBytes(8).toString('hex') + '.cjs');
  writeNew(file, '(' + fakeAgent.toString() + ')();\n', 0o600, owned);
  for (const model of ['qwen', 'deepseek']) {
    const cmd = [node, file, model].map(shellArg).join(' ');
    writeNew(path.join(dir, 'agent-' + model), '#!/bin/sh\nexec ' + cmd + ' "$@"\n', 0o700, owned);
  }
}

async function assistantContains(text) {
  const entries = await call('transcript', false);
  assert(Array.isArray(entries));
  return entries.some(e => e.role === 'assistant' && typeof e.text === 'string' && e.text.includes(text));
}

async function run() {
  const folders = vscode.workspace.workspaceFolders;
  assert.equal(folders?.length, 1, 'Open one temporary workspace for the smoke test');
  assert.equal(folders[0].uri.scheme, 'file');
  const cwd = requireTempDirectory(folders[0].uri.fsPath);
  assert(vscode.workspace.isTrusted, 'Run the isolated workspace with trust enabled');
  const real = process.env.PROXIMA_SMOKE_REAL === '1';
  const launchers = process.env.PROXIMA_SMOKE_LAUNCHERS;
  assert(launchers && path.isAbsolute(launchers), 'Provide PROXIMA_SMOKE_LAUNCHERS');
  if (!real && !fs.existsSync(launchers)) {
    requireTempDirectory(path.dirname(launchers));
    fs.mkdirSync(launchers);
  }
  if (!real) requireTempDirectory(launchers);
  const actualSetting = vscode.workspace.getConfiguration('proxima').get('launcherDirectory');
  assert(actualSetting && fs.realpathSync(actualSetting) === fs.realpathSync(launchers),
    'Set proxima.launcherDirectory to the same directory in the isolated user settings');
  const timeout = real ? 15 * 60_000 : 25_000;
  const owned = [];
  const steps = [];
  function record(step) {
    steps.push(step);
    console.log('[proxima-smoke]', step);
  }
  try {
    if (!real) setUpLaunchers(launchers, owned);
    const extension = vscode.extensions.getExtension('proxima.proxima-code');
    assert(extension, 'The extension must be available in the extension host');
    await extension.activate();
    const commands = new Set(await vscode.commands.getCommands(true));
    for (const name of ['selectModel', 'status', 'prompt', 'stop', 'changes', 'transcript',
      'commitTurn', 'rewind', 'sessionMode', 'compact', 'exportChat', 'renameChat', 'deleteChat', 'browseModel']) {
      assert(commands.has('proxima.' + name), 'Missing command proxima.' + name);
    }
    record('Extension activated and commands registered');
    await call('open');
    await waitFor('Sidebar client handshake', 30000, async () => (await call('status', false)).sidebarReady);
    record('Sidebar JavaScript loaded and connected');
    let previousPid;
    for (const model of ['qwen', 'deepseek']) {
      await call('selectModel', model);
      const status = await waitReady(model, timeout);
      if(!real) await waitFor('Native context count',timeout, async()=> (await call('status',false)).usage?.used===412);
      assert.equal(fs.realpathSync(status.cwd), cwd);
      assert(Number.isInteger(status.pid) && status.pid > 0);
      assert.notEqual(status.pid, previousPid);
      if (previousPid) await waitExited(previousPid);
      previousPid = status.pid;
      record(model + ' ready in the selected workspace');
      const nonce = randomBytes(12).toString('hex');
      let createdFile;
      if (real) {
        const marker = 'evidence-' + randomBytes(12).toString('hex');
        const filename = 'smoke-' + model + '-' + nonce + '.txt';
        writeNew(path.join(cwd, filename), marker + '\n', 0o600, owned);
        await call('prompt', 'Use the native read tool to read ' + filename +
          '. Reply with the exact value from the file. Do not modify any files.');
        await waitReady(model, timeout, () => assistantContains(marker));
        assert.equal(fs.readFileSync(path.join(cwd, filename), 'utf8'), marker + '\n');
        record(model + ' returned the fresh on-disk marker on a completed turn');
      } else {
        const filename = 'smoke-' + model + ' "quoted" user\'s file ' + nonce + '.txt';
        const file = path.join(cwd, filename);
        createdFile = file;
        const body = 'received ✓ "' + nonce + '"\n';
        assert(!fs.existsSync(file));
        owned.push(file);
        await call('prompt', JSON.stringify({ file: filename, body, reply: nonce }));
        await waitReady(model, timeout, () => assistantContains('Saved ' + nonce));
        const change = await waitFor('Exact created file diff', timeout, async () => {
          const changes = await call('changes', false);
          assert(Array.isArray(changes));
          return changes.find(c => c.relativePath === filename);
        });
        assert.equal(change.kind, 'created');
        assert.equal(change.before, '');
        assert.equal(change.after, body);
        assert.equal(fs.readFileSync(file, 'utf8'), body);
        record(model + ' returned the response and the exact before/after diff');
      }
      // Rewind: the finished turn joins the rewind stack, and rewinding it takes
      // the files back to the state they had before the turn started.
      await waitFor('Turn on the rewind stack', timeout, async () => (await call('status', false)).turns === 1);
      const answerPick = stub(vscode.window, 'showQuickPick', async options => options[0]);
      const answerModal = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      try { await call('rewind'); } finally { answerPick(); answerModal(); }
      assert.equal((await call('status', false)).turns, 0, 'the rewound turn left the stack');
      if (createdFile) assert.ok(!fs.existsSync(createdFile), 'the file the turn created went back');
      record(model + ' rewound to before the turn');
    }
    if (!real) {
      // The second button of the warning also cuts the chat back to where the
      // files go, so the conversation ends at the same point.
      const before = (await call('transcript', false)).length;
      const cutName = 'smoke-cut-' + randomBytes(6).toString('hex') + '.txt';
      const cutFile = path.join(cwd, cutName);
      owned.push(cutFile);
      await call('prompt', JSON.stringify({ file: cutName, body: 'cut ✓\n', reply: 'cut' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved cut'));
      await waitFor('Turn on the rewind stack', timeout, async () => (await call('status', false)).turns === 1);
      assert.ok(fs.existsSync(cutFile), 'the turn created the file');
      let answerPick = stub(vscode.window, 'showQuickPick', async options => options[0]);
      let answerModal = stub(vscode.window, 'showWarningMessage', async (...args) => args[3]);
      try { await call('rewind'); } finally { answerPick(); answerModal(); }
      assert.equal((await call('status', false)).turns, 0, 'the rewound turn left the stack');
      assert.ok(!fs.existsSync(cutFile), 'the file the turn created went back');
      assert.ok((await call('transcript', false)).length <= before, 'the chat was cut back to that point');
      record('Rewind cut the chat back to the chosen turn');

      // Full access is where the agent asks for permission. Two Chrome requests
      // in one turn: the first is answered with "for this session", so the
      // second has to be answered without showing the picker again.
      // The cut restarted the model, so wait for it before asking for a mode.
      await waitReady('deepseek', timeout);
      const beforePid = (await call('status', false)).pid;
      const confirmMode = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      try { await call('sessionMode', 'full'); } finally { confirmMode(); }
      await waitReady('deepseek', timeout, async () => (await call('status', false)).pid !== beforePid);
      let asked = 0;
      const answerChoice = stub(vscode.window, 'showQuickPick', async options => {
        asked++;
        return options.find(option => option.remember) ?? options[options.length - 1];
      });
      const approveName = 'smoke-approve-' + randomBytes(6).toString('hex') + '.txt';
      const approveFile = path.join(cwd, approveName);
      owned.push(approveFile);
      try {
        await call('prompt', JSON.stringify({ file: approveName, body: 'approved ✓\n', reply: 'approve', approve: true }));
        await waitReady('deepseek', timeout, () => assistantContains('Saved approve'));
      } finally { answerChoice(); }
      assert.equal(asked, 1, 'the second request of the same kind was answered for the session');
      assert.ok(fs.existsSync(approveFile), 'the turn ran to the end');
      record('Session approval answered the second request without asking');

      // Compaction has to start the model again, not only report a summary.
      const compactPid = (await call('status', false)).pid;
      const answerCompact = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      try { await call('compact'); } finally { answerCompact(); }
      assert.notEqual((await call('status', false)).pid, compactPid, 'compaction started the model again');
      assert.ok((await call('transcript', false)).length, 'the transcript is still there');
      record('Compaction restarted the model with the summary');

      // The chat tools, with the file they touch rather than only the command.
      const answerInput = stub(vscode.window, 'showInputBox', async () => 'Renamed by smoke');
      try { await call('renameChat'); } finally { answerInput(); }
      assert.equal((await call('status', false)).title, 'Renamed by smoke');
      const exported = path.join(cwd, 'smoke-export-' + randomBytes(6).toString('hex') + '.md');
      const answerSave = stub(vscode.window, 'showSaveDialog', async () => vscode.Uri.file(exported));
      try { await call('exportChat'); } finally { answerSave(); }
      assert.ok(fs.existsSync(exported), 'the exported Markdown file is on disk');
      owned.push(exported);
      const deleted = await call('status', false);
      const answerDelete = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      try { await call('deleteChat', deleted.chatId); } finally { answerDelete(); }
      assert.equal((await call('transcript', false)).length, 0, 'the deleted chat is empty');
      assert.notEqual((await call('status', false)).pid, deleted.pid, 'the model forgot the deleted chat');
      record('Rename, export and delete did what they say');
    }
    await call('stop');
    await waitFor('Agent stopped', 15_000, async () => (await call('status', false)).phase === 'stopped');
    await waitExited(previousPid);
    record('Agent stopped');
    if (process.env.PROXIMA_SMOKE_RESULT) {
      fs.writeFileSync(path.join(cwd,'proxima-smoke-result.json'),JSON.stringify(steps),{flag:'wx'});
    }
    return steps;
  } finally {
    const status = await call('status', false).catch(() => undefined);
    if (status && ['ready', 'loading', 'busy'].includes(status.phase)) {
      await call('stop').catch(() => undefined);
    }
    for (const p of owned.reverse()) fs.rmSync(p, { force: true });
  }
}

module.exports = { run };

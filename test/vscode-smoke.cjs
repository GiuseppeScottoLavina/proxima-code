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
    // A turn that is still closing has its files on their way to the rewind
    // stack: ready is not enough, a test that reads the stack right after has
    // to wait for the closing to be over.
    if (s.model === model && s.phase === 'ready' && !s.pending && await matches()) return s;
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

// Executed by Node in a fixture process. One prompt is one task: a JSON line
// asking to write files inside the isolated working directory, or a plain line
// (a resumed chat). Every prompt is appended to the
// --prompts file, so a test can read what the extension really sent. Ctrl-C on
// stdin is the panel asking to stop the turn, and a task can ask for a slow
// answer or a slow exit, which is how a stop during a restart is tested.
function fakeAgent() {
  const fs = require('node:fs');
  const path = require('node:path');
  const [model, ...args] = process.argv.slice(2);
  // In the native terminal: ds4's own interface, which stays until it is closed.
  if (!args.includes('--non-interactive') && process.stdin.isTTY) {
    fs.appendFileSync(args[args.indexOf('--prompts')+1], 'TERMINAL ' + model + ' ' + args.join(' ') + '\n');
    setInterval(() => {}, 1000);
    return;
  }
  if (!args.includes('--non-interactive') ||
      (model === 'qwen' ? args[0] !== '--fast-code' : args.includes('--fast-code'))) {
    console.error('Unexpected launcher arguments for ' + model);
    process.exit(2);
  }
  // DeepSeek V4 Flash has no vision: --vision would make the engine refuse to
  // start, so the launcher must never hand it over for that model.
  if (model === 'deepseek' && args.includes('--vision')) {
    console.error('DeepSeek was started with --vision');
    process.exit(3);
  }
  const trace = fs.openSync(args[args.indexOf('--trace')+1], 'a');
  const prompts = args.includes('--prompts') ? fs.openSync(args[args.indexOf('--prompts')+1], 'a') : null;
  if (prompts !== null) fs.writeSync(prompts, 'ARGS ' + args.join(' ') + '\n');
  const capacity = model==='qwen'?8192:16384;
  fs.writeSync(trace,'2026-11-25 12:00:00.001 agent worker start ctx='+capacity+' backend=metal\n2026-11-25 12:00:00.002 tokens label=initial_system_prompt start=0 len=412\n');
  const marker = token => process.stderr.write(token + '\n');
  const ready = () => marker('+DWARFSTAR_WAITING');
  marker('+PROXIMA_CANCEL_SUPPORTED');
  marker('+PROXIMA_QUEUE_SUPPORTED');
  marker('+PROXIMA_MODE_SUPPORTED');
  // A new chat without a new process, for an agent that knows how.
  if (process.env.FAKE_NEW) marker('+PROXIMA_NEW_SUPPORTED');
  if (process.env.FAKE_NEW) marker('+PROXIMA_COMPACT_FROM 5000');
  // An agent with tools: the newer one asks the panel for its queue after them,
  // the older one has a queue of its own that it empties at the same point.
  if (process.env.FAKE_STEPS) marker('+PROXIMA_EVENTS_SUPPORTED');
  const asks = process.env.FAKE_STEPS === 'ask' && process.env.PROXIMA_STEPS === '1';
  if (asks) marker('+PROXIMA_STEPS_SUPPORTED');
  let tooling = false, asking = null, taken = [];
  // The panel hands back the sha of a session it saved. Whether the engine has
  // it is what decides the context the ring may show, so a test can ask for the
  // restore to fail.
  if (process.env.PROXIMA_RESTORE_SHA) marker('+PROXIMA_REREAD 0 1 900');
  if (process.env.PROXIMA_RESTORE_SHA)
    marker(process.env.FAKE_RESTORE === 'fail' ? '+PROXIMA_RESTORE_FAILED' : '+PROXIMA_RESTORED');
  ready();
  let exitDelay = 0, pending = null;
  // The agent takes prompts again first, and then saves the turn: a save that
  // takes its time ends after the next prompt has arrived.
  const answer = (text, save, saveDelay) => {
    pending = null;
    process.stdout.write(text + '\n', () => setTimeout(() => {
      ready();
      if (!save) return;
      marker('+PROXIMA_SAVING');
      setTimeout(() => marker('+PROXIMA_SAVED ' + (typeof save === 'string' ? save : process.env.FAKE_SHA || 'a'.repeat(40))), saveDelay || 0);
    }, 75));
  };
  const handle = line => {
    if (prompts !== null) fs.writeSync(prompts, line + '\n');
    if (!line.trim()) return;
    if (!line.startsWith('{')) {
      answer('Reply to the plain prompt');
      return;
    }
    const task = JSON.parse(line);
    const writes = typeof task.file === 'string' ? [[task.file, task.body]] : [];
    for (const extra of task.files || []) writes.push([extra.file, extra.body]);
    for (const [name, body] of writes) {
      if (path.basename(name) !== name || !name.startsWith('smoke-')) throw new Error('Unsupported fixture filename');
      fs.writeFileSync(name, body, { flag: task.over ? 'w' : 'wx' });
    }
    // A Chrome request, which Full access covers, then two of another kind in
    // the same turn: one answered "for this session" must answer the second too.
    if (task.approve) {
      const other = '+PROXIMA_APPROVAL smoke.operation ' + Buffer.from('Go on?').toString('hex');
      marker('+PROXIMA_WEB_APPROVAL');
      setTimeout(() => marker(other), 250);
      setTimeout(() => marker(other), 500);
      pending = setTimeout(() => answer('Saved ' + task.reply), 1000);
      return;
    }
    // One request that nobody answers: the panel denies it when its time is up.
    if (task.unanswered) {
      marker('+PROXIMA_APPROVAL smoke.unanswered ' + Buffer.from('Anybody there?').toString('hex'));
      pending = setTimeout(() => answer('Saved ' + task.reply), 1500);
      return;
    }
    exitDelay = task.slowExit || 0;
    if (task.tool) {
      let left = task.rounds || 1;
      const next = () => {
        if (taken.length) fs.writeSync(prompts, 'TOOK ' + taken.join('\n') + '\n');
        taken = [];
        if (left--) return round();
        pending = setTimeout(() => answer('Saved ' + task.reply), 300);
      };
      const round = () => {
        process.stdout.write('\x1b]7770;run 1 bash\x07');
        tooling = true;
        pending = setTimeout(() => {
          process.stdout.write('tool output\n\x1b]7770;done 1 b=12\x07');
          tooling = false;
          if (!asks) return next();
          asking = next;
          marker('+PROXIMA_STEP');
        }, task.tool);
      };
      left--;
      round();
      return;
    }
    // The context this turn filled, written the way the engine writes it: the
    // panel reads it as its own measurement of the chat.
    if (task.context) fs.writeSync(trace, '2026-11-25 12:00:00.003 prefill tool_round=0 transcript=' + task.context + '\n');
    if (task.slowReply) pending = setTimeout(() => answer('Saved ' + task.reply), task.slowReply);
    else answer('Saved ' + task.reply, task.save, task.saveDelay);
  };
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    for (const char of String(chunk)) {
      if (char === '\x03') {
        if (process.env.FAKE_DEAF) continue;
        // The turn stops where it is: the agent acknowledges and waits again.
        if (pending) { clearTimeout(pending); pending = null; }
        tooling = false; asking = null; taken = []; buffer = '';
        marker('+PROXIMA_CANCEL_ACK');
        ready();
        if (process.env.FAKE_SAVE_CUT) { marker('+PROXIMA_SAVING'); marker('+PROXIMA_SAVED ' + 'c'.repeat(40)); }
        continue;
      }
      if (char === '\x1a') { marker('+PROXIMA_COMPACTED 6420 910'); ready(); continue; }
      if (char === '\x1c') { marker(process.env.FAKE_NEW === 'fail' ? '+PROXIMA_NEW_FAILED' : '+PROXIMA_NEW'); ready(); continue; }
      // Submit and the approval answers are control bytes with no text in them.
      if (char === '\x1e' || char === '\x1f') fs.appendFileSync('smoke-answers.txt', char === '\x1f' ? 'y' : 'n');
      if (char === '\x1d' && asking) {
        const go = asking;
        asking = null;
        if (taken.length) marker('+DWARFSTAR_QUEUED');
        go();
        continue;
      }
      if (char === '\x1d' || char === '\x1e' || char === '\x1f') continue;
      if (char === '\n' && (tooling || asking)) {
        taken.push(buffer); buffer = '';
        if (tooling) marker('+DWARFSTAR_QUEUED');
        continue;
      }
      if (char === '\n') { const line = buffer; buffer = ''; handle(line); continue; }
      buffer += char;
    }
  });
  // Closing stdin is the graceful stop. The agent leaves when it is asked to,
  // which is how a shutdown that takes its time looks from the outside.
  process.stdin.on('end', () => setTimeout(() => process.exit(0), exitDelay));
  // A stop during a running turn skips the graceful wait and sends SIGTERM.
  // With a slow exit asked for, the agent stays until the panel kills it, so a
  // test has the moment to ask for a Stop while the model is still closing.
  process.on('SIGTERM', () => { if (exitDelay) setTimeout(() => process.exit(0), exitDelay); else process.exit(0); });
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
  // Every prompt the extension sends goes into this file, so the test can check
  // the words the agent got instead of only the process id it produced.
  const prompts = path.join(dir, 'smoke-prompts-' + randomBytes(6).toString('hex') + '.txt');
  fs.writeFileSync(prompts, '');
  owned.push(prompts);
  for (const model of ['qwen', 'deepseek', 'mistral']) {
    const base = [node, file, model].map(shellArg).join(' ');
    const tail = ['--prompts', prompts].map(shellArg).join(' ');
    // The prompt log comes after the extension's own arguments: the fixture
    // checks that the first argument is the one the profile requires.
    writeNew(path.join(dir, 'agent-' + model), '#!/bin/sh\nexec ' + base + ' "$@" ' + tail + '\n', 0o700, owned);
  }
  return prompts;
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
  // The extension cleans what the agent keeps in ~/.ds4. The test has a home of
  // its own, so it never reaches the caches of whoever runs it.
  if (!real) {
    process.env.HOME = path.join(path.dirname(cwd), 'home');
    fs.mkdirSync(process.env.HOME, { recursive: true });
    assert.equal(os.homedir(), process.env.HOME, 'the test needs a home of its own');
  }
  const timeout = real ? 15 * 60_000 : 25_000;
  const owned = [];
  const steps = [];
  function record(step) {
    steps.push(step);
    console.log('[proxima-smoke]', step);
  }
  let prompts;
  try {
    if (!real) prompts = setUpLaunchers(launchers, owned);
    const promptLog = () => (prompts ? fs.readFileSync(prompts, 'utf8') : '');
    const clearLog = () => { if (prompts) fs.writeFileSync(prompts, ''); };
    const extension = vscode.extensions.getExtension('proxima.proxima-code');
    assert(extension, 'The extension must be available in the extension host');
    await extension.activate();
    const commands = new Set(await vscode.commands.getCommands(true));
    for (const name of ['selectModel', 'status', 'prompt', 'stop', 'changes', 'transcript',
      'commitTurn', 'rewind', 'sessionMode', 'exportChat', 'renameChat', 'deleteChat', 'browseModel',
      'interrupt']) {
      assert(commands.has('proxima.' + name), 'Missing command proxima.' + name);
    }
    record('Extension activated and commands registered');
    await call('open');
    await waitFor('Sidebar client handshake', 30000, async () => (await call('status', false)).sidebarReady);
    record('Sidebar JavaScript loaded and connected');
    let previousPid;
    for (const model of ['mistral', 'qwen', 'deepseek']) {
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
      await call('prompt', JSON.stringify({ file: cutName, body: 'cut \u2713\n', reply: 'cut' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved cut'));
      await waitFor('Turn on the rewind stack', timeout, async () => (await call('status', false)).turns === 1);
      assert.ok(fs.existsSync(cutFile), 'the turn created the file');
      const cutPid = (await call('status', false)).pid;
      let answerPick = stub(vscode.window, 'showQuickPick', async options => options[0]);
      let answerModal = stub(vscode.window, 'showWarningMessage', async (...args) => args[3]);
      try { await call('rewind'); } finally { answerPick(); answerModal(); }
      assert.equal((await call('status', false)).turns, 0, 'the rewound turn left the stack');
      assert.ok(!fs.existsSync(cutFile), 'the file the turn created went back');
      assert.ok((await call('transcript', false)).length <= before, 'the chat was cut back to that point');
      // The cut is only real when the model goes along with it: the next prompt
      // carries the rest of the chat, and nothing of the turns that were cut.
      await waitReady('deepseek', timeout, async () => (await call('status', false)).pid !== cutPid);
      clearLog();
      const afterCut = 'smoke-after-cut-' + randomBytes(6).toString('hex') + '.txt';
      await call('prompt', JSON.stringify({ file: afterCut, body: 'next \u2713\n', reply: 'next' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved next'));
      assert.ok(!promptLog().includes('Saved cut'), 'the prompt keeps no word of the cut turns');
      assert.ok(promptLog().includes('Previous conversation'), 'the model is resumed from what is left');
      record('Cut chat restarted the model and the next prompt forgot the cut turns');

      // A rewind that cannot restore one file keeps its turns, and the files it
      // did restore leave the window, so the next attempt can finish the job.
      const retry = randomBytes(6).toString('hex');
      const aName = 'smoke-retry-a-' + retry + '.txt', bName = 'smoke-retry-b-' + retry + '.txt';
      const aFile = path.join(cwd, aName), bFile = path.join(cwd, bName);
      owned.push(aFile, bFile);
      const turnsBefore = (await call('status', false)).turns;
      await call('prompt', JSON.stringify({ files: [{ file: aName, body: 'a one\n' }, { file: bName, body: 'b one\n' }], reply: 'one' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved one'));
      await call('prompt', JSON.stringify({ over: true, files: [{ file: aName, body: 'a two\n' }, { file: bName, body: 'b two\n' }], reply: 'two' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved two'));
      await waitFor('Two turns on the rewind stack', timeout, async () => (await call('status', false)).turns === turnsBefore + 2);
      // b.txt changed after these turns, so it cannot go back on its own.
      fs.writeFileSync(bFile, 'b two\nedited\n');
      answerPick = stub(vscode.window, 'showQuickPick', async options => options[1]);
      answerModal = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      try { await call('rewind'); } finally { answerPick(); answerModal(); }
      assert.ok(!fs.existsSync(aFile), 'the file that could go back went back');
      assert.ok(fs.existsSync(bFile), 'the file that could not go back is still there');
      assert.equal((await call('status', false)).turns, turnsBefore + 2, 'the window stays so the rewind can be retried');
      // The user makes b.txt look like the turn again and rewinds the same window.
      fs.writeFileSync(bFile, 'b two\n');
      answerPick = stub(vscode.window, 'showQuickPick', async options => options[1]);
      answerModal = stub(vscode.window, 'showWarningMessage', async (...args) => args[3]);
      try { await call('rewind'); } finally { answerPick(); answerModal(); }
      assert.equal((await call('status', false)).turns, turnsBefore, 'the retry emptied the window instead of looping');
      assert.ok(!fs.existsSync(bFile), 'the second attempt restored what the first one could not');
      record('A rewind that failed once finishes on the second attempt');

      // Stop wins over a restart, even when the agent takes its time to close.
      await waitReady('deepseek', timeout);
      const holdName = 'smoke-hold-' + randomBytes(6).toString('hex') + '.txt';
      const holdFile = path.join(cwd, holdName);
      owned.push(holdFile);
      await call('prompt', JSON.stringify({ file: holdName, body: 'hold \u2713\n', reply: 'hold', slowExit: 1500 }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved hold'));
      const closingPid = (await call('status', false)).pid;
      const restarting = call('restart');
      await waitFor('Restart reaches the shutdown', timeout, async () => (await call('status', false)).phase === 'stopping');
      await call('stop');
      await restarting;
      assert.equal((await call('status', false)).phase, 'stopped', 'the Stop won over the restart');
      await waitExited(closingPid);
      await call('restart');
      await waitReady('deepseek', timeout);
      record('Stop wins over a restart while the agent is closing');

      // Full access is where the agent asks for permission. Chrome is covered by
      // the confirmation of the mode, so it never shows the picker. Of the two
      // requests of another kind the first is answered "for this session", so
      // the second has to be answered without showing the picker again.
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
      const answersFile = path.join(cwd, 'smoke-answers.txt');
      owned.push(approveFile, answersFile);
      try {
        await call('prompt', JSON.stringify({ file: approveName, body: 'approved \u2713\n', reply: 'approve', approve: true }));
        await waitReady('deepseek', timeout, () => assistantContains('Saved approve'));
      } finally { answerChoice(); }
      assert.equal(asked, 1, 'only the first request of the other kind was shown');
      assert.equal(fs.readFileSync(answersFile, 'utf8'), 'yyy', 'Chrome and both other requests were allowed');
      assert.ok(fs.existsSync(approveFile), 'the turn ran to the end');
      // Each answer is a row of the flow, written into the reply where it happened.
      const flowEvent = event => assistantContains('\x1b]7770;' + event + '\x07');
      assert.ok(await flowEvent('allowed browser.start by=full'), 'the reply does not say that Full access allowed Chrome');
      const transcript = await call('transcript', false);
      const remembered = transcript.filter(e => e.role === 'assistant').map(e => e.text).join('')
        .split('\x1b]7770;allowed smoke.operation by=session\x07').length - 1;
      assert.equal(remembered, 2, 'the reply does not say that both requests were allowed for the session');
      record('Full access started Chrome without asking, and a session approval answered the second request');

      // Nobody at the Mac: the notification closes with the request instead of
      // asking for an answer nothing waits for, and a message says what happened.
      fs.rmSync(answersFile, { force: true });
      const notices = [], warnings = [];
      const realTimeout = globalThis.setTimeout;
      const away = [
        stub(vscode.window, 'state', { focused: false, active: false }),
        stub(vscode.window, 'withProgress', (options, task) => {
          const notice = { title: options.title, open: true };
          notices.push(notice);
          return task({ report() {} }).then(() => { notice.open = false; });
        }),
        stub(vscode.window, 'showQuickPick', (options, how, token) => new Promise(resolve => {
          token.onCancellationRequested(() => resolve(undefined));
        })),
        stub(vscode.window, 'showWarningMessage', async text => { warnings.push(text); }),
        // Only the 30 second limit of a request is shortened.
        stub(globalThis, 'setTimeout', (fn, ms, ...args) => realTimeout(fn, ms === 30000 ? 300 : ms, ...args))
      ];
      const awayName = 'smoke-away-' + randomBytes(6).toString('hex') + '.txt';
      owned.push(path.join(cwd, awayName));
      try {
        await call('prompt', JSON.stringify({ file: awayName, body: 'away \u2713\n', reply: 'away', unanswered: true }));
        await waitReady('deepseek', timeout, () => assistantContains('Saved away'));
      } finally { for (const restore of away.reverse()) restore(); }
      assert.equal(notices.length, 1, 'the request was announced once');
      assert.equal(notices[0].open, false, 'the notification closed with the request');
      assert.equal(warnings.length, 1, 'one message says how the request ended');
      assert.match(warnings[0], /Anybody there\?/);
      assert.equal(fs.readFileSync(answersFile, 'utf8'), 'n', 'the request was denied once');
      assert.ok(await assistantContains('\x1b]7770;denied smoke.unanswered why=expired\x07'), 'the reply does not say the request went unanswered');
      record('An unanswered request closed its notification and said it was denied');

      // An interruption before any output is still a row of the reply: the
      // chat shows, and keeps, where the turn stopped.
      const stopName = 'smoke-stop-' + randomBytes(6).toString('hex') + '.txt';
      owned.push(path.join(cwd, stopName));
      const stopping = call('prompt', JSON.stringify({ file: stopName, body: 'stop \u2713\n', reply: 'stop', slowReply: 4000 }));
      await waitFor('Busy turn', timeout, async () => (await call('status', false)).phase === 'busy');
      await call('interrupt');
      await stopping;
      await waitReady('deepseek', timeout, () => assistantContains('\x1b]7770;interrupted\x07'));
      assert.equal(await assistantContains('Saved stop'), false, 'the interrupted turn still replied');
      record('An interrupted turn says so in its reply');

      // The context ring of a chat with a saved native session: the number the
      // engine measured stays with the chat across a stop, a start and a reopen,
      // because it belongs to the session the chat kept.
      const ringName = 'smoke-ring-' + randomBytes(6).toString('hex') + '.txt';
      owned.push(path.join(cwd, ringName));
      const ringChat = (await call('status', false)).chatId;
      process.env.FAKE_SHA = 'c'.repeat(40);
      await call('prompt', JSON.stringify({ file: ringName, body: 'ring \u2713\n', reply: 'ring', context: 6420, save: true }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved ring'));
      await waitFor('Engine measure of the turn', timeout, async () => (await call('status', false)).usage?.used === 6420);

      // Stop and start again: the same chat with the same session, so the ring
      // keeps the number instead of falling back to the system prompt alone.
      await call('stop');
      await waitFor('Stopped with a saved context', timeout, async () => (await call('status', false)).phase === 'stopped');
      assert.equal((await call('status', false)).usage?.used, 6420, 'a stopped model keeps the number');
      assert.match((await call('status', false)).notice, /session saved|sessione salvata/, 'the stop says the session is safe');
      await call('selectModel', 'deepseek');
      await waitReady('deepseek', timeout);
      assert.doesNotMatch((await call('status', false)).notice, /session saved|sessione salvata/, 'a start takes the word of the stop away');
      await waitFor('Restart keeps the saved context', timeout, async () => (await call('status', false)).usage?.used === 6420);

      // Stop again and reopen the chat from the list: the number that went into
      // the saved chat is still the engine's measure, not the system prompt a
      // restart measured on the way.
      await call('stop');
      await waitFor('Stopped before the reopen', timeout, async () => (await call('status', false)).phase === 'stopped');
      await call('history', ringChat);
      assert.equal((await call('status', false)).usage?.used, 6420, 'the reopened chat shows the context it was left with');

      // A restore that fails leaves that number behind: the model starts from
      // the transcript again, so the engine's own measure is what the ring
      // shows, and the saved chat does not keep the old number either.
      process.env.FAKE_RESTORE = 'fail';
      await call('selectModel', 'deepseek');
      await waitReady('deepseek', timeout);
      await waitFor('Engine measure of a session-less start', timeout, async () => (await call('status', false)).usage?.used === 412);
      await call('stop');
      await waitFor('Stopped after the failed restore', timeout, async () => (await call('status', false)).phase === 'stopped');
      assert.notEqual((await call('status', false)).usage?.used, 6420, 'the number of a session that did not come back');
      assert.match((await call('status', false)).notice, /not saved|non è stata salvata/, 'the stop says there is no saved session');
      await call('history', ringChat);
      assert.notEqual((await call('status', false)).usage?.used, 6420, 'the saved chat did not keep it either');
      delete process.env.FAKE_RESTORE;

      // /compact asks the agent, and the line never reaches the model. An agent
      // that cannot do it leaves the chat as it is.
      await call('selectModel', 'deepseek');
      await waitReady('deepseek', timeout);
      clearLog();
      const compactTurns = (await call('status', false)).turns;
      await call('prompt', '/compact');
      await delay(300);
      assert.ok(!promptLog().includes('/compact'), 'the model was not given /compact');
      assert.equal((await call('status', false)).turns, compactTurns, 'no turn started for /compact');
      delete process.env.FAKE_SHA;
      record('A chat keeps the context of its session, and an older agent leaves /compact alone');

      // An agent that can empty its session opens a new chat without loading
      // the model again, and knows nothing of the chat before.
      process.env.FAKE_NEW = '1';
      process.env.FAKE_SHA = 'd'.repeat(40);
      const natives = path.join(os.homedir(), '.ds4', 'kvcache');
      fs.mkdirSync(natives, { recursive: true });
      const nativeFiles = ['.kv', '.proxima-state'].map(suffix => path.join(natives, process.env.FAKE_SHA + suffix));
      for (const file of nativeFiles) fs.writeFileSync(file, 'saved');
      await call('restart');
      await waitReady('deepseek', timeout);
      const loadedPid = (await call('status', false)).pid;
      const saving = async (reply, more = {}) => {
        const file = 'smoke-new-' + randomBytes(6).toString('hex') + '.txt';
        owned.push(path.join(cwd, file));
        await call('prompt', JSON.stringify({ file, body: reply + '\n', reply, save: true, ...more }));
        await waitReady('deepseek', timeout, () => assistantContains('Saved ' + reply));
      };
      await saving('before the new chat');
      await delay(200);
      const beforeSummary = await call('status', false), said = (await call('transcript', false)).length;
      await call('prompt', '/compact');
      const summarized = await waitReady('deepseek', timeout, async () => (await call('transcript', false)).length === said + 1);
      assert.deepEqual([summarized.pid, summarized.chatId, summarized.turns], [loadedPid, beforeSummary.chatId, beforeSummary.turns], 'a summary is not a turn, and keeps the chat');
      assert.ok(!promptLog().includes('/compact'), 'the model was not given /compact');
      const emptiedChat = (await call('status', false)).chatId;
      await call('prompt', '/clear');
      const inPlace = await waitReady('deepseek', timeout);
      assert.equal(inPlace.pid, loadedPid, 'the model stayed loaded');
      assert.notEqual(inPlace.chatId, emptiedChat, 'the chat is a new one');
      assert.equal((await call('transcript', false)).length, 0, 'the new chat starts empty');
      clearLog();
      await saving('after the new chat', { save: 'e'.repeat(40) });
      assert.ok(!/before the new chat|Previous conversation|session mode changed/.test(promptLog()), 'the model got nothing of the chat before');
      const answerPlace = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      try { await call('deleteChat', emptiedChat); } finally { answerPlace(); }
      assert.ok(nativeFiles.every(file => !fs.existsSync(file)), 'what the agent saved of a deleted chat goes with it');
      assert.equal((await call('status', false)).pid, loadedPid, 'deleting another chat leaves the model alone');
      // New settings need a new process, and so does an agent that failed.
      await call('saveTuning', 'deepseek', { power: 75 });
      await call('prompt', '/clear');
      const retuned = await waitReady('deepseek', timeout, async () => (await call('status', false)).pid !== loadedPid);
      // The model menu: the open chat goes on with a new process, a setting for
      // later leaves the process alone, and the other saved settings stay.
      await saving('before the menu');
      const menuChat = (await call('status', false)).chatId;
      await call('quickTuning', 'deepseek', { context: 32768 }, 'apply');
      const applied = await waitReady('deepseek', timeout, async () => (await call('status', false)).pid !== retuned.pid);
      assert.equal(applied.chatId, menuChat, 'Apply now keeps the chat');
      assert.ok((await call('transcript', false)).length > 0, 'and its messages');
      await call('quickTuning', 'deepseek', { context: 65536 });
      await delay(300);
      assert.equal((await call('status', false)).pid, applied.pid, 'a setting for the next chat restarted the model');
      await call('quickTuning', 'deepseek', { context: 16384 }, 'fresh');
      const renewed = await waitReady('deepseek', timeout, async () => (await call('status', false)).pid !== applied.pid);
      assert.notEqual(renewed.chatId, menuChat, 'New chat now opens a new one');
      record('The model menu applies a setting to the open chat, to a new one or later');
      await call('saveTuning', 'deepseek', {});
      process.env.FAKE_NEW = 'fail';
      await call('prompt', '/clear');
      const plain = await waitReady('deepseek', timeout, async () => (await call('status', false)).pid !== renewed.pid);
      await call('prompt', '/clear');
      await waitReady('deepseek', timeout, async () => (await call('status', false)).pid !== plain.pid);
      record('A new chat keeps the model loaded, and falls back to a new start');

      // The save of one turn can end while the next one runs. If that one is
      // cut, the model comes back with the first turn, and the next prompt
      // brings it only what it does not have.
      await saving('turn A', { saveDelay: 700 });
      const cutTurn = call('prompt', JSON.stringify({ file: 'smoke-late-' + randomBytes(6).toString('hex') + '.txt', body: 'B\n', reply: 'turn B', slowReply: 6000 }));
      await waitFor('Turn B', timeout, async () => (await call('status', false)).phase === 'busy');
      await delay(900);
      await call('stop');
      await cutTurn;
      // Another mode, too: the session that comes back believes in the old one.
      await call('sessionMode', 'plan');
      await call('selectModel', 'deepseek');
      await waitReady('deepseek', timeout);
      clearLog();
      await call('prompt', 'What is next?');
      await waitReady('deepseek', timeout, () => assistantContains('Reply to the plain prompt'));
      const resumed = promptLog();
      assert.match(resumed, /which is not in your memory/, 'the model is told of the turn it lost');
      assert.ok(resumed.includes('turn B') && !resumed.includes('Saved turn A'), 'and of that turn only: ' + resumed.slice(0, 900));
      assert.match(resumed, /The session mode changed/, 'the model is told of the mode that holds now');
      await delay(500);
      await waitReady('deepseek', timeout);
      clearLog();
      await call('prompt', 'And then?');
      await delay(500);
      await waitReady('deepseek', timeout);
      assert.doesNotMatch(promptLog(), /The session mode changed|not in your memory/, 'once is enough');
      const allowEdit = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      try { await call('sessionMode', 'full'); } finally { allowEdit(); }
      await waitReady('deepseek', timeout);
      delete process.env.FAKE_NEW;
      delete process.env.FAKE_SHA;
      await call('prompt', '/reset');
      await waitReady('deepseek', timeout);
      record('A late save and a change of mode reach the model with the next prompt');

      // Full access is asked every time, and lasts as long as the model it was
      // given for: through a restart, and not after a stop, a crash or the
      // native terminal. Then the mode of before is back.
      let answerFull = true;
      const askedFull = [];
      const fullDialog = stub(vscode.window, 'showWarningMessage', async (text, how, yes) => { askedFull.push(text); return answerFull ? yes : undefined; });
      const modes = async () => { const { mode, selectedMode } = await call('status', false); return mode + ' ' + selectedMode; };
      const off = async () => { await call('stop'); await waitFor('Stopped', timeout, async () => (await call('status', false)).phase === 'stopped'); };
      const on = async () => { await call('selectModel', 'deepseek'); await waitReady('deepseek', timeout); };
      try {
        await call('sessionMode', 'plan'); await waitReady('deepseek', timeout);
        askedFull.length = 0;
        answerFull = false;
        await call('sessionMode', 'full');
        assert.deepEqual([await modes(), askedFull.length], ['plan plan', 1], 'refused');
        answerFull = true;
        await call('sessionMode', 'full'); await waitReady('deepseek', timeout);
        assert.equal(await modes(), 'full full');
        await call('restart'); await waitReady('deepseek', timeout);
        await call('saveTuning', 'deepseek', { power: 80 });
        await call('prompt', '/clear'); await waitReady('deepseek', timeout);
        await call('saveTuning', 'deepseek', {});
        assert.deepEqual([await modes(), askedFull.length], ['full full', 2], 'a restart of ours asks nothing');
        await off();
        assert.equal((await call('status', false)).selectedMode, 'plan', 'the stop ends it');
        assert.match((await call('status', false)).notice, /Full access is over\. The mode now is Plan\.|L’accesso completo è finito\. Ora la modalità è Piano\./);
        await on();
        assert.deepEqual([await modes(), askedFull.length], ['plan plan', 2], 'the next start is without it');
        await call('sessionMode', 'full');
        const doomed = await waitReady('deepseek', timeout);
        process.kill(doomed.pid, 'SIGKILL');
        await waitFor('The agent died', timeout, async () => (await call('status', false)).phase === 'error');
        assert.equal((await call('status', false)).selectedMode, 'plan', 'a crash ends it');
        // Chosen with the model off: it is for the next start, that one only.
        await call('sessionMode', 'full');
        assert.equal((await call('status', false)).selectedMode, 'full');
        await on();
        assert.equal(await modes(), 'full full');
        await off();
        assert.equal((await call('status', false)).selectedMode, 'plan');
        // A start that is given up at the choice of the model uses it up.
        await call('sessionMode', 'full');
        const noModel = stub(vscode.window, 'showQuickPick', async () => undefined);
        try { await call('selectModel'); } finally { noModel(); }
        assert.equal((await call('status', false)).selectedMode, 'plan');
        // A Stop while the model is starting again ends it, and wins.
        await call('sessionMode', 'full'); await on();
        assert.equal(await modes(), 'full full');
        const again = call('restart');
        await call('stop');
        await again;
        assert.deepEqual([(await call('status', false)).phase, (await call('status', false)).selectedMode], ['stopped', 'plan']);
        await call('sessionMode', 'full');
        await call('native');
        await waitFor('The terminal', timeout, async () => (await call('status', false)).phase === 'terminal');
        await call('stop');
        await waitFor('The terminal closed', timeout, async () => (await call('status', false)).selectedMode === 'plan');
        await call('sessionMode', 'edit');
        await on();
        assert.equal(await modes(), 'edit edit');
        // With two projects open it is for the one the model works in, also when
        // the editor shows a file of the other; a start there is without it.
        const second = path.join(path.dirname(cwd), 'second');
        fs.mkdirSync(second, { recursive: true });
        const [here, there] = [cwd, second].map((dir, index) => ({ uri: vscode.Uri.file(dir), name: path.basename(dir), index }));
        const place = async () => { const { cwd: at } = await call('status', false); return path.basename(at) + ' ' + await modes(); };
        const pair = [stub(vscode.workspace, 'workspaceFolders', [here, there]), stub(vscode.workspace, 'getWorkspaceFolder', () => there),
          stub(vscode.window, 'activeTextEditor', { document: { uri: there.uri } })];
        try {
          await call('sessionMode', 'full'); await waitReady('deepseek', timeout);
          assert.equal(await place(), 'project full full');
          await call('restart'); await waitReady('deepseek', timeout);
          assert.equal(await place(), 'second edit edit', 'the permission went to another project');
          // The folder of the model is not in the window any more: the start
          // does not happen, and the permission does not wait for another one.
          const gone = stub(vscode.workspace, 'workspaceFolders', [here]);
          try { await call('sessionMode', 'full'); } finally { gone(); }
          assert.equal(await place(), 'second edit edit', 'a permission nobody used stayed');
          // The other way round: a model that cannot start again with less does
          // not go on with full access behind a panel that says Edit.
          await call('sessionMode', 'full'); await waitReady('deepseek', timeout);
          assert.equal(await place(), 'second full full');
          const left = stub(vscode.workspace, 'workspaceFolders', [here]);
          try { await call('sessionMode', 'edit'); } finally { left(); }
          await waitFor('The model with full access stopped', timeout, async () => (await call('status', false)).phase === 'stopped');
          assert.equal((await call('status', false)).selectedMode, 'edit');
          // Nor does it stay on when the native terminal is asked in the other
          // project and the mode that comes back does not allow a terminal.
          await call('sessionMode', 'plan');
          const start = stub(vscode.window, 'activeTextEditor', { document: { uri: here.uri } }), first = stub(vscode.workspace, 'getWorkspaceFolder', () => here);
          try { await call('sessionMode', 'full'); await on(); } finally { first(); start(); }
          assert.equal(await place(), 'project full full');
          const refused = stub(vscode.window, 'showErrorMessage', async () => undefined);
          try { await call('native').catch(() => {}); } finally { refused(); }
          await waitFor('The model with full access stopped', timeout, async () => (await call('status', false)).phase === 'stopped');
          assert.equal((await call('status', false)).selectedMode, 'plan');
          // The same with the terminal itself running with full access.
          const home1 = stub(vscode.window, 'activeTextEditor', { document: { uri: here.uri } }), home2 = stub(vscode.workspace, 'getWorkspaceFolder', () => here);
          try { await call('sessionMode', 'full'); await call('native'); } finally { home2(); home1(); }
          await waitFor('The terminal', timeout, async () => (await call('status', false)).phase === 'terminal');
          assert.equal(await place(), 'project full full');
          const refusedAgain = stub(vscode.window, 'showErrorMessage', async () => undefined);
          const endIt = stub(vscode.window, 'showWarningMessage', async (text, yes) => yes);
          try { await call('restart').catch(() => {}); } finally { endIt(); refusedAgain(); }
          await waitFor('The terminal with full access closed', timeout, async () => (await call('status', false)).phase === 'stopped');
          assert.equal((await call('status', false)).selectedMode, 'plan');
          await call('sessionMode', 'edit');
          await on();
        } finally { pair.reverse().forEach(undo => undo()); }
        await call('restart'); await waitReady('deepseek', timeout);
        assert.equal(await place(), 'project edit edit');
      } finally { fullDialog(); }
      record('Full access is asked by VS Code and ends with the model');

      // Deleting a chat takes its messages out of the recall, and the logs
      // DwarfStar kept of it. What another chat has as well stays.
      const logs = path.join(os.homedir(), '.ds4', 'chatlogs');
      fs.mkdirSync(logs, { recursive: true });
      const [mine, theirs] = ['f', '7'].map(letter => letter.repeat(40));
      const logOf = (sha, name, digest) => { fs.writeFileSync(path.join(logs, name), 'text'); fs.writeFileSync(path.join(logs, sha + '-' + digest.repeat(40) + '.ref'), name + ' 4 1\n'); };
      const recall = async () => (await call('status', false)).recall;
      await call('prompt', '/reset'); await waitReady('deepseek', timeout);
      const answerRecall = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      try {
        await call('clearRecall');
        assert.equal(await recall(), 0);
        await saving('of the first chat', { save: mine });
        await call('prompt', 'said in both'); await waitReady('deepseek', timeout);
        const firstOne = (await call('status', false)).chatId;
        await call('prompt', '/reset'); await waitReady('deepseek', timeout);
        await saving('of the second chat', { save: theirs });
        await call('prompt', 'said in both'); await waitReady('deepseek', timeout);
        logOf(mine, 'chat-MINE01', '1'); logOf(theirs, 'chat-THEIR1', '1');
        assert.equal(await recall(), 4);
        await call('deleteChat', firstOne);
        assert.equal(await recall(), 3, 'only the message no other chat has went away');
        assert.deepEqual(fs.readdirSync(logs).filter(name => !name.endsWith('.ref')), ['chat-THEIR1']);
        assert.doesNotMatch((await call('status', false)).notice, /chatlogs/);
        // A chat DwarfStar never saved has no log to be found by.
        await call('prompt', '/reset'); await waitReady('deepseek', timeout);
        await call('prompt', 'never saved'); await waitReady('deepseek', timeout);
        await call('deleteChat', (await call('status', false)).chatId);
        assert.match((await call('status', false)).notice, /chatlogs/, 'the user is told of the copies that may be left');
        await waitReady('deepseek', timeout);
      } finally { answerRecall(); }
      record('A deleted chat takes its recalled messages and its DwarfStar logs with it');

      // The history holds thirty chats. The one that leaves it takes the state
      // the agent saved; a log is not removed when nobody asked for it.
      process.env.FAKE_NEW = '1';
      const leavingSha = '9'.repeat(40);
      await call('restart'); await waitReady('deepseek', timeout);
      await call('prompt', '/clear'); await waitReady('deepseek', timeout);
      const leaving = ['.kv', '.proxima-state'].map(suffix => path.join(natives, leavingSha + suffix));
      for (const file of leaving) fs.writeFileSync(file, 'saved');
      logOf(leavingSha, 'chat-OLDEST', '1');
      await saving('the oldest', { save: leavingSha });
      const oldestChat = (await call('status', false)).chatId;
      for (let n = 0; n < 30; n++) {
        assert.ok(leaving.every(file => fs.existsSync(file)), 'gone after ' + n);
        await call('prompt', '/clear'); await waitReady('deepseek', timeout);
        await call('prompt', 'chat number ' + n); await waitReady('deepseek', timeout);
      }
      await waitFor('The oldest chat left', timeout, async () => !(await call('status', false)).chats.some(chat => chat.id === oldestChat));
      await waitFor('Its saved state left', timeout, () => leaving.every(file => !fs.existsSync(file)));
      assert.ok(fs.existsSync(path.join(logs, 'chat-OLDEST')));
      delete process.env.FAKE_NEW;
      await call('restart'); await waitReady('deepseek', timeout);
      record('A chat that leaves the history takes its saved state with it');

      // A stop in the middle of a reply saves nothing, and says so.
      const halfName = 'smoke-half-' + randomBytes(6).toString('hex') + '.txt';
      owned.push(path.join(cwd, halfName));
      // The first prompt after a start carries the old text, and the fake agent
      // answers every line of it: the turn to cut has to be the second one.
      await call('prompt', 'hello');
      await waitReady('deepseek', timeout, () => assistantContains('Reply to the plain prompt'));
      await delay(500);
      await waitReady('deepseek', timeout);
      const halfTurn = call('prompt', JSON.stringify({ file: halfName, body: 'half \u2713\n', reply: 'half', slowReply: 4000 }));
      await waitFor('Turn cut by a stop', timeout, async () => (await call('status', false)).phase === 'busy');
      await call('stop');
      await halfTurn;
      assert.match((await call('status', false)).notice, /not saved|non è stata salvata/, 'a stop during a reply says the session is not saved');
      await call('selectModel', 'deepseek');
      await waitReady('deepseek', timeout);
      record('Stopping the model says whether the session was saved');

      {
        // A stop during a turn ends the turn first: the agent saves it then. A
        // message that waits is held, one written meanwhile too.
        const users = async () => (await call('transcript', false)).filter(e => e.role === 'user').map(e => e.text);
        const slow = reply => call('prompt', JSON.stringify({ reply, slowReply: 8000 }));
        const busyNow = () => waitFor('A turn to stop', timeout, async () => (await call('status', false)).phase === 'busy');
        process.env.FAKE_SAVE_CUT = '1';
        await call('restart');
        await waitReady('deepseek', timeout);
        let cut = slow('cut and saved');
        await busyNow();
        await call('prompt', 'not now');
        await call('stop');
        await cut;
        const saved = await call('status', false);
        assert.equal(saved.phase, 'stopped');
        assert.match(saved.notice, /session saved|sessione salvata/, 'the turn ended in time for the save');
        assert.deepEqual([(await call('messageQueue')).map(item => item.held), (await users()).includes('not now')], [[true], false]);
        await call('messageQueue', 'queueRemove', (await call('messageQueue'))[0].id);
        // The next start has it all in memory: nothing is told again.
        await call('selectModel', 'deepseek');
        await waitReady('deepseek', timeout);
        clearLog();
        await call('prompt', 'hello again');
        await delay(500);
        await waitReady('deepseek', timeout);
        assert.doesNotMatch(promptLog(), /not in your memory|recent excerpt/);
        delete process.env.FAKE_SAVE_CUT;
        // One that does not end is not waited for by who asks twice.
        process.env.FAKE_DEAF = '1';
        await call('restart');
        await waitReady('deepseek', timeout);
        cut = slow('deaf');
        await busyNow();
        const asked = Date.now(), first = call('stop');
        await delay(600);
        assert.equal((await call('status', false)).phase, 'busy', 'the first one gives the turn its time');
        await call('stop');
        await Promise.all([first, cut]);
        assert.ok(Date.now() - asked < 8000, 'the second one does not wait: ' + (Date.now() - asked) + ' ms');
        assert.match((await call('status', false)).notice, /not saved|non è stata salvata/);
        delete process.env.FAKE_DEAF;
        await call('selectModel', 'deepseek');
        await waitReady('deepseek', timeout);
        record('A stop during a turn ends the turn first, and the session is saved');
      }

      {
        // The messages written while the model works: theirs is the order, and
        // the chat shows each one where the model gets it.
        const users = async () => (await call('transcript', false)).filter(e => e.role === 'user').map(e => e.text);
        const queued = async () => (await call('messageQueue')).map(item => item.text + (item.held ? ' (held)' : ''));
        const last = (label, ...texts) => waitFor(label, timeout, async () => (await users()).slice(-texts.length).join('|') === texts.join('|'));
        const work = (reply, more = {}) => call('prompt', JSON.stringify({ reply, tool: 700, ...more }));
        process.env.FAKE_NEW = '1';
        process.env.FAKE_STEPS = 'ask';
        await call('restart');
        await waitReady('deepseek', timeout);
        clearLog();
        await work('two rounds', { rounds: 2 });
        for (const text of ['one', 'two', 'three', 'four']) await call('prompt', text);
        const rows = await call('messageQueue');
        assert.deepEqual(rows.map(item => item.text), ['one', 'two', 'three', 'four']);
        await call('messageQueue', 'queueRemove', rows[2].id);
        await call('messageQueue', 'queueEdit', rows[3].id);
        assert.deepEqual(await queued(), ['one', 'two'], 'one deleted, one back in the box');
        assert.equal((await users()).length, 1, 'the chat shows a message only when the model has it');
        await waitReady('deepseek', timeout, () => assistantContains('Saved two rounds'));
        assert.deepEqual((await users()).slice(1), ['one', 'two']);
        assert.ok(promptLog().includes('TOOK Queued user message 1:\none\n\nQueued user message 2:\ntwo\n'), promptLog());
        assert.ok(!/three|four/.test(promptLog()), 'the model never saw the others');
        const flow = (await call('transcript', false)).slice(-4).map(e => [e.role, /done 1 /.test(e.text), /Saved/.test(e.text)]);
        assert.deepEqual(flow, [['assistant', true, false], ['user', false, false], ['user', false, false], ['assistant', true, true]], 'after the tool of its round');
        assert.deepEqual(await queued(), []);
        // With no tool to come, the end of the turn is the moment.
        const turnsBefore = (await call('status', false)).turns;
        await call('prompt', JSON.stringify({ reply: 'no tools', slowReply: 500 }));
        await call('prompt', 'after it');
        await last('A turn of its own', 'after it');
        await waitFor('Two turns', timeout, async () => (await call('status', false)).turns === turnsBefore + 2);
        record('Queued messages reach the model after a tool, or at the end of the turn');

        // The square stops the turn and holds the queue, also when the model goes.
        await work('cut', { tool: 8000 });
        await call('prompt', 'hold me');
        await call('interrupt');
        await waitReady('deepseek', timeout);
        await delay(400);
        assert.deepEqual([await queued(), (await users()).includes('hold me')], [['hold me (held)'], false]);
        await call('prompt', JSON.stringify({ reply: 'something else', tool: 300 }));
        await waitReady('deepseek', timeout, () => assistantContains('Saved something else'));
        await call('stop');
        assert.deepEqual(await queued(), ['hold me (held)'], 'it leaves only when asked');
        await call('messageQueue', 'queueResume');
        await last('The model starts for it', 'hold me');
        await waitReady('deepseek', timeout);
        assert.deepEqual(await queued(), []);
        // One that cannot wait: the turn stops, it goes alone, the rest follows.
        clearLog();
        await work('never said', { tool: 8000 });
        await call('prompt', 'later');
        await call('messageQueue', 'queueAdd', 'hurry', true);
        await last('The hurried one, then the other', 'hurry', 'later');
        await waitReady('deepseek', timeout);
        assert.ok(!await assistantContains('Saved never said'));
        assert.match(promptLog(), /\nhurry\nlater\n/);
        // All of them now: the turn stops, and they are one prompt.
        clearLog();
        await work('cut again', { tool: 8000 });
        for (const text of ['this', 'and that']) await call('prompt', text);
        await call('messageQueue', 'queueNow');
        await last('Both at once', 'this', 'and that');
        await waitReady('deepseek', timeout);
        assert.ok(!await assistantContains('Saved cut again'));
        assert.ok(promptLog().includes('Queued user message 1:\nthis\n\nQueued user message 2:\nand that\n'), promptLog());
        record('A stop holds the queue, and messages can go before the turn is over');

        // A command waits for its turn, and what comes after it is for the new chat.
        const chatBefore = (await call('status', false)).chatId;
        await work('old chat');
        await call('messageQueue', 'queueAdd', '/clear');
        await call('messageQueue', 'queueAdd', 'fresh start');
        await last('The first message of the new chat', 'fresh start');
        assert.equal((await users()).length, 1);
        assert.notEqual((await call('status', false)).chatId, chatBefore);
        await waitReady('deepseek', timeout);
        // An agent that does not ask has them when a tool starts.
        process.env.FAKE_STEPS = 'old';
        await call('restart');
        await waitReady('deepseek', timeout);
        clearLog();
        await call('prompt', JSON.stringify({ reply: 'older agent', tool: 500, rounds: 2 }));
        await delay(100);
        await call('prompt', 'steer');
        await waitReady('deepseek', timeout, () => assistantContains('Saved older agent'));
        assert.deepEqual([(await users()).at(-1), /TOOK steer/.test(promptLog()), await queued()], ['steer', true, []]);
        delete process.env.FAKE_STEPS;
        delete process.env.FAKE_NEW;
        await call('restart');
        await waitReady('deepseek', timeout);
        record('A command waits in the queue, and an older agent gets the queue too');
      }

      // A delete while the model is still closing must not answer that Stop with
      // a new agent: the chat goes, and the model stays stopped.
      const closingName = 'smoke-closing-' + randomBytes(6).toString('hex') + '.txt';
      owned.push(path.join(cwd, closingName));
      await call('prompt', JSON.stringify({ file: closingName, body: 'close \u2713\n', reply: 'close', slowExit: 1500 }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved close'));
      const closingChat = (await call('status', false)).chatId;
      const closingStop = call('stop');
      await waitFor('Stopping before the delete', timeout, async () => (await call('status', false)).phase === 'stopping');
      const answerClosing = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      await call('deleteChat', closingChat);
      answerClosing();
      await closingStop;
      assert.ok(!(await call('status', false)).chats.some(chat => chat.id === closingChat),
        'the chat deleted during the closing stop is gone');
      assert.equal((await call('transcript', false)).length, 0, 'the deleted chat is empty');
      await delay(2000);
      assert.equal((await call('status', false)).phase, 'stopped',
        'a delete while the model is closing leaves it stopped');
      record('Deleting a chat while the model closes leaves it stopped');

      // The same when the Stop arrives while the delete closes the model itself.
      await call('selectModel', 'deepseek');
      await waitReady('deepseek', timeout);
      const delName = 'smoke-delturn-' + randomBytes(6).toString('hex') + '.txt';
      const delFile = path.join(cwd, delName);
      owned.push(delFile);
      const delChat = (await call('status', false)).chatId;
      const deletingTurn = call('prompt', JSON.stringify({ file: delName, body: 'del \u2713\n', reply: 'del', slowReply: 3000, slowExit: 1500 }));
      await waitFor('Turn of the delete during a stop', timeout, async () => (await call('status', false)).phase === 'busy');
      const answerDel = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      const deletingChat = call('deleteChat', delChat);
      await waitFor('Stopping of the delete', timeout, async () => (await call('status', false)).phase === 'stopping');
      await call('stop');
      await deletingChat;
      answerDel();
      await deletingTurn;
      assert.ok(!(await call('status', false)).chats.some(chat => chat.id === delChat),
        'the chat of the running turn is deleted');
      await delay(2000);
      assert.equal((await call('status', false)).phase, 'stopped',
        'a Stop asked while the delete closes the model leaves it stopped');
      record('A Stop during the delete of a working chat leaves it stopped');

      // The chat tools below expect a model that is ready to work, on a chat of
      // its own that the history already knows about.
      await call('selectModel', 'deepseek');
      await waitReady('deepseek', timeout);
      const warmThreeName = 'smoke-warm3-' + randomBytes(6).toString('hex') + '.txt';
      owned.push(path.join(cwd, warmThreeName));
      await call('prompt', JSON.stringify({ file: warmThreeName, body: 'again \u2713\n', reply: 'again' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved again'));

      // The chat tools, with the file they touch rather than only the command.
      const answerInput = stub(vscode.window, 'showInputBox', async () => 'Renamed by smoke');
      try { await call('renameChat'); } finally { answerInput(); }
      assert.equal((await call('status', false)).title, 'Renamed by smoke');
      // The panel edits the title in the row and hands it over: same file, same
      // notice, but the prompt has to stay closed.
      const inlineChatId = (await call('status', false)).chatId;
      let askedForTitle = false;
      const watchInput = stub(vscode.window, 'showInputBox', async () => { askedForTitle = true; return 'never used'; });
      try { await call('renameChat', inlineChatId, 'Renamed in the row'); } finally { watchInput(); }
      assert.equal(askedForTitle, false, 'a title from the row asked again');
      assert.equal((await call('status', false)).title, 'Renamed in the row');
      const exported = path.join(cwd, 'smoke-export-' + randomBytes(6).toString('hex') + '.md');
      const answerSave = stub(vscode.window, 'showSaveDialog', async () => vscode.Uri.file(exported));
      try { await call('exportChat'); } finally { answerSave(); }
      assert.ok(fs.existsSync(exported), 'the exported Markdown file is on disk');
      owned.push(exported);
      const beforeFinal = await call('status', false);
      const answerDelete = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      try { await call('deleteChat', beforeFinal.chatId); } finally { answerDelete(); }
      assert.equal((await call('transcript', false)).length, 0, 'the deleted chat is empty');
      assert.notEqual((await call('status', false)).pid, beforeFinal.pid, 'the model forgot the deleted chat');
      record('Rename, export and delete did what they say');

      await waitReady('deepseek', timeout);
      // Deleting the chat of a running turn asks once, and refuses cleanly.
      const busyName = 'smoke-busy-' + randomBytes(6).toString('hex') + '.txt';
      const busyFile = path.join(cwd, busyName);
      owned.push(busyFile);
      const beforeDelete = await call('status', false);
      const prompting = call('prompt', JSON.stringify({ file: busyName, body: 'busy \u2713\n', reply: 'busy', slowReply: 1200 }));
      await waitFor('Turn is running', timeout, async () => (await call('status', false)).phase === 'busy');
      let dialogs = 0;
      const refuse = stub(vscode.window, 'showWarningMessage', (...args) => { dialogs++; return Promise.resolve(undefined); });
      try { await call('deleteChat', beforeDelete.chatId); } finally { refuse(); }
      await prompting;
      const refused = await call('status', false);
      assert.equal(dialogs, 1, 'one question for a chat that is still working');
      assert.equal(refused.chatId, beforeDelete.chatId, 'refusing keeps the chat');
      assert.equal(refused.pid, beforeDelete.pid, 'refusing keeps the model running');
      assert.ok((await call('transcript', false)).length > 0, 'refusing keeps the transcript');
      record('Refusing to delete a working chat changes nothing');

      // Confirming it stops the model with the chat, without a second dialog.
      const workingName = 'smoke-working-' + randomBytes(6).toString('hex') + '.txt';
      const workingFile = path.join(cwd, workingName);
      owned.push(workingFile);
      const working = await call('status', false);
      const runningTurn = call('prompt', JSON.stringify({ file: workingName, body: 'gone \u2713\n', reply: 'gone', slowReply: 1200 }));
      await waitFor('Turn is running', timeout, async () => (await call('status', false)).phase === 'busy');
      dialogs = 0;
      const confirmDelete = stub(vscode.window, 'showWarningMessage', (...args) => { dialogs++; return Promise.resolve(args[2]); });
      try { await call('deleteChat', working.chatId); } finally { confirmDelete(); }
      const deleted = await call('status', false);
      assert.equal(dialogs, 1, 'the delete asks once, not once more for the running turn');
      assert.notEqual(deleted.chatId, working.chatId, 'the working chat is gone');
      assert.equal((await call('transcript', false)).length, 0, 'the new chat starts empty');
      await waitReady('deepseek', timeout);
      assert.ok(!(await call('transcript', false)).some(e => e.role === 'assistant' && (e.text || '').includes('Saved gone')),
        'the answer of the stopped turn did not land in the new chat');
      await runningTurn;
      record('Deleting a working chat stops the model with one confirmation');


      // A chat cut back to its first turn has nothing left: the saved chat must
      // not keep the turns that were cut, or they come back after a reload.
      await waitReady('deepseek', timeout);
      const freshName = 'smoke-fresh-' + randomBytes(6).toString('hex') + '.txt';
      const freshFile = path.join(cwd, freshName);
      owned.push(freshFile);
      await call('prompt', JSON.stringify({ file: freshName, body: 'fresh \u2713\n', reply: 'fresh' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved fresh'));
      await waitFor('Turn on the rewind stack', timeout, async () => (await call('status', false)).turns === 1);
      const freshChat = await call('status', false);
      answerPick = stub(vscode.window, 'showQuickPick', async options => options[0]);
      answerModal = stub(vscode.window, 'showWarningMessage', async (...args) => args[3]);
      try { await call('rewind'); } finally { answerPick(); answerModal(); }
      const afterFresh = await call('status', false);
      assert.notEqual(afterFresh.chatId, freshChat.chatId, 'the emptied chat started over');
      assert.ok(!afterFresh.chats.some(chat => chat.id === freshChat.chatId && chat.messages > 0),
        'the history keeps nothing of the turns that were cut');
      assert.ok(!fs.existsSync(freshFile), 'the file of the cut turn went back');
      record('Cutting the whole chat leaves nothing of it in the history');

      // A pasted file: the host writes the copy outside the project, the model
      // reads the path out of the prompt, and the chat that cites it decides how
      // long the copy lives. A file the user chose with + is not ours to delete.
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
      const shot = await call('attachBytes', 1, 'screenshot.png', png);
      assert(shot, 'the host answers with the path it wrote');
      assert(fs.existsSync(shot), 'the bytes of the paste are on disk');
      assert.equal(path.basename(shot), 'screenshot.png');
      assert.equal(path.basename(path.dirname(path.dirname(shot))), 'attachments',
        'the copy sits in a folder of the extension');
      assert(!shot.startsWith(cwd + path.sep), 'and never inside the project');
      const note = await call('attachBytes', 2, 'notes.md', new Uint8Array(Buffer.from('# notes\n')));
      assert(fs.existsSync(note), 'the second file is there too');
      assert.equal(await call('attachBytes', 3, 'empty.png', new Uint8Array(0)), undefined,
        'an empty file is refused');
      await waitReady('deepseek', timeout);
      clearLog();
      await call('prompt', 'Look at the picture\n\n'
        + 'Attached images (open each one with view_image before answering):\n' + JSON.stringify(shot)
        + '\n\nAttached local files (read from disk):\n' + JSON.stringify(note));
      let sent = '';
      await waitFor('The paths reach the model', timeout, async () => {
        sent = promptLog();
        return sent.includes(shot) && sent.includes(note);
      });
      assert(sent.includes(shot) && sent.includes(note), 'both paths reached the model');
      assert(sent.includes('Attached images'), 'the images are apart from the other files');
      const titled = await call('status', false);
      assert.equal(titled.title, 'Look at the picture', 'the title is the text, not the block');
      const row = titled.chats.find(chat => chat.id === titled.chatId);
      assert(row, 'the open chat is in the list');
      // The document is for others: the names of the files, not where they are.
      const shareable = path.join(cwd, 'smoke-export-' + randomBytes(6).toString('hex') + '.md');
      const answerShare = stub(vscode.window, 'showSaveDialog', async () => vscode.Uri.file(shareable));
      try { await call('exportChat'); } finally { answerShare(); }
      owned.push(shareable);
      const page = fs.readFileSync(shareable, 'utf8');
      assert.match(page, /- `screenshot\.png`\n- `notes\.md`/);
      for (const place of [cwd, path.dirname(shot), os.homedir(), os.tmpdir()]) assert.ok(!page.includes(place), 'the export says where things are: ' + place);
      assert.ok(page.includes(path.basename(cwd)), 'the name of the project is there');
      assert.equal(fs.statSync(shareable).mode & 0o777, 0o600);
      assert.equal(row.title, 'Look at the picture', 'and the row is named the same way');
      await delay(1200);      // the checkpoint of the turn is what remembers the copies
      const plusFile = path.join(cwd, 'smoke-plus-' + randomBytes(4).toString('hex') + '.txt');
      fs.writeFileSync(plusFile, 'a file the user chose with +');
      owned.push(plusFile);
      const copies = path.dirname(path.dirname(shot));
      const answerCopies = stub(vscode.window, 'showWarningMessage', (...args) => Promise.resolve(args[2]));
      try { await call('deleteChat', titled.chatId); } finally { answerCopies(); }
      assert(!fs.existsSync(shot) && !fs.existsSync(note), 'the copies went away with the chat');
      assert(fs.existsSync(plusFile), 'a file added with + stays where it is');
      assert(!fs.readdirSync(copies).some(name => /^[0-9a-f]{8}$/.test(name)),
        'no empty batch folder is left behind');
      record('A pasted file reaches the model and goes with its chat');

      // The same message quoted in two chats: the copies are cited by both, and
      // deleting one of the chats leaves the other with a file it still names.
      const shared = await call('attachBytes', 11, 'shared.png', png);
      const sharedBlock = 'Attached images (open each one with view_image before answering):\n' + JSON.stringify(shared);
      const firstChat = (await call('status', false)).chatId;
      await call('prompt', 'First chat sees it\n\n' + sharedBlock);
      await waitReady('deepseek', timeout);
      await delay(1200);      // the checkpoint of the turn is what remembers the copies
      await call('prompt', '/reset');
      await waitReady('deepseek', timeout);
      const secondChat = (await call('status', false)).chatId;
      assert.notEqual(secondChat, firstChat, 'the second chat is a chat of its own');
      await call('prompt', 'Second chat sees it\n\n' + sharedBlock);
      await waitReady('deepseek', timeout);
      await delay(1200);
      const answerFirst = stub(vscode.window, 'showWarningMessage', (...args) => Promise.resolve(args[2]));
      try { await call('deleteChat', firstChat); } finally { answerFirst(); }
      assert(fs.existsSync(shared), 'a copy another chat still cites is left alone');
      const answerLast = stub(vscode.window, 'showWarningMessage', (...args) => Promise.resolve(args[2]));
      try { await call('deleteChat', secondChat); } finally { answerLast(); }
      assert(!fs.existsSync(shared), 'the copies go with the last chat that cites them');
      await waitReady('deepseek', timeout);
      record('A copy stays while another chat still cites it');

      // The + button reads a file where it lies, so its size is nothing of
      // ours: a text file larger than the 25 MB the panel promises for a paste
      // is taken as it stands, while bytes over that limit are still refused.
      // An image keeps the limits of the tool that opens it instead.
      const bigFile = path.join(cwd, 'big-export.txt');
      fs.writeFileSync(bigFile, Buffer.alloc(26 * 1024 * 1024, 0x61));
      owned.push(bigFile);
      const big = await call('attachPaths', [bigFile]);
      assert.equal(big.items.length, 1, 'a text file of any size is attached with +');
      assert.equal(big.items[0].path, bigFile, 'it is read where it lies, with no copy');
      assert.equal(big.items[0].image, false);
      assert.equal(big.dropped, 0, 'nothing of it was thrown away');
      assert(!await call('attachBytes', 12, 'big-paste.txt', Buffer.alloc(26 * 1024 * 1024, 0x61)),
        'bytes over 25 MB are refused, as the panel promises');
      record('A large text file is attached with + without a copy');

      // A PNG chosen with + keeps its own path, and the chip of the message
      // that cites it still has a picture to show: the shrunk copy lives in a
      // folder of ours named for the file, which the chat cites as well, so it
      // goes with the chat while the file itself stays where it lies.
      const photo = path.join(cwd, 'photo.png');
      // A picture the chip can shrink: the magic alone is enough for the model,
      // but the thumbnail is made by sips, which wants a whole image.
      const realPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      fs.writeFileSync(photo, realPng);
      owned.push(photo);
      const still = (await call('attachPaths', [photo])).items[0];
      assert.equal(still.path, photo, 'the image keeps its own path');
      assert(still.thumb && fs.existsSync(still.thumb), 'the chip has a copy the webview can read');
      await call('prompt', 'A picture of it\n\nAttached images (open each one with view_image before answering):\n' + JSON.stringify(photo));
      await waitReady('deepseek', timeout);
      const cited = (await call('transcript')).filter(message => message.role === 'user').pop();
      assert(cited.images.length === 1 && cited.images[0].uri, 'the message shows its thumbnail at once');
      assert(!cited.display.includes('Attached images'), 'the block of paths is not shown');
      const photoFolder = path.dirname(still.thumb);
      const photoChat = (await call('status', false)).chatId;
      const answerPhoto = stub(vscode.window, 'showWarningMessage', (...args) => Promise.resolve(args[2]));
      try { await call('deleteChat', photoChat); } finally { answerPhoto(); }
      assert(!fs.existsSync(photoFolder), 'the copy of the image goes with the chat');
      assert(fs.existsSync(photo), 'the file the user chose stays where it lies');
      // The same picture asked for again, which is what the up arrow does with
      // a prompt: the folder of the thumbnail went away with the chat, and the
      // address the host kept of it goes with that folder. An address kept of a
      // file that is not there is a broken picture in the panel, where the icon
      // of the file is what a reader wants instead.
      await waitReady('deepseek', timeout);
      await call('prompt', 'A picture of it again\n\nAttached images (open each one with view_image before answering):\n' + JSON.stringify(photo));
      await waitReady('deepseek', timeout);
      const recalled = (await call('transcript')).filter(message => message.role === 'user').pop();
      assert.equal(recalled.images.length, 1, 'the message cites the picture again');
      assert.equal(recalled.images[0].uri, '', 'the address of the thumbnail that left is left behind');
      record('An image added with + shows its thumbnail and goes with its chat');

      // The panel keeps ten attachments for a message and knows how many are in
      // the way already: the host converts a picture it is asked for, and a
      // picture the message has no place for is not converted at all.
      const many = [];
      for (let n = 0; n < 24; n++) {
          const file = path.join(cwd, 'many' + n + '.png');
          fs.writeFileSync(file, realPng);
          many.push(file);
          owned.push(file);
      }
      const kept = await call('attachPaths', many, 3);
      assert.equal(kept.items.length, 3, 'the host stops where the message runs out of room');
      assert.equal(kept.dropped, 21, 'and says how many it left out, which is what the panel warns about');
      const none = await call('attachPaths', many, 0);
      assert.equal(none.items.length, 0, 'a message with no place left takes nothing of the list');
      assert.equal(none.dropped, 24, 'and still says the files were thrown away');
      const full = await call('attachPaths', many);
      assert.equal(full.items.length, 10, 'the + button fills one message when nobody said the room');
      assert.equal(full.dropped, 14, 'and counts the files beyond it for the panel');
      record('A drop of more pictures than fit is not converted whole, and is said');

      // A chat leaving the history takes its copies with it, but only those no
      // chat that stays has further use for. The history holds thirty chats, so
      // getting one out of the way takes thirty of them, and the reproduction
      // asks for the real thing: two chats citing one message, the older of the
      // two the oldest chat there is.
      const evictedFile = await call('attachBytes', 13, 'evicted.png', png);
      const evictedBlock = 'Attached images (open each one with view_image before answering):\n' + JSON.stringify(evictedFile);
      /** The chat of the prompt that just finished, once it is in the history:
          a chat is only saved with its checkpoint, and that is what remembers
          the copies it cites. */
      const waitSaved = async () => {
          for (let n = 0; n < 240; n++) {
              const status = await call('status', false);
              if (status.chats.some(chat => chat.id === status.chatId)) return status.chatId;
              await delay(250);
          }
          throw Error('the chat never reached the history');
      };
      const newChat = async text => {
          await call('prompt', '/reset');
          await waitReady('deepseek', timeout);
          await call('prompt', text);
          await waitReady('deepseek', timeout);
          return waitSaved();
      };
      await newChat('The oldest chat cites it\n\n' + evictedBlock);
      const oldest = (await call('status', false)).chatId;
      await newChat('A newer chat cites it too\n\n' + evictedBlock);
      for (let n = 0; n < 60; n++) {
          if (!(await call('status', false)).chats.some(chat => chat.id === oldest)) break;
          await newChat('Filler chat ' + n);
      }
      await delay(1200);
      assert(!(await call('status', false)).chats.some(chat => chat.id === oldest), 'the oldest chat left the history');
      assert(fs.existsSync(evictedFile), 'a chat leaving the history leaves the copies another chat cites');
      record('A chat leaving the history spares the copies still in use');

      // Every command, with each of the three models: the ones of the composer,
      // the words of ds4's terminal, and the ones of the command palette that
      // ask something first.
      process.env.FAKE_NEW = '1';
      {
      const stateNow = () => call('status', false);
      const told = [], asked = [];
      let pick = () => undefined;
      const quiet = [
        stub(vscode.window, 'showInformationMessage', async text => { told.push(text); }),
        stub(vscode.window, 'showErrorMessage', async text => { told.push(text); }),
        stub(vscode.window, 'showQuickPick', async (items, how) => { asked.push({ items: await items, how }); return pick(await items); }),
        stub(vscode.window, 'showOpenDialog', async how => { asked.push({ how }); })
      ];
      try {
        for (const [model, label] of [['mistral', 'Mistral 5 Nano'], ['qwen', 'Qwen3.8 Flash Next'], ['deepseek', 'DeepSeek V4 Flash']]) {
          clearLog();
          await call(model);
          const { pid } = await waitReady(model, timeout);
          await call('prompt', 'Hello ' + model);
          await waitReady(model, timeout, () => assistantContains('Reply to the plain prompt'));

          told.length = asked.length = 0;
          await call('prompt', '/status');
          assert.ok(told[0].includes(label) && told[0].includes('PID ' + pid), '/status names the model and its process: ' + told[0]);
          await call('prompt', '/file');
          assert.equal(asked.pop().how.canSelectMany, true, '/file opens the dialog of the files');
          await call('prompt', '/help');
          const list = asked.pop().items;
          assert.equal(list.length, 11, '/help lists the other commands');
          assert.ok(list.every(item => item.label.startsWith('/') && item.description), 'with what each one does');
          told.length = 0;
          pick = items => items.find(item => item.label === '/status');
          await call('prompt', '/help');
          assert.equal(told.length, 1, 'a command chosen from the list runs');
          pick = () => undefined;
          assert.ok(!(await call('transcript', false)).some(entry => entry.role === 'system'), 'and nothing of it goes into the chat');

          // What the panel does on the spot, says, or knows by another name.
          for (const menu of ['/model', '/mode', '/context', '/think', '/power', '/diff', '/history', '/list']) await call('prompt', menu);
          for (const [text, words] of [['/save', /by itself|da solo/], ['/steer on', /terminal/], ['/comit', /\/comit/]]) {
            await call('prompt', text);
            assert.match((await stateNow()).notice, words, text + ' gets an answer');
          }
          await call('prompt', '/compact');
          await waitReady(model, timeout);
          await call('prompt', '/rewind');
          assert.ok(asked.pop().items.length >= 1, '/rewind lists the turns of the chat');
          await call('prompt', '/commit');
          assert.equal((await stateNow()).phase, 'ready', 'a commit with nothing to commit leaves the model alone');
          assert.equal((await stateNow()).pid, pid, 'none of these touched the process');
          assert.deepEqual(promptLog().split('\n').filter(line => line && !line.startsWith('ARGS ')).map(line => line.trim()).filter(line => line.startsWith('/')), [],
            'and none of them reached the model');

          for (const command of ['/clear', '/new']) {
            const { chatId } = await stateNow();
            await call('prompt', command);
            await waitReady(model, timeout);
            assert.notEqual((await stateNow()).chatId, chatId, command + ' opens an empty chat');
          }
          assert.equal((await stateNow()).pid, pid, 'with the same process');
          await call('prompt', '/reset');
          const again = await waitReady(model, timeout, async () => (await stateNow()).pid !== pid);
          await waitExited(pid);

          // From the palette the mode is chosen in a list.
          pick = items => items.find(item => item.id === 'plan');
          await call('sessionMode');
          await waitReady(model, timeout, async () => (await stateNow()).mode === 'plan');
          assert.equal(asked.pop().items.length, 4);
          await waitExited(again.pid);
          const allow = stub(vscode.window, 'showWarningMessage', async (text, how, yes) => yes);
          pick = items => items.find(item => item.id === 'edit');
          try { await call('sessionMode'); } finally { allow(); }
          await waitReady(model, timeout, async () => (await stateNow()).mode === 'edit');
          pick = () => undefined;

          // The terminal of ds4, with the arguments of this model.
          await call('native');
          await waitFor('The native terminal of ' + model, timeout, () => promptLog().includes('TERMINAL ' + model + ' '));
          assert.equal((await stateNow()).phase, 'terminal');
          await call('stop');
          await waitFor('The terminal closed', timeout, async () => (await stateNow()).phase === 'stopped');
          await call('selectModel', model);
          await waitReady(model, timeout);
          record('Every command answers with ' + label);
        }
      } finally { quiet.forEach(undo => undo()); delete process.env.FAKE_NEW; }
      previousPid = (await stateNow()).pid;
      }

      // The vision encoder is a file the user points at. Qwen gets it when its
      // image switch is on, DeepSeek starts with the arguments it had before.
      const encoder = path.join(cwd, 'mmproj-Qwen3.8-Flash-Next-Q8_0.gguf');
      fs.writeFileSync(encoder, 'a fake mmproj for the smoke');
      owned.push(encoder);
      await vscode.workspace.getConfiguration('proxima').update('qwenVisionModel', encoder,
        vscode.ConfigurationTarget.Global);
      clearLog();
      await call('selectModel', 'qwen');
      await waitReady('qwen', timeout);
      assert(!promptLog().includes('--vision'), 'Qwen starts without the encoder until it is asked for');
      await call('saveTuning', 'qwen', { vision: 1 });
      clearLog();
      await call('restart');
      await waitReady('qwen', timeout);
      assert(promptLog().includes('--vision ' + encoder), 'Qwen was started with the encoder');
      await call('saveTuning', 'qwen', {});
      clearLog();
      await call('selectModel', 'deepseek');
      await waitReady('deepseek', timeout);
      assert(!promptLog().includes('--vision'), 'DeepSeek was started without it');
      await vscode.workspace.getConfiguration('proxima').update('qwenVisionModel', undefined,
        vscode.ConfigurationTarget.Global);
      record('The vision encoder goes to Qwen and not to DeepSeek');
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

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

// Executed by Node in a fixture process. One prompt is one task: a JSON line
// asking to write files inside the isolated working directory, or a plain line
// (the compaction summary, a resumed chat). Every prompt is appended to the
// --prompts file, so a test can read what the extension really sent. Ctrl-C on
// stdin is the panel asking to stop the turn, and a task can ask for a slow
// answer or a slow exit, which is how a stop during a restart is tested.
function fakeAgent() {
  const fs = require('node:fs');
  const path = require('node:path');
  const [model, ...args] = process.argv.slice(2);
  if (!args.includes('--non-interactive') ||
      (model === 'qwen' ? args[0] !== '--fast-code' : args.includes('--fast-code'))) {
    console.error('Unexpected launcher arguments for ' + model);
    process.exit(2);
  }
  const trace = fs.openSync(args[args.indexOf('--trace')+1], 'a');
  const prompts = args.includes('--prompts') ? fs.openSync(args[args.indexOf('--prompts')+1], 'a') : null;
  const capacity = model==='qwen'?8192:16384;
  fs.writeSync(trace,'2026-11-25 12:00:00.001 agent worker start ctx='+capacity+' backend=metal\n2026-11-25 12:00:00.002 tokens label=initial_system_prompt start=0 len=412\n');
  const marker = token => process.stderr.write(token + '\n');
  const ready = () => marker('+DWARFSTAR_WAITING');
  marker('+PROXIMA_CANCEL_SUPPORTED');
  marker('+PROXIMA_QUEUE_SUPPORTED');
  ready();
  let exitDelay = 0, pending = null;
  const answer = text => {
    pending = null;
    process.stdout.write(text + '\n', () => setTimeout(ready, 75));
  };
  const handle = line => {
    if (prompts !== null) fs.writeSync(prompts, line + '\n');
    if (!line.trim()) return;
    if (!line.startsWith('{')) {
      // The compaction summary writes a part of itself at once and takes the
      // rest of a second, so the panel can be interrupted while it is written.
      if (line.includes('Summarize our work')) {
        // The panel stops the model to restart it with this summary: closing has
        // to take a moment, so a test can ask for a Stop while it is happening.
        exitDelay = 1500;
        process.stdout.write('Partial summary\n');
        pending = setTimeout(() => answer('Summary of the work'), 1200);
        return;
      }
      answer('Compacted summary');
      return;
    }
    const task = JSON.parse(line);
    const writes = typeof task.file === 'string' ? [[task.file, task.body]] : [];
    for (const extra of task.files || []) writes.push([extra.file, extra.body]);
    for (const [name, body] of writes) {
      if (path.basename(name) !== name || !name.startsWith('smoke-')) throw new Error('Unsupported fixture filename');
      fs.writeFileSync(name, body, { flag: task.over ? 'w' : 'wx' });
    }
    // Two Chrome permission requests in one turn: the panel answers the first,
    // and one answered "for this session" must answer the second as well.
    if (task.approve) {
      marker('+PROXIMA_WEB_APPROVAL');
      setTimeout(() => marker('+PROXIMA_WEB_APPROVAL'), 250);
    }
    exitDelay = task.slowExit || 0;
    if (task.slowReply) pending = setTimeout(() => answer('Saved ' + task.reply), task.slowReply);
    else answer('Saved ' + task.reply);
  };
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    for (const char of String(chunk)) {
      if (char === '\x03') {
        // The turn stops where it is: the agent acknowledges and waits again.
        if (pending) { clearTimeout(pending); pending = null; }
        marker('+PROXIMA_CANCEL_ACK');
        ready();
        continue;
      }
      // Submit and the approval answers are control bytes with no text in them.
      if (char === '\x1d' || char === '\x1e' || char === '\x1f') continue;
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
  for (const model of ['qwen', 'deepseek']) {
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
      'commitTurn', 'rewind', 'sessionMode', 'compact', 'exportChat', 'renameChat', 'deleteChat', 'browseModel',
      'interrupt']) {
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

      // Full access is where the agent asks for permission. Two Chrome requests
      // in one turn: the first is answered with "for this session", so the
      // second has to be answered without showing the picker again.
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
        await call('prompt', JSON.stringify({ file: approveName, body: 'approved \u2713\n', reply: 'approve', approve: true }));
        await waitReady('deepseek', timeout, () => assistantContains('Saved approve'));
      } finally { answerChoice(); }
      assert.equal(asked, 1, 'the second request of the same kind was answered for the session');
      assert.ok(fs.existsSync(approveFile), 'the turn ran to the end');
      record('Session approval answered the second request without asking');

      // A plain restart starts a new chat, so the model needs something to
      // summarize before /compact has a transcript to work with.
      const warmName = 'smoke-warm-' + randomBytes(6).toString('hex') + '.txt';
      const warmFile = path.join(cwd, warmName);
      owned.push(warmFile);
      await call('prompt', JSON.stringify({ file: warmName, body: 'warm \u2713\n', reply: 'warm' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved warm'));

      // An interrupted compaction must not restart the model with the reply
      // that came before the summary, nor say the context was freed.
      const compactPid = (await call('status', false)).pid;
      const answerCompact = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      clearLog();
      const interruptedAfter = (await call('status', false)).turns;
      const compacting = call('compact');
      await waitFor('Summary turn is running', timeout, async () => (await call('status', false)).phase === 'busy');
      await call('interrupt');
      await compacting;
      answerCompact();
      // The interrupted turn is only over when its comparison is done: the next
      // /compact is allowed to start only after that.
      await waitFor('Interrupted turn closed', timeout, async () => (await call('status', false)).turns === interruptedAfter + 1);
      assert.equal((await call('status', false)).pid, compactPid, 'an interrupted compaction keeps the running model');
      assert.ok(!promptLog().includes('Previous conversation (summary)'), 'the unfinished summary is not pinned');
      record('An interrupted compaction leaves the context as it was');

      // The same command, once the summary arrives, starts the model again and
      // hands that summary to the new session.
      const summaryPid = (await call('status', false)).pid;
      const answerSummary = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      clearLog();
      try { await call('compact'); } finally { answerSummary(); }
      const compacted = await call('status', false);
      assert.notEqual(compacted.pid, summaryPid, 'compaction started the model again');
      assert.equal(compacted.phase, 'ready', 'the notice waits until the model can take a prompt');
      const afterSummary = 'smoke-after-summary-' + randomBytes(6).toString('hex') + '.txt';
      await call('prompt', JSON.stringify({ file: afterSummary, body: 'summary \u2713\n', reply: 'summary' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved summary'));
      assert.ok(promptLog().includes('Previous conversation (summary):'), 'the new session was given the summary');
      assert.ok(promptLog().includes('Summary of the work'), 'the summary text itself went into the prompt');
      record('Compaction restarted the model with the summary');

      // A Stop during the restart of a compaction must not leave that summary
      // behind: the next start of this chat continues from its transcript, and
      // the summary of one compaction does not travel to another chat.
      const warmAgainName = 'smoke-warm2-' + randomBytes(6).toString('hex') + '.txt';
      owned.push(path.join(cwd, warmAgainName));
      await call('prompt', JSON.stringify({ file: warmAgainName, body: 'warm \u2713\n', reply: 'warm' }));
      await waitReady('deepseek', timeout, () => assistantContains('Saved warm'));
      const answerStopped = stub(vscode.window, 'showWarningMessage', async (...args) => args[2]);
      const stoppedCompact = call('compact');
      await waitFor('Summary turn of the stopped compaction', timeout, async () => (await call('status', false)).phase === 'busy');
      await waitFor('Restart of the stopped compaction', timeout, async () => (await call('status', false)).phase === 'stopping');
      await call('stop');
      await stoppedCompact;
      answerStopped();
      await waitFor('Stopped after the interrupted compaction', timeout, async () => (await call('status', false)).phase === 'stopped');
      await call('selectModel', 'deepseek');
      await waitReady('deepseek', timeout);
      clearLog();
      await call('prompt', 'Continue the work');
      await waitFor('Prompt after the stopped compaction', timeout, () => promptLog().includes('Continue the work'));
      assert.ok(!promptLog().includes('Previous conversation (summary)'),
        'the summary of the stopped compaction did not survive into the next start');
      assert.ok(promptLog().includes('Previous conversation (recent excerpt)'),
        'the next start continues from the transcript of the chat');
      await waitReady('deepseek', timeout);
      record('A restart after a stopped compaction uses the transcript');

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

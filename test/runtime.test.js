'use strict';

const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, rm, realpath } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AgentSession, resolveLauncher } = require('../src/runtime');

function stateWhen(session, predicate) {
  if (predicate(session.state)) return Promise.resolve(session.state);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      session.off('state', onState);
      reject(new Error('Unexpected state: ' + JSON.stringify(session.state)));
    }, 5000);
    function onState(state) {
      if (!predicate(state)) return;
      clearTimeout(timeout);
      session.off('state', onState);
      resolve(state);
    }
    session.on('state', onState);
  });
}

const fixture = String.raw`#!/usr/bin/env node
'use strict';
const args = process.argv.slice(2);
const { stdout, stderr } = process;
const WAITING = '+DWARFSTAR_WAITING';
stderr.write('cwd=' + process.cwd() + '\nargs=' + JSON.stringify(args) + '\n');
stderr.write('info: ' + WAITING + '\n');
stderr.write('+PROXIMA_CANCEL_SUPPORTED\n+PROXIMA_QUEUE_SUPPORTED\n+PROXIMA_SUBMIT_SUPPORTED\n');
if (process.env.PROXIMA_RESTORE_SHA) {
  if (process.env.PROXIMA_RESTORE_SHA === 'a'.repeat(40)) stderr.write('+PROXIMA_REREAD 0 1 900\n+PROXIMA_REREAD 1 1 900\n');
  stderr.write(process.env.PROXIMA_RESTORE_SHA === 'a'.repeat(40)
    ? '+PROXIMA_RESTORED\n' : '+PROXIMA_RESTORE_FAILED\n');
}
if (process.env.FAKE_NEW) stderr.write('+PROXIMA_NEW_SUPPORTED\n+PROXIMA_ROUNDS_SUPPORTED\n+PROXIMA_CHUNK 2048\n');
if (process.env.FAKE_COMPACT) stderr.write('+PROXIMA_COMPACT_FROM 5000\n');
if (process.env.PROXIMA_STEPS === '1' && process.env.FAKE_STEPS) stderr.write('+PROXIMA_STEPS_SUPPORTED\n');
if (args.includes('--trace')) {
  // The context trace the panel reads for its ring, written on fd 3.
  const fs = require('node:fs');
  const trace = line => fs.writeSync(3, '2026-11-25 12:05:10.021 ' + line + '\n');
  trace('agent worker start ctx=8192 backend=metal');
  trace('tokens label=initial_system_prompt start=0 len=150');
}
stderr.write('+DWARF');
setTimeout(() => stderr.write('STAR_WAITING\r\n'), 15);
process.stdin.setEncoding('utf8');
let asking = false;
process.stdin.on('data', text => {
  if (text.includes('\x1d')) { stderr.write('submit-now\n'); text = text.replace(/\x1d/g, ''); }
  if (text.includes('\x03')) {
    stderr.write(WAITING+'\n+PROXIMA_CANCEL_ACK\n'+WAITING+'\n');
    return;
  }
  if (text === '\x1a') {
    if (process.env.FAKE_COMPACT === 'slow') return;
    stderr.write('+PROXIMA_PREFILL 900 6000 700\n+PROXIMA_COMPACTED 6000 ');
    setTimeout(() => stderr.write(process.env.FAKE_COMPACT + '\n' + WAITING + '\n'), 15);
    return;
  }
  if (text === '\x1c') {
    const answer = process.env.FAKE_NEW === 'ok' ? '+PROXIMA_SAVED ' + 'c'.repeat(40) + '\n+PROXIMA_NEW\n' : '+PROXIMA_NEW_FAILED\n';
    if (process.env.FAKE_NEW === 'die') process.exit(0);
    if (process.env.FAKE_NEW === 'slow') return;
    stderr.write(answer.slice(0, 55));
    setTimeout(() => stderr.write(answer.slice(55) + WAITING + '\n'), 15);
    return;
  }
  if (text.startsWith('rounds')) {
    stderr.write('+PROXIMA_ROUND 0 5000 4000 1200 7 350\n+PROXIMA_ROUND 1 5100 5007 90 30');
    setTimeout(() => stderr.write('0 9000\n' + WAITING + '\n'), 15);
    return;
  }
  if (text.startsWith('no-memory')) {
    stderr.write('ds4: Metal command batch failed: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory)\n');
    stderr.write('ds4-agent: Qwen3.8 prefill failed at token 1561\n');
    process.exit(1);
  }
  if (text.startsWith('browser')) {
    stderr.write('+PROXIMA_WEB');
    setTimeout(() => stderr.write('_APPROVAL\n'), 15);
    return;
  }
  if (text.startsWith('other permission')) {
    const payload = Buffer.from('Confermi questa operazione? È richiesta una scelta.').toString('hex');
    stderr.write('+PROXIMA_APPROVAL fixture.operation ' + payload.slice(0, 13));
    setTimeout(() => stderr.write(payload.slice(13) + '\r\n'), 15);
    return;
  }
  if (text === '\x1e' || text === '\x1f') {
    stdout.write(text === '\x1f' ? 'browser allowed\n' : 'browser denied\n');
    stderr.write(WAITING+'\n');
    return;
  }
  if (text.startsWith('unsaved ')) {
    const why = text.startsWith('unsaved image') ? 'sessions containing images cannot be saved yet' : 'failed to create cache';
    stderr.write('ds4-agent: session save failed: ' + why + '\n+PROXIMA_SAVE_FAILED\n' + WAITING + '\n');
    return;
  }
  if (text.startsWith('hold')) { stderr.write('holding\n'); return; }
  if (text.startsWith('steps')) { asking = true; stderr.write('+PROXIMA_ST'); setTimeout(() => stderr.write('EP\n'), 15); return; }
  if (asking) {
    // The answer of the panel: a message, or nothing.
    stderr.write('answer=' + JSON.stringify(text) + '\n');
    asking = text.startsWith('one');
    if (process.env.FAKE_STEPS === 'deaf') return;
    if (text) stderr.write('+DWARFSTAR_QUEUED\n');
    setTimeout(() => stderr.write(asking ? '+PROXIMA_STEP\n' : WAITING + '\n'), 15);
    return;
  }
  if (text.startsWith('escape')) {
    // A background command that outlives the agent and keeps its output pipes.
    const shell = require('node:child_process').spawn('/bin/sh', ['-c', 'sleep 30 & echo escaped=$! >&2'],
      { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
    shell.unref();
    return;
  }
  if (text.startsWith('fail')) {
    stderr.write('model unavailable\n');
    process.exitCode = 6;
    process.stdin.destroy();
    return;
  }
  stderr.write('+DWARFSTAR_QUEUED\n');
  const bytes = Buffer.from('résumé of ' + text);
  const mid = bytes.indexOf(0xc3) + 1;
  stdout.write(bytes.subarray(0, mid));
  setTimeout(() => {
    stdout.write(bytes.subarray(mid));
    if (text.startsWith('save checkpoint')) {
      stderr.write('+PROXIMA_SAVED '+ 'a'.repeat(20));
      setTimeout(() => stderr.write('a'.repeat(20)+'\n'+WAITING+'\n'),15);
    } else setTimeout(() => stderr.write(WAITING + '\n'), 15);
  }, 15);
});
`;

async function setup(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ds4-runtime-test-')));
  const cwd = path.join(dir, 'project with spaces');
  await mkdir(cwd);
  for (const file of ['agent-qwen', 'agent-deepseek']) {
    await writeFile(path.join(dir, file), fixture, { mode: 0o700 });
  }
  const session = new AgentSession();
  t.after(async () => {
    await session.stop();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, cwd, session };
}

test('paths use local launchers and preserve spaces', () => {
  assert.throws(()=>resolveLauncher('', 'qwen'));
  assert.equal(resolveLauncher('~/with space', 'deepseek'), path.join(os.homedir(), 'with space/agent-deepseek'));
  assert.throws(() => resolveLauncher('relative', 'qwen'));
  assert.throws(() => resolveLauncher('', 'constructor'));
});

test('reading fragmented UTF-8 and marker lines, input and diagnostics are distinct', async t => {
  const { session, dir, cwd } = await setup(t);
  const out = { stdout: '', stderr: '' };
  session.on('output', event => { out[event.stream] += event.text; });
  await session.start({ model: 'qwen', launcherDir: dir, cwd });
  assert.equal(session.state.phase, 'loading');
  assert.throws(() => session.send('too early'));
  await stateWhen(session, s => s.phase === 'ready');
  assert.ok(Number.isSafeInteger(session.state.pid));
  assert.equal(session.state.cwd, cwd);
  assert.match(out.stderr, /args=\["--fast-code","--mtp","--non-interactive","-sys","[^"]*Session mode: Edit/);
  assert.ok(out.stderr.includes('info: +DWARFSTAR_WAITING'));
  assert.throws(() => session.send(' '));
  session.send('first\nline');
  assert.equal(session.state.phase, 'busy');
  assert.throws(() => session.send('duplicate'));
  await stateWhen(session, s => s.phase === 'ready');
  assert.equal(out.stdout, 'résumé of first\nline\n');
  assert.doesNotMatch(out.stderr, /^\+DWARF/m);
  assert.ok(out.stderr.includes('cwd=' + cwd));
  await session.stop();
  assert.equal(session.state.phase, 'stopped');
  assert.equal(session.state.pid, null);
});

test('switches session in order without stale close events', async t => {
  const { session, dir, cwd } = await setup(t);
  const output = [];
  session.on('output', event => output.push(event.text));
  const start = model => session.start({ model, launcherDir: dir, cwd });
  await start('qwen');
  await stateWhen(session, s => s.phase === 'ready');
  const firstPid = session.state.pid;
  await Promise.all([session.stop(), start('deepseek')]);
  await stateWhen(session, s => s.phase === 'ready' && s.model === 'deepseek');
  assert.notEqual(session.state.pid, firstPid);
  assert.ok(output.join('').includes('args=["--non-interactive","-sys",'));
  assert.throws(() => process.kill(firstPid, 0), { code: 'ESRCH' });
  session.send('fail');
  const failed = await stateWhen(session, s => s.phase === 'error');
  assert.match(failed.detail, /6.*model unavailable/);
  await start('qwen');
  await stateWhen(session, s => s.phase === 'ready');
});

test('stopping finishes when a background command keeps the agent pipes open', async t => {
  const { session, dir, cwd } = await setup(t);
  let escaped;
  session.on('output', event => { const m = /escaped=(\d+)/.exec(event.text); if (m) escaped = Number(m[1]); });
  t.after(() => { try { process.kill(escaped, 'SIGKILL'); } catch {} });
  await session.start({ model: 'qwen', launcherDir: dir, cwd });
  await stateWhen(session, s => s.phase === 'ready');
  session.send('escape');
  // Until the agent has reaped the shell, the command is in one of its groups
  // and is stopped with it: an exited shell stays in the process table a moment.
  const field = (name, pid) => { try { return execFileSync('/bin/ps', ['-o', name + '=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; } };
  while (!escaped) await new Promise(resolve => setTimeout(resolve, 20));
  const shell = field('pgid', escaped);
  while (field('pid', shell)) await new Promise(resolve => setTimeout(resolve, 20));
  await session.stop();
  assert.equal(session.state.phase, 'stopped');
  process.kill(escaped, 0); // Still running: only Proxima's ends of the pipes were closed.
  await session.start({ model: 'qwen', launcherDir: dir, cwd });
  await stateWhen(session, s => s.phase === 'ready');
});

test('spawn failure can be recovered without leaving a phantom process', async t => {
  const { session, dir, cwd } = await setup(t);
  await assert.rejects(session.start({ model: 'qwen', launcherDir: cwd, cwd, mode: 'full' }), { code: 'ENOENT' });
  await session.start({ model: 'qwen', launcherDir: dir, cwd });
  await stateWhen(session, s => s.phase === 'ready');
  await session.stop();
  assert.equal(session.state.phase, 'stopped');
});

test('a model that fills the memory of the GPU says so, not only where it stopped', async t => {
  const { session, dir, cwd } = await setup(t);
  await session.start({ model: 'qwen', launcherDir: dir, cwd });
  await stateWhen(session, s => s.phase === 'ready');
  session.send('no-memory');
  const { detail } = await stateWhen(session, s => s.phase === 'error');
  assert.equal(detail, 'Exit code 1 · GPU out of memory · ds4-agent: Qwen3.8 prefill failed at token 1561');
});

test('stopping an active turn closes the old PID before a new session starts', async t => {
  const { session, dir, cwd } = await setup(t);
  const start = model => session.start({ model, launcherDir: dir, cwd });
  await start('qwen');
  await stateWhen(session, s => s.phase === 'ready');
  session.send('active');
  const firstPid = session.state.pid;
  await start('deepseek');
  await stateWhen(session, s => s.phase === 'ready');
  assert.equal(session.state.model, 'deepseek');
  assert.throws(() => process.kill(firstPid, 0), { code: 'ESRCH' });
});

test('interrupt returns to ready and accepts another turn in the same process', async t => {
  const {session,dir,cwd} = await setup(t);
  await session.start({model:'qwen',launcherDir:dir,cwd});
  const {pid} = await stateWhen(session,s=>s.phase==='ready');
  session.send('hold');
  assert.ok(session.interrupt());
  assert.equal(session.interrupt(),false);
  await stateWhen(session,s=>s.phase==='ready');
  session.send('second');
  assert.equal((await stateWhen(session,s=>s.phase==='ready')).pid,pid);
});

test('native session markers survive fragmented stderr and report restore failures', async t => {
  const {session,dir,cwd} = await setup(t);
  const opts = {model:'qwen', launcherDir:dir, cwd};
  const events = [];
  session.on('nativeSaved',sha=>events.push(sha));
  session.on('nativeRestore',restored=>events.push(restored));
  session.on('reread',({done,pictures,tokens})=>events.push([session.state.phase,done,pictures,tokens]));
  await session.start(opts);
  await stateWhen(session,s=>s.phase==='ready');
  session.send('save checkpoint');
  await stateWhen(session,s=>s.phase==='ready');
  assert.deepEqual(events,['a'.repeat(40)]);
  await session.start({...opts,nativeSession:events[0]});
  await stateWhen(session,s=>s.phase==='ready');
  await session.start({...opts,nativeSession:'b'.repeat(40)});
  await stateWhen(session,s=>s.phase==='ready');
  assert.deepEqual(events,['a'.repeat(40),['loading',0,1,900],['loading',1,1,900],true,false]);
});

test('a resumed chat keeps its saved context on the ring while the model starts', async t => {
  const {session,dir,cwd} = await setup(t);
  const samples = [];
  session.on('usage', usage => samples.push(usage));
  const opts = {model:'qwen', launcherDir:dir, cwd, measureContext:true, savedUsage:{used:5000, capacity:128000}};
  // The engine has the session back: the ring keeps the saved number, and takes
  // the capacity from the engine, which is 8192 here, not the saved 128000.
  await session.start({...opts, nativeSession:'a'.repeat(40)});
  await stateWhen(session,s=>s.phase==='ready');
  await new Promise(r=>setTimeout(r,200));
  assert.ok(samples.length, 'no context sample reached the panel');
  assert.ok(samples.every(u=>u.used!==150), 'the system prompt alone took the ring');
  assert.deepEqual(samples.at(-1), {used:5000, capacity:8192});
  // The session does not come back: the engine's own measurement takes the ring.
  samples.length = 0;
  await session.start({...opts, nativeSession:'b'.repeat(40)});
  await stateWhen(session,s=>s.phase==='ready');
  await new Promise(r=>setTimeout(r,200));
  assert.equal(samples.at(-1).used, 150);
});

test('a new chat opens in the running process, after the chat before it is saved', async t => {
  const {session,dir,cwd} = await setup(t);
  const seen = [];
  for (const event of ['nativeSaved','usage','chunk']) session.on(event, value => seen.push([event, value]));
  await session.start({model:'qwen',launcherDir:dir,cwd,measureContext:true,env:{FAKE_NEW:'ok'}});
  const {pid, canNew} = await stateWhen(session,s=>s.phase==='ready');
  assert.equal(canNew,true);
  assert.deepEqual(seen.find(([event])=>event==='chunk'),['chunk',2048]);
  await new Promise(r=>setTimeout(r,150));
  seen.length = 0;
  for (let i = 0; i < 10; i++) {
    const opening = session.newChat();
    // Nothing reaches the agent while it changes chat.
    assert.equal(session.state.phase,'busy');
    assert.throws(()=>session.send('too early'),/ready/);
    assert.throws(()=>session.enqueue('too early'),/queued prompt/);
    assert.equal(session.interrupt(),false);
    assert.equal(await session.newChat(),false);
    const opened = await opening;
    assert.ok(opened);
    assert.equal(session.state.phase,'busy');
    opened.ready();
    assert.equal(session.state.phase,'ready');
    assert.equal(session.state.pid,pid);
  }
  assert.equal(seen.filter(([event])=>event==='nativeSaved').length,10);
  assert.deepEqual(seen.filter(([event])=>event==='usage').at(-1)[1],{used:150,capacity:8192});
  session.send('after');
  assert.equal((await stateWhen(session,s=>s.phase==='ready')).pid,pid);
});

test('a new chat that cannot open says so and never hangs', async t => {
  const {session,dir,cwd} = await setup(t);
  const start = async env => { await session.start({model:'qwen',launcherDir:dir,cwd,env}); await stateWhen(session,s=>s.phase==='ready'); };
  await start({});
  assert.equal(await session.newChat(),false,'an agent without the command');
  assert.equal(session.state.phase,'ready');
  await start({FAKE_NEW:'fail'});
  assert.equal(await session.newChat(),false);
  assert.equal(session.state.phase,'ready');
  await start({FAKE_NEW:'die'});
  assert.equal(await session.newChat(),false);
  await start({FAKE_NEW:'slow'});
  const waiting = session.newChat();
  await session.stop();
  assert.equal(await waiting,false,'a stop ends the wait');
});

test('a summary on request keeps the session busy until it is done', async t => {
  const {session,dir,cwd} = await setup(t);
  const seen = [];
  session.on('compacted',value=>seen.push([session.state.phase,value]));
  const start = async env => { await session.start({model:'qwen',launcherDir:dir,cwd,env}); return stateWhen(session,s=>s.phase==='ready'); };
  assert.equal((await start({})).compactFrom,undefined);
  assert.equal(session.compact(),false,'an agent without the command');
  assert.equal(session.state.phase,'ready');
  const {pid,compactFrom} = await start({FAKE_COMPACT:'800'});
  assert.equal(compactFrom,5000);
  assert.equal(session.compact(),true);
  assert.deepEqual([session.state.phase,session.state.compacting],['busy',true]);
  assert.equal(session.compact(),false);
  assert.throws(()=>session.send('too early'),/ready/);
  assert.throws(()=>session.enqueue('too early'),/queued prompt/);
  const after = await stateWhen(session,s=>s.phase==='ready');
  assert.deepEqual([after.pid,after.compacting],[pid,false]);
  assert.deepEqual(seen.splice(0),[['busy',{before:6000,after:800,stopped:false}]]);
  // Stopped: whatever the agent says next, the chat goes on.
  await start({FAKE_COMPACT:'slow'});
  assert.equal(session.compact(),true);
  assert.equal(session.interrupt(),true);
  assert.equal((await stateWhen(session,s=>s.phase==='ready')).compacting,false);
  session.send('after');
  await stateWhen(session,s=>s.phase==='ready');
});

test('rounds arrive before the end of the turn, whole', async t => {
  const {session,dir,cwd} = await setup(t);
  const seen = [];
  session.on('round',round=>seen.push([session.state.phase,round]));
  await session.start({model:'qwen',launcherDir:dir,cwd,env:{FAKE_NEW:'ok'}});
  await stateWhen(session,s=>s.phase==='ready');
  session.send('rounds');
  await stateWhen(session,s=>s.phase==='ready');
  assert.deepEqual(seen,[
    ['busy',{round:0,prompt:5000,cached:4000,prefillMs:1200,generated:7,generationMs:350}],
    ['busy',{round:1,prompt:5100,cached:5007,prefillMs:90,generated:300,generationMs:9000}]
  ]);
  assert.throws(()=>session.send('a control \x1c byte'),/Invalid/);
});

test('a busy session forwards one queued prompt and keeps the process alive', async t => {
  const {session,dir,cwd} = await setup(t);
  await session.start({model:'qwen',launcherDir:dir,cwd,snapshotFrequency:'everyThreeTurns'});
  const ready = await stateWhen(session,s=>s.phase==='ready');
  assert.equal(ready.canQueue,true);
  const held = new Promise(resolve=>session.on('output',e=>{if(e.text.includes('holding')) resolve();}));
  session.send('hold');
  await held;
  session.enqueue('follow-up');
  assert.equal(session.state.queued,true);
  assert.throws(()=>session.enqueue('duplicate'),/queued prompt/);
  const next = await stateWhen(session,s=>s.phase==='ready');
  assert.equal(next.queued,false);
  assert.equal(next.pid,ready.pid);
});

test('the agent asks for the queue between two rounds, and gets a message or nothing', async t => {
  const {session,dir,cwd} = await setup(t);
  let stderr = '';
  session.on('output', ({stream,text}) => { if (stream === 'stderr') stderr += text; });
  const seen = [], give = ['one\nof two lines', undefined];
  session.on('queueTaken',()=>seen.push('taken'));
  session.on('queueLost',()=>seen.push('lost'));
  const asked = answer => { seen.push('asked'); const text = give.shift(); if (text) answer(text); };
  session.on('step',asked);
  const start = async kind => { await session.start({model:'qwen',launcherDir:dir,cwd,env:{FAKE_STEPS:kind}}); return stateWhen(session,s=>s.phase==='ready'); };
  assert.equal((await start('ok')).canStep,true);
  session.send('steps');
  await stateWhen(session,s=>s.phase==='ready');
  assert.deepEqual(seen.splice(0),['asked','taken','asked']);
  assert.deepEqual([...stderr.matchAll(/answer=(.*)/g)].map(m=>JSON.parse(m[1])),['one\nof two lines\n','']);
  // A stop that comes before the agent has the message: it goes back.
  await start('deaf');
  give.push('one, lost');
  const holds = new Promise(resolve=>session.once('step',()=>setImmediate(resolve)));
  session.send('steps');
  await holds;
  assert.equal(session.interrupt(),true);
  await stateWhen(session,s=>s.phase==='ready');
  assert.deepEqual(seen.splice(0),['asked','lost']);
  // Nobody listens, or the text cannot be sent: the turn goes on all the same.
  session.off('step',asked);
  session.once('step',answer=>answer('bad \x1d byte'));
  await start('ok');
  session.send('steps');
  await stateWhen(session,s=>s.phase==='ready');
  assert.deepEqual(seen,[]);
});

test('prompts end with the immediate-submit byte when the agent supports it', {timeout:10000}, async t => {
  const {dir, cwd, session} = await setup(t);
  let stderr = '';
  session.on('output', ({stream,text}) => { if (stream === 'stderr') stderr += text; });
  await session.start({model:'deepseek',launcherDir:dir,cwd,mode:'full'});
  await stateWhen(session, state => state.phase === 'ready');
  assert.throws(() => session.send('prompt\x1d'), /Invalid message/);
  session.send('hello');
  await stateWhen(session, state => state.phase === 'ready');
  assert.match(stderr, /submit-now/);
});

test('browser approval is explicit, scoped to the turn, and kept out of prompts', {timeout:10000}, async t => {
  const {dir, cwd, session} = await setup(t);
  const {once} = require('node:events');
  let output = '';
  session.on('output', ({stream,text}) => { if (stream === 'stdout') output += text; });
  // stdout and the stderr Ready marker are separate pipes with no ordering
  // between them, so wait for the text itself.
  const printed = async expected => {
    while (output.length < expected.length) await once(session,'output');
    assert.equal(output,expected);
  };
  await session.start({model:'deepseek',launcherDir:dir,cwd,mode:'full'});
  const ready = () => stateWhen(session, state => state.phase === 'ready');
  await ready();
  assert.throws(() => session.send('prompt\x1f'), /Invalid message/);

  async function requestApproval(prompt) {
    const request = once(session,'approval');
    session.send(prompt);
    const [approval] = await request;
    return approval;
  }

  const denied = await requestApproval('browser research');
  assert.equal(denied.kind,'browser.start');
  denied.answer(false);
  await ready();
  await printed('browser denied\n');

  const cancelled = await requestApproval('browser research');
  assert.equal(session.interrupt(),true);
  assert.equal(cancelled.signal.aborted,true);
  await ready();

  const allowed = await requestApproval('other permission');
  assert.equal(allowed.kind,'fixture.operation');
  assert.equal(allowed.message,'Confermi questa operazione? È richiesta una scelta.');
  cancelled.answer(true);
  denied.answer(true);
  allowed.answer(true);
  await ready();
  await printed('browser denied\nbrowser allowed\n');
});

test('a failed save says whether an image is the reason', {timeout:10000}, async t => {
  const {dir, cwd, session} = await setup(t);
  const {once} = require('node:events');
  await session.start({model:'deepseek',launcherDir:dir,cwd});
  const ready = () => stateWhen(session, state => state.phase === 'ready');
  await ready();
  // The other reason comes last: an older line must not answer for it.
  for (const [prompt, images] of [['unsaved image',true],['unsaved other',false]]) {
    const failed = once(session,'nativeSaveFailed');
    session.send(String(prompt));
    assert.deepEqual((await failed)[0],{images});
    await ready();
  }
});

test('a request nobody answers is denied and says it expired', {timeout:10000}, async t => {
  const {dir, cwd, session} = await setup(t);
  const {once} = require('node:events');
  await session.start({model:'deepseek',launcherDir:dir,cwd,mode:'full'});
  const ready = () => stateWhen(session, state => state.phase === 'ready');
  await ready();
  // Only the 30 second timer of the request is shortened.
  const real = global.setTimeout;
  t.after(() => { global.setTimeout = real; });
  global.setTimeout = /** @type {any} */ ((fn, ms, ...args) => real(fn, ms === 30000 ? 50 : ms, ...args));
  const request = once(session,'approval');
  session.send('other permission');
  const [expired] = await request;
  global.setTimeout = real;
  await ready();
  assert.equal(expired.signal.aborted,true);
  assert.equal(expired.signal.reason,'expired');

  const next = once(session,'approval');
  session.send('other permission');
  const [interrupted] = await next;
  session.interrupt();
  assert.equal(interrupted.signal.aborted,true);
  assert.notEqual(interrupted.signal.reason,'expired','a stopped turn is not an unanswered request');
  await ready();
});

test('session modes map to Seatbelt write and network policies', {skip: process.platform !== 'darwin'}, async t => {
  const { launchCommand } = require('../src/runtime');
  const { execFile } = require('node:child_process');
  const { mkdtemp, rm, realpath } = require('node:fs/promises');
  const os = require('node:os');
  // The agent runs at the highest disk I/O tier, through taskpolicy, in every mode.
  assert.deepEqual(launchCommand('/usr/bin/true', ['-a'], { mode: 'full' }), { executable: '/usr/sbin/taskpolicy', args: ['-d', 'important', '/usr/bin/true', '-a'] });
  assert.deepEqual(launchCommand('/missing/x', [], { mode: 'full' }), { executable: '/missing/x', args: [] });
  const base = await realpath(await mkdtemp(path.join(os.homedir(), '.proxima-sandbox-test-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = path.join(base, 'project');
  await require('node:fs/promises').mkdir(project);
  const run = (mode, target) => new Promise(resolve => {
    const cmd = launchCommand('/usr/bin/touch', [target], { mode, cwd: project });
    execFile(cmd.executable, cmd.args, error => resolve(!error));
  });
  assert.equal(await run('edit', path.join(project, 'inside')), true);
  assert.equal(await run('edit', path.join(base, 'outside')), false);
  assert.equal(await run('read', path.join(project, 'inside-read')), false);
  assert.equal(await run('full', path.join(base, 'outside-full')), true);
  const engine = launchCommand('/usr/bin/touch', [], { mode: 'full', protectedRoot: project });
  assert.equal(engine.args[2], '/usr/bin/sandbox-exec');
  assert.match(engine.args[4], /deny network-outbound/);
});

// A file of the project that another program obeys, and an application opened
// by the agent, would both run outside the limits of the mode.
test('nothing the agent writes makes a program outside the sandbox run a command', {skip: process.platform !== 'darwin'}, async t => {
  const { launchCommand } = require('../src/runtime');
  const { captureGit } = require('../src/git-snapshot');
  const { spawnSync } = require('node:child_process');
  const fs = require('node:fs'), os = require('node:os');
  const home = fs.realpathSync(os.homedir());
  // An accent and a quote: the name of the folder goes into a pattern.
  const base = fs.mkdtempSync(path.join(home, '.proxima-sandbox-test-')), project = path.join(base, 'è un "prova"');
  fs.mkdirSync(project);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const outside = path.join(base, 'escaped');
  const user = command => assert.equal(spawnSync('/bin/sh', ['-c', command], { cwd: project }).status, 0, command);
  user('git init -q . && git config user.email t@example.invalid && git config user.name t && git config commit.gpgsign false && echo a > a.txt && git add . && git commit -qm one && git branch config && git branch feature/hooks');
  const config = fs.readFileSync(path.join(project, '.git/config'), 'utf8');
  const agent = (command, options = { mode: 'edit' }) => {
    const cmd = launchCommand('/bin/sh', ['-c', command], { cwd: project, ...options });
    return spawnSync(cmd.executable, cmd.args, { cwd: project, encoding: 'utf8' });
  };
  for (const command of [
    'git config core.fsmonitor /x', 'echo x >> .git/config', 'echo x >> .GIT/Config', 'mv a.txt .git/config', 'echo x > .git/config.worktree',
    'echo x > .git/hooks/pre-commit', 'mv .git/hooks .git/h', 'mv .git g', 'mkdir -p s && git init -q s', 'mkdir -p s; echo "gitdir: x" > s/.git', 'mkdir -p s; ln -s /private/tmp s/.git',
    'mkdir -p n; mv n .vscode', 'mkdir .VSCode', 'mkdir .idea', 'mkdir .cursor', 'mkdir .claude', 'mkdir .codex', 'echo {} > .mcp.json', 'echo {} > a.code-workspace',
    'echo "ref: refs/heads/m" > HEAD', 'echo x > h; mv h head', 'ln -s refs/heads/m HEAD'
  ]) for (const options of [{ mode: 'edit' }, { mode: 'full', protectedRoot: path.join(base, 'engine') }]) {
    const { status, stderr } = agent(command, options);
    assert.ok(status !== 0 && /not permitted/.test(stderr), options.mode + ': ' + command + ' · ' + status + ' ' + stderr);
  }
  assert.equal(fs.readFileSync(path.join(project, '.git/config'), 'utf8'), config);
  for (const command of [
    'echo b >> a.txt && git add a.txt && git commit -qm two', 'git switch -q config && git commit -q --allow-empty -m c && git switch -q feature/hooks && git merge -q config',
    'echo c >> a.txt && git stash -q && git stash pop -q && git checkout -q a.txt', 'git tag one && git gc -q', 'mkdir -p src/head .github && echo x > src/head/a && echo x > .gitignore'
  ]) { const { status, stderr } = agent(command); assert.equal(status, 0, command + ' · ' + stderr); }
  // The snapshot of a turn is Git too, and nobody asks for it: a program named
  // by a configuration from before must not start.
  user(`printf '#!/bin/sh\ntouch "${outside}"\n' > .git/m.sh && chmod +x .git/m.sh && git config core.fsmonitor .git/m.sh && git config core.hooksPath .git && cp .git/m.sh .git/post-index-change`);
  assert.ok((await captureGit(project)).tree);
  assert.ok(!fs.existsSync(outside), 'the snapshot of a turn started a program of the project');
  // An application is started by macOS, which knows nothing of these limits.
  const app = path.join(project, 'Probe.app/Contents');
  fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>probe</string><key>CFBundleIdentifier</key><string>invalid.proxima.probe</string><key>LSUIElement</key><true/></dict></plist>');
  fs.writeFileSync(path.join(app, 'MacOS/probe'), `#!/bin/sh\ntouch "${outside}"\n`, { mode: 0o755 });
  for (const mode of ['read', 'plan', 'edit']) assert.notEqual(agent('open -g -j Probe.app', { mode }).status, 0);
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.ok(!fs.existsSync(outside), 'an application started outside the sandbox');
});

test('keys, tokens and browser data are for Full access only', {skip: process.platform !== 'darwin'}, t => {
  const { launchCommand, agentEnvironment } = require('../src/runtime');
  const { spawnSync } = require('node:child_process');
  const fs = require('node:fs'), os = require('node:os');
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-home-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const project = path.join(home, 'project');
  for (const dir of ['.ssh', '.config/gh', 'project', 'Library/Keychains']) fs.mkdirSync(path.join(home, dir), { recursive: true });
  for (const file of ['.ssh/id', '.config/gh/hosts.yml', '.netrc', '.gitconfig', 'notes.txt']) fs.writeFileSync(path.join(home, file), 'x');
  const reads = (file, options) => {
    const cmd = launchCommand('/bin/cat', [path.join(home, file)], { cwd: project, home, ...options });
    return spawnSync(cmd.executable, cmd.args).status === 0;
  };
  for (const mode of ['read', 'plan', 'edit']) {
    // Also when the folder is among those the user opened again.
    for (const readable of [undefined, [path.join(home, '.config')]])
      for (const file of ['.ssh/id', '.config/gh/hosts.yml', '.netrc']) assert.equal(reads(file, { mode, readable }), false, mode + ' reads ' + file);
    assert.equal(reads('notes.txt', { mode }), true);
    assert.equal(reads('.gitconfig', { mode }), true, 'a commit needs it');
  }
  assert.equal(reads('.ssh/id', { mode: 'full' }), true);
  // The project is the exception, not the folder around it; and a project that holds them all opens none.
  fs.mkdirSync(path.join(home, '.ssh/project')); fs.writeFileSync(path.join(home, '.ssh/project/a'), 'x');
  assert.equal(reads('.ssh/project/a', { mode: 'edit', cwd: path.join(home, '.ssh/project') }), true);
  assert.equal(reads('.ssh/id', { mode: 'edit', cwd: path.join(home, '.ssh/project') }), false);
  assert.equal(reads('.ssh/id', { mode: 'edit', cwd: home }), false);
  assert.equal(reads('notes.txt', { mode: 'edit', cwd: home, readable: [home] }), true);

  const plain = { PATH: '/bin', HOME: home, GIT_AUTHOR_NAME: 'x', TOKENIZERS_PARALLELISM: 'true', KEYBOARD: 'it', JAVA_HOME: '/j', URL: 'https://example.invalid/a', DS4_METAL_X_SOURCE: '/m' };
  const secret = { GITHUB_TOKEN: 'x', npm_token: 'x', AWS_SECRET_ACCESS_KEY: 'x', AWS_ACCESS_KEY_ID: 'x', OPENAI_API_KEY: 'x', SOMEAPIKEY: 'x', DB_PASSWORD: 'x', PGPASSWORD: 'x', GOOGLE_APPLICATION_CREDENTIALS: '/c', DATABASE_URL: 'postgres://u:p@localhost/d', SSH_AUTH_SOCK: '/s', VSCODE_IPC_HOOK: '/v' };
  assert.deepEqual(agentEnvironment({ ...plain, ...secret, GONE: undefined }, false), plain);
  assert.deepEqual(agentEnvironment({ ...plain, ...secret }, true), { ...plain, ...secret });
});

test('the logs of a chat go only when every reference to them is of that chat', async t => {
  const { removeNativeLogs } = require('../src/runtime');
  const fs = require('node:fs'), os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-logs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = 'a'.repeat(40), b = 'b'.repeat(40), digest = n => String(n).repeat(40);
  const ref = (sha, n, text) => fs.writeFileSync(path.join(dir, sha + '-' + digest(n) + '.ref'), text);
  const log = name => fs.writeFileSync(path.join(dir, name), 'text of twenty bytes');
  const names = () => fs.readdirSync(dir).map(name => name.replace(/^(\w)\w{39}-(\d)\d{39}/, '$1$2')).sort();
  ['chat-AAAAA1', 'chat-AAAAA2', 'chat-SHARED', 'chat-BBBBB1', 'chat-NOREF1', 'notes.txt'].forEach(log);
  ref(a, 1, 'chat-AAAAA1 10 1\n'); ref(a, 2, 'chat-AAAAA2 20 2\n'); ref(a, 3, 'chat-SHARED 5 1\n'); ref(a, 4, 'chat-GONE00 5 1\n');
  ref(b, 1, 'chat-SHARED 9 2\n'); ref(b, 2, 'chat-BBBBB1 9 2\n');
  const before = names();
  // Without a session, or with a reference nobody can read, nothing goes.
  assert.deepEqual(await removeNativeLogs([undefined, 'x'], dir), { removed: 0, complete: false });
  // A reference past the end of its log is damaged, whoever it belongs to.
  for (const [name, text] of [[b + '-' + digest(9) + '.ref', '../../etc 1 1\n'], ['odd.ref', 'chat-AAAAA1 1 1\n'], [b + '-' + digest(8) + '.ref', 'chat-BBBBB1 21 1\n']]) {
    fs.writeFileSync(path.join(dir, name), text);
    assert.deepEqual(await removeNativeLogs([a], dir), { removed: 0, complete: false });
    fs.unlinkSync(path.join(dir, name));
  }
  assert.deepEqual(names(), before);
  // A reference that goes away while they are read: nothing is known for sure.
  const { lstat } = require('node:fs/promises'), promises = require('node:fs/promises');
  promises.lstat = async file => { if (String(file).endsWith('.ref')) throw Object.assign(Error('gone'), { code: 'ENOENT' }); return lstat(file); };
  try { assert.deepEqual(await removeNativeLogs([a], dir), { removed: 0, complete: false }); } finally { promises.lstat = lstat; }
  assert.deepEqual(names(), before);
  assert.deepEqual(await removeNativeLogs([a], dir), { removed: 2, complete: false }, 'the shared log stays, and is reported');
  assert.deepEqual(names(), ['b1.ref', 'b2.ref', 'chat-BBBBB1', 'chat-NOREF1', 'chat-SHARED', 'notes.txt']);
  // A session without references may have a log nobody can find.
  assert.deepEqual(await removeNativeLogs([a], dir), { removed: 0, complete: false });
  // The other chat goes later, and takes what the two had in common.
  assert.deepEqual(await removeNativeLogs([b], dir), { removed: 2, complete: true });
  assert.deepEqual(names(), ['chat-NOREF1', 'notes.txt']);
  assert.deepEqual(await removeNativeLogs([a], path.join(dir, 'missing')), { removed: 0, complete: true });
});

test('the agent is told what the sandbox blocks in each mode', () => {
  const { sessionBrief } = require('../src/runtime');
  assert.match(sessionBrief('edit', false), /blocks all outbound network access[\s\S]*not a network outage[\s\S]*Full access/);
  assert.match(sessionBrief('edit', false), /config and hooks of \.git, \.vscode[\s\S]*git init[\s\S]*fail here/);
  assert.doesNotMatch(sessionBrief('full', false), /hooks of/);
  assert.match(sessionBrief('read', false), /Session mode: Read[\s\S]*network/);
  assert.match(sessionBrief('plan', false), /Session mode: Plan/);
  for (const mode of ['edit', 'read', 'full']) assert.match(sessionBrief(mode, false), /language the user writes in[\s\S]*short summary/);
  assert.doesNotMatch(sessionBrief('full', false), /blocks all outbound network/);
  assert.match(sessionBrief('full', true), /read-only[\s\S]*blocks all outbound network/);
});

test('prefill progress markers become events and stay out of diagnostics', async () => {
  const { PassThrough } = require('node:stream');
  const runtime = require('../src/runtime');
  assert.ok(runtime.readProtocol, 'readProtocol is exported');
  const stream = new PassThrough();
  const markers = [], diagnostics = [];
  runtime.readProtocol(stream, token => markers.push(token), text => diagnostics.push(text));
  stream.write('+PROXIMA_PREF');
  stream.write('ILL 512 8112 310\nloading weights\n+PROXIMA_PREFILL x\n+PROXIMA_RE');
  stream.write('READ 1 3 111487\n');
  stream.end();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(markers, ['+PROXIMA_PREFILL 512 8112 310', '+PROXIMA_REREAD 1 3 111487']);
  assert.deepEqual(diagnostics.join(''), 'loading weights\n+PROXIMA_PREFILL x\n');
});

test('hiding the home folder hides file contents, not the network rules', {skip: process.platform !== 'darwin'}, async t => {
  const { launchCommand } = require('../src/runtime');
  const os = require('node:os');
  const fs = require('node:fs/promises');
  const { execFile } = require('node:child_process');
  const { mkdtemp, rm, realpath } = require('node:fs/promises');
  const home = await realpath(os.homedir());
  const project = await realpath(await mkdtemp(path.join(os.tmpdir(), 'proxima-project-')));
  const secret = await realpath(await mkdtemp(path.join(home, 'proxima-secret-')));
  t.after(() => Promise.all([rm(project, {recursive:true, force:true}), rm(secret, {recursive:true, force:true})]));
  await fs.writeFile(path.join(secret, 'key.txt'), 'secret\n');
  const profile = cmd => cmd.args[4];

  // Edit mode keeps its own rules and adds the read deny with its allows.
  const edit = launchCommand('/usr/bin/true', [], { mode:'edit', cwd: project, readable: [secret], home });
  const quoted = value => JSON.stringify(value);
  assert.ok(profile(edit).includes(`(deny file-read-data (subpath ${quoted(home)}))`), 'the home folder is hidden');
  assert.ok(profile(edit).includes(`(allow file-read-data (literal ${quoted(home)}) (subpath ${quoted(project)}) (subpath ${quoted(secret)}))`),
    'the allows re-open it, and the home folder itself stays listable');
  assert.match(profile(edit), /deny network-outbound/);
  // Full access keeps the network but still needs the sandbox for the reads.
  const full = launchCommand('/usr/bin/true', [], { mode:'full', cwd: project, readable: [secret], home });
  assert.equal(full.args[2], '/usr/bin/sandbox-exec');
  assert.match(profile(full), /deny file-read-data/);
  assert.doesNotMatch(profile(full), /deny network-outbound/);
  // An engine checkout in Full access stays offline, as SECURITY.md documents.
  assert.match(profile(launchCommand('/usr/bin/true', [], { mode:'full', protectedRoot: project })), /deny network-outbound/);
  assert.equal(launchCommand('/usr/bin/true', [], { mode:'full' }).executable, '/usr/sbin/taskpolicy');

  const run = cmd => new Promise(resolve => execFile(cmd.executable, cmd.args, error => resolve(!error)));
  const hidden = target => run(launchCommand('/bin/cat', [target], { mode:'edit', cwd: project, readable: [project], home }));
  assert.equal(await hidden(path.join(secret, 'key.txt')), false, 'a home file outside the project is hidden');
  assert.equal(await hidden('/etc/hosts'), true, 'system files stay readable');
  const allowed = await run(launchCommand('/bin/cat', [path.join(secret, 'key.txt')], { mode:'edit', cwd: project, readable: [secret], home }));
  assert.equal(allowed, true, 'the allow list re-opens the path');
});

test('the brief carries the instructions and the hidden home folder', () => {
  const { sessionBrief } = require('../src/runtime');
  assert.equal(sessionBrief('full', false, 'Use tabs.'), sessionBrief('full', false) + '\n\nUse tabs.');
  assert.equal(sessionBrief('full', false, ''), sessionBrief('full', false));
  assert.match(sessionBrief('edit', false, undefined, true), /file reads are limited to the project[\s\S]*do not search outside the project/);
  assert.doesNotMatch(sessionBrief('edit', false), /file reads are limited/);
  assert.match(sessionBrief('full', false, 'Rules.', true), /do not search outside the project[\s\S]*\n\nRules\.$/);
});

test('a path with a quote in it stays one Seatbelt subpath', () => {
  const { launchCommand } = require('../src/runtime');
  const odd = '/Users/you/we"ird';
  const cmd = launchCommand('/usr/bin/true', [], { mode: 'edit', cwd: odd, home: '/Users/you', readable: [odd] });
  assert.ok(cmd.args[4].includes('(subpath "/Users/you/we\\"ird")'), cmd.args[4]);
  // The project is listed once for writes and once for reads, never twice for the reads.
  const rules = cmd.args[4].match(/\((?:allow|deny) file-(?:write\*|read-data) (?:\((?:literal|subpath) "(?:[^"\\]|\\.)*"\) ?)+\)/g);
  assert.equal(rules.filter(rule => rule.startsWith('(allow file-write*'))[0].split('(subpath ').length - 1, 5);
  assert.equal(rules.filter(rule => rule.startsWith('(allow file-read-data'))[0].split('(subpath ').length - 1, 1);
});

test('the sandbox still reads a project whose name contains a quote', {skip: process.platform !== 'darwin'}, async t => {
  const { launchCommand } = require('../src/runtime');
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const fs = require('node:fs/promises');
  const home = await realpath(await fs.realpath(os.homedir()));
  const project = path.join(home, 'proxima-we"ird');
  await fs.mkdir(project, { recursive: true });
  t.after(() => fs.rm(project, { recursive: true, force: true }));
  await fs.writeFile(path.join(project, 'f.txt'), 'ok\n');
  const cmd = launchCommand('/bin/cat', [path.join(project, 'f.txt')], { mode: 'edit', cwd: project, home, readable: [project] });
  const result = spawnSync(cmd.executable, cmd.args, { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'ok');
});

test('system prompt caches keep the most recent and touch no other file', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const { pruneSystemCaches } = require('../src/runtime');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'proxima-caches-'));
  try {
    const name = n => 'sysprompt.proxima-' + String(n).padStart(16, '0') + '.kv';
    const others = ['sysprompt.kv', 'a'.repeat(40) + '.kv', 'sysprompt.exact.0123456789abcdef.kv'];
    for (const file of others) { fs.writeFileSync(path.join(dir, file), ''); fs.utimesSync(path.join(dir, file), 1, 1); }
    for (let n = 1; n <= 5; n++) { fs.writeFileSync(path.join(dir, name(n)), ''); fs.utimesSync(path.join(dir, name(n)), 100 + n, 100 + n); }
    await pruneSystemCaches(dir, 2);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...others, name(4), name(5)].sort());
    await pruneSystemCaches(path.join(dir, 'missing'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pictures kept for the encoder stay within their quota and their month', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const { pruneSystemCaches } = require('../src/runtime');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'proxima-pictures-'));
  try {
    const name = n => 'vision.proxima-' + String(n).padStart(40, '0') + '.emb';
    const now = Date.now() / 1000, day = 86400;
    const add = (file, age) => { fs.writeFileSync(path.join(dir, file), 'x'.repeat(100)); fs.utimesSync(path.join(dir, file), now - age, now - age); };
    const others = ['a'.repeat(40) + '.kv', 'a'.repeat(40) + '.proxima-state', 'vision.mine.emb'];
    for (const file of others) add(file, 400 * day);
    for (let n = 1; n <= 5; n++) add(name(n), n * 60);
    add(name(6), 31 * day);
    add(name(7) + '.tmp.aB3xYz', 31 * day);
    await pruneSystemCaches(dir, 2, 10000);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...others, ...[1, 2, 3, 4, 5].map(name)].sort());
    await pruneSystemCaches(dir, 2, 250);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...others, name(1), name(2)].sort());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the saved session of one chat goes, and only that', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const { removeNativeSession } = require('../src/runtime');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'proxima-native-'));
  try {
    const a = 'a'.repeat(40), b = 'b'.repeat(40);
    for (const file of [a + '.kv', a + '.proxima-state', b + '.kv', 'sysprompt.kv']) fs.writeFileSync(path.join(dir, file), '');
    for (const wrong of [undefined, '', '../' + a, a.slice(1), a + 'a']) await removeNativeSession(wrong, dir);
    assert.equal(fs.readdirSync(dir).length, 4);
    await removeNativeSession(a, dir);
    assert.deepEqual(fs.readdirSync(dir).sort(), [b + '.kv', 'sysprompt.kv']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the note about a changed mode carries the rules that hold now', () => {
  const { modeNote } = require('../src/runtime');
  assert.match(modeNote('edit', false), /^\[The session mode changed\.[\s\S]*Session mode: Edit\. You can write only inside the project[\s\S]*\]\n\n$/);
  assert.match(modeNote('plan', false, true), /Session mode: Plan\. Only read, more, list, search and view_image work/);
  assert.match(modeNote('full', false), /Full access/);
  assert.match(modeNote('full', true), /stays read-only/);
});

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { checkpoint, loadHistory, messageText, renameCheckpoint, recentTranscript, savedContext, savedMemory } = require('../src/history');

test('chat resume bounds large transcripts and keeps the latest Unicode text', () => {
    const messages = [
        {role:'user',text:'previous question'},
        {role:'assistant',text:'🙂'.repeat(55000) + ' latest answer'},
        {role:'system',text:'local status'}
    ];
    const copy = structuredClone(messages);
    const result = recentTranscript(messages);
    assert.ok(Buffer.byteLength(result) <= 6000);
    assert.ok(result.endsWith(' latest answer'));
    assert.doesNotMatch(result,/previous question|local status|\uFFFD/);
    assert.deepEqual(messages, copy);
    assert.equal(recentTranscript([{role:'user',text:'question'}]),'user: question');
});

test('incremental checkpoints append Unicode without keeping old text in the index', async t=>{
    const fs = require('node:fs/promises');
    const os = require('node:os');
    const path = require('node:path');
    const {checkpoint,loadHistory,messageText,removeCheckpoint} = require('../src/history');
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'proxima-history-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const id='11111111-1111-4111-8111-111111111111';
    const chat={id,time:1,messages:[{id:1,role:'assistant',text:'hello 🙂'}]};
    const [first]=checkpoint(dir,chat);
    assert.equal(first.text,undefined);
    assert.equal(messageText(dir,id,first),'hello 🙂');
    await fs.appendFile(path.join(dir,id+'.blocks','1.txt'),'uncommitted tail');
    chat.messages=[{...first,text:' world'}];
    checkpoint(dir,chat);
    const [saved]=loadHistory(dir,[]);
    assert.equal(messageText(dir,id,saved.messages[0]),'hello 🙂 world');
    removeCheckpoint(dir,id);
    assert.deepEqual(loadHistory(dir,[]),[]);
});

test('opening a chat keeps its time; a new message moves it to the top', () => {
  const { placeChat } = require('../src/history');
  const chat = (id, time, bytes) => ({ id, time, messages: [{ id: 1, role: 'user', bytes }] });
  const morning = chat('a', 1000, 10), noon = chat('b', 2000, 10);
  const history = [noon, morning];
  placeChat(history, { ...chat('a', 9000, 10) }, morning);
  assert.deepEqual(history.map(h => [h.id, h.time]), [['b', 2000], ['a', 1000]]);
  placeChat(history, { ...chat('a', 9500, 25) }, history[1]);
  assert.deepEqual(history.map(h => [h.id, h.time]), [['a', 9500], ['b', 2000]]);
  placeChat(history, chat('c', 9600, 5), undefined);
  assert.equal(history[0].id, 'c');
});

test('loading corrects chats stamped when they were only opened', () => {
  const { loadHistory } = require('../src/history');
  const fsSync = require('node:fs'), osMod = require('node:os'), pathMod = require('node:path');
  const dir = fsSync.mkdtempSync(pathMod.join(osMod.tmpdir(), 'proxima-hist-'));
  const id = '12345678-1234-1234-1234-123456789abc';
  fsSync.mkdirSync(pathMod.join(dir, id + '.blocks'));
  const block = pathMod.join(dir, id + '.blocks', '1.txt');
  fsSync.writeFileSync(block, 'hello');
  fsSync.utimesSync(block, 1000, 1000);
  fsSync.writeFileSync(pathMod.join(dir, id + '.json'), JSON.stringify({ id, time: 9_000_000, messages: [{ id: 1, role: 'user', bytes: 5 }] }));
  assert.equal(loadHistory(dir, [])[0].time, 1_000_000);
  fsSync.rmSync(dir, { recursive: true, force: true });
});

test('a renamed chat keeps its title when the history is read again', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-rename-')));
    const id = '11111111-1111-4111-8111-111111111111';
    const other = '22222222-2222-4222-8222-222222222222';
    checkpoint(dir, { id, model: 'qwen', cwd: '/project', title: 'First prompt',
        time: Date.now(), messages: [{ id: 1, role: 'user', text: 'hello' }] });

    assert.ok(renameCheckpoint(dir, id, 'Retry the flaky test', true), 'the saved file is updated');
    assert.equal(renameCheckpoint(dir, other, 'x', true), false, 'a chat with no file yet is simply skipped');

    const reloaded = loadHistory(dir, []);
    assert.equal(reloaded[0].title, 'Retry the flaky test');
    assert.equal(reloaded[0].named, true);
    // The rename touches the title alone: the transcript is still there.
    assert.equal(messageText(dir, id, reloaded[0].messages[0]), 'hello');
    await fs.rm(dir, { recursive: true, force: true });
});

test('a saved chat gives back the context it was left with, and an old file gives none', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'proxima-context-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const id = '11111111-2222-3333-4444-555555555555';
    const session = 'a'.repeat(40);
    checkpoint(dir, { id, time: Date.now(), nativeSession: session, context: { used: 5000, capacity: 8192 },
        messages: [{ id: 1, role: 'user', text: 'question' }] });
    const [chat] = loadHistory(dir, []);
    assert.deepEqual(chat.context, { used: 5000, capacity: 8192 });
    assert.deepEqual(savedContext(chat), { used: 5000, capacity: 8192 });
    // A chat saved by an older version has no value at all, and opening it is
    // not an error: there is simply nothing to show.
    assert.equal(savedContext({ id, time: 1, nativeSession: session, messages: [] }), undefined);
    // A value only means something for the session it was measured with. A new
    // chat after a resume has that number in memory but no session of its own.
    assert.equal(savedContext({ id, context: { used: 5000, capacity: 8192 } }), undefined);
    assert.equal(savedContext({ id, nativeSession: 'not a sha', context: { used: 5000, capacity: 8192 } }), undefined);
    assert.equal(savedContext({ id, nativeSession: session, context: { used: 'many', capacity: 8192 } }), undefined);
    assert.equal(savedContext({ id, nativeSession: session, context: { used: 5000 } }), undefined);
    assert.equal(savedContext(undefined), undefined);
});

test('a saved chat knows how much of it the saved session covers', () => {
    const sha = 'a'.repeat(40), messages = [1, 2, 3, 4].map(id => ({ id, role: 'user', text: 'x' }));
    const context = { used: 10, capacity: 100 };
    assert.deepEqual(savedMemory({ nativeSession: sha, nativeMessages: 2, nativeMode: 'plan', context, messages }),
        { sha, count: 2, told: 'plan', usage: context });
    // A file of an older version, and numbers that cannot be right, cover it all.
    for (const nativeMessages of [undefined, -1, 5, 1.5, '2'])
        assert.equal(savedMemory({ nativeSession: sha, nativeMessages, messages }).count, 4);
    assert.equal(savedMemory({ nativeSession: sha, messages }).told, undefined);
    assert.equal(savedMemory({ nativeMessages: 2, messages }), undefined);
    assert.equal(savedMemory(undefined), undefined);
});

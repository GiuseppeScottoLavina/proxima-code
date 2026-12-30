'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { StreamParser, TurnActivity, visibleText, excerptText, stopText } = require('../src/activity');

const E = event => '\x1b]7770;' + event + '\x07';

test('stream parser keeps panel events and survives split sequences', () => {
  const parser = new StreamParser();
  const whole = 'a\x1b[90mgrey\x1b[0m' + E('think') + 'hmm' + E('/think') + 'done';
  let text = '', events = [];
  for (let i = 0; i < whole.length; i += 3) {
    const part = parser.feed(whole.slice(i, i + 3));
    text += part.text; events.push(...part.events);
  }
  text += parser.flush();
  assert.deepEqual(events, ['think', '/think']);
  assert.equal(text, 'agrey' + E('think') + 'hmm' + E('/think') + 'done');
  assert.equal(visibleText(text), 'agreyhmmdone');
  assert.equal(excerptText(text), 'agreydone');
});

test('activity follows thinking, tools, results and writing', () => {
  let clock = 1000;
  const activity = new TurnActivity(() => clock);
  activity.begin();
  const feed = s => { clock += 10; return activity.feed(new StreamParser().feed(s)); };
  feed(E('think') + 'Let me look.\n');
  assert.equal(activity.current.kind, 'thinking');
  feed(E('/think') + '🛠️ $ npm test\n🛠️ Reading src/a.js 1:200...\n');
  assert.deepEqual([activity.current.kind, activity.current.label], ['preparing', 'Reading src/a.js 1:200']);
  feed(E('run 1 bash'));
  assert.deepEqual([activity.current.kind, activity.current.label], ['tool', '$ npm test']);
  const log = feed('ok 42 tests\n' + E('done 1') + E('run 2 read') + E('done 2'));
  assert.match(log[0], /^Tool 1 \(\$ npm test\): \d+ ms$/);
  assert.equal(activity.current.kind, 'results');
  activity.usage({ stage: 'generation', round: 1, generated: 3 });
  feed('All tests pass.\n');
  assert.equal(activity.current.kind, 'writing');
  activity.round({ round: 1, prompt: 200, cached: 150, prefillMs: 20, generated: 30, generationMs: 900 });
  activity.usage({ stage: 'finished', round: 1, generated: 30 });
  const summary = activity.summary();
  assert.equal(summary.tools, 2);
  assert.equal(summary.tokens, 30);
  assert.ok(summary.firstOutput > 0);
});

test('the stock agent still reports tools and new rounds without events', () => {
  const activity = new TurnActivity();
  activity.begin();
  activity.feed(new StreamParser().feed('🛠️ $ ls\nfile.txt\n'));
  assert.deepEqual([activity.current.kind, activity.current.label], ['preparing', '$ ls']);
  activity.usage({ stage: 'prefill', round: 1 });
  assert.equal(activity.current.kind, 'results');
  activity.usage({ stage: 'generation', round: 1, generated: 1 });
  assert.equal(activity.current.kind, 'writing');
});

test('Mistral transcripts without headers keep tool output out of copied and resumed replies', () => {
  const { answerText } = require('../src/activity');
  const reply = E('events') + 'Checking.\n' +
    E('run 1 bash') + 'minified CSS\n' + E('done 1 b=13') +
    E('run 2 read') + E('done 2 b=120 read=1-4') +
    E('think') + 'Internal reasoning' + E('/think') +
    E('run 1 bash') + 'unfinished output';
  assert.equal(answerText(reply), 'Checking.');
  assert.equal(excerptText(reply).trim(), 'Checking.');
});

test('the output of one tool run comes back from the reply by its order', () => {
  const { toolOutput } = require('../src/activity');
  const E = event => '\x1b]7770;' + event + '\x07';
  const reply = E('events') + E('think') + 'Plan.\n' + E('/think') +
    '🛠️ $ npm test\n' + E('run 1 bash') + 'ok 1\nok 2\n' + E('done 1 b=10') +
    '🛠️ $ ls\n' + E('run 2 bash') + 'a.js\n' + E('done 2 b=5') + 'Text.\n' +
    '🛠️ $ git log\n' + E('run 1 bash') + 'abc\nde';
  assert.equal(toolOutput(reply, 0), 'ok 1\nok 2');
  assert.equal(toolOutput(reply, 1), 'a.js');
  // A new round numbers its runs from 1 again; a run still going ends with the text so far.
  assert.equal(toolOutput(reply, 2), 'abc\nde');
  assert.equal(toolOutput(reply, 3), undefined);
  assert.equal(toolOutput(reply, -1), undefined);
  assert.equal(toolOutput(undefined, 0), undefined);
});

test('stopping the model says whether the session is safe, in both languages', () => {
  const { translations } = require('../src/localization');
  const says = (chat, saved, off) => stopText({ chat, saved, off });
  assert.equal(says(false, false, false), 'Model stopped');
  assert.match(says(true, true, false), /session saved$/);
  assert.match(says(true, false, false), /was not saved/);
  assert.match(says(true, false, true), /saving is off/);
  const italian = translations('it');
  for (const text of [says(false, false, false), says(true, true, false), says(true, false, false), says(true, false, true)])
    assert.ok(italian[text], 'not translated: ' + text);
});

test('a turn adds up every piece of generated text, once', () => {
  let clock = 5000;
  const activity = new TurnActivity(() => clock);
  activity.begin();
  const piece = (round, generated, more = {}) => ({ round, prompt: 1000, cached: 900, prefillMs: 100, generated, generationMs: 1000, ...more });
  assert.equal(activity.round(piece(0, 2)), true);
  activity.round(piece(1, 40));
  // A compaction cuts round 1 in two: its second part counts as well.
  activity.round(piece(1, 5, { prompt: 300, cached: 0 }));
  // A live sample of a finished round, late on its own pipe, adds nothing.
  activity.usage({ stage: 'generation', round: 1, generated: 5 });
  // The trace of an older agent can still hold the end of the turn before.
  assert.equal(activity.round(piece(9, 500, { at: 4999 })), false);
  let summary = activity.summary();
  assert.equal(summary.tokens, 47);
  assert.deepEqual(summary.phases, { readMs: 300, readTokens: 500, writeMs: 3000, toolMs: 0, prompt: 1000, cached: 900 });
  // The process ended in the middle of round 2: what it wrote is counted.
  activity.usage({ stage: 'generation', round: 2, generated: 7 });
  assert.equal(activity.summary().tokens, 54);
  activity.begin();
  summary = activity.summary();
  assert.equal(summary.tokens, 0);
  assert.equal(summary.phases, undefined);
});

test('only a tool that can change files asks for a comparison', () => {
  const activity = new TurnActivity();
  activity.begin();
  const run = name => activity.feed(new StreamParser().feed(E('run 1 ' + name) + E('done 1')));
  for (const name of ['read', 'more', 'list', 'search', 'view_image', 'google_search', 'visit_page']) run(name);
  assert.equal(activity.wrote, false);
  for (const name of ['edit', 'write', 'bash', 'bash_status', 'tool']) {
    activity.wrote = false; run(name);
    assert.equal(activity.wrote, true, name);
  }
});

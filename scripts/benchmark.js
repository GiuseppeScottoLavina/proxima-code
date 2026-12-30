'use strict';
// Reproducible measures of the companion agent with a real model.
//
//   node scripts/benchmark.js --scenario chat --agent A=native/proxima-agent [--agent B=/other/agent]
//        --ds4 ../ds4 --model model.gguf [--samples 3] [--out results.json]
//
// Scenarios, each a launch or two, so each ends in minutes:
//   start     launch to ready, without and with the cache of the system prompt
//   chat      one chat that grows (--contexts 8192,32768,65536,98304): prefill,
//             writing speed, save, and what a restart gives back
//   new       ten new chats in a row, in the loaded model or by starting again
//   images    a chat with pictures (--image file, repeated), saved and reopened,
//             with a --question about them and the words to --expect, by commas
//   power     prefill, writing and the wait of a stop at each --powers 100,75,50
//
// Answers are compared at temperature 0. That hides what choosing a token costs:
// for the writing speed you get in a chat, pass --temp 1.
//
// Agents take turns, sample by sample, so a Mac that warms up slows them alike.
// Everything the agent keeps goes to a home of its own, checked before the
// measures count; the real ~/.ds4 is compared before and after. One model is
// loaded at a time, and only processes started here are stopped.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const { AgentSession } = require('../src/runtime');
const { directProfile } = require('../src/installation');
const { modelArgs } = require('../src/tuning');

function options(argv) {
    const o = { agent: [], image: [], scenario: 'start', samples: 1, model: '', ds4: path.join(root, '..', 'ds4'), contexts: '8192,32768,65536,98304', powers: '100,75,50', tuning: '{}', question: 'What is in the first picture? Answer in ten words. Use no tools.', expect: '', out: '', profile: 'mistral', count: 10, temp: '0' };
    for (let i = 0; i < argv.length; i += 2) {
        const key = argv[i].replace(/^--/, '');
        if (!(key in o) || argv[i + 1] === undefined) throw Error('Unknown or empty option: ' + argv[i]);
        if (Array.isArray(o[key])) o[key].push(argv[i + 1]); else o[key] = argv[i + 1];
    }
    if (!o.agent.length) o.agent = ['agent=' + path.join(root, 'native', 'proxima-agent')];
    return o;
}
const quiet = (command, args, cwd) => { try { return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const median = list => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/** Sample, median and spread; p95 only when there are enough values for one. */
function summary(values) {
    const list = values.filter(Number.isFinite), s = [...list].sort((a, b) => a - b);
    return list.length ? { n: s.length, median: median(s), min: s[0], max: s.at(-1), ...(s.length >= 20 ? { p95: s[Math.ceil(.95 * s.length) - 1] } : {}) } : { n: 0 };
}
const fingerprint = dir => createHash('sha1').update(quiet('/bin/ls', ['-laT', dir])).digest('hex');
/** What can slow a measure down, noted beside it. */
function conditions() {
    const speed = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(quiet('pmset', ['-g', 'therm']));
    const swap = /used = ([\d.]+)M/.exec(quiet('sysctl', ['vm.swapusage']));
    return { load: +os.loadavg()[0].toFixed(1), speedLimit: speed ? +speed[1] : null, swapMB: swap ? Math.round(+swap[1]) : null };
}
// Text with one fact per part to ask back, the same at every run.
function part(index, tokens) {
    const code = createHash('sha1').update('part ' + index).digest('hex').slice(0, 6).toUpperCase();
    let text = '', line = 0;
    while (text.length < tokens * 2.62) {
        line++;
        text += 'Record ' + index + '-' + line + ': the lamp in room ' + (line * 7 % 113) + ' costs ' + (line * 13 % 97) + ' euro and was checked by team ' + (line % 9) + '.\n';
        if (text.length > tokens * 1.3 && !text.includes(code)) text += 'The code of part ' + index + ' is ' + code + '.\n';
    }
    return { code, text };
}

class Runner {
    constructor(o, name, launcher, home) { this.o = o; this.name = name; this.launcher = launcher; this.home = home; this.cwd = fs.mkdtempSync(path.join(home, 'project-')); }
    async start({ tuning = {}, nativeSession, snapshots = 'everyTurn', args = [] } = {}) {
        const config = { agentPath: this.launcher, engineDirectory: path.resolve(this.o.ds4), modelsDirectory: path.dirname(path.resolve(this.o.model)), [this.o.profile + 'Model']: path.resolve(this.o.model) };
        const profile = await directProfile({ get: key => config[key] }, this.o.profile);
        const session = this.session = new AgentSession(), all = { ...JSON.parse(this.o.tuning), ...tuning };
        this.args = modelArgs(this.o.profile, [...profile.baseArgs, ...args], all);
        this.text = ''; this.log = ''; this.rounds = []; this.saved = undefined; this.saves = 0; this.restored = undefined; this.chunk = undefined;
        session.on('output', ({ stream, text }) => {
            if (stream === 'stderr') { this.log += text; return; }
            this.text += text; if (this.sentAt && !this.firstAt && text.trim()) this.firstAt = performance.now();
        });
        session.on('round', round => this.rounds.push(round));
        session.on('chunk', chunk => { this.chunk = chunk; });
        session.on('nativeSaving', () => { this.savingAt = performance.now(); });
        session.on('nativeSaved', sha => { this.saved = sha; this.saves++; this.saveMs = performance.now() - this.savingAt; });
        session.on('nativeSaveFailed', () => { this.saved = null; this.saves++; });
        session.on('nativeRestore', ok => { this.restored = ok; });
        const from = performance.now();
        const ready = this.ready();
        await session.start({ ...profile, baseArgs: [...profile.baseArgs, ...args], model: this.o.profile, cwd: this.cwd, mode: 'edit', measureContext: true, vision: true, snapshotFrequency: snapshots, nativeSession, tuning: all });
        await ready;
        return performance.now() - from;
    }
    ready(limit = 1500000) {
        const { session } = this;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => done(Error('No answer in time.')), limit);
            const seen = state => { if (state.phase === 'ready') done(); else if (['error', 'stopped'].includes(state.phase)) done(Error(state.detail || state.phase)); };
            const done = error => { clearTimeout(timer); session.off('state', seen); if (error) reject(error); else resolve(undefined); };
            session.on('state', seen);
        });
    }
    /** One prompt, to the end of its answer and of its save. */
    async ask(prompt, { wait = true } = {}) {
        const saves = this.saves, before = conditions();
        this.text = ''; this.rounds = []; this.firstAt = 0; this.sentAt = performance.now();
        const ready = this.ready();
        this.session.send(prompt);
        await ready;
        const total = performance.now() - this.sentAt;
        if (wait) for (let i = 0; i < 1200 && this.saves === saves; i++) await new Promise(done => setTimeout(done, 50));
        else await new Promise(done => setTimeout(done, 150));
        const sum = key => this.rounds.reduce((n, round) => n + round[key], 0);
        const read = this.rounds.reduce((n, round) => n + Math.max(0, round.prompt - round.cached), 0);
        const answer = this.text.replace(/\x1b\]7770;think\x07[\s\S]*?(\x1b\]7770;\/think\x07|$)/g, '').replace(/\x1b\]7770;[^\x07]*\x07/g, '').trim();
        return { answer, totalMs: total, firstMs: this.firstAt - this.sentAt, prompt: this.rounds[0]?.prompt, cached: this.rounds[0]?.cached, readTokens: read, prefillTps: read * 1000 / sum('prefillMs'),
            generated: sum('generated'), decodeTps: sum('generated') * 1000 / sum('generationMs'), rounds: this.rounds.length, ...(wait ? { saveMs: this.saveMs, savedBytes: this.bytes() } : {}), before };
    }
    kvcache() { return path.join(this.home, '.ds4', 'kvcache'); }
    bytes() {
        if (!this.saved) return null;
        return ['.kv', '.proxima-state'].reduce((sum, suffix) => { try { return sum + fs.statSync(path.join(this.kvcache(), this.saved + suffix)).size; } catch { return sum; } }, 0);
    }
    stop() { return this.session?.stop(); }
}

const scenarios = {
    async start(run) {
        fs.rmSync(run.kvcache(), { recursive: true, force: true });
        const row = { firstMs: await run.start({ snapshots: 'off' }), chunk: run.chunk }; await run.stop();
        row.againMs = await run.start({ snapshots: 'off' }); await run.stop();
        return row;
    },
    async chat(run, o) {
        const row = { startMs: await run.start({ args: ['--temp', o.temp] }), steps: [] }, codes = [];
        let used = 0;
        for (const target of o.contexts.split(',').map(Number)) {
            const { code, text } = part(codes.length + 1, target - used - 700);
            codes.push(code);
            const step = await run.ask(text + '\nReply with the code of part ' + codes.length + ' and then write the numbers from 1 to 80, separated by spaces. Use no tools.');
            used = step.prompt + step.generated;
            row.steps.push({ target, ...step, answer: undefined, right: step.answer.includes(code) && /78 79 80/.test(step.answer) });
        }
        const saved = run.saved;
        const direct = await run.ask('Reply only with the codes of all the parts, in order.', { wait: false });
        await run.stop();
        row.restoreMs = await run.start({ nativeSession: saved, args: ['--temp', o.temp] });
        row.restored = run.restored;
        const after = await run.ask('Reply only with the codes of all the parts, in order.', { wait: false });
        await run.stop();
        Object.assign(row, { afterRead: after.readTokens, afterFirstMs: after.firstMs, afterRounds: after.rounds, sameAnswer: after.answer === direct.answer, ...(after.answer === direct.answer ? {} : { answers: [direct.answer, after.answer] }), right: codes.every(code => after.answer.includes(code)) });
        return row;
    },
    async new(run, o) {
        const row = { startMs: await run.start(), inPlace: true, ms: [], leaks: 0 };
        for (let i = 0; i < Number(o.count); i++) {
            const { code } = part(100 + i, 40);
            await run.ask('Remember this word: ' + code + '. Reply only with OK.', { wait: false });
            const from = performance.now(), opened = await run.session.newChat();
            if (opened) opened.ready(); else { row.inPlace = false; await run.stop(); await run.start(); }
            row.ms.push(performance.now() - from);
            const asked = await run.ask('Which word did I ask you to remember before this message? If there was none, reply only with NONE.', { wait: false });
            if (asked.answer.includes(code)) row.leaks++;
        }
        await run.stop();
        return row;
    },
    async images(run, o) {
        const { question } = o;
        const row = { startMs: await run.start({ args: ['--temp', o.temp] }) };
        const copies = o.image.map((file, index) => { const copy = path.join(run.cwd, 'picture-' + (index + 1) + path.extname(file)); fs.copyFileSync(file, copy); return copy; });
        const seen = await run.ask('Look at the pictures.\n\nAttached images (open each one with view_image before answering):\n' + copies.map(file => JSON.stringify(file)).join('\n') + '\n\nReply only with OK when you have seen them.');
        Object.assign(row, { seeMs: seen.totalMs, prompt: seen.prompt + seen.readTokens, saveMs: seen.saveMs, savedBytes: seen.savedBytes });
        const saved = run.saved, answers = [(await run.ask(question, { wait: false })).answer];
        await run.stop();
        row.reopenMs = await run.start({ nativeSession: saved, args: ['--temp', o.temp], snapshots: 'off' });
        const first = await run.ask(question, { wait: false }); answers.push(first.answer);
        row.reread = first.readTokens;
        await run.stop();
        // Without the state the pictures come from their cache, and the text is
        // read again. An agent without that file has just done nothing else.
        const state = path.join(run.kvcache(), saved + '.proxima-state');
        if (fs.existsSync(state)) {
            fs.rmSync(state);
            row.replayMs = await run.start({ nativeSession: saved, args: ['--temp', o.temp], snapshots: 'off' });
            answers.push((await run.ask(question, { wait: false })).answer);
            await run.stop();
        }
        return Object.assign(row, { same: answers.every(answer => answer === answers[0]), right: o.expect.split(',').every(word => answers.every(answer => answer.includes(word))), answers });
    },
    async power(run, o) {
        const row = { levels: [] };
        for (const power of o.powers.split(',').map(Number)) {
            await run.start({ tuning: { power }, snapshots: 'off', args: ['--temp', o.temp] });
            const { text, code } = part(1, 7000);
            const asked = await run.ask(text + '\nReply with the code of part 1 and then write the numbers from 1 to 150, separated by spaces. Use no tools.', { wait: false });
            const stopped = run.ready();
            run.session.send(part(2, 9000).text + '\nReply only with OK.');
            await new Promise(done => setTimeout(done, 6000));
            const from = performance.now(); run.session.interrupt(); await stopped;
            row.levels.push({ power, prefillTps: asked.prefillTps, decodeTps: asked.decodeTps, right: asked.answer.includes(code), stopMs: performance.now() - from });
            await run.stop();
        }
        return row;
    }
};

async function main() {
    const o = options(process.argv.slice(2));
    if (!scenarios[o.scenario]) throw Error('Unknown scenario: ' + o.scenario);
    if (!o.model) throw Error('Choose a model with --model.');
    const real = path.join(os.homedir(), '.ds4'), untouched = fingerprint(path.join(real, 'kvcache'));
    // The agent may write below the system folder for temporary files.
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proxima-benchmark-')));
    process.env.HOME = home;
    if (os.homedir() !== home) throw Error('The benchmark needs a home of its own.');
    const model = fs.statSync(o.model);
    const report = {
        at: new Date().toISOString(), scenario: o.scenario,
        machine: { cpu: os.cpus()[0].model, memoryGB: Math.round(os.totalmem() / 2 ** 30), macOS: quiet('sw_vers', ['-productVersion']) },
        revisions: { proxima: quiet('git', ['describe', '--always', '--dirty', '--abbrev=12'], root), ds4: quiet('git', ['describe', '--always', '--dirty', '--abbrev=12'], o.ds4) },
        model: { name: path.basename(o.model), bytes: model.size, modified: model.mtime.toISOString() },
        agents: {}, rows: []
    };
    const runners = o.agent.map(value => {
        const at = value.indexOf('='), name = value.slice(0, at), file = path.resolve(value.slice(at + 1));
        report.agents[name] = { file, md5: createHash('md5').update(fs.readFileSync(file)).digest('hex') };
        const own = path.join(home, name); fs.mkdirSync(own);
        return new Runner(o, name, file, own);
    });
    let current;
    const leave = async () => { await current?.stop().catch(() => {}); fs.rmSync(home, { recursive: true, force: true }); process.exit(130); };
    process.on('SIGINT', leave); process.on('SIGTERM', leave);
    try {
        for (let sample = 0; sample < Number(o.samples); sample++) {
            // A B, then B A: neither always runs on the warmer Mac.
            for (const run of sample % 2 ? [...runners].reverse() : runners) {
                current = run; process.env.HOME = run.home;
                const row = { agent: run.name, sample, before: conditions(), ...await scenarios[o.scenario](run, o).catch(error => ({ error: error.message + '\n' + run.log.slice(-600) })), after: conditions() };
                await run.stop();
                if (!fs.existsSync(path.join(run.home, '.ds4'))) throw Error('The agent did not use the home of the benchmark.');
                report.agents[run.name].args = run.args;
                report.rows.push(row);
                console.log(JSON.stringify(row, (key, value) => typeof value === 'number' && !Number.isInteger(value) ? +value.toFixed(1) : value));
            }
        }
    } finally {
        await current?.stop().catch(() => {});
        report.isolated = fingerprint(path.join(real, 'kvcache')) === untouched;
        // The medians of whatever number the rows of each agent share.
        report.medians = Object.fromEntries(runners.map(({ name }) => {
            const rows = report.rows.filter(row => row.agent === name && !row.error);
            const keys = Object.keys(rows[0] || {}).filter(key => typeof rows[0][key] === 'number' && key !== 'sample');
            return [name, { ...Object.fromEntries(keys.map(key => [key, summary(rows.map(row => row[key]))])), ...(rows[0]?.ms ? { ms: summary(rows.flatMap(row => row.ms)) } : {}) }];
        }));
        if (o.out) fs.writeFileSync(o.out, JSON.stringify(report, null, 1) + '\n');
        console.log(JSON.stringify({ isolated: report.isolated, medians: report.medians }));
        fs.rmSync(home, { recursive: true, force: true });
    }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exit(1); });
module.exports = { options, summary, part };

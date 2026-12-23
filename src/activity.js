'use strict';

const { stripVTControlCharacters } = require('node:util');

// The companion agent writes live events inline on stdout as
// ESC ] 7770 ; <event> BEL, so they stay ordered with the reply text.
const EVENT_PREFIX = '\x1b]7770;';
const EVENT = /\x1b\]7770;([^\x07\x1b]{1,90})\x07/g;
const TOOL_PREFIX = '🛠️ ';
const MAX_LABEL = 90;

// Keep panel events, drop every other terminal control sequence, and hold back
// an event or escape sequence that is split across two chunks.
class StreamParser {
    constructor() { this.pending = ''; }

    /** @param {string} chunk @returns {{text: string, events: string[]}} */
    feed(chunk) {
        let data = this.pending + chunk;
        this.pending = '';
        const start = data.lastIndexOf('\x1b');
        if (start >= 0) {
            const tail = data.slice(start);
            const openEvent = tail.startsWith(EVENT_PREFIX) ? !tail.includes('\x07') : EVENT_PREFIX.startsWith(tail);
            if ((openEvent || /^\x1b(?:\[[0-9;?]*)?$/.test(tail)) && tail.length < 128) {
                this.pending = tail;
                data = data.slice(0, start);
            }
        }
        const events = [];
        let text = '', last = 0;
        for (const match of data.matchAll(EVENT)) {
            text += stripVTControlCharacters(data.slice(last, match.index)) + match[0];
            events.push(match[1]);
            last = match.index + match[0].length;
        }
        text += stripVTControlCharacters(data.slice(last));
        return { text, events };
    }

    flush() {
        const rest = this.pending;
        this.pending = '';
        return rest.startsWith(EVENT_PREFIX) ? '' : stripVTControlCharacters(rest);
    }
}

// Text without panel events, as the user reads it.
const visibleText = text => text.replace(EVENT, '');

// Headers describe the *next* batch. Only run and its matching done delimit
// the output, including in older Mistral transcripts with no headers at all.
// Keep unfinished tool output out of an interrupted turn's resume prompt too.
function excerptText(text) {
    let thinking = false, running = '', cursor = 0, answer = '';
    const events = text.includes(EVENT_PREFIX + 'events\x07') || text.includes(EVENT_PREFIX + 'run ');
    const append = end => {
        if (thinking || running || end === cursor) return;
        const part = text.slice(cursor, end);
        if (!events) {
            answer += part.replace(/^🛠️ .*(?:\n[-+] .*)*\n?/gm, '');
            return;
        }
        // A quoted marker in prose or in a fenced example is ordinary text.
        let fence = '';
        for (const line of part.split(/(?<=\n)/)) {
            if (!fence && line.startsWith(TOOL_PREFIX)) break;
            const mark = /^ {0,3}(\x60{3,}|~{3,})(.*)/.exec(line);
            if (mark && !fence) fence = mark[1];
            else if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = '';
            answer += line;
        }
    };
    for (const match of text.matchAll(EVENT)) {
        append(match.index);
        cursor = match.index + match[0].length;
        const [kind, id] = match[1].split(' ', 2);
        if (kind === 'think') thinking = true;
        else if (kind === '/think') thinking = false;
        else if (kind === 'run' && /^\d+$/.test(id)) running = id;
        else if (kind === 'done' && id === running) running = '';
    }
    append(text.length);
    return answer;
}

function answerText(text) {
    return excerptText(text).replace(/\n{3,}/g, '\n\n').trim();
}

// The output of a reply's tool run, counted from 0 in the order the runs
// start: the text between its run event and its done, without the events the
// panel draws. A run still going ends at the end of the text so far.
function toolOutput(text, ordinal) {
    if (typeof text !== 'string' || !Number.isSafeInteger(ordinal) || ordinal < 0) return undefined;
    const clean = part => part.replace(EVENT, '').replace(/^\n+/, '').trimEnd();
    let seen = -1, start = -1, id = '';
    for (const match of text.matchAll(EVENT)) {
        const [kind, n] = match[1].split(' ', 2);
        if (start < 0) {
            if (kind === 'run' && ++seen === ordinal) { start = match.index + match[0].length; id = n; }
        } else if ((kind === 'done' && n === id) || kind === 'run' || kind === 'think') {
            return clean(text.slice(start, match.index));
        }
    }
    return start < 0 ? undefined : clean(text.slice(start));
}

function toolLabel(line) {
    let label = line.slice(TOOL_PREFIX.length).trim().replace(/\.\.\.$/, '').trim();
    if (label.length > MAX_LABEL) label = label.slice(0, MAX_LABEL - 1) + '…';
    return label || 'tool';
}

// What the agent is doing right now, derived from events, tool header lines and
// trace metrics. Works with the stock agent too, with less detail.
class TurnActivity {
    constructor(now = Date.now) {
        this.now = now;
        this.current = undefined;
        this.reset();
    }

    reset() {
        this.line = '';
        this.thinking = false;
        this.inTool = false;
        this.headers = [];
        this.lastRun = 0;
        this.running = 0;
        this.toolStarted = 0;
        this.stats = { started: 0, firstOutput: 0, tools: 0, rounds: new Map() };
    }

    begin(kind = 'prefill') {
        this.reset();
        this.stats.started = this.now();
        return this.set({ kind });
    }

    set(activity) {
        const same = this.current && this.current.kind === activity.kind && this.current.label === activity.label;
        if (same) return false;
        this.current = { ...activity, since: this.now() };
        return true;
    }

    /** Returns log lines worth recording; activity changes are read from `current`. */
    feed({ text, events }) {
        const log = [];
        if (text && !this.stats.firstOutput && visibleText(text).trim()) this.stats.firstOutput = this.now();
        let rest = text;
        for (const event of events) {
            const at = rest.indexOf(EVENT_PREFIX + event + '\x07');
            if (at >= 0) {
                this.text(rest.slice(0, at));
                rest = rest.slice(at + EVENT_PREFIX.length + event.length + 1);
            }
            let match;
            if (event === 'think') { this.thinking = true; this.set({ kind: 'thinking' }); }
            else if (event === '/think') { this.thinking = false; this.set({ kind: 'writing' }); }
            else if ((match = /^run (\d+) (\S+)/.exec(event))) {
                const index = Number(match[1]);
                if (index <= this.lastRun) this.headers = [];
                this.running = this.lastRun = index;
                this.line = '';
                this.inTool = true;
                this.stats.tools++;
                this.toolStarted = this.now();
                this.set({ kind: 'tool', label: this.headers[index - 1] || match[2] });
            } else if ((match = /^done (\d+)(?: |$)/.exec(event)) && Number(match[1]) === this.running) {
                this.running = 0;
                this.inTool = false;
                log.push('Tool ' + match[1] + ' (' + (this.current?.label || 'tool') + '): ' + Math.round(this.now() - this.toolStarted) + ' ms');
                this.set({ kind: 'results' });
            }
        }
        this.text(rest);
        return log;
    }

    text(text) {
        if (this.running) return;
        for (const char of text) {
            if (char !== '\n') { this.line += char; continue; }
            const line = this.line;
            this.line = '';
            if (!this.thinking && line.startsWith(TOOL_PREFIX)) {
                if (this.lastRun) { this.headers = []; this.lastRun = 0; }
                const label = toolLabel(line);
                this.headers.push(label);
                this.inTool = true;
                this.set({ kind: 'preparing', label });
            } else if (line.trim() && !this.thinking && !this.inTool) {
                this.set({ kind: 'writing' });
            }
        }
    }

    // Trace metrics mark new generation rounds, also for the stock agent.
    usage(metrics) {
        if (!metrics) return;
        if (metrics.stage === 'prefill' && metrics.round > 0) {
            this.inTool = false;
            this.set({ kind: 'results' });
        } else if (metrics.stage === 'generation') {
            this.inTool = false;
            if (typeof metrics.generated === 'number') this.stats.rounds.set(metrics.round, metrics.generated);
            if (!this.thinking && ['prefill', 'results'].includes(this.current?.kind)) this.set({ kind: this.thinking ? 'thinking' : 'writing' });
        } else if (metrics.stage === 'finished' && typeof metrics.generated === 'number') {
            this.stats.rounds.set(metrics.round, metrics.generated);
        } else if (metrics.stage === 'compacting') {
            this.set({ kind: 'compacting' });
        }
    }

    summary() {
        const { started, firstOutput, tools, rounds } = this.stats;
        if (!started) return undefined;
        let tokens = 0;
        for (const count of rounds.values()) tokens += count;
        return {
            duration: this.now() - started,
            firstOutput: firstOutput ? firstOutput - started : undefined,
            tools,
            tokens
        };
    }
}

/**
 * What the chat says when you stop the model: whether its memory is safe.
 * @param {{chat: boolean, saved: boolean, off: boolean}} state
 */
function stopText({ chat, saved, off }) {
    if (!chat) return 'Model stopped';
    if (saved) return 'Model stopped · session saved';
    if (off) return 'Model stopped. Session saving is off: the next start continues from the recent text of the chat.';
    return 'Model stopped, but the session was not saved. The chat is kept, and the next start continues from its recent text.';
}

module.exports = { stopText, StreamParser, TurnActivity, visibleText, excerptText, answerText, toolOutput, EVENT_PREFIX };

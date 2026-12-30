'use strict';
// How far a model has come while it loads, from the lines the engine prints on
// stderr. There is no percentage to show: with a warm cache the weights are
// mapped without a read, and SSD streaming never reads the whole file. The
// stages are facts, so the panel shows those.

// Each line ends a stage. The names of the stages are in media/panel.js.
const STAGES = [
    /^ds4(?:-agent)?: Metal device /,
    /^ds4(?:-agent)?: (?:Metal model views created|Metal SSD static weights locked|SSD streaming initial metal model map)/,
    /^ds4(?:-agent)?: \w+ backend initialized/,
    /^ds4(?:-agent)?: memory: KV /
];

/** The stage of one launch: 1 is a process that runs, 5 is a planned memory. */
class LoadStages {
    constructor() { this.reset(); }
    reset() { this.stage = 1; this.rest = ''; }

    /** Feed a piece of stderr, cut anywhere. @param {string} text @returns {number} */
    feed(text) {
        const lines = (this.rest + text).split(/[\r\n]+/);
        this.rest = (lines.pop() || '').slice(0, 400);
        for (const line of lines)
            STAGES.forEach((pattern, index) => { if (pattern.test(line.trim())) this.stage = Math.max(this.stage, index + 2); });
        return this.stage;
    }
}

// How long the last launches of each model took, kept across windows. The
// median of five leaves out the one that found the weights already in memory,
// or the one that found the Mac busy. The speeds each model writes at are kept
// the same way, under a key of their own.
class LaunchTimes {
    /** @param {{get(key: string): any, update(key: string, value: any): any}} store */
    constructor(store, key = 'launchTimes') { this.store = store; this.key = key; }
    all() { const saved = this.store.get(this.key); return saved && typeof saved === 'object' ? saved : {}; }
    times(model) {
        const list = this.all()[model];
        return Array.isArray(list) ? list.filter(ms => Number.isFinite(ms) && ms > 0) : [];
    }
    add(model, ms) {
        if (!model || !Number.isFinite(ms) || ms <= 0) return;
        void this.store.update(this.key, { ...this.all(), [model]: [...this.times(model), Math.round(ms)].slice(-5) });
    }
    /** @returns {number|undefined} */
    usual(model) {
        const list = this.times(model).sort((a, b) => a - b);
        return list.length ? list[Math.floor((list.length - 1) / 2)] : undefined;
    }
}

module.exports = { LoadStages, LaunchTimes };

'use strict';

// Only the structural prefix of a native trace record is needed. Discard
// prompt contents and token text even when a single line spans many chunks.
// `publish` feeds the live counters and may skip a sample. `finished` gets every
// piece of generated text once, whatever else arrives with it: that is what a
// turn is counted from.
function observeContext(stream, publish, saved, finished = _round => {}) {
    let prefix = '', capacity, used, base, empty;
    let timer, started, metrics, samples = [];
    // The piece being written. It outlives the start of the next turn, because
    // this pipe can be behind the one that says the turn is over.
    let piece;
    // A resumed chat shows the context its saved native session was left with.
    // The engine measures its own context before it has that session back, and
    // the first thing it measures is the system prompt alone: that sample is not
    // the chat's context, so the saved value stays until the engine says the
    // session is loaded, or that it is not. From the first prefill the engine's
    // own samples are what count. The capacity always comes from the engine,
    // which may have changed it.
    let held = saved && Number.isFinite(saved.used) ? saved.used : undefined;
    let engine;
    function schedule() {
        if (!timer) timer = setTimeout(flush, 100);
    }
    function elapsedStamp(line) {
        return Date.parse(line.slice(0,23).replace(' ', 'T'));
    }
    function generated(count,line) {
        const elapsed = elapsedStamp(line) - started;
        metrics.generated = count;
        metrics.generationTps = elapsed > 0 ? count*1000/elapsed : null;
        // The speed of the last two seconds, next to the average of the reply.
        const at = elapsedStamp(line);
        samples = samples.filter(sample => at - sample.at <= 2000);
        const first = samples[0] || {at:started,count:0};
        if (at - first.at >= 250 && count > first.count) metrics.currentTps = (count-first.count)*1000/(at-first.at);
        samples.push({at,count});
        schedule();
    }
    function update(value) {
        if (used === value || !capacity) return;
        used = value; schedule();
    }
    // The engine measured this. While a saved value is shown the measurement is
    // kept aside, and becomes what the ring shows when the session is not
    // coming back; the capacity of the engine is used either way.
    function sample(value) {
        if (held === undefined) return update(value);
        engine = value; update(held);
    }
    function flush() {
        clearTimeout(timer); timer = undefined;
        if (capacity && used !== undefined) publish({used,capacity,...(metrics ? {metrics:{...metrics}} : {})});
    }
    function parse(line) {
        if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} /.test(line)) return;
        const event = line.slice(24);
        let m;
        if ((m = /^agent worker start ctx=(\d+)/.exec(event))) capacity = Number(m[1]);
        else if ((m = /^tokens label=(?:initial_system_prompt|compacted_transcript) start=\d+ len=(\d+)/.exec(event))) {
            base = undefined; metrics=undefined; schedule(); sample(Number(m[1]));
            if (event.startsWith('tokens label=initial')) empty = Number(m[1]);
        } else if ((m = /^prefill tool_round=(\d+) transcript=(\d+)(?: prompt=\d+ cached=(\d+) suffix=(\d+))?/.exec(event))) {
            base = undefined; held = undefined;
            metrics = {stage:'prefill', round:Number(m[1]), prompt:Number(m[2]), cached:Number(m[3] || 0), generated:0};
            update(metrics.prompt); schedule();
        } else if ((m = /^prefill sync done tool_round=(\d+) prompt=(\d+) cached=(\d+) suffix=(\d+) rc=0 ([\d.]+) ms/.exec(event))) {
            const ms=Number(m[5]), suffix=Number(m[4]);
            base=Number(m[2]); started=elapsedStamp(line); held = undefined; samples = [];
            piece={round:Number(m[1]),prompt:base,cached:Number(m[3]),prefillMs:Math.round(ms),started};
            metrics={stage:'generation',round:Number(m[1]),prompt:base,cached:Number(m[3]),generated:0,prefillTps:ms>0 && suffix>0 ? suffix*1000/ms : null};
            update(base); schedule();
        } else if (base !== undefined && (m = /^token index=(\d+) id=/.exec(event))) {
            generated(Number(m[1]),line); update(base+Number(m[1]));
        } else if ((m = /^generation finished tool_round=\d+ generated=(\d+)/.exec(event))) {
            // The next round can follow in the same chunk: publish this one now.
            if (base !== undefined) {
                generated(Number(m[1]),line); update(base+Number(m[1]));
                metrics.stage='finished'; base=undefined; flush();
            }
            if (piece) {
                const {started: from, ...round} = piece, at = elapsedStamp(line);
                piece = undefined;
                finished({...round, generated:Number(m[1]), generationMs:Math.max(0,at-from), at});
            }
        } else if (/^compaction summary prefix=/.test(event)) {
            base=undefined; metrics={stage:'compacting'}; schedule();
        }
    }
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
        let i = 0;
        while (i < chunk.length) {
            const nl = chunk.indexOf('\n', i);
            const end = nl < 0 ? chunk.length : nl;
            prefix += chunk.slice(i, Math.min(end, i + 160 - prefix.length));
            if (nl < 0) break;
            parse(prefix); prefix = ''; i = nl + 1;
        }
    });
    stream.once('end', flush);
    function beginTurn() {
        clearTimeout(timer); timer=undefined;
        metrics=undefined; base=undefined; started=undefined;
        if (capacity && used!==undefined) publish({used,capacity});
    }
    // The engine answered about the saved session: true when it has it back, in
    // which case the saved value stands, false when it does not, in which case
    // the engine's own measurement takes the ring back.
    function restored(ok) {
        if (held === undefined) return;
        if (ok) { update(held); return; }
        held = undefined; update(engine);
    }
    // The agent started a new chat: only its system prompt is left.
    function emptied() {
        clearTimeout(timer); timer=undefined;
        metrics=undefined; base=undefined; piece=undefined; held=undefined;
        used = empty;
        if (capacity && used!==undefined) publish({used,capacity});
    }
    return { beginTurn, restored, emptied };
}
module.exports = {observeContext};

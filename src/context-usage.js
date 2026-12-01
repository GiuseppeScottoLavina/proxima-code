'use strict';

// Only the structural prefix of a native trace record is needed. Discard
// prompt contents and token text even when a single line spans many chunks.
function observeContext(stream, publish) {
    let prefix = '', capacity, used, base;
    let timer, started, metrics;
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
        schedule();
    }
    function update(value) {
        if (used === value || !capacity) return;
        used = value; schedule();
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
            base = undefined; metrics=undefined; schedule(); update(Number(m[1]));
        } else if ((m = /^prefill tool_round=(\d+) transcript=(\d+)(?: prompt=\d+ cached=(\d+) suffix=(\d+))?/.exec(event))) {
            base = undefined;
            metrics = {stage:'prefill', round:Number(m[1]), prompt:Number(m[2]), cached:Number(m[3] || 0), generated:0};
            update(metrics.prompt); schedule();
        } else if ((m = /^prefill sync done tool_round=(\d+) prompt=(\d+) cached=(\d+) suffix=(\d+) rc=0 ([\d.]+) ms/.exec(event))) {
            const ms=Number(m[5]), suffix=Number(m[4]);
            base=Number(m[2]); started=elapsedStamp(line);
            metrics={stage:'generation',round:Number(m[1]),prompt:base,cached:Number(m[3]),generated:0,prefillTps:ms>0 && suffix>0 ? suffix*1000/ms : null};
            update(base); schedule();
        } else if (base !== undefined && (m = /^token index=(\d+) id=/.exec(event))) {
            generated(Number(m[1]),line); update(base+Number(m[1]));
        } else if (base !== undefined && (m = /^generation finished tool_round=\d+ generated=(\d+)/.exec(event))) {
            generated(Number(m[1]),line); metrics.stage='finished'; base=undefined;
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
    return function beginTurn() {
        clearTimeout(timer); timer=undefined;
        metrics=undefined; base=undefined; started=undefined;
        if (capacity && used!==undefined) publish({used,capacity});
    };
}
module.exports = {observeContext};

'use strict';
// Memory and SSD activity of the agent process, sampled by monitor/monitor.
const {spawn} = require('node:child_process');

const PRESSURE = {1:'normal', 2:'warning', 4:'critical'};
const THERMAL = ['nominal', 'fair', 'serious', 'critical'];

/** Parse one helper line into a sample, with rates against the previous sample. */
function parseSample(line, previous, now = Date.now()) {
    const fields = line.trim().split(/\s+/).map(Number);
    if (![4, 6, 8].includes(fields.length) || fields.some(value => !Number.isFinite(value) || value < 0)) return undefined;
    const [level, footprint, read, swap, throttledCpu = 0, cpu = 0, thermal = 0, lowPower = 0] = fields;
    const seconds = previous ? (now - previous.time) / 1000 : 0;
    const readRate = previous && seconds > 0 ? Math.max(0, read - previous.read) / seconds : 0;
    return {
        time: now, pressure: PRESSURE[level] || 'normal', footprint, read, swap, readRate,
        firstRead: previous ? previous.firstRead : read,
        swapStart: previous ? previous.swapStart : swap,
        peak: Math.max(footprint, previous?.peak || 0),
        throttledCpu, cpu,
        // serious and critical: macOS lowers CPU and GPU clocks to cool down.
        thermal: THERMAL[thermal] || 'nominal', lowPower: lowPower === 1,
        // Share of CPU time since the previous sample spent at background QoS.
        throttledShare: previous && cpu > previous.cpu ? Math.max(0, throttledCpu - previous.throttledCpu) / (cpu - previous.cpu) : 0
    };
}

/** Start sampling `pid`. Returns a function that stops the helper. */
function watchProcess(helper, pid, onSample) {
    let previous, buffer = '';
    const child = spawn(helper, [String(pid)], {stdio:['ignore','pipe','ignore']});
    child.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
            const sample = parseSample(buffer.slice(0, end), previous);
            buffer = buffer.slice(end + 1);
            if (sample) { previous = sample; onSample(sample); }
        }
        if (buffer.length > 4096) buffer = '';
    });
    return () => { if (child.exitCode === null) child.kill(); };
}

module.exports = {parseSample, watchProcess};

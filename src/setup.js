'use strict';
// Setup check: every requirement Proxima needs, with a status and the
// setting to fix. Reads the configuration only; never starts the agent.
const fs = require('node:fs/promises');
const {constants, statSync} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {absolute, dsparkOptions, visionEncoder} = require('./installation');

const GB = 1024 ** 3;
const size = bytes => (bytes / GB).toLocaleString('en', {maximumFractionDigits:1}) + ' GB';

/** True when a profile can be launched without a launcher directory. */
const isConfigured = config => Boolean(config.get('agentPath') || config.get('launcherDirectory'));

/**
 * What the empty chat asks for before a model can start: the agent, and the
 * file of each profile. It only looks whether the files are there; checkSetup
 * reads them. Launchers bring their own models.
 * @param {{get(key: string): any}} config
 */
function setupSteps(config) {
    const present = resolve => { try { return statSync(resolve()).isFile(); } catch { return false; } };
    if (!config.get('agentPath') && config.get('launcherDirectory')) return {agent:true, models:{}};
    const model = setting => present(() => modelFile(config, setting));
    return {
        agent: present(() => absolute(config.get('agentPath') || '', 'agentPath')),
        models: {qwen:model('qwenModel'), deepseek:model('deepseekModel'), mistral:model('mistralModel')}
    };
}

/** The path of a profile's GGUF: absolute, in ~/ or a name in modelsDirectory. */
function modelFile(config, setting) {
    const selected = config.get(setting) || '';
    return path.isAbsolute(selected) || selected.startsWith('~/')
        ? absolute(selected, setting)
        : path.join(absolute(config.get('modelsDirectory') || '', 'modelsDirectory'), selected);
}

async function executable(file) {
    const target = await fs.realpath(file);
    if (!(await fs.stat(target)).isFile()) throw Error('not a file');
    await fs.access(target, constants.X_OK);
    return target;
}

// The companion agent announces its capabilities on stderr; the marker
// strings are in the binary.
async function companion(file) {
    const data = await fs.readFile(file);
    return {events: data.includes('+PROXIMA_EVENTS_SUPPORTED'), cancel: data.includes('+PROXIMA_CANCEL_SUPPORTED')};
}

/**
 * @param {{get(key: string): any}} config  the `proxima` configuration
 * @param {{platform?: string, arch?: string, memory?: number, home?: string, sandbox?: string}} [host]
 * @returns {Promise<{status: 'ok'|'warn'|'error', label: string, detail: string, setting?: string}[]>}
 */
async function checkSetup(config, host = {}) {
    const platform = host.platform || process.platform, arch = host.arch || process.arch;
    const memory = host.memory || os.totalmem();
    const items = [];
    const add = (status, label, detail, setting) => items.push({status, label, detail, ...(setting ? {setting} : {})});

    add(platform === 'darwin' && arch === 'arm64' ? 'ok' : 'error', 'Mac with Apple silicon',
        platform + ' ' + arch + ' · ' + size(memory) + ' unified memory');
    const sandbox = host.sandbox || '/usr/bin/sandbox-exec';
    add(await fs.access(sandbox, constants.X_OK).then(() => true, () => false) ? 'ok' : 'error',
        'macOS sandbox', sandbox);

    const agentPath = config.get('agentPath');
    if (!agentPath) {
        if (config.get('launcherDirectory')) add('ok', 'Agent launchers', config.get('launcherDirectory'), 'launcherDirectory');
        else add('error', 'Agent executable', 'Not set. Point proxima.agentPath to ds4-agent or proxima-agent.', 'agentPath');
        return items;
    }
    let agent;
    try {
        agent = await executable(absolute(agentPath, 'agentPath'));
        add('ok', 'Agent executable', agent, 'agentPath');
    } catch (error) {
        add('error', 'Agent executable', error.message.startsWith('Set an') ? error.message : agentPath + ' is missing or not executable.', 'agentPath');
    }
    if (agent) {
        const features = await companion(agent).catch(() => undefined);
        if (features?.events) add('ok', 'Panel-enabled agent', 'Interrupt, queue, modes, snapshots and live activity are available.', 'agentPath');
        else if (features?.cancel) add('warn', 'Panel-enabled agent', 'Built from an older patch: rebuild it for live reasoning and tool activity.', 'agentPath');
        else add('warn', 'Stock agent', 'Chat works. Build the companion agent for interrupt, modes, snapshots and live activity.', 'agentPath');
    }

    let engine;
    try {
        engine = config.get('engineDirectory') ? absolute(config.get('engineDirectory'), 'engineDirectory') : agent && path.dirname(agent);
        if (engine) {
            const shaders = (await fs.readdir(path.join(engine, 'metal'))).filter(name => name.endsWith('.metal'));
            if (!shaders.length) throw Error('no shaders');
            add('ok', 'Metal shaders', shaders.length + ' in ' + path.join(engine, 'metal'), 'engineDirectory');
        }
    } catch {
        add('error', 'Metal shaders', 'No metal/*.metal in ' + (engine || 'the engine directory') + '. Set proxima.engineDirectory to the DwarfStar checkout.', 'engineDirectory');
    }

    let anyModel = false, qwenDir;
    const profiles = [
        {setting:'qwenModel', label:'Qwen3.8 Flash Next model', streaming:false},
        {setting:'deepseekModel', label:'DeepSeek V4 Flash model', streaming:true},
        {setting:'mistralModel', label:'Mistral 5 Nano model', streaming:false}
    ];
    for (const {setting, label, streaming} of profiles) {
        const selected = config.get(setting);
        if (!selected) { add('warn', label, 'Not set. Only needed to start this profile.', setting); continue; }
        try {
            const file = modelFile(config, setting);
            const stat = await fs.stat(file);
            await fs.access(file, constants.R_OK);
            if (!stat.isFile()) throw Error('not a file');
            anyModel = true;
            if (setting === 'qwenModel') qwenDir = path.dirname(file);
            const tight = !streaming && stat.size > memory * 0.75;
            add(tight ? 'warn' : 'ok', label, size(stat.size) + (tight ? ' · larger than 75% of memory: enable SSD streaming in Model settings' : '') + ' · ' + file, setting);
        } catch (error) {
            add('error', label, error.message.startsWith('Set an') ? error.message : selected + ' was not found.', String(error.message).includes('modelsDirectory') ? 'modelsDirectory' : setting);
        }
    }
    // With no usable model, nothing can start: an unset profile is then an error too.
    if (!anyModel) for (const item of items) if (item.label.endsWith(' model')) item.status = 'error';

    if (config.get('deepseekDsparkModel')) {
        try {
            const support = await dsparkOptions(config, undefined, {dspark:1, cache:0});
            add('ok', 'DeepSeek DSpark support', size((await fs.stat(support.file)).size) + ' · ' + support.file, 'deepseekDsparkModel');
        } catch {
            add('warn', 'DeepSeek DSpark support', 'Optional support file missing. Configure a matching GGUF before enabling DSpark.', 'deepseekDsparkModel');
        }
    }

    // The vision encoder is optional, and the extension never downloads it:
    // without it Qwen answers in text only, so a missing file is a note.
    const encoder = await visionEncoder(config, 'qwen', qwenDir).catch(() => ({file:undefined,error:undefined}));
    const ds4 = engine || (agent && path.dirname(agent));
    if (encoder.file) {
        const bytes = await fs.stat(encoder.file).catch(() => undefined);
        add('ok', 'Qwen vision encoder', (bytes ? size(bytes.size) + ' · ' : '') + encoder.file, 'qwenVisionModel');
    } else {
        add('warn', 'Qwen vision encoder',
            (encoder.error ? encoder.error + ' ' : '') + 'Without it Qwen answers in text only. Run ./download_model.sh qwen38-vision in ' + (ds4 || 'the ds4 folder') + '.',
            'qwenVisionModel');
    }

    try {
        const cache = path.join(host.home || os.homedir(), '.ds4');
        const stat = await fs.statfs(await fs.access(cache).then(() => cache, () => host.home || os.homedir()));
        const free = stat.bavail * stat.bsize;
        add(free < 20 * GB ? 'warn' : 'ok', 'Free disk space', size(free) + ' available for session snapshots and swap');
    } catch {}
    return items;
}

module.exports = {checkSetup, isConfigured, setupSteps};

'use strict';
const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function absolute(value, setting) {
    if (value.startsWith('~/')) value = path.join(os.homedir(),value.slice(2));
    if (!path.isAbsolute(value)) throw Error('Set an absolute path for proxima.'+setting);
    return value;
}

async function file(value, setting, mode) {
    try {
        const target = await fs.realpath(value);
        if (!(await fs.stat(target)).isFile()) throw Error();
        await fs.access(target,mode);
        return target;
    } catch {
        throw Error('File missing or inaccessible. Check proxima.'+setting);
    }
}

async function directProfile(config, model) {
    const setting = model==='qwen' ? 'qwenModel' : 'deepseekModel';
    const launcher = await file(absolute(config.get('agentPath'), 'agentPath'), 'agentPath', constants.X_OK);
    const selected = config.get(setting);
    if (!selected) throw Error('Select a GGUF file in proxima.'+setting);
    const modelPath = path.isAbsolute(selected) || selected.startsWith('~/')
        ? absolute(selected,setting)
        : path.join(absolute(config.get('modelsDirectory'),'modelsDirectory'),selected);
    const weights = await file(modelPath,setting,constants.R_OK);
    const runtime = config.get('engineDirectory')
        ? await fs.realpath(absolute(config.get('engineDirectory'),'engineDirectory'))
        : path.dirname(launcher);
    const shaders = path.join(runtime,'metal');
    /** @type {Record<string,string>} */
    const env = {};
    let files;
    try { files = await fs.readdir(shaders); } catch { throw Error('Metal shader directory missing. Check proxima.engineDirectory.'); }
    for (const name of files.filter(name=>name.endsWith('.metal'))) {
        const key = 'DS4_METAL_'+path.basename(name,'.metal').toUpperCase()+'_SOURCE';
        env[key] = process.env[key] || path.join(shaders,name);
    }
    if (!Object.keys(env).length) throw Error('No .metal shaders found in '+shaders);
    const profile = model==='qwen' ? ['--ctx','8192','--prefill-chunk','1024','--temp','0','--mtp'] :
        ['--ssd-streaming','--ssd-streaming-cache-experts','24GB','--ctx','16384','--prefill-chunk','512'];
    return {launcher,runtime,env,modelFile:weights,baseArgs:['--metal','--model',weights,...profile]};
}
module.exports = {absolute,directProfile};

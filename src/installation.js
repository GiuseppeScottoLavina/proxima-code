'use strict';
const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {ENCODER} = require('./attachments');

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
    const setting = {qwen:'qwenModel', deepseek:'deepseekModel', mistral:'mistralModel'}[model];
    if (!setting) throw Error('Unknown profile.');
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
        model==='mistral' ? ['--ctx','8192','--prefill-chunk','2048','--mtp'] :
        ['--ssd-streaming','--ssd-streaming-cache-experts','24GB','--ctx','16384','--prefill-chunk','512'];
    return {launcher,runtime,env,modelFile:weights,baseArgs:['--metal','--model',weights,...profile]};
}
/**
 * The vision encoder for Qwen, resolved the way the model file is: an absolute
 * path, a `~/` path, or a name inside proxima.modelsDirectory. An empty setting
 * looks for the file the download script names, so a Mac that has the encoder
 * uses it without being asked. Mistral 5 Nano embeds its vision tower in the
 * language GGUF; DeepSeek V4 Flash 0731 has no vision encoder.
 * @param {{get:(key:string)=>any}} config
 * @param {'qwen'|'deepseek'|'mistral'} model
 * @param {string} [fallbackDir] where to look when modelsDirectory is unset
 * @returns {Promise<{file?:string,error?:string}>}
 */
async function visionEncoder(config,model,fallbackDir) {
    if (model!=='qwen') return {};
    const directory = setting => config.get('modelsDirectory')
        ? path.join(absolute(config.get('modelsDirectory'),'modelsDirectory'),setting)
        : fallbackDir && path.join(fallbackDir,setting);
    const selected = config.get('qwenVisionModel');
    if (selected) {
        const chosen = path.isAbsolute(selected)||selected.startsWith('~/')
            ? absolute(selected,'qwenVisionModel') : directory(selected);
        if (!chosen) return {error:'Set proxima.modelsDirectory, or give qwenVisionModel as an absolute path.'};
        try {
            return {file:await file(chosen,'qwenVisionModel',constants.R_OK)};
        } catch {
            return {error:chosen+' was not found.'};
        }
    }
    const guess = directory(ENCODER);
    if (!guess) return {};
    try {
        return {file:await file(guess,'qwenVisionModel',constants.R_OK)};
    } catch {
        return {};    // No encoder: the model starts as it always did, without vision.
    }
}

/** Qwen needs a separate vision file; Mistral loads vision from its GGUF. */
const visionArgs = (model,file)=>model==='qwen' && file ? ['--vision',file] : [];

/**
 * The folders a protected session may still read. proxima.hideHomeFromAgent
 * hides the home folder from the agent's file reads, so everything the engine
 * needs has to be named here: the runtime it starts from and the launcher
 * script /bin/sh reads, the model and the vision encoder, the copies Proxima
 * keeps of pasted files, the session snapshots of ~/.ds4 the engine reads back,
 * and the two git files without which a commit fails or the project's ignore
 * rules quietly stop applying. A folder that is not there is left out.
 * @param {{home:string, runtime?:string, launcher?:string, model?:string, encoder?:string, attachments?:string}} folders
 * @returns {string[]}
 */
function readableFolders({home, runtime, launcher, model, encoder, attachments}) {
    return [runtime, launcher, model, encoder, attachments,
        path.join(home, '.ds4'),
        path.join(home, '.gitconfig'),
        path.join(home, '.gitignore_global')].filter(Boolean);
}

module.exports = {absolute,directProfile,visionEncoder,visionArgs,readableFolders,ENCODER};

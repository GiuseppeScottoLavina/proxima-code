'use strict';

function fieldsFor(model) {
    if (!['qwen','deepseek','mistral'].includes(model)) throw Error('Unknown profile.');
    const qwen = model === 'qwen';
    const mistral = model === 'mistral';
    // The starting values of a project without saved settings; directProfile
    // launches with the same ones, the fastest measured on a 64 GB M1 Max.
    // Qwen in memory writes nearly twice as fast with MTP; with SSD streaming
    // MTP gains little and reads prompts slower. DeepSeek reads twice as fast
    // in chunks of 2048 as in chunks of 512, and its context costs little.
    /** @type {any[]} */
    const fields = [
        {key:'context', title:'Context window · tokens', flag:'--ctx', initial:mistral?131072:qwen?32768:65536, choices:[8192,12288,16384,24576,32768,65536,131072,...(qwen?[196608,262144]:[])]},
        // Without the flag the engine picks Nano's chunk itself: 2048 in memory,
        // 4096 when the experts stream from the SSD, less when it does not fit.
        {key:'prefill', title:'Prefill chunk · tokens', flag:'--prefill-chunk', initial:mistral?0:qwen?512:2048, choices:[...(mistral?[0]:[]),256,512,1024,2048], ...(mistral?{labels:{0:'Automatic'}}:{})},
        {key:'power', title:'GPU power · %', flag:'--power', initial:100, choices:qwen?[100]:[50,75,90,100]}
    ];
    if (qwen || mistral) fields.push({key:"mtp", title:"Multi-token prediction (MTP)", flag:"--mtp", initial:1, choices:[0,1], labels:{0:"Disabled",1:"Enabled"}});
    // The encoder takes 0.6 GiB of the GPU's memory for the whole session. With
    // it, a 32K context and MTP no longer fit on a 64 GB Mac.
    if (qwen) fields.push({key:"vision", title:"Image input", flag:"--vision", initial:0, choices:[0,1], labels:{0:"Disabled",1:"Enabled"}});
    // How much the model reasons before it acts. Qwen has no level above high
    // in the context sizes offered here, and DeepSeek V4 has only one. Nano
    // starts at Low: on eight coding tasks it did as well as High, sooner.
    if (qwen || mistral) fields.push({key:"effort", title:"Reasoning effort", flag:"--think", initial:mistral?1:2, choices:mistral?[1,2,3]:[1,2], labels:{1:"Low",2:"High",3:"Max"}});
    if (model === "deepseek") fields.push({key:"dspark", title:"DSpark speculative decoding", flag:"--dspark", initial:0, choices:[0,1], labels:{0:"Disabled",1:"Enabled"}});
    const budgets = [12,16,20,24,28,32];
    const labels = Object.fromEntries(budgets.map(gib => [gib, gib+' GiB']));
    const streaming = qwen || mistral;
    fields.splice(1,0,{
        key:streaming?'streaming':'cache', title:'SSD streaming · expert cache in RAM',
        flag:'--ssd-streaming-cache-experts', initial:streaming?0:32,
        choices:streaming?[0,1,...budgets]:[0,...budgets],
        labels:{0:'Disabled',1:'Automatic',...labels}
    });
    return fields;
}

function overrides(model, values={}) {
    const fields=fieldsFor(model);
    if (!values || typeof values!=='object' || Array.isArray(values) ||
        Object.keys(values).some(key=>!fields.some(f=>f.key===key))) throw Error('Invalid model settings.');
    const result={};
    for(const f of fields) {
        if(!Object.hasOwn(values,f.key)) continue;
        if(!f.choices.includes(values[f.key])) throw Error('Invalid value for '+f.title);
        if(values[f.key]!==f.initial) result[f.key]=values[f.key];
    }
    return result;
}

// Version 1.6.0 offered throttling for Qwen. Discard only that obsolete override.
function readSaved(model,values={}) {
    if (model==='deepseek' && values?.streaming===1) {
        const {streaming,...compatible}=values;
        return overrides(model,compatible);
    }
    if (model==='qwen' && Object.hasOwn(values,'power')) {
        const {power,...compatible}=values;
        return overrides(model,compatible);
    }
    return overrides(model,values);
}

function tuningArgs(model,values) {
    const saved=readSaved(model,values);
    const args = [];
    for (const field of fieldsFor(model)) {
        if (!Object.hasOwn(saved,field.key)) continue;
        const value = saved[field.key];
        // modelArgs adds these: their default is not always the engine's.
        if (['mtp','dspark','effort','vision'].includes(field.key) || (field.key === 'cache' && value === 0)) continue;
        if (field.key === 'streaming') {
            args.push('--ssd-streaming');
            if (value === 1) continue; // Existing Qwen "on" means automatic sizing.
        }
        const budget = field.key === 'streaming' || field.key === 'cache';
        args.push(field.flag, budget ? value+'GB' : String(value));
    }
    return args;
}
// The value a launch would use: the saved one, or the default.
const settingOf=(model,values,key)=>readSaved(model,values)[key] ?? fieldsFor(model).find(f=>f.key===key)?.initial;
/**
 * The prefill chunk a running model uses. The engine may take less than asked
 * and chooses by itself without a value, so its own number counts. For Qwen it
 * reports the whole context instead, and never uses more than asked.
 * @param {number} asked 0 for automatic
 * @param {number} reported
 */
const chunkInUse = (asked,reported) => asked ? Math.min(asked,reported) : reported;
// Both the sidebar and the integrated terminal use the same launch arguments.
function modelArgs(model, baseArgs, values) {
    const saved = readSaved(model, values);
    const args = [...baseArgs];
    if (model === 'qwen' || model === 'mistral') {
        // Keep existing preset ordering and remove duplicate flags.
        const enabled = (saved.mtp ?? fieldsFor(model).find(f => f.key === 'mtp').initial) === 1;
        const index = args.indexOf('--mtp');
        if (index >= 0) {
            for (let i = args.length - 1; i >= 0; i--)
                if (args[i] === '--mtp' && (!enabled || i !== index)) args.splice(i, 1);
        } else if (enabled) args.push('--mtp');
        if (!enabled && !args.includes('--model')) args.push('--no-mtp');
    }
    // The engine reasons at High unless told otherwise.
    const effort = saved.effort ?? fieldsFor(model).find(f => f.key === 'effort')?.initial;
    if (effort === 1) args.push('--think-low');
    else if (effort === 3) args.push('--think-max');
    if (model === 'deepseek' && saved.cache === 0) {
        for (let i = args.length - 1; i >= 0; i--) {
            if (args[i] === '--ssd-streaming') args.splice(i, 1);
            else if (args[i] === '--ssd-streaming-cache-experts') args.splice(i, 2);
        }
        if (!args.includes('--model')) args.push('--no-ssd-streaming');
    }
    return [...args, ...tuningArgs(model, saved)];
}
module.exports={fieldsFor,overrides,readSaved,settingOf,chunkInUse,tuningArgs,modelArgs};

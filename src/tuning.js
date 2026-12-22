'use strict';

function fieldsFor(model) {
    if (!['qwen','deepseek','mistral'].includes(model)) throw Error('Unknown profile.');
    const qwen = model === 'qwen';
    const mistral = model === 'mistral';
    const fields = [
        {key:'context', title:'Context window · tokens', flag:'--ctx', initial:qwen||mistral?8192:16384, choices:[8192,12288,16384,24576,32768,65536,131072,...(qwen?[196608,262144]:[])]},
        {key:'prefill', title:'Prefill chunk · tokens', flag:'--prefill-chunk', initial:qwen?1024:mistral?2048:512, choices:[256,512,1024,2048]},
        {key:'power', title:'GPU power · %', flag:'--power', initial:100, choices:qwen?[100]:[50,75,90,100]}
    ];
    if (qwen || mistral) fields.push({key:"mtp", title:"Multi-token prediction (MTP)", flag:"--mtp", initial:0, choices:[0,1], labels:{0:"Disabled",1:"Enabled"}});
    if (model === "deepseek") fields.push({key:"dspark", title:"DSpark speculative decoding", flag:"--dspark", initial:0, choices:[0,1], labels:{0:"Disabled",1:"Enabled"}});
    const budgets = [12,16,20,24,28,32];
    const labels = Object.fromEntries(budgets.map(gib => [gib, gib+' GiB']));
    const streaming = qwen || mistral;
    fields.splice(1,0,{
        key:streaming?'streaming':'cache', title:'SSD streaming · expert cache in RAM',
        flag:'--ssd-streaming-cache-experts', initial:qwen||mistral?0:24,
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
        if (field.key === 'mtp' || field.key === 'dspark' || (field.key === 'cache' && value === 0)) continue;
        if (field.key === 'streaming') {
            args.push('--ssd-streaming');
            if (value === 1) continue; // Existing Qwen "on" means automatic sizing.
        }
        const budget = field.key === 'streaming' || field.key === 'cache';
        args.push(field.flag, budget ? value+'GB' : String(value));
    }
    return args;
}
// Both the sidebar and the integrated terminal use the same launch arguments.
function modelArgs(model, baseArgs, values) {
    const saved = readSaved(model, values);
    const args = [...baseArgs];
    if (model === 'qwen' || model === 'mistral') {
        // Keep existing preset ordering and remove duplicate flags.
        const enabled = saved.mtp === 1;
        const index = args.indexOf('--mtp');
        if (index >= 0) {
            for (let i = args.length - 1; i >= 0; i--)
                if (args[i] === '--mtp' && (!enabled || i !== index)) args.splice(i, 1);
        } else if (enabled) args.push('--mtp');
        if (!enabled && !args.includes('--model')) args.push('--no-mtp');
    }
    if (model === 'deepseek' && saved.cache === 0) {
        for (let i = args.length - 1; i >= 0; i--) {
            if (args[i] === '--ssd-streaming') args.splice(i, 1);
            else if (args[i] === '--ssd-streaming-cache-experts') args.splice(i, 2);
        }
        if (!args.includes('--model')) args.push('--no-ssd-streaming');
    }
    return [...args, ...tuningArgs(model, saved)];
}
module.exports={fieldsFor,overrides,readSaved,tuningArgs,modelArgs};

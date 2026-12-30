'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {directProfile, dsparkOptions, readableFolders} = require('../src/installation');
const {AgentSession} = require('../src/runtime');
const {fieldsFor, modelArgs} = require('../src/tuning');

test('a configured binary receives the selected GGUF and shader paths in the project cwd', async t => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'proxima config ')));
    const runtime = path.join(dir,'engine');
    const shader = path.join(runtime,'metal','example.metal');
    const weights = path.join(dir,'local weights.gguf');
    const agentPath = path.join(dir,'agent');
    const session = new AgentSession();
    t.after(async()=>{ await session.stop(); await fs.rm(dir,{recursive:true,force:true}); });
    await fs.mkdir(path.dirname(shader),{recursive:true});
    await fs.writeFile(shader,''); await fs.writeFile(weights,'');
    await fs.writeFile(agentPath,'#!/bin/sh\nprintf "%s\\n" "$PWD" "$DS4_METAL_EXAMPLE_SOURCE" "$@"\nprintf "+DWARFSTAR_WAITING\\n" >&2\ncat >/dev/null\n',{mode:0o700});
    const settings = {agentPath,engineDirectory:runtime,modelsDirectory:dir,qwenModel:path.basename(weights),deepseekModel:weights};
    const config = {get:key=>settings[key]};
    const deep = await directProfile(config,'deepseek');
    assert.ok(deep.baseArgs.includes('--ssd-streaming'));
    assert.ok(deep.baseArgs.includes('32GB'));
    const profile = await directProfile(config,'qwen');
    // What the panel calls the default is what a project without settings runs with.
    settings.mistralModel = weights;
    for (const model of ['qwen','deepseek','mistral']) {
        const args = modelArgs(model, (await directProfile(config,model)).baseArgs, {});
        const value = flag => args.includes(flag) ? args[args.lastIndexOf(flag)+1] : undefined;
        for (const f of fieldsFor(model)) {
            // Zero is Automatic: the engine chooses, so the launch does not mention it.
            if (f.key === 'prefill' && f.initial === 0) assert.ok(!args.includes(f.flag), model+' '+f.key);
            else if (f.key === 'context' || f.key === 'prefill') assert.equal(Number(value(f.flag)), f.initial, model+' '+f.key);
            if (f.key === 'mtp') assert.equal(args.filter(a=>a==='--mtp').length, f.initial, model+' '+f.key);
            if (f.key === 'cache') assert.equal(value(f.flag), f.initial+'GB', model+' '+f.key);
            if (f.key === 'streaming') assert.equal(args.includes('--ssd-streaming'), f.initial !== 0, model+' '+f.key);
        }
    }
    let output = '';
    session.on('output',e=>{if(e.stream==='stdout') output+=e.text;});
    const ready = new Promise(resolve=>session.on('state',s=>{if(s.phase==='ready') resolve();}));
    await session.start({...profile,model:'qwen',cwd:dir});
    await ready;
    await session.stop();
    const args=output.trim().split('\n');
    assert.deepEqual(args.slice(0,14),[dir,shader,'--metal','--model',weights,'--ctx','32768','--prefill-chunk','512','--mtp','--temp','0','--non-interactive','-sys']);
    assert.match(args[14],/Session mode: Edit/);
    settings.qwenModel='missing.gguf';
    await assert.rejects(directProfile(config,'qwen'),/qwenModel/);
});

test('a protected session keeps the engine, the models and the copies readable', () => {
    const home = '/Users/you';
    const folders = readableFolders({
        home, runtime: '/opt/ds4', launcher: '/opt/ds4/launchers', model: '/Users/you/Models',
        encoder: '/Users/you/Models', attachments: '/Users/you/.config/Code/proxima/attachments'
    });
    assert.deepEqual(folders, [
        '/opt/ds4', '/opt/ds4/launchers', '/Users/you/Models', '/Users/you/Models',
        '/Users/you/.config/Code/proxima/attachments',
        '/Users/you/.ds4', '/Users/you/.gitconfig', '/Users/you/.gitignore_global'
    ]);
    // The engine keeps the snapshots of a session in ~/.ds4 and reads them back,
    // so that folder stays readable with the rest of the home hidden. A folder
    // that is not there, like the encoder of a model without vision, is left out.
    assert.ok(folders.includes(path.join(home, '.ds4')), 'the engine reads its own snapshots back');
    assert.deepEqual(readableFolders({ home, runtime: '/opt/ds4', attachments: '/tmp/attachments' }), [
        '/opt/ds4', '/tmp/attachments',
        '/Users/you/.ds4', '/Users/you/.gitconfig', '/Users/you/.gitignore_global'
    ]);
    assert.deepEqual(readableFolders({ home, runtime: '/opt/ds4' }), [
        '/opt/ds4', '/Users/you/.ds4', '/Users/you/.gitconfig', '/Users/you/.gitignore_global'
    ]);
});

test('DSpark resolves a matching support file only when enabled and guards resident memory', async t => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'proxima-dspark-')));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const target = path.join(dir,'target.gguf');
    const draft = path.join(dir,'DeepSeek-V4-Flash-DSpark-support-0731.gguf');
    const values = {modelsDirectory:dir,deepseekDsparkModel:path.basename(draft)};
    const config = {get:key=>values[key]};
    assert.deepEqual(await dsparkOptions(config,target,{}),{});
    await assert.rejects(dsparkOptions(config,target,{dspark:1,cache:0}),/deepseekDsparkModel/);
    const gguf = architecture => {
        const head = Buffer.alloc(24);
        head.write('GGUF');
        head.writeUInt32LE(3,4);
        head.writeBigUInt64LE(1n,16);
        const str = text => {
            const bytes = Buffer.from(text);
            const size = Buffer.alloc(8);
            size.writeBigUInt64LE(BigInt(bytes.length));
            return Buffer.concat([size,bytes]);
        };
        return Buffer.concat([head,str('general.architecture'),Buffer.from([8,0,0,0]),str(architecture)]);
    };
    await fs.writeFile(target,gguf('deepseek4'));
    await fs.writeFile(draft,gguf('deepseek4-dspark'));
    await assert.rejects(dsparkOptions(config,target,{dspark:1}),/resident weights/);
    await assert.rejects(dsparkOptions(config,target,{dspark:1,cache:0},100),/exceed installed RAM/);
    assert.deepEqual(await dsparkOptions(config,target,{dspark:1,cache:0},1000),{file:draft,args:['--dspark','--mtp-model',draft]});
    const v41 = path.join(dir,'DeepSeek-V4.1-Flash-DSpark.gguf');
    await fs.writeFile(v41,gguf('deepseek41-dspark'));
    values.deepseekDsparkModel = v41;
    await assert.rejects(dsparkOptions(config,target,{dspark:1,cache:24}),/families differ/);
    await fs.writeFile(target,gguf('deepseek41'));
    assert.deepEqual(await dsparkOptions(config,target,{dspark:1,cache:24},70),{file:v41,args:['--dspark','--mtp-model',v41]});
});

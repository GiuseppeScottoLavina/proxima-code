const test=require('node:test'),assert=require('node:assert/strict');
const {fieldsFor,overrides,settingOf,tuningArgs,modelArgs}=require('../src/tuning');
test('the original launchers own all defaults',()=>{
 for(const key of ['qwen','deepseek']){
  const defaults=Object.fromEntries(fieldsFor(key).map(f=>[f.key,f.initial]));
  assert.deepEqual(tuningArgs(key,defaults),[]);
 }
});
test('profile overrides produce only supported native flags',()=>{
 assert.deepEqual(tuningArgs('qwen',{context:12288}),['--ctx','12288']);
 assert.deepEqual(tuningArgs('deepseek',{context:24576,cache:20,prefill:1024,power:75}),['--ctx','24576','--ssd-streaming-cache-experts','20GB','--prefill-chunk','1024','--power','75']);
 assert.throws(()=>overrides('qwen',{cache:20}));assert.throws(()=>overrides('qwen',{context:'123'}));
});
test('legacy Qwen power override preserves the selected context and prefill',()=>{
 const saved={context:12288,power:90,prefill:1024};
 assert.deepEqual(tuningArgs('qwen',saved),['--ctx','12288','--prefill-chunk','1024']);
 assert.deepEqual(fieldsFor('qwen').find(f=>f.key==='power').choices,[100]);
 assert.throws(()=>overrides('qwen',saved));
});

test('SSD streaming is opt-in for Qwen and already enabled by the DeepSeek launcher',()=>{
 assert.deepEqual(tuningArgs('qwen',{context:65536,streaming:1}),['--ctx','65536','--ssd-streaming']);
 assert.deepEqual(tuningArgs('deepseek',{context:131072,streaming:1}),['--ctx','131072']);
 assert.throws(()=>overrides('deepseek',{streaming:0}));
});

test('Qwen offers its full 256K native context, DeepSeek stops at 128K',()=>{
 assert.deepEqual(tuningArgs('qwen',{context:262144}),['--ctx','262144']);
 assert.deepEqual(tuningArgs('qwen',{context:196608}),['--ctx','196608']);
 assert.throws(()=>overrides('deepseek',{context:262144}));
});

test('explicit SSD budgets use GiB flags and preserve existing DeepSeek overrides',()=>{
 for(const gib of [12,16,20,24,28,32]){
  assert.deepEqual(tuningArgs('qwen',{streaming:gib}),['--ssd-streaming','--ssd-streaming-cache-experts',gib+'GB']);
  assert.deepEqual(tuningArgs('deepseek',{streaming:1,cache:gib}),gib===32?[]:['--ssd-streaming-cache-experts',gib+'GB']);
 }
 assert.deepEqual(tuningArgs('qwen',{streaming:0}),[]);
 assert.throws(()=>overrides('qwen',{streaming:7}));
});

test('embedded MTP is configurable per profile in direct and custom launchers',()=>{
 // On by default for both; a saved choice wins.
 assert.deepEqual(modelArgs('mistral',['--model','weights','--mtp'],{}),['--model','weights','--mtp','--think-low']);
 assert.deepEqual(modelArgs('mistral',[],{}),['--mtp','--think-low']);
 assert.deepEqual(overrides('mistral',{mtp:0}),{mtp:0});
 assert.deepEqual(modelArgs('qwen',['--model','weights','--mtp'],{}),['--model','weights','--mtp']);
 assert.deepEqual(modelArgs('qwen',[],{}),['--mtp']);
 assert.deepEqual(overrides('qwen',{mtp:0}),{mtp:0});
 for(const model of ['qwen','mistral']){
  assert.deepEqual(modelArgs(model,['--model','weights','--mtp'],{mtp:0,effort:2}),['--model','weights']);
  assert.deepEqual(modelArgs(model,[],{mtp:1,effort:2}),['--mtp']);
  assert.deepEqual(modelArgs(model,[],{mtp:0,effort:2}),['--no-mtp']);
 }
 assert.throws(()=>overrides('deepseek',{mtp:1}));
 assert.deepEqual(modelArgs('deepseek',['--ssd-streaming'],{}),['--ssd-streaming']);
});

test('DeepSeek DSpark defaults off and resident mode removes the SSD flags',()=>{
 assert.equal(fieldsFor('deepseek').find(f=>f.key==='dspark').initial,0);
 const base=['--model','target.gguf','--ssd-streaming','--ssd-streaming-cache-experts','24GB','--dspark','--mtp-model','support.gguf'];
 assert.deepEqual(modelArgs('deepseek',base,{dspark:1,cache:0}),['--model','target.gguf','--dspark','--mtp-model','support.gguf']);
 assert.deepEqual(modelArgs('deepseek',base,{dspark:1}),base);
 assert.deepEqual(modelArgs('deepseek',[],{cache:0}),['--no-ssd-streaming']);
});

test('the prefill chunk of Mistral is left to the engine until one is chosen',()=>{
 assert.equal(settingOf('mistral',{},'prefill'),0);
 assert.deepEqual(tuningArgs('mistral',{prefill:0}),[]);
 assert.deepEqual(tuningArgs('mistral',{prefill:2048}),['--prefill-chunk','2048']);
 // Saved by a version whose default was 2048.
 assert.deepEqual(overrides('mistral',{prefill:512}),{prefill:512});
 for (const model of ['qwen','deepseek']) assert.throws(()=>overrides(model,{prefill:0}));
});

test('reasoning effort starts at Low for Mistral and High for Qwen, and maps to the native flags',()=>{
 const flags=(model,values)=>modelArgs(model,['--mtp'],values).filter(a=>a.startsWith('--think'));
 assert.deepEqual(flags('mistral',{}),['--think-low']);
 assert.deepEqual(flags('mistral',{effort:2}),[]);
 assert.deepEqual(flags('mistral',{effort:3}),['--think-max']);
 assert.deepEqual(overrides('mistral',{effort:1}),{});
 assert.deepEqual(flags('qwen',{}),[]);
 assert.deepEqual(flags('qwen',{effort:1}),['--think-low']);
 assert.deepEqual(flags('deepseek',{}),[]);
 // Qwen falls back to High below a context the panel does not offer.
 assert.throws(()=>overrides('qwen',{effort:3}));
 assert.throws(()=>overrides('deepseek',{effort:1}));
});

test('Qwen starts without its image encoder, which is a switch and not an engine flag',()=>{
 assert.equal(settingOf('qwen',{},'vision'),0);
 assert.equal(settingOf('qwen',{vision:1},'vision'),1);
 assert.equal(settingOf('mistral',{},'vision'),undefined);
 // The file goes with the flag, and only the launch knows it.
 assert.deepEqual(modelArgs('qwen',['--model','weights','--mtp'],{vision:1,mtp:1,effort:2}),modelArgs('qwen',['--model','weights','--mtp'],{mtp:1,effort:2}));
 assert.throws(()=>overrides('mistral',{vision:0}));
});

test('the chunk in use is the one of the engine, never more than asked', () => {
    const { chunkInUse } = require('../src/tuning');
    assert.equal(chunkInUse(0, 2048), 2048, 'automatic: the engine chose it');
    assert.equal(chunkInUse(2048, 1024), 1024, 'the engine had no room for more');
    assert.equal(chunkInUse(512, 32768), 512, 'Qwen reports its context');
});

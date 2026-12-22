const test=require('node:test'),assert=require('node:assert/strict');
const {fieldsFor,overrides,tuningArgs,modelArgs}=require('../src/tuning');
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
 const saved={context:12288,power:90,prefill:512};
 assert.deepEqual(tuningArgs('qwen',saved),['--ctx','12288','--prefill-chunk','512']);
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
  assert.deepEqual(tuningArgs('deepseek',{streaming:1,cache:gib}),gib===24?[]:['--ssd-streaming-cache-experts',gib+'GB']);
 }
 assert.deepEqual(tuningArgs('qwen',{streaming:0}),[]);
 assert.throws(()=>overrides('qwen',{streaming:7}));
});

test('embedded MTP is configurable per profile in direct and custom launchers',()=>{
 for(const model of ['qwen','mistral']){
  assert.equal(fieldsFor(model).find(f=>f.key==='mtp').initial,0);
  assert.deepEqual(modelArgs(model,['--model','weights','--mtp'],{}),['--model','weights']);
  assert.deepEqual(modelArgs(model,['--model','weights','--mtp'],{mtp:0}),['--model','weights']);
  assert.deepEqual(modelArgs(model,[],{mtp:1}),['--mtp']);
  assert.deepEqual(modelArgs(model,[],{}),['--no-mtp']);
  assert.deepEqual(modelArgs(model,[],{mtp:0}),['--no-mtp']);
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

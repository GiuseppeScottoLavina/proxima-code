const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');
const {observeContext}=require('../src/context-usage');
test('native samples track generated tokens and compaction across fragmented records',async()=>{
 const stream=new PassThrough();let result;
 observeContext(stream, usage=>{result=usage});
 const prefix='2026-11-25 12:05:10.021 ';
 const line=e=>stream.write(prefix+e+'\n');
 line('agent worker start ctx=8192 backend=metal');
 line('tokens label=initial_system_prompt start=0 len=150');
 line('prefill tool_round=0 transcript=202');
 line('prefill sync done tool_round=0 prompt=202 cached=150 suffix=52 rc=0 20 ms');
 stream.write(prefix+'token ind');stream.write('ex=7 id=500 text="hi"\n');
 await new Promise(r=>setTimeout(r,130));
 assert.equal(result.used,209);assert.equal(result.metrics.generated,7);assert.equal(result.metrics.prefillTps,2600);
 stream.write('2026-11-25 12:05:11.021 generation finished tool_round=0 generated=7 carried=0 context_limited=0\n');
 await new Promise(r=>setTimeout(r,130));assert.equal(result.metrics.generationTps,7);
 line('tokens label=compacted_transcript start=0 len=90');line('token index=10 id=5');
 stream.end();await new Promise(r=>stream.on('end',r));
 assert.deepEqual(result,{used:90,capacity:8192});
});
test('live decode rate is published before completion and cleared for the next turn',async()=>{
 const stream=new PassThrough();let result;
 const {beginTurn:begin}=observeContext(stream,u=>{result=u;});
 const line=(ms,text)=>stream.write('2026-11-25 12:05:10.'+ms+' '+text+'\n');
 line('010','agent worker start ctx=12288 backend=metal');
 line('020','prefill sync done tool_round=0 prompt=405 cached=400 suffix=5 rc=0 10.0 ms');
 line('220','token index=4 id=16');
 await new Promise(r=>setTimeout(r,140));
 assert.equal(result.metrics.stage,'generation');assert.equal(result.metrics.generationTps,20);
 begin();assert.deepEqual(result,{used:409,capacity:12288});stream.end();
});
test('a resumed chat keeps its saved context until the engine has the session back',async()=>{
 const stream=new PassThrough();let result;
 const observer=observeContext(stream,usage=>{result=usage},{used:5000,capacity:8192});
 const prefix='2026-11-25 12:05:10.021 ';
 const line=e=>stream.write(prefix+e+'\n');
 // The engine reports a different window than the one the chat was saved with.
 line('agent worker start ctx=32768 backend=metal');
 // The first thing the engine measures is its system prompt alone: not this
 // chat's context, so the saved value stays and the capacity is the engine's.
 line('tokens label=initial_system_prompt start=0 len=150');
 await new Promise(r=>setTimeout(r,130));
 assert.deepEqual(result,{used:5000,capacity:32768});
 observer.restored(true);
 await new Promise(r=>setTimeout(r,130));
 assert.deepEqual(result,{used:5000,capacity:32768});
 // The first prefill is the engine measuring the chat itself: from here on its
 // samples are what count.
 line('prefill tool_round=0 transcript=5200');
 await new Promise(r=>setTimeout(r,130));
 assert.equal(result.used,5200);assert.equal(result.capacity,32768);
 line('prefill sync done tool_round=0 prompt=5250 cached=5200 suffix=50 rc=0 25 ms');
 line('token index=20 id=5');
 await new Promise(r=>setTimeout(r,130));
 assert.equal(result.used,5270);
 stream.end();
});
test('a failed restore gives the ring back to the engine',async()=>{
 const stream=new PassThrough();let result;
 const observer=observeContext(stream,usage=>{result=usage},{used:5000,capacity:8192});
 const line=e=>stream.write('2026-11-25 12:05:10.021 '+e+'\n');
 line('agent worker start ctx=8192 backend=metal');
 line('tokens label=initial_system_prompt start=0 len=150');
 await new Promise(r=>setTimeout(r,130));
 assert.deepEqual(result,{used:5000,capacity:8192});
 observer.restored(false);
 await new Promise(r=>setTimeout(r,130));
 assert.deepEqual(result,{used:150,capacity:8192});
 // The saved value is gone for good: later samples are the engine's own.
 line('tokens label=compacted_transcript start=0 len=90');
 await new Promise(r=>setTimeout(r,130));
 assert.equal(result.used,90);
 stream.end();
});

test('every round is reported once, however the trace is cut',async()=>{
 const stamp=ms=>'2026-11-25 12:05:1'+ms+' ';
 const text=[
  stamp('0.000')+'agent worker start ctx=8192 backend=metal',
  stamp('0.010')+'prefill tool_round=0 transcript=100 prompt=100 cached=80 suffix=20 think=low',
  stamp('0.020')+'prefill sync done tool_round=0 prompt=100 cached=80 suffix=20 rc=0 10.0 ms',
  stamp('0.120')+'generation finished tool_round=0 generated=2 carried=0 context_limited=0',
  stamp('0.130')+'prefill tool_round=1 transcript=130 prompt=130 cached=102 suffix=28 think=low',
  stamp('0.150')+'prefill sync done tool_round=1 prompt=130 cached=102 suffix=28 rc=0 20.0 ms',
  stamp('0.200')+'generation finished tool_round=1 generated=1 carried=0 context_limited=0',
  // A compaction, then the same round goes on.
  stamp('0.300')+'compaction summary prefix=90',
  stamp('0.400')+'tokens label=compacted_transcript start=0 len=60',
  stamp('0.420')+'prefill sync done tool_round=1 prompt=60 cached=0 suffix=60 rc=0 20.0 ms',
  stamp('0.520')+'generation finished tool_round=1 generated=5 carried=1 context_limited=0'
 ].join('\n')+'\n';
 for(let size=1;size<=text.length;size+=size<200?1:97){
  const stream=new PassThrough(),rounds=[];let last;
  const observer=observeContext(stream,usage=>{last=usage},undefined,round=>rounds.push(round));
  for(let i=0;i<text.length;i+=size) stream.write(text.slice(i,i+size));
  // The next turn began before the last line of this one was read.
  observer.beginTurn();
  stream.end();await new Promise(r=>stream.on('end',r));
  assert.deepEqual(rounds.map(r=>[r.round,r.prompt,r.cached,r.prefillMs,r.generated,r.generationMs]),
   [[0,100,80,10,2,100],[1,130,102,20,1,50],[1,60,0,20,5,100]],'chunks of '+size);
  assert.equal(last.used,65);
 }
});
test('a turn that began meanwhile does not lose the end of the one before',async()=>{
 const stream=new PassThrough(),rounds=[];
 const observer=observeContext(stream,()=>{},undefined,round=>rounds.push(round));
 const line=(ms,text)=>stream.write('2026-11-25 12:05:10.'+ms+' '+text+'\n');
 line('000','agent worker start ctx=8192 backend=metal');
 line('020','prefill sync done tool_round=0 prompt=10 cached=0 suffix=10 rc=0 10.0 ms');
 await new Promise(r=>setImmediate(r));
 observer.beginTurn();
 line('220','generation finished tool_round=0 generated=4 carried=0 context_limited=0');
 await new Promise(r=>setImmediate(r));
 assert.equal(rounds.length,1);assert.equal(rounds[0].generated,4);
 assert.equal(rounds[0].at,Date.parse('2026-11-25T12:05:10.220'));
 stream.end();
});
test('the current speed follows the last two seconds and a new chat empties the ring',async()=>{
 const stream=new PassThrough();let result;
 const observer=observeContext(stream,usage=>{result=usage});
 const line=(at,text)=>stream.write('2026-11-25 12:05:'+at+' '+text+'\n');
 line('10.000','agent worker start ctx=8192 backend=metal');
 line('10.000','tokens label=initial_system_prompt start=0 len=150');
 line('10.000','prefill sync done tool_round=0 prompt=200 cached=150 suffix=50 rc=0 10.0 ms');
 // Ten seconds at 40 tokens a second, then two at 10.
 for(let s=1;s<=10;s++) line(String(10+s)+'.000','token index='+s*40+' id=1');
 for(let s=1;s<=4;s++) line(String(20+s/2).padEnd(4,'.0').slice(0,4)+'00','token index='+(400+s*5)+' id=1');
 await new Promise(r=>setTimeout(r,130));
 assert.equal(result.metrics.currentTps,10);
 assert.equal(result.metrics.generationTps,35);
 observer.emptied();
 assert.deepEqual(result,{used:150,capacity:8192});
 stream.end();
});

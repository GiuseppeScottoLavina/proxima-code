'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { withPage } = require('../scripts/panel-ui');
const { fieldsFor } = require('../src/tuning');

const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const skip = fs.existsSync(chrome) ? false : 'headless Chrome is not installed';
const event = text => '\x1b]7770;' + text + '\x07';
const run = '🛠️ $ npm test...\n' + event('run 1 bash');
const done = event('done 1 b=3');
const options = { language: 'it', theme: 'dark', width: 280, height: 860 };

async function setup(page) {
    await page.waitFor('the chat', '!!document.querySelector("article[data-message]")');
    // Count starts even when the machine takes longer than the effect to repaint.
    await page.evaluate(`(() => {
        window.starts = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function(frames, options) {
            window.starts.push(options.id);
            return animate.call(this, frames, options);
        };
    })()`);
    const send = data => page.evaluate('window.dispatchEvent(new MessageEvent("message",{data:' + JSON.stringify(data) + '}))');
    await send({ type: 'state', state: { phase: 'busy', model: 'deepseek', canCancel: true } });
    return { send, append: text => send({ type: 'append', id: 3, role: 'assistant', text }) };
}

test('Nova follows live steps, keeps native speed and does not replay effects from history', { skip }, async () => {
    await withPage(options, async page => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        const { send, append } = await setup(page);
        await append(event('events') + event('think') + 'Controllo');
        const animation = selector => page.evaluate('getComputedStyle(document.querySelector("' + selector + '")).animationName');
        await send({ type:'activity', activity:{ kind:'thinking', since:Date.now() } });
        assert.equal(await animation('.stat.now .doing'), 'none', 'the GPU belongs to the model');
        await send({ type:'activity', activity:{ kind:'tool', label:'$ npm test', since:Date.now() } });
        assert.equal(await animation('.stat.now .doing'), 'nova-shine');
        assert.equal(await animation('.thinking.live .tool-label'), 'none', 'one light at a time');
        await send({ type:'activity' });
        await page.evaluate('starts.length=0');
        await append(event('/think') + run);
        await page.settled();
        assert.equal(await page.evaluate('getComputedStyle(document.querySelector(".running .step-mark"),"::before").animationName'), 'px-halo');
        assert.equal(await page.evaluate('getComputedStyle(document.querySelector("footer"),"::before").animationName'), 'nova-aurora');
        assert.deepEqual(await page.evaluate('starts'), ['nova-travel']);
        // One sample for each second of writing, however often the numbers come.
        await page.evaluate('(() => { const now = performance.now.bind(performance); window.later = 0; performance.now = () => now() + later; })()');
        const speed = rate => send({ type: 'usage', usage: { used: 100, capacity: 2048,
            metrics: { stage: 'generation', generated: rate, generationTps: 5, currentTps: rate } } });
        const samples = 'document.querySelector("#turn-stats .spark polyline")?.getAttribute("points").split(" ").length';
        await speed(12); await speed(18); await speed(6);
        assert.equal(await page.evaluate(samples), undefined);
        await page.evaluate('later = 1000');
        await speed(24);
        assert.equal(await page.evaluate(samples), 2);
        const energy = 'document.querySelector("footer").style.getPropertyValue("--nova-energy")';
        assert.equal(await page.evaluate(energy), '0.6');
        await append('ok\n' + done + 'Due');
        await append(' test');
        assert.deepEqual(await page.evaluate('starts'), ['nova-travel', 'nova-success']);
        await append('\n' + run + event('done 1 b=0 err why=exit 1') + run + event('done 1 b=0 err why=interrupted'));
        await page.settled();
        assert.deepEqual(await page.evaluate('starts'), ['nova-travel', 'nova-success']);
        await send({ type: 'state', state: { phase: 'ready', model: 'deepseek' } });
        assert.equal(await page.evaluate(energy), '');
        await page.waitFor('the composer glow to fade', 'getComputedStyle(document.querySelector("footer"),"::before").opacity === "0"');
        assert.equal(await page.evaluate('getComputedStyle(document.querySelector("footer"),"::before").animationName'), 'none');
        assert.ok((await page.evaluate('starts')).includes('nova-settle'));
        await page.evaluate('starts.length=0');
        await send({ type: 'sync', configured: true, state: { phase: 'ready', model: 'deepseek' },
            messages: [{ id: 3, role: 'assistant', text: event('events') + run + 'ok\n' + done +
                '🛠️ edit src/a.js...\n- old\n+ new\n' + event('run 1 edit') + done + 'Test' }] });
        await page.settled();
        assert.deepEqual(await page.evaluate('starts'), []);
        assert.equal(await page.evaluate('document.querySelectorAll("details.tool.done").length'), 2);
        await page.evaluate('document.querySelector("details.tool > summary").click()');
        await page.settled();
        assert.deepEqual(await page.evaluate('starts'), ['nova-open']);
    });
});

test('Nova keeps a static star with reduced motion and retains high-contrast marks', { skip }, async () => {
    await withPage({ ...options, theme: 'light', width: 240 }, async page => {
        const { append } = await setup(page);
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await append(event('events') + run + done + run);
        await page.settled();
        const mark = 'document.querySelector(".running .step-mark")';
        assert.match(await page.evaluate('getComputedStyle(' + mark + ',"::before").clipPath'), /polygon/);
        assert.equal(await page.evaluate('document.getAnimations().length'), 0);
        assert.deepEqual(await page.evaluate('starts'), []);
        assert.equal(await page.evaluate('document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth'), true);
        await page.evaluate('document.body.className="vscode-light vscode-reduce-motion"');
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        await append(done + run);
        await page.settled();
        assert.equal(await page.evaluate('document.getAnimations().length'), 0);
        assert.deepEqual(await page.evaluate('starts'), []);
        for (const theme of ['vscode-high-contrast', 'vscode-high-contrast-light']) {
            await page.evaluate('document.body.className="' + theme + '"');
            assert.equal(await page.evaluate('getComputedStyle(' + mark + ',"::before").content'), 'none');
            assert.equal(await page.evaluate('getComputedStyle(' + mark + ').borderStyle'), 'solid');
        }
    });
});

test('Return to activity follows new output and keeps the recap visible with review open', { skip }, async () => {
    await withPage({ ...options, width: 240, height: 640 }, async page => {
        const { send, append } = await setup(page);
        const atEnd = '(() => {const c=document.querySelector("main"); return Math.abs(c.scrollTop+c.clientHeight-c.scrollHeight)<2})()';
        await append(event('events') + 'Line\n'.repeat(120) + run);
        await page.waitFor('live output at the bottom', atEnd);
        await page.evaluate('document.querySelector("main").scrollTop=0');
        await page.waitFor('the floating star', '!document.getElementById("return-live").hidden');
        await append('ok\n' + done + 'Sintesi');
        await send({ type:'activity', activity:{ kind:'writing', since:Date.now() } });
        await page.settled();
        assert.equal(await page.evaluate('document.querySelector("main").scrollTop'), 0);
        await page.waitFor('quiet tool row', 'Number(getComputedStyle(document.querySelector("details.tool.done")).opacity)<1');
        await page.evaluate('document.querySelector("details.tool.done summary").focus({preventScroll:true})');
        await page.waitFor('focused tool fully legible', 'getComputedStyle(document.querySelector("details.tool.done")).opacity==="1"');
        const point = await page.rect('document.getElementById("return-live")');
        await page.click(point.x,point.y);
        await page.waitFor('live again', atEnd);
        await append(' completa.\n');
        await send({ type:'state', state:{ phase:'ready', model:'deepseek' } });
        const summary = { replyId:3,duration:23000,diff:{files:2, added:128,removed:32,partial:true} };
        await send({ type:'activity', activity:{kind:'idle',summary} });
        await send({ type:'activity', activity:{kind:'idle',summary} });
        await page.evaluate('document.getElementById("changes-toggle").click()');
        await page.settled();
        await page.waitFor('review above the composer', atEnd);
        assert.equal(await page.evaluate('document.getElementById("return-live").hidden'),true);
        assert.equal(await page.evaluate('document.querySelectorAll(".turn-recap").length'),1);
        assert.match(await page.evaluate('document.querySelector(".turn-recap").innerText.replace(/\\s+/g," ")'), /Completato in 23 s.*2 file.*\+128 −32.*parziale/);
        await send({ type:'sync', configured:true,state:{ phase:'ready', model:'deepseek' },
            activity:{kind:'idle',summary:{replyId:5,duration:1200,interrupted:true}},
            messages:[{id:5,role:'assistant',text:event('events')+event('interrupted')}] });
        assert.equal(await page.evaluate('document.querySelector(".turn-recap").dataset.outcome'), 'interrupted');
        assert.equal(await page.evaluate('document.querySelector(".turn-recap .line-counts")'),null);
    });
});

test('edit counts and changed words preserve highlighted text and ignore terminal output', { skip }, async () => {
    const reply = event('events') + '🛠️ edit src/example.js...\n- const score = price * 2;\n+ const score = cost * 3;\n+ log(score);\n' +
        event('run 1 edit') + done + run + '- text\n+ text\n' + done;
    await withPage({ ...options, theme:'light', width:240, reply }, async page => {
        await page.waitFor('two finished tools', 'document.querySelectorAll("details.tool.done").length===2');
        const edit = 'document.querySelector("details[data-kind=edit]")';
        assert.deepEqual(await page.evaluate('[...'+edit+'.querySelectorAll(".word-change")].map(s=>s.textContent)'), ['price','2','cost','3']);
        assert.deepEqual(await page.evaluate('[...'+edit+'.querySelectorAll(".diff-text")].map(s=>s.textContent)'), ['const score = price * 2;','const score = cost * 3;','log(score);']);
        assert.equal(await page.evaluate(edit+'.querySelector(".tok-n .word-change").textContent'), '2');
        assert.equal(await page.evaluate(edit+'.querySelector(".line-counts").innerText'), '+2 −1');
        assert.equal(await page.evaluate('document.querySelectorAll("details[data-kind=term] .line-counts").length'),0);
        assert.equal(await page.evaluate('document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth'), true);
        await page.evaluate(edit+'.querySelector("summary").click()');
        await page.waitFor('folded diff', '!'+edit+'.open && '+edit+'.offsetHeight<='+edit+'.querySelector("summary").offsetHeight+1');
        await page.evaluate(edit+'.querySelector("summary").click()');
        await page.waitFor('open diff', edit+'.open && '+edit+'.offsetHeight>'+edit+'.querySelector("summary").offsetHeight+1');
    });
});

test('code controls survive cache restoration and copy the original code without line numbers', { skip }, async () => {
    const source = 'const città = "Forlì";\n\n/* a\n   b */\n';
    const reply = '```js filename="src/example.js"\n' + source + '```\n' + 'Long output.\n'.repeat(260);
    await withPage({ ...options, width:240, reply }, async page => {
        await page.waitFor('cached code', 'window.__cacheStores>0 && !document.querySelector(".codeblock")');
        await page.evaluate('document.querySelector("main").scrollTop=0');
        await page.waitFor('restored code controls','window.__cacheReads>0 && !!document.querySelector("[data-numbers]")');
        assert.equal(await page.evaluate('document.querySelector(".code-name").textContent'), 'example.js');
        await page.evaluate('document.querySelector("[data-numbers]").click()');
        assert.equal(await page.evaluate('document.querySelectorAll(".code-line").length'), 4);
        await page.evaluate('document.querySelector("main").scrollTop=document.querySelector("main").scrollHeight');
        await page.waitFor('numbered block evicted','!document.querySelector(".codeblock")');
        await page.evaluate('document.querySelector("main").scrollTop=0');
        await page.waitFor('numbering restored', 'document.querySelector("[data-numbers]")?.getAttribute("aria-pressed")==="true"');
        assert.equal(await page.evaluate('document.querySelector(".codeblock code").textContent'),source);
        await page.evaluate('Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.copiedText=text}}})');
        await page.evaluate('document.querySelector("[data-copy]").click()');
        await page.waitFor('successful copy','!!document.querySelector("[data-copy][data-copied]")');
        assert.equal(await page.evaluate('window.copiedText'),source);
        await page.evaluate('document.querySelector("[data-numbers]").click()');
        assert.equal(await page.evaluate('document.querySelector("[data-numbers]").getAttribute("aria-pressed")'),'false');
        await page.evaluate('document.querySelector("[data-copy-message]").click()');
        assert.equal(await page.evaluate('!!document.querySelector("[data-copy-message][data-copied]")'),false);
        await page.evaluate('window.dispatchEvent(new MessageEvent("message",{data:{type:"replyCopied",id:2}}))');
        assert.equal(await page.evaluate('document.querySelector("[data-copy-message]").dataset.copied'),'true');
    });
});

test('only new attachment chips animate and reduced motion keeps them still', { skip }, async () => {
    await withPage(options, async page => {
        await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
        const { send } = await setup(page);
        await send({type:'files',paths:['/tmp/a.js']});
        await send({type:'files',paths:['/tmp/b.js']});
        await send({type:'attachmentsGone',paths:['/tmp/a.js']});
        assert.deepEqual(await page.evaluate('starts'), ['nova-attachment','nova-attachment']);
        await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
        await send({type:'files',paths:['/tmp/c.js']});
        assert.equal(await page.evaluate('document.querySelectorAll("#attachments .chip").length'),2);
        assert.equal(await page.evaluate('starts.length'),2);
    });
});

test('the live line names the step, moves once per step and leaves nothing said twice', { skip }, async () => {
    await withPage({ ...options, width: 560 }, async page => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        const { send, append } = await setup(page);
        const act = (kind, label, since = Date.now()) => send({ type:'activity', activity:{ kind, label, since, turnStarted:since } });
        const says = () => page.evaluate('[...document.querySelectorAll("#turn-stats .stat.now .label")].map(n=>n.innerText.replace(/\\s+/g," ").trim()).join("|")');
        for (const [kind, label, words] of [['prefill', undefined, 'Legge la tua richiesta'], ['tool', '$ cd app && npm test', 'Esegue npm test'],
            ['preparing', 'edit src/a.js', 'Modifica a.js'], ['tool', 'Reading src/a.js 1:9', 'Legge a.js'], ['stopping', undefined, 'Interrompe il turno']]) {
            await act(kind, label);
            assert.equal(await says(), words);
        }
        await page.evaluate('starts.length=0');
        const since = Date.now();
        await act('tool', '$ npm test', since);
        await page.evaluate('window.kept=document.querySelector("#turn-stats .stat.now")');
        await send({ type:'usage', usage:{ used:9, capacity:99, metrics:{ stage:'prefill' } } });
        assert.equal(await page.evaluate('window.kept===document.querySelector("#turn-stats .stat.now")'), true, 'a tick keeps the node of the step');
        assert.deepEqual(await page.evaluate('starts'), ['nova-step']);

        // A step that ends within a blink never shows its name.
        await act('finalizing');
        assert.equal(await says(), 'Esegue npm test');
        await page.waitFor('a comparison that lasts', 'document.querySelector("#turn-stats .label").innerText.includes("Controlla")');

        await append(event('events') + 'Testo\n' + event('interrupted'));
        await send({ type:'state', state:{ phase:'ready', model:'deepseek' } });
        await send({ type:'activity', activity:{ kind:'idle', summary:{ replyId:3, duration:23000, tokens:20, interrupted:true } } });
        assert.equal(await page.evaluate('document.body.innerText.split("Turno interrotto").length-1'), 1, 'one line says the turn was interrupted');
        assert.equal(await page.evaluate('document.body.innerText.split("23 s").length-1'), 1, 'one line has the time of the turn');
        assert.equal((await page.evaluate('starts')).includes('nova-complete'), false, 'an interrupted turn is not celebrated');

        const files = [{ relativePath:'a.js', kind:'modified', added:1, removed:0 }, { relativePath:'b.js', kind:'created', added:2, removed:0 }];
        await page.evaluate('starts.length=0');
        await send({ type:'changes', changes:files });
        await send({ type:'changes', changes:files });
        assert.deepEqual(await page.evaluate('starts'), ['nova-file', 'nova-file'], 'the same list drawn again stays still');
    });
});

test('a long finished turn folds its steps, and never what the reader is on or a turn that was cut', { skip }, async () => {
    const step = (header, kind, end = done) => header + '\n' + event('run 1 ' + kind) + end;
    const steps = event('think') + 'Penso' + event('/think') + step('🛠️ Reading src/a.js 1:9...', 'read') + 'Ora modifico.\n' +
        step('🛠️ edit src/a.js...\n- a\n+ b', 'edit') + step('🛠️ $ npm test...', 'bash', event('done 1 b=3 err why=exit 1')) + step('🛠️ $ npm test...', 'bash');
    await withPage(options, async page => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        const { send } = await setup(page);
        const busy = { phase:'busy', model:'deepseek', canCancel:true }, ready = { phase:'ready', model:'deepseek' };
        const turn = async (id, text, before = '0') => {
            await send({ type:'state', state:busy });
            await send({ type:'append', id, role:'assistant', text:event('events') + text });
            await page.settled();
            await page.evaluate(before);
            await send({ type:'state', state:ready });
            await page.settled();
        };
        const of = (id, code) => page.evaluate('(() => { const a=document.querySelector("[data-message=\\"' + id + '\\"]"), row=a.querySelector(".steps-fold"); return ' + code + '; })()');
        const seen = '[...a.querySelectorAll("details")].filter(n=>n.checkVisibility()).length';

        await turn(10, steps + 'Fatto, i test passano.\n');
        assert.equal(await of(10, 'row.getAttribute("aria-label")'), '4 passi, 1 lettura, 1 modifica, 2 comandi, 1 errore');
        assert.equal(await of(10, seen), 0);
        assert.equal(await of(10, 'a.innerText.includes("Ora modifico")'), false, 'words between the steps go with them');
        assert.equal(await of(10, 'a.innerText.includes("Fatto, i test passano")'), true, 'the answer stays');
        assert.ok((await page.evaluate('starts')).includes('nova-fold'));
        // The text, because the turning chevron pokes out for a moment.
        assert.equal(await of(10, 'row.querySelector(".steps-text").scrollWidth <= row.querySelector(".steps-text").clientWidth'), true, 'the row fits a narrow panel');
        await of(10, 'row.click()');
        assert.equal(await of(10, 'row.getAttribute("aria-expanded")'), 'true');
        assert.equal(await of(10, seen), 5);

        await turn(11, steps + event('interrupted'));
        assert.equal(await of(11, '!!row'), false, 'a turn that was cut shows where');
        await turn(12, steps);
        assert.equal(await of(12, '!!row'), false, 'without an answer the steps are the reply');
        await turn(13, step('🛠️ $ npm test...', 'bash') + 'Fatto.\n');
        assert.equal(await of(13, '!!row'), false, 'a short turn stays as it is');
        await turn(14, steps + 'Fatto.\n', 'document.querySelector("[data-message=\\"14\\"] details.tool[data-kind=edit] > summary").click()');
        assert.equal(await of(14, 'row.getAttribute("aria-expanded")'), 'true', 'a step opened by hand is not taken away');

        // A chat reopened from the history folds without moving, and a match
        // of the search inside the steps opens them.
        await page.evaluate('starts.length=0');
        const text = event('events') + steps + 'Fatto.\n';
        await send({ type:'sync', configured:true, state:ready, messages:[{ id:20, role:'assistant', text }] });
        await page.settled();
        assert.equal(await of(20, seen), 0);
        assert.deepEqual(await page.evaluate('starts'), []);
        await send({ type:'revealMatch', id:20, offset:text.indexOf('Penso') });
        assert.equal(await of(20, 'row.getAttribute("aria-expanded")'), 'true');
    });
});

test('the chat glides to a new line and leaves the reader where the wheel took them', { skip }, async () => {
    await withPage(options, async page => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        const { append } = await setup(page);
        await append(event('events') + 'Una riga.\n\n'.repeat(60));
        const gap = '(c => c.scrollHeight - c.clientHeight - c.scrollTop)(document.getElementById("conversation"))';
        await page.waitFor('the end of the chat', gap + ' <= 1.5');
        // Scroll positions are read as they are set, so a slow machine counts the same steps.
        const steps = await page.evaluate(`(async () => {
            const c = document.getElementById('conversation'), tops = [c.scrollTop];
            c.addEventListener('scroll', () => tops.push(c.scrollTop));
            window.dispatchEvent(new MessageEvent('message', {data:{type:'append', id:3, role:'assistant', text:'Altra riga.\\n\\n'.repeat(4)}}));
            for (let i = 0; i < 200 && (tops.length < 2 || ${gap} > 1.5); i++) await new Promise(requestAnimationFrame);
            return tops.slice(1).map((top, i) => top - tops[i]);
        })()`);
        assert.ok(steps.length > 3, 'several small steps, not one jump: ' + steps);
        assert.ok(steps.every(step => step >= 0), 'never backwards: ' + steps);
        assert.ok(await page.evaluate(gap) <= 1.5, 'it arrives');
        const moved = await page.evaluate(`(async () => {
            const c = document.getElementById('conversation');
            window.dispatchEvent(new MessageEvent('message', {data:{type:'append', id:3, role:'assistant', text:'Ancora.\\n\\n'.repeat(4)}}));
            await new Promise(requestAnimationFrame);
            c.dispatchEvent(new WheelEvent('wheel', {deltaY:-200}));
            c.scrollTop -= 200;
            const top = c.scrollTop;
            for (let i = 0; i < 20; i++) await new Promise(requestAnimationFrame);
            return c.scrollTop - top;
        })()`);
        assert.ok(Math.abs(moved) < 1, 'the reader stays put: ' + moved);
    });
});

test('the planet of an empty chat orbits, goes on across a launch and rests for a draft or reduced motion', { skip }, async () => {
    await withPage(options, async page => {
        const { send } = await setup(page);
        const motion = value => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
        await motion('no-preference');
        const sync = (phase, messages = []) => send({ type: 'sync', configured: true, model: 'qwen', setup: { agent: true, models: {} },
            state: { phase, model: 'qwen' }, messages, changes: [] });
        const style = (selector, name) => page.evaluate('getComputedStyle(document.querySelector("#empty ' + selector + '")).' + name);
        await sync('ready', [{ id: 1, role: 'user', text: 'Ciao' }]);
        await sync('ready');
        assert.equal(await style('.brand-stem', 'animationName'), 'nova-draw', 'an empty chat that opens draws the mark');
        assert.equal(await style('g.brand-orbit', 'animationName'), 'nova-orbit');
        assert.equal(await style('mask .brand-orbit', 'animationName'), 'nova-orbit', 'the gap travels with the planet');
        await page.sleep(1300);
        await page.evaluate('document.querySelector("#empty g.brand-orbit").getAnimations()[0].currentTime = 7000');
        assert.equal(await style('g.brand-orbit', 'animationIterationCount'), '4', 'an idle chat comes to rest');
        await sync('loading');
        assert.equal(await style('g.brand-orbit', 'animationIterationCount'), 'infinite');
        assert.equal(await style('.brand-stem', 'animationName'), 'none', 'a launch does not draw it again');
        const at = Number(await page.evaluate('document.getElementById("empty").style.getPropertyValue("--orbit-at")'));
        assert.ok(at >= .49 && at < .75, 'the planet goes on from where it was: ' + at);
        await sync('ready');
        const draft = text => page.evaluate('(d => { d.value = ' + JSON.stringify(text) + '; d.dispatchEvent(new Event("input", {bubbles:true})); })(document.getElementById("draft"))');
        await draft('Ciao');
        assert.equal(await style('g.brand-orbit', 'animationPlayState'), 'paused');
        await draft('');
        assert.equal(await style('g.brand-orbit', 'animationPlayState'), 'running');
        await motion('reduce');
        assert.equal(await style('g.brand-orbit', 'animationName'), 'none');
    });
});

const png = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="teal"/></svg>');
const seven = [...['a', 'b', 'c'].map(name => ({ path: '/work/app/' + name + '.png', image: true, uri: png, size: 1000 })),
    ...['src/index.js', 'lib/index.js', 'data.csv', 'a-very-long-name-for-a-file.test.ts'].map(name => ({ path: '/work/app/' + name, image: false, size: 2500000 }))];

test('many files keep one row, say what they are and can all be removed and brought back', { skip }, async () => {
    await withPage({ ...options, width: 380 }, async page => {
        const { send } = await setup(page);
        await send({ type: 'state', state: { phase: 'ready', model: 'qwen', vision: true, cwd: '/work/app' } });
        // The files come mixed; the pictures go first, as the model gets them.
        await send({ type: 'files', items: [...seven.slice(3), ...seven.slice(0, 3)] });
        const tray = () => page.evaluate(`(() => { const box = document.getElementById('attachments'), row = box.querySelector('.tray-row'); return {
            hidden: box.hidden, head: box.querySelector('.tray-text')?.textContent, actions: [...box.querySelectorAll('.tray-action')].map(n => n.textContent),
            kinds: [...box.querySelectorAll('.chip')].map(n => n.dataset.kind[0]).join(''), names: [...box.querySelectorAll('.chip-name')].map(n => n.textContent),
            meta: [...box.querySelectorAll('.chip-meta')].map(n => n.textContent), badges: [...box.querySelectorAll('.chip-icon')].map(n => n.textContent + ':' + n.dataset.family),
            tops: new Set([...box.querySelectorAll('.chip')].map(n => n.offsetTop)).size, more: row?.dataset.more }; })()`);
        const all = await tray();
        assert.equal(all.kinds, 'iiiffff');
        assert.equal(all.tops, 1, 'one row, whatever the number');
        assert.equal(all.more, 'right', 'an edge that fades says there is more');
        assert.equal(all.head, '3 immagini · 4 file · 10 MB');
        assert.deepEqual(all.meta.slice(0, 2), ['2,5 MB · src', '2,5 MB · lib'], 'two files of one name are told apart');
        assert.deepEqual(all.badges, ['js:code', 'js:code', 'csv:data', 'ts:code']);
        assert.equal(all.names.at(-1), 'a-very-long-name-for-a-file.test.ts');
        await page.evaluate('document.querySelector(".tray-action").click()');
        const removed = await tray();
        assert.deepEqual([removed.head, removed.actions, removed.kinds], ['Allegati rimossi', ['Annulla'], '']);
        await page.evaluate('document.querySelector(".tray-action").click()');
        assert.equal((await tray()).kinds, 'iiiffff');
        // Removing one leaves the keyboard on the file that took its place.
        await page.evaluate('document.querySelectorAll(".chip-remove")[1].click()');
        assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), 'Rimuovi allegato c.png');
        await send({ type: 'state', state: { phase: 'ready', model: 'deepseek', vision: false, cwd: '/work/app' } });
        assert.match((await tray()).head, /non vede le immagini/, 'said in words, not only on hover');
    });
});

test('a warm Mac is named while the agent works, and only then', { skip }, async () => {
    await withPage(options, async page => {
        const { send } = await setup(page);
        const heat = async (thermal, phase = 'busy') => {
            await send({ type: 'state', state: { phase, model: 'deepseek', canCancel: true } });
            await send({ type: 'system', system: { pressure: 'normal', footprint: 1, read: 0, swap: 0, swapStart: 0, readRate: 0, throttledShare: 0, thermal } });
            return page.evaluate('[...document.querySelectorAll("#turn-stats .stat")].filter(n => /scalda|Caldo|Surriscaldato/.test(n.textContent)).map(n => [n.textContent, n.classList.contains("warn")])');
        };
        assert.deepEqual(await heat('nominal'), []);
        assert.deepEqual(await heat('fair'), [['Si scalda', false]]);
        assert.deepEqual(await heat('fair', 'ready'), []);
        assert.deepEqual(await heat('serious'), [['Caldo', true]]);
    });
});

test('while the model writes nothing moves on its own, and the star turns with the words', { skip }, async () => {
    await withPage(options, async page => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        const { send, append } = await setup(page);
        await append(event('events') + event('think') + 'Penso');
        await send({ type: 'activity', activity: { kind: 'thinking', since: Date.now() } });
        await page.sleep(700);
        const star = 'document.querySelector(".thinking.live .step-mark").style.getPropertyValue("--beat")';
        const turns = new Set();
        for (let i = 0; i < 4; i++) {
            await append(' parola '.repeat(20));
            await send({ type: 'usage', usage: { used: 100 + i, capacity: 2048, metrics: { stage: 'generation', generated: i, generationTps: 12 + 5 * i } } });
            await page.settled();
            assert.deepEqual(await page.evaluate('document.getAnimations().filter(a => a.playState === "running").map(a => a.animationName || a.transitionProperty || a.id)'), []);
            turns.add(await page.evaluate(star));
        }
        assert.equal(turns.size, 4, 'the star does not keep the pace of the words');
        assert.ok(await page.evaluate('(c => c.scrollHeight - c.clientHeight - c.scrollTop < 2)(document.getElementById("conversation"))'), 'the chat does not follow the text');
        await append(event('/think') + run);
        await send({ type: 'activity', activity: { kind: 'tool', label: '$ npm test', since: Date.now() } });
        assert.equal(await page.evaluate('getComputedStyle(document.querySelector(".tool.running .step-mark"),"::before").animationName'), 'px-halo');
        assert.equal(await page.evaluate('document.querySelector(".thinking .step-mark").style.getPropertyValue("--beat")'), '', 'a finished step keeps no beat');
    });
});

// The star used to turn: its point left the trail and the two looked detached.
// Every measure of a step used to lay out the whole chat again: a chat of forty
// turns kept the panel still for seconds each time it was shown.
test('a chat opens with one round of measures, however many steps it has', { skip }, async () => {
    await withPage(options, async page => {
        const { send } = await setup(page);
        const steps = event('think') + 'I look.\n'.repeat(12) + event('/think') + run + 'ok\n'.repeat(30) + done + '🛠️ edit src/a.js...\n' + '- old\n+ new\n'.repeat(20) + event('run 1 edit') + done;
        const layouts = async turns => {
            const messages = Array.from({ length: turns }, (_, i) => [{ id: 2 * i + 1, role: 'user', text: 'Ask ' + i }, { id: 2 * i + 2, role: 'assistant', text: event('events') + steps + 'Done.' }]).flat();
            await page.send('Performance.enable');
            const count = async () => (await page.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'LayoutCount').value;
            const before = await count();
            await send({ type: 'sync', configured: true, scrollToEnd: true, state: { phase: 'ready', model: 'mistral' }, messages });
            await page.settled();
            return await count() - before;
        };
        await layouts(2);
        const few = await layouts(4), many = await layouts(16);
        assert.ok(many <= few + 6 && many < 24, few + ' layouts for 4 turns, ' + many + ' for 16');
        assert.ok(await page.evaluate('document.querySelectorAll(".tool-body[data-long]").length') > 0, 'a long change does not say there is more');
        assert.ok(await page.evaluate('document.querySelectorAll(".think-body[data-long]").length') > 0, 'long reasoning does not fade');
        assert.ok(await page.evaluate('(c => c.scrollHeight - c.clientHeight - c.scrollTop < 2)(document.getElementById("conversation"))'), 'the chat does not open at its end');
    });
});

test('the recap shows where the time went, and a new chat names what it does', { skip }, async () => {
    await withPage(options, async page => {
        const { send, append } = await setup(page);
        await append(event('events') + run + 'ok\n' + done + 'Fatto.');
        await send({ type: 'state', state: { phase: 'ready', model: 'mistral' } });
        await send({ type: 'activity', activity: { kind: 'idle', summary: { replyId: 3, duration: 30000, tools: 1, tokens: 600,
            phases: { readMs: 6000, readTokens: 1000, writeMs: 15000, toolMs: 7000, prompt: 40000, cached: 39000 } } } });
        const bar = 'document.querySelector(".turn-recap .phase-bar")';
        assert.deepEqual(await page.evaluate('[...' + bar + '.children].map(part => part.dataset.phase + " " + part.style.flexGrow)'),
            ['read 6000', 'write 15000', 'tool 7000', 'rest 2000']);
        const label = await page.evaluate(bar + '.getAttribute("aria-label")');
        for (const words of ['Lettura del prompt 6 s · 20%', 'Scrittura 15 s · 50%', 'Strumenti 7 s · 23%', '40 tok/s', 'Già in memoria: 97% di 40.000'])
            assert.ok(label.includes(words), label);
        await page.evaluate(bar + '.focus()');
        assert.match(await page.evaluate('document.getElementById("hover-tip").textContent'), /Scrittura 15 s/);
        await send({ type: 'activity', activity: { kind: 'opening', since: Date.now() } });
        assert.equal(await page.evaluate('document.querySelector("#turn-stats .doing").textContent'), 'Apre una nuova chat');
    });
});

test('the settings say what the running model really uses', { skip }, async () => {
    await withPage(options, async page => {
        const { send } = await setup(page);
        await page.evaluate('document.getElementById("tune").click(); document.getElementById("tuning-model").value = "mistral"; document.getElementById("tuning-model").dispatchEvent(new Event("change"))');
        await send({ type: 'tuning', model: 'mistral', fields: fieldsFor('mistral'), values: { context: 65536, mtp: 0 },
            running: { model: 'mistral', chunk: 2048, values: { context: 131072, prefill: 0, power: 100, mtp: 1, effort: 1, streaming: 0 } } });
        const notes = () => page.evaluate('Object.fromEntries([...document.querySelectorAll(".setting-running:not([hidden])")].map(note => [note.id, note.textContent]))');
        assert.deepEqual(await notes(), { 'tuning-context-running': 'In uso: 131.072', 'tuning-mtp-running': 'In uso: Attivata', 'tuning-prefill-running': 'Ora 2048' });
        assert.equal(await page.evaluate('document.getElementById("tuning-prefill").selectedOptions[0].textContent'), 'Automatico · predefinito');
        await page.evaluate('document.getElementById("tuning-context").value = "131072"; document.getElementById("tuning-context").dispatchEvent(new Event("change", { bubbles: true }))');
        assert.equal((await notes())['tuning-context-running'], undefined);
        await send({ type: 'tuning', model: 'mistral', fields: fieldsFor('mistral'), values: {} });
        assert.deepEqual(await notes(), {});
    });
});

test('the star of a running step beats without leaving its trail', { skip }, async () => {
    await withPage(options, async page => {
        const { append } = await setup(page);
        await append(event('events') + run + done + run);
        const parts = await page.evaluate(`(() => {
            const mark = [...document.querySelectorAll('.tool.running .step-mark')].at(-1), style = part => getComputedStyle(mark, part);
            const box = part => { const s = style(part), px = name => parseFloat(s[name]); return { x: px('left') + px('width') / 2, y: px('top') + px('height') / 2, end: px('top') + px('height') }; };
            const shapes = [0, .5, 1].map(beat => { mark.style.setProperty('--beat', beat); return new DOMMatrix(style('::before').transform); });
            const halo = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules]).find(rule => rule.name === 'px-halo');
            return { star: box('::before'), trail: box('::after'), turns: shapes.map(m => m.b), sizes: shapes.map(m => m.a), halo: [...halo.cssRules].map(rule => rule.cssText).join(' ') }; })()`);
        assert.ok(Math.abs(parts.star.x - parts.trail.x) < .1, 'the trail is not on the axis of the star: ' + JSON.stringify(parts));
        assert.ok(Math.abs(parts.star.y - parts.trail.end) < .1, 'the trail does not end in the centre of the star: ' + JSON.stringify(parts));
        assert.deepEqual(parts.turns, [0, 0, 0], 'the star turns off its trail');
        assert.ok(parts.sizes[0] > parts.sizes[1] && parts.sizes[1] > parts.sizes[2], 'the star does not beat');
        assert.doesNotMatch(parts.halo, /rotate|opacity/);
    });
});

test('a table is a table, and a line has its shape from its first letters', { skip }, async () => {
    await withPage(options, async page => {
        const { append } = await setup(page);
        const read = () => page.evaluate(`[...document.querySelectorAll('article[data-message="3"] .table')].map(table => ({
            role: table.getAttribute('role'), wide: table.getBoundingClientRect().right <= innerWidth, rows: [...table.children].map(row => [...row.children].map(cell => cell.getAttribute('role')[0] + ':' + cell.textContent)),
            lefts: new Set([...table.children].map(row => Math.round(row.lastChild.getBoundingClientRect().left))).size }))`);
        await append(event('events') + 'Ecco:\n\n| File | Righe |\n|:---|---:|\n| src/a.js | 4 |\n| un \\| nome | 12');
        assert.equal(await page.evaluate('[...document.querySelectorAll("article[data-message=\\"3\\"] p")].some(p => p.offsetHeight && p.textContent.includes("|"))'), false, 'an unfinished row shows its bars');
        await append(' |\n\nFine\n\nA | B\n-- | :-:\n1 | -\n- | -\n\n| solo | una |\n| due | righe |\n');
        const [first, second, third] = await read();
        assert.deepEqual(first, { role: 'table', wide: true, lefts: 1, rows: [['c:File', 'c:Righe'], ['c:src/a.js', 'c:4'], ['c:un | nome', 'c:12']] });
        assert.deepEqual(second.rows, [['c:A', 'c:B'], ['c:1', 'c:-'], ['c:-', 'c:-']], 'a table without bars at its ends is not a table');
        assert.deepEqual(third.rows, [['c:solo', 'c:una'], ['c:due', 'c:righe']]);
        assert.equal(await page.evaluate('document.querySelectorAll("article[data-message=\\"3\\"] .head").length'), 2, 'rows without dashes have no head');
        assert.equal(await page.evaluate('document.querySelector("article[data-message=\\"3\\"] .cell.end").textContent'), 'Righe');
        const last = () => page.evaluate('(p => [p.className, p.textContent])([...document.querySelectorAll("article[data-message=\\"3\\"] .render-block > *")].at(-1))');
        await append('- **uno');
        assert.deepEqual(await last(), ['list-item', '•**uno']);
        await append('** e due\n');
        assert.deepEqual(await last(), ['list-item', '•uno e due']);
        await append('## Tito'); assert.deepEqual(await last(), ['heading', 'Tito']);
        await append('lo\n2'); assert.deepEqual(await last(), ['', '2']);
        await append('. passo'); assert.deepEqual(await last(), ['list-item', '2.passo']);
        await append('\n-5 gradi\n'); assert.deepEqual(await last(), ['', '-5 gradi']);
        assert.equal(await page.evaluate('document.querySelectorAll("article[data-message=\\"3\\"] .table").length'), 3);
    });
});

test('the composer has one ring of focus and a block of code one name', { skip }, async () => {
    await withPage(options, async page => {
        const { append } = await setup(page);
        await page.evaluate('document.getElementById("draft").focus()');
        assert.equal(await page.evaluate('getComputedStyle(document.getElementById("draft")).outlineStyle'), 'none');
        await append(event('events') + '```js\n1\n```\n```css\na{}\n```\n```\nx\n```\n');
        assert.deepEqual(await page.evaluate('[...document.querySelectorAll("article[data-message=\\"3\\"] .codehead")].map(bar => [bar.querySelector(".code-language").textContent, bar.querySelector(".code-name").textContent])'),
            [['JS', 'JavaScript'], ['CSS', ''], ['</>', 'Codice']]);
    });
});

test('what moves for a whole turn draws few frames and nothing blurs under the composer', { skip }, async () => {
    await withPage(options, async page => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        const { send, append } = await setup(page);
        await append(event('events') + run);
        await send({ type: 'activity', activity: { kind: 'tool', label: '$ npm test', since: Date.now() } });
        await page.settled();
        const endless = await page.evaluate('document.getAnimations().filter(a => a.effect.getTiming().iterations === Infinity).map(a => [a.animationName, getComputedStyle(a.effect.target, a.effect.pseudoElement).animationTimingFunction])');
        assert.ok(endless.length >= 3, 'the lights of a turn are not running');
        for (const [name, timing] of endless) assert.match(timing, /^steps\(/, name + ' draws every frame of the screen');
        assert.equal(await page.evaluate('getComputedStyle(document.querySelector("footer")).backdropFilter'), 'none');
    });
});

test('a picture opens in the viewer, the arrows go through its message and Escape closes only it', { skip }, async () => {
    await withPage({ ...options, width: 380 }, async page => {
        const { send } = await setup(page);
        await send({ type: 'append', id: 40, role: 'user', text: '', display: '', images: seven.slice(0, 3), files: seven.slice(3) });
        assert.equal(await page.evaluate('getComputedStyle(document.querySelector(\'[data-message="40"]\')).display'), 'none', 'no empty bubble under the files');
        await page.evaluate('[...document.querySelectorAll(".message-files .chip-thumb")].at(-1).click()');
        const viewer = () => page.evaluate('(v => v && { open: v.open, name: v.querySelector(".viewer-name").textContent, count: v.querySelector(".viewer-count").textContent })(document.querySelector(".viewer"))');
        const key = async name => { for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: { ArrowRight: 39, ArrowLeft: 37, Escape: 27 }[name] }); };
        assert.deepEqual(await viewer(), { open: true, name: 'c.png', count: '3 / 3' });
        assert.equal(await page.evaluate('document.activeElement.className'), 'viewer', 'no button is lit before a key is pressed');
        await key('ArrowRight');
        assert.deepEqual(await viewer(), { open: true, name: 'a.png', count: '1 / 3' });
        await key('ArrowLeft');
        assert.equal((await viewer()).name, 'c.png');
        await key('Escape');
        await page.waitFor('the viewer closed', '!document.querySelector(".viewer")');
        assert.equal(await page.evaluate('document.activeElement.classList.contains("chip-thumb")'), true, 'the keyboard is back on the picture');
    });
});

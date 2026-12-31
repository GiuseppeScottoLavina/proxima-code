'use strict';
// The box where a message is written: what fits at each width, what
// the menus ask for, and what a message does with a model that is not ready.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { withPage } = require('../scripts/panel-ui');

const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const skip = fs.existsSync(chrome) ? false : 'headless Chrome is not installed';
const profiles = {
    mistral: { values: { context: 131072, effort: 1, mtp: 1, streaming: 0 }, running: { context: 131072, effort: 1, mtp: 1, streaming: 0 }, efforts: [1, 2, 3], launch: 5200, speed: 39.6 },
    qwen: { values: { context: 32768, effort: 2, mtp: 1, vision: 0, streaming: 0 }, efforts: [1, 2], launch: 21000, speed: 25.2, tight: true },
    deepseek: { values: { context: 65536, dspark: 0, cache: 32 }, efforts: [], speed: 7.9 }
};
const ready = { phase: 'ready', model: 'mistral', mode: 'edit', selectedMode: 'edit', canCancel: true, canQueue: true, usage: { used: 24100, capacity: 131072, metrics: { stage: 'finished' } } };
const busy = { ...ready, phase: 'busy', usage: { ...ready.usage, metrics: { stage: 'generation', generated: 300, generationTps: 38, currentTps: 38.4 } } };

const open = (width, run) => withPage({ language: 'it', theme: 'dark', width, height: 700, changes: 0 }, async page => {
    await page.waitFor('the chat', '!!document.querySelector(\'article[data-message="2"]\')', 10000);
    const send = data => page.evaluate('window.dispatchEvent(new MessageEvent("message",{data:' + JSON.stringify(data) + '}))');
    const state = (next, facts = profiles) => send({ type: 'state', state: next, model: next.model, profiles: facts });
    await send({ type: 'setup', setup: { agent: true, models: { mistral: true, qwen: true, deepseek: true } } });
    await state(ready);
    await page.evaluate('window.__posted.length = 0');
    const type = text => page.evaluate(`(() => { const d = document.getElementById('draft'); d.focus(); d.value = ${JSON.stringify(text)}; d.setSelectionRange(d.value.length, d.value.length); d.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const click = target => page.evaluate(`(n => { n.focus(); n.click(); })(document.querySelector(${JSON.stringify(target)}))`);
    const posted = () => page.evaluate('window.__posted.splice(0).filter(m => !/^render|^history|reference/.test(m.type))');
    return run({ page, send, state, type, click, posted });
});

test('everything is in the box, and its row fits whole at every width', { skip }, async () => {
    const wide = { ...profiles, mistral: { ...profiles.mistral, values: { ...profiles.mistral.values, effort: 3 }, running: { ...profiles.mistral.running, effort: 3 } } };
    for (const width of [240, 300, 330, 420, 560]) await open(width, async ({ page, state, type }) => {
        const look = () => page.evaluate(`(() => { const row = document.querySelector('.compose-actions'), box = document.querySelector('footer').getBoundingClientRect(), text = document.getElementById('draft').getBoundingClientRect();
            const seen = [...row.children].filter(n => n.checkVisibility() && n.className !== 'compose-gap'), at = seen.map(n => n.getBoundingClientRect());
            return { ids: seen.map(n => n.id).join(' '), one: at.every(r => Math.abs(r.top + r.height / 2 - at[0].top - at[0].height / 2) < 1.5), under: at.every(r => r.top >= text.bottom),
                inside: at.every(r => r.left >= box.left && r.right <= box.right), apart: at.every((r, i) => !i || r.left >= at[i - 1].right - 1),
                cut: [...document.querySelectorAll('#model-name > *')].some(n => n.scrollWidth > n.clientWidth && n.checkVisibility() && n.tagName === 'SPAN'),
                mode: document.getElementById('mode-chip').innerText.trim(), model: document.getElementById('model-name').innerText.replace(/\\s+/g, ' ').trim(), left: Math.round(document.getElementById('model-chip').getBoundingClientRect().width) }; })()`);
        const fits = (seen, when) => assert.deepEqual([seen.one, seen.under, seen.inside, seen.apart, seen.cut], [true, true, true, true, false], width + ' px, ' + when + ': ' + JSON.stringify(seen));
        const rest = await look();
        fits(rest, 'ready');
        assert.equal(rest.mode, width >= 560 ? 'Modifica' : '');
        assert.equal(rest.model, width >= 560 ? 'Mistral 5 Nano Basso' : 'Nano Basso');
        assert.equal(rest.ids, width >= 300 ? (width >= 330 ? 'files commands ' : 'files ') + 'mode-chip model-chip power context-meter voice send' : 'files mode-chip model-chip power send');
        // At the first letter two buttons come, and what is on the left stays as it is.
        await state(busy);
        const work = await look();
        fits(work, 'at work');
        await type('Ora i test');
        const draft = await look();
        fits(draft, 'at work with a draft');
        assert.match(draft.ids, /queue-follow-up interrupt-follow-up interrupt$/);
        assert.deepEqual([draft.model, draft.left], [work.model, work.left], width + ' px: the model moved at the first letter');
        // During a summary a draft brings Send alone.
        await type('');
        await state({ ...busy, compacting: true });
        const summing = await look();
        fits(summing, 'summing up');
        await type('Poi i test');
        const held = await look();
        fits(held, 'summing up with a draft');
        assert.match(held.ids, /interrupt send$/);
        assert.deepEqual([held.model, held.left], [summing.model, summing.left], width + ' px: the model moved at the first letter of a summary');
        await state({ ...ready, mode: 'full', selectedMode: 'full' }, wide);
        fits(await look(), 'full access, longest effort');
        await state({ ...ready, phase: 'stopped' });
        const stopped = await look();
        fits(stopped, 'stopped');
        assert.match(stopped.ids, /model-chip power/);
    });
});

test('a menu opens over the box and over the prompt pinned at the top', { skip }, async () => {
    await open(420, async ({ page, type, click }) => {
        await page.evaluate(`document.documentElement.style.height = document.body.style.height = '460px'`);
        await type('/');
        await page.sleep(80);
        const top = id => page.evaluate(`(() => { const m = document.getElementById('${id}'), r = m.getBoundingClientRect(), box = document.querySelector('footer').getBoundingClientRect(), pin = document.querySelector('.message[data-role=user]').getBoundingClientRect();
            const y = Math.max(r.top, pin.top) + 12; return { mine: m.contains(document.elementFromPoint(pin.right - 20, y)), crosses: r.top < pin.bottom, above: r.bottom <= box.top, width: Math.abs(r.width - box.width) }; })()`);
        assert.deepEqual(await top('reference-suggestions'), { mine: true, crosses: true, above: true, width: 0 });
        await type('');
        await click('#model-chip');
        const menu = await top('model-menu');
        assert.deepEqual([menu.above, menu.width], [true, 0]);
    });
});

test('the mode is chosen with its limits in sight, and full access asks first', { skip }, async () => {
    await open(420, async ({ page, state, click, posted }) => {
        await click('#mode-chip');
        assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#mode-menu [role=radio]')].map(r => r.dataset.key + ' ' + r.getAttribute('aria-checked'))`), ['read false', 'plan false', 'edit true', 'full false']);
        assert.match(await page.evaluate(`document.querySelector('#mode-menu .menu-foot').textContent`), /macOS.*riavvia il modello, di solito 5 s/);
        await click('#mode-menu [data-key=full]');
        assert.deepEqual(await posted(), [], 'full access was given with one click');
        assert.equal(await page.evaluate('document.activeElement.dataset.key'), 'cancel', 'Enter must not give it');
        await click('#mode-menu [data-key=give]');
        assert.deepEqual(await posted(), [{ type: 'sessionMode', value: 'full', confirmed: true }]);
        // The chip follows the host, not the click.
        assert.equal(await page.evaluate(`document.getElementById('mode-chip').dataset.mode`), 'edit');
        await state({ ...ready, selectedMode: 'plan', mode: 'plan' });
        assert.match(await page.evaluate(`document.getElementById('mode-chip').title`), /^Modalità sessione: Piano/);
        // While the model works the menu explains and changes nothing.
        await state(busy);
        await click('#mode-chip');
        assert.equal(await page.evaluate(`document.querySelectorAll('#mode-menu [role=radio]:disabled').length`), 3);
    });
});

test('Shift+Tab goes through the modes and restarts the model once', { skip }, async () => {
    await open(420, async ({ page, type, posted }) => {
        await type('Ciao');
        const press = () => page.evaluate(`document.getElementById('draft').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))`);
        const chip = () => page.evaluate(`document.getElementById('mode-chip').dataset.mode`);
        await press(); assert.equal(await chip(), 'read');
        await press(); assert.equal(await chip(), 'plan');
        assert.deepEqual(await posted(), []);
        await page.sleep(1100);
        assert.deepEqual(await posted(), [{ type: 'sessionMode', value: 'plan', confirmed: true }]);
    });
});

test('the model menu says what a change costs and asks for exactly that', { skip }, async () => {
    await open(420, async ({ page, state, click, posted }) => {
        const foot = () => page.evaluate(`[document.querySelector('#model-menu .menu-foot > span')?.textContent || '', ...[...document.querySelectorAll('#model-menu .menu-foot button')].map(b => b.dataset.key)].join(' | ')`);
        await click('#model-chip');
        assert.match(await page.evaluate(`document.querySelector('#model-menu [data-key=mistral]').textContent`), /128K · immaginicirca 40 tok\/s/);
        assert.equal(await foot(), ' | all', 'stopping has its button beside the model');
        // Reasoning is fixed when a chat begins.
        await click('#model-menu [data-key=effort-2]');
        assert.equal(await foot(), 'Una chat tiene il ragionamento con cui è iniziata. | later | fresh');
        assert.equal(await page.evaluate('document.activeElement.dataset.key'), 'effort-2', 'the focus stays on the choice');
        await click('#model-menu [data-key=later]');
        assert.deepEqual(await posted(), [{ type: 'quickTuning', model: 'mistral', values: { effort: 2 } }]);
        // Saved for the next chat: the open one still runs with the old one.
        await state(ready, { ...profiles, mistral: { ...profiles.mistral, values: { ...profiles.mistral.values, effort: 2 } } });
        assert.match(await page.evaluate(`document.getElementById('model-chip').innerText`), /Basso/);
        await click('#model-chip');
        assert.equal(await foot(), 'Una chat tiene il ragionamento con cui è iniziata. | fresh');
        await click('#model-chip');
        await state(ready);
        await click('#model-chip');
        await click('#model-menu [data-key=mtp]');
        assert.equal(await foot(), 'Riavvia il modello, di solito 5 s. La chat resta. | later | apply');
        await click('#model-menu [data-key=apply]');
        assert.deepEqual(await posted(), [{ type: 'quickTuning', model: 'mistral', values: { mtp: 0 }, then: 'apply' }]);
        await page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'launchSettled' } }))`);
        await click('#model-chip');
        await click('#model-menu [data-key=qwen]');
        assert.match(await foot(), /^Qwen parte in una chat nuova.*\| start$/);
        // Images do not fit beside Qwen's weights in 64 GB: they come with streaming.
        await click('#model-menu [data-key=vision]');
        await click('#model-menu [data-key=start]');
        assert.deepEqual(await posted(), [{ type: 'quickTuning', model: 'qwen', values: { mtp: 0, vision: 1, streaming: 1 }, then: 'start' }]);
    });
});

test('with no model running a choice is taken at once, and Send starts the model', { skip }, async () => {
    await open(420, async ({ page, send, state, type, click, posted }) => {
        await state({ ...ready, phase: 'stopped' });
        await click('#power');
        assert.deepEqual(await posted(), [{ type: 'selectModel', model: 'mistral' }]);
        await send({ type: 'launchSettled' });
        await click('#model-chip');
        await click('#model-menu [data-key=qwen]');
        await click('#model-menu [data-key=effort-1]');
        assert.deepEqual((await posted()).map(m => [m.type, m.model, m.values]), [['quickTuning', 'qwen', { effort: 1 }]]);
        await page.key('Escape');
        assert.match(await page.evaluate(`document.getElementById('model-chip').innerText`), /Qwen/);
        await type('Ciao');
        assert.equal(await page.evaluate(`document.getElementById('send').title`), 'Avvia il modello e invia');
        await click('#send');
        assert.deepEqual(await posted(), [{ type: 'selectModel', model: 'qwen' }]);
        assert.equal(await page.evaluate(`document.getElementById('send').getAttribute('aria-pressed')`), 'true');
        await state({ ...ready, phase: 'loading', model: 'qwen' });
        await send({ type: 'launchSettled' });
        assert.deepEqual(await posted(), [], 'the message left before the model was ready');
        await state({ ...ready, model: 'qwen' });
        assert.deepEqual(await posted(), [{ type: 'send', text: 'Ciao', interrupt: false }]);
        // A second press takes the message back.
        await send({ type: 'sent', text: 'Ciao' });
        await state({ ...ready, phase: 'loading', model: 'qwen' });
        await type('Ancora');
        await click('#send'); await click('#send');
        await state({ ...ready, model: 'qwen' });
        assert.deepEqual(await posted(), []);
        // So does a launch that fails.
        await state({ ...ready, phase: 'loading', model: 'qwen' });
        await click('#send');
        await state({ ...ready, phase: 'error', model: 'qwen' });
        await state({ ...ready, model: 'qwen' });
        assert.deepEqual(await posted(), []);
    });
});

test('one button starts the model and turns it off, and leaves a running turn to the square', { skip }, async () => {
    await open(420, async ({ page, send, state, posted }) => {
        const shown = () => page.evaluate(`['power', 'interrupt'].filter(id => document.getElementById(id).checkVisibility()).map(id => { const b = document.getElementById(id); return b.getAttribute('aria-label') + (b.disabled ? ' (off)' : ''); })`);
        const press = detail => page.evaluate(`document.getElementById('power').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: ${detail} }))`);
        await state({ ...ready, phase: 'stopped' });
        assert.deepEqual(await shown(), ['Avvia modello']);
        // The second click of a double click must not stop what the first one started.
        await press(1); await press(2);
        assert.deepEqual(await posted(), [{ type: 'selectModel', model: 'mistral' }]);
        assert.deepEqual(await shown(), ['Ferma il modello'], 'a model that is loading can be stopped');
        await state({ ...ready, phase: 'loading' }); await send({ type: 'launchSettled' });
        assert.deepEqual(await shown(), ['Ferma il modello']);
        await state(ready);
        assert.deepEqual(await shown(), ['Ferma il modello']);
        await press(1); await press(2);
        assert.deepEqual(await posted(), [{ type: 'stop' }]);
        await state({ ...ready, phase: 'stopping' });
        assert.deepEqual(await shown(), ['Ferma il modello (off)']);
        await state(busy);
        assert.deepEqual(await shown(), ['Interrompi esecuzione'], 'one way to stop at a time');
        // An agent that cannot interrupt a turn can still be stopped.
        await state({ ...busy, canCancel: false });
        assert.deepEqual(await shown(), ['Ferma il modello', 'Interrompi esecuzione (off)']);
        await state({ ...ready, phase: 'terminal' });
        assert.deepEqual(await shown(), ['Ferma il modello']);
    });
});

test('an empty chat has one button that starts the model, and the options offer what applies', { skip }, async () => {
    await open(420, async ({ page, send, state }) => {
        const options = () => page.evaluate(`[...document.querySelectorAll('#tools .menu-group button')].filter(b => !b.hidden).map(b => b.id)`);
        const lights = () => page.evaluate(`document.querySelectorAll('#turn-stats .dot, #engine-dot').length`);
        const both = ['stop', 'restart'], has = list => both.filter(id => list.includes(id));
        assert.deepEqual(has(await options()), both);
        assert.equal((await options()).includes('clear'), false, 'New chat does the same');
        assert.equal(await lights(), 1);
        await send({ type: 'sync', model: 'mistral', setup: { agent: true, models: {} }, state: { ...ready, phase: 'stopped' }, messages: [], changes: [], profiles });
        assert.deepEqual(has(await options()), [], 'there is nothing to stop or restart');
        assert.deepEqual(await page.evaluate(`[document.querySelectorAll('#empty button').length, document.querySelector('.empty-hint').textContent, document.getElementById('power').getAttribute('aria-label')]`),
            [0, 'Scrivi e invia: Mistral 5 Nano parte da solo.', 'Avvia modello']);
        await state({ ...ready, phase: 'loading' });
        assert.deepEqual(has(await options()), both);
        assert.equal(await page.evaluate(`!!document.querySelector('.empty-hint')`), false);
    });
});

test('a message for a model at work is queued, or interrupts it', { skip }, async () => {
    await open(420, async ({ page, state, type, click, posted }) => {
        const enter = metaKey => page.evaluate(`document.getElementById('draft').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: ${metaKey}, bubbles: true, cancelable: true }))`);
        const again = async () => { await page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'notice', text: '' } }))`); await state(busy); };
        await state(busy);
        const ways = () => page.evaluate(`['queue-follow-up', 'interrupt-follow-up'].filter(id => document.getElementById(id).checkVisibility()).map(id => document.getElementById(id).title)`);
        assert.deepEqual(await ways(), []);
        await type('E i test');
        assert.deepEqual(await ways(), ['Accoda messaggio (↵)', 'Interrompi e invia (⌘↵)']);
        await enter(false);
        assert.deepEqual(await posted(), [{ type: 'followUp', text: 'E i test', interrupt: false }]);
        await again(); await enter(true);
        assert.deepEqual(await posted(), [{ type: 'followUp', text: 'E i test', interrupt: true }]);
        await again(); await click('#interrupt-follow-up');
        assert.deepEqual(await posted(), [{ type: 'followUp', text: 'E i test', interrupt: true }]);
        // The queue is of the panel: an agent that cannot stop a turn has it too.
        await again(); await state({ ...busy, canQueue: false, canCancel: false });
        assert.deepEqual(await ways(), ['Accoda messaggio (↵)']);
        await enter(true);
        assert.deepEqual(await posted(), [{ type: 'followUp', text: 'E i test', interrupt: false }]);
    });
});

const waiting = (id, text, more = {}) => ({ id, text, attached: 0, held: false, now: false, leaving: false, ...more });
test('the queue shows each message with what can be done with it', { skip }, async () => {
    for (const width of [240, 420]) await open(width, async ({ page, send, state, type, click, posted }) => {
        const look = () => page.evaluate(`(() => { const box = document.getElementById('queue'), inside = document.querySelector('footer').getBoundingClientRect(), r = box.getBoundingClientRect();
            return { shown: box.checkVisibility(), when: document.getElementById('queue-when').textContent, resume: document.getElementById('queue-resume').checkVisibility(), over: Math.abs(r.bottom - inside.top) < 1 && r.left >= inside.left && r.right <= inside.right,
                rows: [...box.querySelectorAll('li')].map(li => [li.querySelector('.queue-text').textContent, ...[...li.querySelectorAll('button')].map(b => b.title + (b.disabled ? ' (no)' : ''))].join(' | ')),
                small: [...box.querySelectorAll('button')].some(b => b.checkVisibility() && b.getBoundingClientRect().height < 24), wide: [...box.querySelectorAll('li')].some(li => li.scrollWidth > li.clientWidth) }; })()`);
        assert.equal((await look()).shown, false, 'an empty queue takes no place');
        await state(busy);
        await send({ type: 'queue', items: [waiting(1, 'Aggiungi i test per il filtro del calendario'), waiting(2, 'schermata.png', { attached: 2 })] });
        assert.deepEqual(await look(), { shown: true, when: 'parte dopo questo passo', resume: false, over: true, small: false, wide: false, rows: [
            'Aggiungi i test per il filtro del calendario | Interrompi e invia subito | Modifica | Togli dalla coda', 'schermata.png | Interrompi e invia subito | Modifica | Togli dalla coda'] });
        for (const act of ['queueNow', 'queueEdit', 'queueRemove']) await click('#queue-list li:last-child [data-act=' + act + ']');
        assert.deepEqual(await posted(), [{ type: 'queueNow', id: 2 }, { type: 'queueEdit', id: 2 }, { type: 'queueRemove', id: 2 }]);
        // The keyboard goes on from the message that took the place, then from the box.
        await send({ type: 'queue', items: [waiting(1, 'Aggiungi i test')] });
        assert.equal(await page.evaluate(`document.activeElement.closest('li').dataset.id + ' ' + document.activeElement.dataset.act`), '1 queueRemove');
        await send({ type: 'queue', items: [waiting(1, 'Aggiungi i test', { leaving: true })] });
        assert.deepEqual((await look()).rows, ['Aggiungi i test | Interrompi e invia subito (no) | Modifica (no) | Togli dalla coda (no)'], 'the model is taking it');
        assert.equal(await page.evaluate('document.activeElement.id'), 'draft');
        await send({ type: 'queue', items: [waiting(1, 'Aggiungi i test', { now: true })] });
        assert.deepEqual([(await look()).when, (await look()).rows], ['parte appena il turno si ferma', ['Aggiungi i test | Modifica | Togli dalla coda']]);
        // After a stop they wait for their user.
        await state(ready);
        await send({ type: 'queue', items: [waiting(1, 'Aggiungi i test', { held: true }), waiting(3, 'E il manuale', { held: true })] });
        const held = await look();
        assert.deepEqual([held.when, held.resume, held.rows[0]], ['in pausa', true, 'Aggiungi i test | Invia subito | Modifica | Togli dalla coda']);
        await click('#queue-resume');
        assert.deepEqual(await posted(), [{ type: 'queueResume' }]);
        await send({ type: 'queue', items: [] });
        assert.equal((await look()).shown, false);
    });
});

test('a message of the queue goes back to the box, with the up arrow too', { skip }, async () => {
    await open(420, async ({ page, send, state, type, posted }) => {
        const box = () => page.evaluate(`({ text: document.getElementById('draft').value, at: document.getElementById('draft').selectionStart, files: [...document.querySelectorAll('#attachments .chip-remove')].length })`);
        await state(busy);
        await send({ type: 'promptHistory', items: ['Il primo messaggio'] });
        await send({ type: 'queue', items: [waiting(1, 'Uno'), waiting(2, 'Due'), waiting(3, 'Tre', { leaving: true })] });
        await type(''); await page.key('ArrowUp');
        assert.deepEqual(await posted(), [{ type: 'queueEdit', id: 2 }], 'the last one that can still change');
        await send({ type: 'queueEdit', text: 'Due', items: [{ path: '/tmp/a.png', name: 'a.png', image: true, uri: '', copy: true, size: 900 }] });
        assert.deepEqual(await box(), { text: 'Due', at: 3, files: 1 });
        await page.key('Enter');
        const sent = await posted();
        assert.equal(sent.length, 1);
        assert.match(sent[0].text, /^Due\n\nAttached copies:[^]*"\/tmp\/a\.png"$/, 'the file goes with it again');
        await send({ type: 'sent', text: sent[0].text });
        assert.deepEqual(await box(), { text: '', at: 0, files: 0 });
        // What was being written is not lost, and a sent queue does not touch it.
        await type('Una bozza');
        await send({ type: 'queueEdit', text: 'Uno', items: [] });
        assert.deepEqual(await box(), { text: 'Uno\n\nUna bozza', at: 3, files: 0 });
        // Without a queue the arrow brings back the prompts already sent.
        await type(''); await send({ type: 'queue', items: [] }); await posted();
        await page.key('ArrowUp');
        assert.deepEqual([(await box()).text, await posted()], ['Il primo messaggio', []]);
    });
});

test('the menus answer the keyboard, and only one is open', { skip }, async () => {
    await open(420, async ({ page, click }) => {
        const at = () => page.evaluate('document.activeElement.dataset.key || document.activeElement.id');
        await click('#mode-chip');
        assert.equal(await at(), 'edit');
        await page.key('ArrowDown'); assert.equal(await at(), 'full');
        await page.key('ArrowDown'); assert.equal(await at(), 'read');
        await page.key('End'); assert.equal(await at(), 'full');
        await page.key('Escape');
        assert.equal(await at(), 'mode-chip');
        await click('#model-chip'); await click('#context-meter');
        assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.compose-menu:not([hidden])')].map(m => m.id)`), ['context-menu']);
        assert.match(await page.evaluate(`document.getElementById('context-menu').textContent`), /24\.100 di 131\.072.*18%/);
        await page.evaluate(`document.getElementById('conversation').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
        assert.equal(await page.evaluate(`document.querySelectorAll('.compose-menu:not([hidden])').length`), 0);
    });
});

test('the chat is summarized on request, and a message written meanwhile waits', { skip }, async () => {
    await open(420, async ({ page, state, type, click, posted }) => {
        const button = () => page.evaluate(`(b => b && { text: b.textContent, disabled: b.disabled })(document.querySelector('#context-menu [data-key=compact]') || null)`);
        await click('#context-meter');
        assert.equal(await button(), null, 'an agent that cannot do it');
        await state({ ...ready, compactFrom: 20000 });
        assert.deepEqual(await button(), { text: 'Riassumi ora', disabled: false });
        await state({ ...ready, compactFrom: 31000 });
        assert.equal((await button()).disabled, true, 'a summary that frees nothing');
        assert.match(await page.evaluate(`document.querySelector('#context-menu .menu-foot').textContent`), /conviene da 31\.000 token/);
        await state({ ...ready, compactFrom: 20000 });
        await click('#context-menu [data-key=compact]');
        assert.deepEqual(await posted(), [{ type: 'command', name: '/compact' }]);
        await state({ ...busy, compactFrom: 20000, compacting: true });
        await type('Poi i test');
        const seen = await page.evaluate(`({ queue: document.getElementById('queue-follow-up').checkVisibility(), stop: document.getElementById('interrupt').checkVisibility(), apart: document.getElementById('send').getBoundingClientRect().left - document.getElementById('interrupt').getBoundingClientRect().right >= 6, send: document.getElementById('send').title })`);
        assert.deepEqual(seen, { queue: false, stop: true, apart: true, send: 'Invia dopo il riassunto' });
        await page.key('Enter');
        assert.deepEqual(await posted(), [], 'the message went to a model that is summarizing');
        await state({ ...ready, compactFrom: 20000 });
        assert.deepEqual((await posted()).map(m => m.type + ' ' + m.text), ['send Poi i test']);
    });
});

test('at work the box keeps its gradient edge, and nothing in it moves', { skip }, async () => {
    await open(420, async ({ page, send, state }) => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        await state(busy);
        await send({ type: 'activity', activity: { kind: 'writing', since: Date.now(), turnStarted: Date.now() } });
        await page.settled();
        assert.match(await page.evaluate(`getComputedStyle(document.querySelector('footer')).backgroundImage`), /linear-gradient\(106deg/);
        assert.deepEqual(await page.evaluate(`document.getAnimations().filter(a => a.effect.target.closest('footer') && a.effect.getTiming().iterations === Infinity).length`), 0);
    });
});

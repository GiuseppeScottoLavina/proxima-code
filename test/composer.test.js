'use strict';
// The bar over the message and the box under it: what fits at each width, what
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

test('the bar and the box fit at every width, in one row each', { skip }, async () => {
    for (const width of [240, 300, 420, 560]) await open(width, async ({ page, send, state, type }) => {
        const look = () => page.evaluate(`(() => { const box = id => document.querySelector(id).getBoundingClientRect(), bar = document.getElementById('compose-bar'), row = document.querySelector('.compose-actions');
            const seen = [...bar.querySelectorAll(':scope > .compose-chip, :scope > #turn-stats'), ...row.children].filter(n => n.checkVisibility()).map(n => n.getBoundingClientRect());
            return { bar: box('#compose-bar').height, footer: box('footer').height, wide: bar.scrollWidth <= bar.clientWidth && row.scrollWidth <= row.clientWidth,
                inside: seen.every(r => r.left >= 0 && r.right <= document.documentElement.getBoundingClientRect().right - 3),
                apart: [...bar.querySelectorAll(':scope > .compose-chip, :scope > #turn-stats')].map(n => n.getBoundingClientRect()).every((r, i, all) => !i || r.left >= all[i - 1].right - 1),
                model: document.getElementById('model-chip').innerText.replace(/\\s+/g, ' ').trim(), stats: document.getElementById('turn-stats').innerText.replace(/\\s+/g, ' ').trim(),
                gap: (a => a && document.getElementById('follow-up').getBoundingClientRect().left - document.getElementById('interrupt').getBoundingClientRect().right)(document.getElementById('follow-up').checkVisibility()) }; })()`);
        const rest = await look();
        assert.deepEqual([rest.bar, rest.footer, rest.wide, rest.inside, rest.apart], [28, 44, true, true, true], width + ' px: ' + JSON.stringify(rest));
        assert.equal(rest.model, width >= 560 ? 'Mistral 5 Nano Basso' : width >= 420 ? 'Nano Basso' : 'Nano');
        await state(busy);
        await send({ type: 'activity', activity: { kind: 'writing', since: Date.now() - 4000, turnStarted: Date.now() - 65000 } });
        await type('Ora i test');
        const work = await look();
        assert.deepEqual([work.bar, work.wide, work.inside, work.apart], [28, true, true, true], width + ' px, at work: ' + JSON.stringify(work));
        assert.ok(work.gap >= 6, width + ' px: Stop is ' + work.gap + ' px from the button that sends');
        assert.match(work.stats, width >= 560 ? /^Scrive la risposta 4 s 38 tok\/s$/ : width >= 420 ? /^Scrive 38 tok\/s$/ : /^Scrive$/);
        await state({ ...ready, mode: 'full', selectedMode: 'full' });
        const full = await look();
        assert.deepEqual([full.wide, full.inside, full.apart], [true, true, true], width + ' px, full access');
    });
});

test('a longer message takes the whole width and keeps it until it is sent', { skip }, async () => {
    await open(420, async ({ page, type }) => {
        const look = () => page.evaluate(`({ tall: document.querySelector('.compose-actions').classList.contains('tall'), wide: document.getElementById('draft').offsetWidth, height: document.querySelector('footer').offsetHeight })`);
        await type('Ciao');
        assert.equal((await look()).tall, false);
        await type('Aggiungi la paginazione all’elenco degli ordini e mostra quanti sono');
        const long = await look();
        assert.ok(long.tall && long.wide > 370, JSON.stringify(long));
        await type('Aggiungi la paginazione');
        assert.equal((await look()).tall, true, 'the row does not jump back while a word is deleted');
        await type('');
        assert.deepEqual([(await look()).tall, (await look()).height], [false, 44]);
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
        assert.equal(await foot(), ' | all | stop');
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

test('a message for a model at work is queued, or interrupts it', { skip }, async () => {
    await open(420, async ({ page, state, type, click, posted }) => {
        const enter = metaKey => page.evaluate(`document.getElementById('draft').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: ${metaKey}, bubbles: true, cancelable: true }))`);
        const again = async () => { await page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'notice', text: '' } }))`); await state(busy); };
        await state(busy);
        assert.equal(await page.evaluate(`document.getElementById('follow-up').checkVisibility()`), false);
        await type('E i test');
        assert.equal(await page.evaluate(`document.getElementById('follow-up-send').textContent`), 'Accoda');
        await enter(false);
        assert.deepEqual(await posted(), [{ type: 'followUp', text: 'E i test', interrupt: false }]);
        await again(); await enter(true);
        assert.deepEqual(await posted(), [{ type: 'followUp', text: 'E i test', interrupt: true }]);
        await again(); await click('#follow-up-more'); await click('#follow-up-menu [data-key=interrupt]');
        assert.deepEqual(await posted(), [{ type: 'followUp', text: 'E i test', interrupt: true }]);
        // An agent that cannot queue offers the one way it has.
        await again(); await state({ ...busy, canQueue: false });
        assert.deepEqual(await page.evaluate(`[document.getElementById('follow-up-send').textContent, document.getElementById('follow-up-more').checkVisibility()]`), ['Invia ora', false]);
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
        const seen = await page.evaluate(`({ queue: document.getElementById('follow-up').checkVisibility(), stop: document.getElementById('interrupt').checkVisibility(), apart: document.getElementById('send').getBoundingClientRect().left - document.getElementById('interrupt').getBoundingClientRect().right >= 6, send: document.getElementById('send').title })`);
        assert.deepEqual(seen, { queue: false, stop: true, apart: true, send: 'Invia dopo il riassunto' });
        await page.key('Enter');
        assert.deepEqual(await posted(), [], 'the message went to a model that is summarizing');
        await state({ ...ready, compactFrom: 20000 });
        assert.deepEqual((await posted()).map(m => m.type + ' ' + m.text), ['send Poi i test']);
    });
});

test('at work the box keeps its gradient edge, and nothing in the bar moves', { skip }, async () => {
    await open(420, async ({ page, send, state }) => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        await state(busy);
        await send({ type: 'activity', activity: { kind: 'writing', since: Date.now(), turnStarted: Date.now() } });
        await page.settled();
        assert.match(await page.evaluate(`getComputedStyle(document.querySelector('footer')).backgroundImage`), /linear-gradient\(106deg/);
        assert.deepEqual(await page.evaluate(`document.getAnimations().filter(a => a.effect.target.closest('#compose-bar, footer') && a.effect.getTiming().iterations === Infinity).length`), 0);
    });
});

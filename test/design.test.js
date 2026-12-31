'use strict';
// The rules every surface of the panel follows: one scale for text, radii and
// motion, targets that can be hit, text that can be read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withPage } = require('../scripts/panel-ui');

const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const skip = fs.existsSync(chrome) ? false : 'headless Chrome is not installed';
const css = fs.readFileSync(path.join(__dirname, '..', 'media', 'panel.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const event = text => '\x1b]7770;' + text + '\x07';
const reply = event('events') + event('think') + 'I read the file first.\n' + event('/think') +
    '🛠️ edit src/commands/export.js\n- const a = 1;\n+ const a = 2;\n' + event('run 1 edit') + event('done 1 b=3') +
    ('🛠️ $ npm test...\n' + event('run 1 bash') + 'ok\n' + event('done 1 b=3')).repeat(12) +
    'Done.\n\n```js\nconst a = 2;\n```\n';

const send = (page, data) => page.evaluate('window.dispatchEvent(new MessageEvent("message",{data:' + JSON.stringify(data) + '}))');

test('text, radii and motion come from the scales', () => {
    const rules = css.split('}').filter(rule => !/meter-bar|\.switch\b/.test(rule)).join('}');
    const bad = [
        ...[...rules.matchAll(/font-size:\s*([^;}]+)/g)].map(m => m[1]).filter(v => !/^var\(--(text-|vscode-editor-font-size)/.test(v.trim())),
        ...[...rules.matchAll(/border-radius:\s*([^;}]+)/g)].map(m => m[1]).filter(v => /[\d.]{1,}px/.test(v.replace(/\b(1\.5|2)px/g, ''))),
        ...[...rules.matchAll(/(?:transition|animation):\s*([^;}]+)/g)].map(m => m[1]).filter(v => /(^|[\s,])[\d.]+m?s/.test(v) && !/infinite|nova-twinkle/.test(v))
    ];
    assert.deepEqual(bad, [], 'use --text-*, --radius-* and --dur-*');
});

test('steps scroll under the whole width of the sticky prompt', { skip }, async () => {
    for (const theme of ['dark', 'light']) await withPage({ language: 'en', theme, width: 320, height: 500, reply }, async page => {
        await page.waitFor('the steps', 'document.querySelectorAll("details.tool").length > 5');
        const seen = await page.evaluate(`(async () => {
            const main = document.getElementById('conversation');
            document.querySelector('.steps-fold').click();
            const turn = document.querySelector('details.tool').closest('.chat-turn');
            const bubble = turn.querySelector('[data-role=user]');
            const row = turn.querySelectorAll('details.tool > summary')[4];
            main.scrollTop += row.getBoundingClientRect().top - main.getBoundingClientRect().top - 12;
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            const b = bubble.getBoundingClientRect(), hits = [];
            for (let y = b.top + 2; y < b.bottom; y += 4) for (let x = 14; x < b.left; x += 8)
                hits.push(document.elementFromPoint(x, y) === bubble);
            const under = [...turn.querySelectorAll('details.tool > summary')].some(row => {
                const r = row.getBoundingClientRect(); return r.top < b.bottom && r.bottom > b.top; });
            return { under, covered: hits.length > 0 && hits.every(Boolean), wide: main.scrollWidth <= main.clientWidth,
                band: getComputedStyle(bubble, '::before').backgroundImage };
        })()`);
        assert.ok(seen.under, 'no row is under the prompt: the test measures nothing');
        assert.ok(seen.covered, theme + ': a row shows beside the sticky prompt');
        assert.ok(seen.wide, 'the band makes the conversation scroll sideways');
        assert.match(seen.band, /gradient/);
    });
});

// WCAG 2.2, 2.5.8: 24 by 24, or a 24 px circle that meets no other target.
const small = `(() => {
    const all = [...document.querySelectorAll('button, summary, select, input, [role=option]')]
        .filter(node => node.checkVisibility({ opacityProperty: false, visibilityProperty: true }) && !node.closest('.sr-only'))
        .map(node => ({ node, r: node.getBoundingClientRect() })).filter(({ r }) => r.width > 0 && r.height > 0);
    return all.filter(({ r }) => r.width < 23.5 || r.height < 23.5).filter(({ node, r }) => {
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        return all.some(other => other.node !== node && !other.node.contains(node) && !node.contains(other.node) &&
            Math.hypot(Math.max(other.r.left - x, 0, x - other.r.right), Math.max(other.r.top - y, 0, y - other.r.bottom)) < 12);
    }).map(({ node, r }) => (node.id || node.className || node.tagName) + ' ' + r.width.toFixed(1) + 'x' + r.height.toFixed(1));
})()`;

test('every target is 24 px or has room around it', { skip }, async () => {
    for (const width of [240, 460]) await withPage({ language: 'it', theme: 'dark', width, height: 860, reply }, async page => {
        await page.waitFor('the steps', 'document.querySelectorAll("details.tool").length > 5');
        assert.deepEqual(await page.evaluate(small), [], width + ' px, conversation');
        await page.evaluate('document.getElementById("tools").open = true');
        assert.deepEqual(await page.evaluate(small), [], width + ' px, session options');
        await page.evaluate('document.getElementById("tools").open = false; document.getElementById("history").click()');
        await page.waitFor('the chats', 'document.querySelectorAll(".history-row").length > 1');
        assert.deepEqual(await page.evaluate(small), [], width + ' px, chat history');
    });
});

test('finished steps stay readable while the agent writes', { skip }, async () => {
    for (const theme of ['dark', 'light']) await withPage({ language: 'en', theme, width: 400, height: 700, reply }, async page => {
        await page.waitFor('the steps', 'document.querySelectorAll("details.tool").length > 5');
        const ratio = await page.evaluate(`(() => {
            const rgb = color => { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = color; c.fillRect(0,0,1,1); return [...c.getImageData(0,0,1,1).data].slice(0,3); };
            const main = document.getElementById('conversation'); main.dataset.writing = '';
            const step = document.querySelector('.chat-turn:last-child .message[data-role=assistant]:last-child > details[data-state=done]');
            step.style.transition = 'none';
            const a = Number(getComputedStyle(step).opacity), back = rgb(getComputedStyle(document.body).backgroundColor);
            const text = rgb(getComputedStyle(step.querySelector('summary')).color).map((v, i) => v * a + back[i] * (1 - a));
            const l = c => { const [r,g,b] = c.map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126*r + .7152*g + .0722*b; };
            const [hi, lo] = [l(text), l(back)].sort((x, y) => y - x);
            return { a, ratio: (hi + .05) / (lo + .05) };
        })()`);
        assert.ok(ratio.a < 1, 'the step is not dimmed: the test measures nothing');
        assert.ok(ratio.ratio >= 4.5, theme + ': ' + ratio.ratio.toFixed(2) + ':1');
    });
});

test('the empty chat walks through the setup and then says how to start', { skip }, async () => {
    await withPage({ language: 'it', theme: 'dark', width: 280, height: 700 }, async page => {
        await page.waitFor('the chat', '!!document.querySelector("article[data-message]")');
        const sync = { type: 'sync', model: 'deepseek', state: { phase: 'stopped' }, messages: [], changes: [] };
        const look = () => page.evaluate(`(() => { const e = document.getElementById('empty'); return {
            steps: [...e.querySelectorAll('.setup-step')].map(n => n.dataset.state),
            primary: [...e.querySelectorAll('button.primary, .empty-hint')].map(n => n.textContent),
            draft: document.getElementById('draft').placeholder, wide: e.scrollWidth <= e.clientWidth }; })()`);
        await send(page, { ...sync, setup: { agent: false, models: { deepseek: false } } });
        assert.deepEqual(await look(), { steps: ['now', 'todo', 'todo'], primary: ['Per iniziare'], draft: 'Completa la configurazione per iniziare una chat', wide: true });
        await send(page, { type: 'setup', setup: { agent: false, models: { deepseek: true } } });
        assert.deepEqual((await look()).steps, ['now', 'done', 'todo']);
        await send(page, { type: 'setup', setup: { agent: true, models: { deepseek: false, qwen: true } } });
        assert.deepEqual((await look()).steps, ['done', 'now', 'todo']);
        assert.deepEqual((await look()).primary, ['Scegli il file del modello']);
        await send(page, { type: 'setup', setup: { agent: true, models: { deepseek: true } } });
        assert.deepEqual(await look(), { steps: [], primary: ['Scrivi e invia: DeepSeek V4 Flash parte da solo.'], draft: 'Chiedi a Proxima…', wide: true });
        await send(page, { type: 'state', state: { phase: 'ready', model: 'deepseek' } });
        assert.deepEqual((await look()).primary, []);
    });
});

test('the stars light with the stages of the launch, in one place at a time', { skip }, async () => {
    await withPage({ language: 'it', theme: 'dark', width: 280, height: 700 }, async page => {
        await page.waitFor('the chat', '!!document.querySelector("article[data-message]")');
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        const launch = (stage, messages = []) => send(page, { type: 'sync', model: 'deepseek', setup: { agent: true, models: {} }, messages, changes: [],
            state: { phase: 'loading', model: 'deepseek' }, activity: { kind: 'loading', stage, label: 'Metal device', since: Date.now() - 3000 } });
        const look = () => page.evaluate(`(() => { const e = document.getElementById('empty'); return {
            lit: e.querySelectorAll('[data-star=lit]').length, next: e.querySelectorAll('[data-star=next]').length, lines: e.querySelectorAll('path.lit').length,
            step: e.querySelector('.load-step')?.textContent, bar: !document.getElementById('launch-progress').hidden }; })()`);
        const seen = [];
        for (const stage of [1, 2, 3, 4, 5]) { await launch(stage); seen.push(await look()); }
        assert.deepEqual(seen.map(s => s.lit), [1, 2, 5, 6, 7]);
        assert.deepEqual(seen.map(s => s.lines), [0, 1, 3, 4, 5]);
        assert.ok(seen.every(s => s.next === 1 && !s.bar));
        assert.equal(seen[1].step, 'Caricamento dei pesi');
        assert.equal(await page.evaluate('document.querySelector(".load-facts").textContent.startsWith("3")'), true);
        const facts = (ago, usual) => send(page, { type: 'activity', activity: { kind: 'loading', stage: 2, since: Date.now() - ago, usual } })
            .then(() => page.evaluate('document.querySelector(".load-facts").textContent'));
        assert.match(await facts(3000, 21000), /di solito 21 s/);
        assert.doesNotMatch(await facts(30000, 21000), /di solito/, 'a launch that outlasts the usual one drops it');
        assert.doesNotMatch(await facts(500, 2000), /di solito/, 'a short launch needs no estimate');
        await page.evaluate('window.starts=[]; const a=Element.prototype.animate; Element.prototype.animate=function(f,o){starts.push(o.id);return a.call(this,f,o)}; undefined');
        await send(page, { type: 'state', state: { phase: 'ready', model: 'deepseek' } });
        assert.deepEqual(await page.evaluate('starts.filter(id => /arrival|lit/.test(id))'), ['nova-arrival', 'nova-lit']);
        assert.equal((await look()).step, undefined);
        // With a conversation on screen the line over the composer says it.
        await launch(2, [{ id: 1, role: 'user', text: 'Ciao' }]);
        const line = await page.evaluate('document.getElementById("launch-progress").textContent');
        assert.equal((await look()).bar, true);
        assert.match(line, /DeepSeek V4 Flash.*Caricamento dei pesi/);
    });
});

test('a chat that is read again says why, how far it is and offers a new one', { skip }, async () => {
    await withPage({ language: 'it', theme: 'dark', width: 300, height: 700 }, async page => {
        await page.waitFor('the chat', '!!document.querySelector("article[data-message]")');
        const since = Date.now() - 65000;
        const activity = done => ({ kind: 'loading', stage: 5, since: since - 1000, usual: 21000, reread: { since, done, pictures: 3, tokens: 111487 } });
        await send(page, { type: 'sync', model: 'mistral', setup: { agent: true, models: {} }, messages: [{ id: 1, role: 'user', text: 'Ciao' }], changes: [],
            state: { phase: 'loading', model: 'mistral' }, activity: activity(1) });
        const look = () => page.evaluate(`(() => { const p = document.getElementById('launch-progress'); return {
            head: p.children[0].textContent, line: p.children[1].textContent, why: p.children[2]?.textContent, button: p.querySelector('button')?.textContent,
            read: p.style.getPropertyValue('--read'), turns: getComputedStyle(p, '::before').animationName, fits: p.scrollWidth <= p.clientWidth }; })()`);
        const pictures = await look();
        assert.match(pictures.head, /^Rilegge la chat · 1 min 0\d s$/);
        assert.equal(pictures.line, 'Immagine 2 di 3, poi 111.487 token');
        assert.match(pictures.why, /senza lo stato del modello.*la rilegge tutta/);
        assert.deepEqual([pictures.button, pictures.turns, pictures.fits], ['Inizia invece una chat nuova', 'none', true]);
        // The read of the system prompt, before the chat, is not its progress.
        await send(page, { type: 'prefill', progress: { done: 900, total: 1000, rate: 300, at: since - 500 } });
        await send(page, { type: 'activity', activity: activity(3) });
        assert.equal((await look()).line, '111.487 token');
        await page.evaluate('window.kept = document.querySelector("#launch-progress button"); undefined');
        await send(page, { type: 'prefill', progress: { done: 40960, total: 109000, rate: 280, at: Date.now() } });
        const text = await look();
        assert.equal(text.line, '37% · ~5 min · 40.960 di 109.000 token');
        assert.equal(text.read, '37%');
        assert.equal(await page.evaluate('kept === document.querySelector("#launch-progress button")'), true, 'the button survives the numbers');
        await page.evaluate('kept.click()');
        assert.deepEqual(await page.evaluate('__posted.map(m => m.type + (m.model ? " " + m.model : "")).filter(m => /fresh|selectModel/.test(m))'), ['fresh', 'selectModel mistral']);
        await send(page, { type: 'state', state: { phase: 'stopped', model: 'mistral' } });
        assert.doesNotMatch((await look()).head, /Rilegge/);
    });
});

test('a label in full view has no tooltip, and the main button has the colours of the panel', { skip }, async () => {
    await withPage({ language: 'en', theme: 'dark', width: 400, height: 700 }, async page => {
        await page.waitFor('the chat', '!!document.querySelector("article[data-message]")');
        await send(page, { type: 'sync', model: 'deepseek', setup: { agent: true, models: { deepseek: false } }, state: { phase: 'stopped' }, messages: [], changes: [] });
        const hover = async selector => {
            const at = await page.evaluate('(() => { const r = document.querySelector("' + selector + '").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()');
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
            await new Promise(done => setTimeout(done, 900));
            return page.evaluate('!document.getElementById("hover-tip").hidden');
        };
        assert.equal(await hover('.setup-actions .primary'), false);
        assert.equal(await hover('#tune'), true, 'an icon still says its name');
        const start = 'getComputedStyle(document.querySelector(".setup-actions .primary"))';
        assert.match(await page.evaluate(start + '.backgroundImage'), /gradient/);
        await page.evaluate('document.body.classList.add("vscode-high-contrast")');
        assert.equal(await page.evaluate(start + '.backgroundImage'), 'none');
    });
});

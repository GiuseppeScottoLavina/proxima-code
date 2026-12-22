'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { withPage } = require('../scripts/panel-ui');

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
        assert.equal(await animation('.thinking.live .tool-label'), 'nova-shine');
        await append(event('/think') + run);
        await page.settled();
        assert.equal(await animation('.running .step-mark'), 'px-halo');
        assert.equal(await page.evaluate('getComputedStyle(document.querySelector("footer"),"::before").animationName'), 'nova-aurora');
        assert.deepEqual(await page.evaluate('starts'), ['nova-travel']);
        for (const rate of [12, 24]) await send({ type: 'usage', usage: { used: 100, capacity: 2048,
            metrics: { stage: 'generation', generated: rate, generationTps: rate } } });
        const energy = 'document.querySelector("footer").style.getPropertyValue("--nova-energy")';
        assert.equal(await page.evaluate(energy), '0.6');
        assert.equal(await page.evaluate('!!document.querySelector("#turn-stats .spark")'), true);
        await append('ok\n' + done + 'Due');
        await append(' test');
        assert.deepEqual(await page.evaluate('starts'), ['nova-travel', 'nova-success', 'nova-line']);
        await append('\n' + run + event('done 1 b=0 err why=exit 1') + run + event('done 1 b=0 err why=interrupted'));
        await page.settled();
        assert.deepEqual(await page.evaluate('starts'), ['nova-travel', 'nova-success', 'nova-line']);
        await send({ type: 'state', state: { phase: 'ready', model: 'deepseek' } });
        assert.equal(await page.evaluate(energy), '');
        assert.equal(await page.evaluate('getComputedStyle(document.querySelector("footer"),"::before").content'), 'none');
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

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { choices, AllowedKinds, BROWSER } = require('../src/approvals');

test('the choices put the safe answer first and offer the session once', () => {
    const browser = choices(BROWSER, false);
    assert.deepEqual(browser.map(choice => choice.key),
        ['Deny', 'Allow Chrome', 'Allow Chrome for this session']);
    assert.deepEqual(browser.map(choice => choice.allow), [false, true, true]);
    assert.deepEqual(browser.map(choice => choice.remember), [false, false, true]);

    const other = choices('command.run', false);
    assert.deepEqual(other.map(choice => choice.key), ['Deny', 'Allow', 'Allow for this session']);

    // Once the kind is allowed for the session the list stays short.
    assert.deepEqual(choices(BROWSER, true).map(choice => choice.key), ['Deny', 'Allow Chrome']);
    assert.deepEqual(choices('command.run', true).map(choice => choice.key), ['Deny', 'Allow']);
    assert.ok(choices('command.run', true).every(choice => !choice.remember));
});

test('the session remembers a kind until the model stops', () => {
    const allowed = new AllowedKinds();
    assert.equal(allowed.remembered(BROWSER), false);
    assert.deepEqual(allowed.kinds, []);
    allowed.remember(BROWSER);
    allowed.remember('command.run');
    allowed.remember('command.run');
    assert.equal(allowed.remembered(BROWSER), true);
    assert.equal(allowed.remembered('command.run'), true);
    assert.equal(allowed.remembered('other.thing'), false);
    assert.deepEqual(allowed.kinds, [BROWSER, 'command.run']);
    allowed.clear();
    assert.equal(allowed.remembered(BROWSER), false);
    assert.deepEqual(allowed.kinds, []);
});

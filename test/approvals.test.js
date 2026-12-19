'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { choices, grantedByFullAccess, AllowedKinds, BROWSER } = require('../src/approvals');

test('the choices put the safe answer first and offer the session once', () => {
    const first = choices(false);
    assert.deepEqual(first.map(choice => choice.key), ['Deny', 'Allow', 'Allow for this session']);
    assert.deepEqual(first.map(choice => choice.allow), [false, true, true]);
    assert.deepEqual(first.map(choice => choice.remember), [false, false, true]);

    // Once the kind is allowed for the session the list stays short.
    assert.deepEqual(choices(true).map(choice => choice.key), ['Deny', 'Allow']);
    assert.ok(choices(true).every(choice => !choice.remember));
});

test('Full access covers Chrome and nothing it does not name', () => {
    assert.equal(grantedByFullAccess(BROWSER), true);
    assert.equal(grantedByFullAccess('command.run'), false);
    assert.equal(grantedByFullAccess(''), false);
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

'use strict';
// The panel lives in a webview, so its geometry and its keyboard can only be
// checked in a browser. Headless Chrome renders the real page with the real
// stylesheet and the harness in scripts/panel-ui.js reports what it measures.
// Without Chrome the checks skip instead of failing a machine that has none.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run } = require('../scripts/panel-ui.js');

const chromePath = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const skip = fs.existsSync(chromePath) ? false : 'headless Chrome is not installed';

test('the chat list reads as a session list, in Italian', { skip }, () => {
    const report = run({ language: 'it', theme: 'dark', width: 320 });
    const list = report.history;
    assert.equal(list.error, undefined, list.error);

    // The age of a chat in the short form, translated.
    assert.deepEqual(list.ages, ['adesso', '5 min', '2 h', '3 g', '4 mesi', '1 anno']);
    // A row is 28 px with a 2 px gap, and the actions share the space of the age.
    assert.equal(list.rowH, 28);
    assert.equal(list.gap, 2);
    assert.equal(list.radius, '6px');
    assert.ok(list.sameCell, 'the actions do not sit in the cell of the age');
    assert.deepEqual(list.atRest, { ageVisible: 'visible', actionsVisible: 'hidden' });
    // The chat on screen is the active row, and says so.
    assert.equal(list.activeRow, 'history-row-chat-current');
    assert.ok(list.activeAria, 'the active row has no aria-current');
    // The search field carries its own icon and keeps room for the clear button.
    assert.equal(list.searchPadLeft, '28px');
    assert.equal(list.searchPadRight, '28px');
    assert.equal(list.iconW, 14);
    assert.equal(list.clearVisible, false);

    // Arrows move the highlight from the field, Enter opens the highlighted row.
    assert.equal(report.beforeEnter, 'history-row-chat-current');
    assert.equal(report.afterDown, 'history-row-chat-two');
    assert.equal(report.afterSecondDown, 'history-row-chat-three');
    assert.equal(report.afterUp, 'history-row-chat-two');
    assert.equal(report.opened.id, 'chat-two');
    assert.equal(report.closedAfterEnter, true);

    // Rename in the row: Enter confirms with the typed title, Escape cancels.
    assert.ok(report.editing, 'the row did not open an editor');
    assert.equal(report.editorOutline, '1px');
    assert.deepEqual(report.renamed, { type: 'renameChat', id: 'chat-current', title: 'Renamed chat' });
    assert.equal(report.cancelled, true, 'Escape posted a rename');
    assert.equal(report.popoverStillOpen, true, 'Escape closed the popover');
    assert.equal(report.editGone, true);
    // The clear button appears with a query and gives the full list back.
    assert.equal(report.filtered, 2);
    assert.equal(report.clearVisible, true);
    assert.equal(report.afterClear, 6);

    // The options menu is grouped, and its items are quiet rows like the
    // command menu of the reference.
    assert.deepEqual(report.menu.headers, ['Contesto', 'Chat', 'Modello', 'Diagnostica']);
    assert.equal(report.menu.itemH, 28);
    assert.equal(report.menu.itemBg, 'rgba(0, 0, 0, 0)');
});

test('the changes bar stays in one row at a narrow width, in English', { skip }, () => {
    for (const width of [280, 320]) {
        const report = run({ language: 'en', theme: 'light', width });
        const bar = report.changes;
        assert.equal(report.error, undefined, String(report.error));
        assert.equal(bar.text, '3 files');
        assert.equal(bar.singleRow, true, 'the bar wrapped at ' + width + 'px');
        assert.equal(bar.clearsIcons, true, 'the title slides under the eye at ' + width + 'px');
        assert.equal(bar.inside, true, 'the bar leaves the panel at ' + width + 'px');
        assert.equal(bar.titleTruncated, false, 'the title is cut at ' + width + 'px');
        // What gives way first is the words, never the icons.
        assert.equal(bar.commitLabelHidden, true);
        assert.equal(bar.keepLabelHidden, true);
    }
});

'use strict';
// The panel lives in a webview, so its geometry and its keyboard can only be
// checked in a browser. Headless Chrome renders the real page with the real
// stylesheet and the harness in scripts/panel-ui.js reports what it measures.
// Without Chrome the checks skip instead of failing a machine that has none.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run, withPage } = require('../scripts/panel-ui.js');

const chromePath = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const skip = fs.existsSync(chromePath) ? false : 'headless Chrome is not installed';

// One page walk costs about a second, so the reports are gathered once and the
// tests below only read them. The harness stops where a stop is asked for.
const at = (stop, options) => {
    const previous = process.env.STOP_AT;
    process.env.STOP_AT = stop;
    try { return run(options); } finally { process.env.STOP_AT = previous; }
};
const withChanges = (count, options) => at('changes', Object.assign({ changes: count }, options));

const reports = skip ? {} : {
    list: run({ language: 'it', theme: 'dark', width: 320 }),
    menuWide: at('menu', { language: 'it', theme: 'dark', width: 320 }),
    menuShort: at('menu', { language: 'en', theme: 'dark', width: 280, height: 420 }),
    bar: [240, 330, 386].flatMap(width => ['it', 'en'].map(language =>
        Object.assign({ width, language }, withChanges(12, { language, theme: 'dark', width }).changes)))
};

test('the chat list reads as a session list, in Italian', { skip }, () => {
    const list = reports.list.history;
    assert.equal(reports.list.error, undefined, String(reports.list.error));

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
    assert.equal(reports.list.beforeEnter, 'history-row-chat-current');
    assert.equal(reports.list.afterDown, 'history-row-chat-two');
    assert.equal(reports.list.afterSecondDown, 'history-row-chat-three');
    assert.equal(reports.list.afterUp, 'history-row-chat-two');
    assert.equal(reports.list.opened.id, 'chat-two');
    assert.equal(reports.list.closedAfterEnter, true);

    // The options menu is grouped, and its items are quiet rows like the
    // command menu of the reference.
    assert.deepEqual(reports.list.menu.headers, ['Contesto', 'Chat', 'Modello', 'Diagnostica']);
    assert.equal(reports.list.menu.itemH, 28);
    assert.equal(reports.list.menu.itemBg, 'rgba(0, 0, 0, 0)');
});

test('the options menu keeps one column and scrolls only down', { skip }, () => {
    for (const [name, report] of [['wide', reports.menuWide], ['short window', reports.menuShort]]) {
        const menu = report.menu;
        assert.equal(menu.columns, 1, name + ': the groups went into ' + menu.columns + ' columns');
        assert.equal(menu.scrollW, menu.clientW, name + ': the popup scrolls sideways');
        assert.equal(menu.cutSideways, 0, name + ': controls stick out of the popup');
        assert.ok(menu.scrollH > menu.clientH, name + ': the tall menu does not scroll at all');
        assert.equal(menu.lastAfterScroll, true, name + ': the last control is out of reach');
    }
    // A low window is where the wrap hurt the most: the menu stops at the
    // height it has and keeps every control behind a vertical scroll.
    assert.ok(reports.menuShort.menu.popupH <= reports.menuShort.menu.clientH + 2);
});

test('the rename field is a row, not a browser input', { skip }, () => {
    const editor = reports.list.editor;
    assert.ok(reports.list.editing, 'the row did not open an editor');
    assert.equal(editor.size, '13px', 'the editor does not take the font of the row: ' + editor.font);
    assert.doesNotMatch(editor.font, /Arial/i, 'the editor falls back to a browser font');
    assert.equal(editor.background, 'rgb(49, 49, 49)', 'the editor does not use the input background');
    assert.equal(editor.color, 'rgb(204, 204, 204)', 'the editor does not use the input foreground');
    assert.equal(editor.border, 'none 0px', 'the editor keeps the inset border of the browser');
    assert.equal(editor.outline, '1px');
    assert.equal(editor.width, editor.titleRoom, 'the editor is narrower than the title it replaces');
    assert.equal(editor.rowH, 28, 'the row grew while the title was being typed');
});

test('the rename hands the title over and gives the focus back', { skip }, () => {
    assert.deepEqual(reports.list.renamed, { type: 'renameChat', id: 'chat-three', title: 'Nuovo' });
    // The row carries the new title before the extension answers.
    assert.equal(reports.list.titleAfterEnter, 'Nuovo');
    // The field of the search takes the focus again, with the row highlighted,
    // so the arrows keep working without a click.
    assert.equal(reports.list.focusAfterEnter, 'history-search');
    assert.equal(reports.list.highlightAfterEnter, 'history-row-chat-three');
    // A save that failed answers with the old title, and the row takes it back.
    assert.equal(reports.list.titleAfterRefresh, 'Rewind');
});

test('a refreshed list keeps the title being typed', { skip }, () => {
    // Half a title, the cursor at its end: the list that arrives keeps field,
    // text and cursor, so typing goes on where it stopped instead of replacing.
    assert.deepEqual(reports.list.throughRefresh, {
        kept: true, value: 'Nuo', focused: true, start: 3, end: 3, typed: 'Nuovo', midStart: 2
    });
});

test('a delete keeps the list open', { skip }, () => {
    assert.deepEqual(reports.list.delete.posted, { type: 'deleteChat', id: 'chat-five' });
    assert.equal(reports.list.delete.open, true, 'the list closed itself on a delete');
    assert.equal(reports.list.delete.rowsBefore, 6);
    assert.equal(reports.list.delete.rowsAfter, 5, 'the deleted row is still in the list');
    assert.equal(reports.list.delete.gone, true);
    // The row that is gone is the only news: the focus comes back to the field
    // that drives the list, and the arrows answer again.
    assert.equal(reports.list.delete.focus, 'history-search', 'the redraw dropped the focus on the body');
    assert.equal(reports.list.afterDeleteArrow, 'history-row-chat-four');
    // A focus that was outside the list is left where it is.
    assert.equal(reports.list.promptFocus, 'draft', 'a refresh took the focus out of the prompt');
    assert.equal(reports.list.refreshClosed.open, false, 'a refresh opened a list nobody asked for');
    assert.equal(reports.list.refreshClosed.focus, reports.list.refreshClosed.focusBefore, 'a refresh moved the focus');
    // Escape cancels and leaves the list open as well.
    assert.equal(reports.list.cancelled, true, 'Escape posted a rename');
    assert.equal(reports.list.popoverStillOpen, true, 'Escape closed the popover');
    assert.equal(reports.list.editGone, true);
    assert.equal(reports.list.focusAfterEscape, 'history-search');
});

test('the changes bar keeps the count whole from 240 to 460', { skip }, () => {
    for (const bar of reports.bar) {
        const where = bar.language + ' ' + bar.width + 'px';
        assert.equal(bar.text, bar.language === 'it' ? '12 file' : '12 files', where);
        assert.equal(bar.titleTruncated, false, where + ': the count is cut');
        assert.equal(bar.singleRow, true, where + ': the bar wrapped');
        assert.equal(bar.clearsIcons, true, where + ': the title slides under the eye');
        assert.equal(bar.inside, true, where + ': the bar leaves the panel');
        assert.equal(bar.commit.h, bar.keep.h, where + ': Commit and Keep are not the same height');
    }
    // The words are what gives way, and they come back when there is room.
    assert.equal(reports.bar.find(bar => bar.width === 240).commitLabelHidden, true);
    assert.equal(reports.bar.find(bar => bar.width === 386).commitLabelHidden, false);
});

test('a search with no match stops pointing at a row', { skip }, () => {
    const match = reports.list.noMatch;
    assert.equal(match.text, 'Nessuna corrispondenza');
    assert.equal(match.onSearch, null, 'the field still points at a row that is not there');
    assert.equal(match.onList, null, 'the list should never carry aria-activedescendant');
    // The clear button gives the whole list back.
    assert.equal(reports.list.filtered, 2);
    assert.equal(reports.list.clearVisible, true);
    assert.equal(reports.list.afterClear, 5);
});

test('a delete keeps the focus where the arrows are typed', { skip }, async () => {
    const seen = await withPage({ language: 'it', theme: 'dark', width: 320 }, async ({ evaluate, rect, click, key, sleep }) => {
        await sleep(400);
        evaluate(`document.getElementById('history').click()`);
        await sleep(150);
        const trash = await rect(`document.querySelectorAll('#history-row-chat-five .history-actions button')[1]`);
        await click(trash.x, trash.y);
        await sleep(150);
        const before = await evaluate(`document.getElementById('history-search').getAttribute('aria-activedescendant')`);
        await key('ArrowDown');
        await sleep(60);
        return {
            focus: await evaluate(`document.activeElement.id`),
            before, after: await evaluate(`document.getElementById('history-search').getAttribute('aria-activedescendant')`)
        };
    });
    assert.equal(seen.focus, 'history-search', 'the focus was not where the arrows are typed');
    assert.ok(seen.before && seen.before !== seen.after, 'ArrowDown did not move the highlight');
});

// A click that is held down for the time a hand holds it, on a row that is
// being renamed: the rename lets go of the field, and the click has to land.
const firstClick = target => withPage({ language: 'it', theme: 'dark', width: 320 }, async ({ evaluate, rect, click, sleep }) => {
    await sleep(400);
    evaluate(`document.getElementById('history').click()`);
    await sleep(150);
    const pencil = await rect(`document.querySelector('#history-row-chat-two .history-actions button')`);
    await click(pencil.x, pencil.y);
    await sleep(80);
    evaluate(`(() => { const field = document.querySelector('.history-edit'); field.value = 'Half typed'; field.dispatchEvent(new Event('input')); })()`);
    const spot = await rect(target);
    await click(spot.x, spot.y);
    await sleep(200);
    return {
        renamed: await evaluate(`window.__posted.some(m => m.type === 'renameChat')`),
        editing: await evaluate(`(() => { const field = document.querySelector('.history-edit'); return field ? field.closest('.history-row').id : null; })()`),
        open: await evaluate(`!document.getElementById('history-pop').hidden`),
        opened: await evaluate(`(window.__posted.filter(m => m.type === 'history').slice(-1)[0] || {}).id || null`),
        deleted: await evaluate(`(window.__posted.filter(m => m.type === 'deleteChat').slice(-1)[0] || {}).id || null`),
        row: await evaluate(`!!document.getElementById('history-row-chat-three')`)
    };
});

test('the first click on another row lands while a title is being typed', { skip }, async () => {
    const row = await firstClick(`document.querySelector('#history-row-chat-three .history-open')`);
    assert.equal(row.renamed, false, 'the half written title was confirmed');
    assert.equal(row.editing, null, 'the rename stayed open');
    assert.equal(row.open, false, 'the list is still open after a click on a row');
    assert.equal(row.opened, 'chat-three', 'the first click on the other row was lost');

    const pencil = await firstClick(`document.querySelectorAll('#history-row-chat-three .history-actions button')[0]`);
    assert.equal(pencil.renamed, false, 'the half written title was confirmed by a click on a pencil');
    assert.equal(pencil.editing, 'history-row-chat-three', 'the pencil on the other row did not open its field');
    assert.equal(pencil.open, true, 'a click on a pencil closed the list');

    const trash = await firstClick(`document.querySelectorAll('#history-row-chat-three .history-actions button')[1]`);
    assert.equal(trash.renamed, false, 'the half written title was confirmed by a click on a trash');
    assert.equal(trash.editing, null, 'the rename stayed open after a click on a trash');
    assert.equal(trash.deleted, 'chat-three', 'the first click on the other trash was lost');
    assert.equal(trash.row, false, 'the row of the deleted chat is still there');
});

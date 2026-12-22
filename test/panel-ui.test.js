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
        Object.assign({ width, language }, withChanges(12, { language, theme: 'dark', width }).changes))),
    narrow: run({ language: 'it', theme: 'light', width: 240 }),
    english: run({ language: 'en', theme: 'dark', width: 320 }),
    // The bubble of a message with attachments, measured in three panels.
    tight: run({ language: 'it', theme: 'dark', width: 240, height: 640 }),
    narrow340: run({ language: 'en', theme: 'dark', width: 340, height: 640 }),
    tall: run({ language: 'en', theme: 'dark', width: 520, height: 1000 }),
    // A folded prompt is measured in a panel as short as it can be and in one
    // three times taller: the preview may not grow with the room it is in.
    low: run({ language: 'en', theme: 'dark', width: 850, height: 300 }),
    huge: run({ language: 'en', theme: 'dark', width: 850, height: 1400 }),
    // The three panels again with the scrollbars drawn, the way a Mac draws them
    // with a mouse connected or with "Show scroll bars: Always": there the bar
    // is drawn and takes its eleven pixels somewhere, and the row of thumbnails
    // is the first thing around that could give them room.
    bars340: at('folds', { language: 'en', theme: 'dark', width: 340, height: 640, scrollbars: true }),
    bars520: at('folds', { language: 'en', theme: 'dark', width: 520, height: 1000, scrollbars: true }),
    bars850: at('folds', { language: 'en', theme: 'dark', width: 850, height: 300, scrollbars: true }),
    flow: [240, 280, 320].flatMap(width => [
        ['it', 'dark'], ['en', 'light'], ['it', 'vscode-high-contrast'], ['en', 'vscode-high-contrast-light']
    ].map(([language, theme]) => ({ width, language, theme, flow: true }))),
    toolRows: [
        [240, 'it', 'dark'], [280, 'en', 'light'],
        [320, 'it', 'vscode-high-contrast'], [240, 'en', 'vscode-high-contrast-light']
    ].map(([width, language, theme]) => ({ width, language, theme, toolRows: true }))
};

// IntersectionObserver and ResizeObserver run on rendered frames. A virtual
// clock can exhaust the driver's whole budget between two of those frames.
function renderedReport(options) {
    return withPage({ ...options, driver: true }, async page => {
        await page.waitFor('the rendered panel report', '!!document.getElementById("report")', 15000);
        const result = await page.evaluate('JSON.parse(document.getElementById("report").textContent)');
        return { ...options, ...result };
    });
}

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

    // The options menu is grouped from what a session uses most to what it
    // needs once, and its items are quiet rows like a command menu.
    assert.deepEqual(reports.list.menu.headers, ['Chat', 'Modello', 'Preferenze', 'Diagnostica']);
    assert.equal(reports.list.menu.itemH, 28);
    assert.equal(reports.list.menu.itemBg, 'rgba(0, 0, 0, 0)');
});

test('the options menu keeps one column, fits a usual panel and scrolls only down', { skip }, () => {
    for (const [name, report] of [['wide', reports.menuWide], ['short window', reports.menuShort]]) {
        const menu = report.menu;
        assert.equal(menu.columns, 1, name + ': the groups went into ' + menu.columns + ' columns');
        assert.equal(menu.scrollW, menu.clientW, name + ': the popup scrolls sideways');
        assert.equal(menu.cutSideways, 0, name + ': controls stick out of the popup');
        assert.equal(menu.lastAfterScroll, true, name + ': the last control is out of reach');
    }
    // In a panel of usual height every action is in sight without scrolling.
    assert.ok(reports.menuWide.menu.scrollH <= reports.menuWide.menu.clientH + 1,
        'the menu scrolls in a usual panel: ' + reports.menuWide.menu.scrollH + ' of ' + reports.menuWide.menu.clientH);
    assert.ok(reports.menuShort.menu.scrollH > reports.menuShort.menu.clientH, 'the menu does not scroll in a low window');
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
    const seen = await withPage({ language: 'it', theme: 'dark', width: 320 }, async ({ evaluate, waitFor, settled, rect, click, key, sleep }) => {
        await waitFor('the chat drawn', `!!document.querySelector('article[data-message="2"]')`);
        await evaluate(`document.getElementById('history').click()`);
        await waitFor('the list of chats', `!!document.querySelector('.history-row')`);
        const trash = await rect(`document.querySelectorAll('#history-row-chat-five .history-actions button')[1]`);
        await click(trash.x, trash.y);
        await waitFor('the row deleted', `!document.getElementById('history-row-chat-five')`);
        await settled();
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
const firstClick = target => withPage({ language: 'it', theme: 'dark', width: 320 }, async ({ evaluate, waitFor, settled, rect, click, sleep }) => {
    await waitFor('the chat drawn', `!!document.querySelector('article[data-message="2"]')`);
    await evaluate(`document.getElementById('history').click()`);
    await waitFor('the list of chats', `!!document.querySelector('.history-row')`);
    const pencil = await rect(`document.querySelector('#history-row-chat-two .history-actions button')`);
    await click(pencil.x, pencil.y);
    await waitFor('the field being typed', `!!document.querySelector('.history-edit')`);
    await evaluate(`(() => { const field = document.querySelector('.history-edit'); field.value = 'Half typed'; field.dispatchEvent(new Event('input')); })()`);
    const spot = await rect(target);
    await click(spot.x, spot.y);
    await settled();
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

// The composer takes what the clipboard and a drag hand over. Everything here is
// a synthetic event: the tests never read or write the user's real clipboard.
test('a pasted screenshot becomes a chip, and text stays text', { skip }, () => {
    const paste = reports.list.paste;
    assert.equal(paste.image, true, 'a file on the clipboard is taken over');
    assert.equal(paste.chips, 1);
    assert.equal(paste.bytes, true, 'the bytes go to the host as an ArrayBuffer');
    assert.equal(paste.saving, false, 'the host answered, so the chip is no longer saving');
    assert.equal(paste.text, false, 'a paste of only text is left to the browser, so undo works');
    assert.equal(paste.excel, false, 'cells come as text, not as a picture of the cells');
    assert.equal(paste.word, false, 'and the same for text copied out of Word');
    assert.equal(paste.richImage, true, 'a picture inside the markup is a real image');
    assert.equal(paste.chipsAfterText, 1, 'the spreadsheet added no chip');
});

test('a chip shows the picture, says what its buttons do and goes away', { skip }, () => {
    const { attach, pair } = reports.list;
    assert.equal(attach.thumb.w, 34, 'a thumbnail is a thumbnail, not the full image');
    assert.equal(attach.thumb.h, 34);
    assert.ok(attach.chipH <= 42, 'one chip is one row');
    assert.match(attach.thumbLabel, /^Apri .* nell.editor$/, 'the thumbnail opens the file: ' + attach.thumbLabel);
    assert.match(attach.removeLabel, /^Rimuovi allegato /, attach.removeLabel);
    assert.equal(attach.name, 'screenshot.png');
    assert.equal(attach.nameFits, true, 'a name that does not fit is cut, not hidden');
    assert.equal(attach.inside, true, 'a chip never sticks out of the panel');
    assert.equal(attach.sendEnabled, true, 'a message with only an attachment is still a message');
    assert.equal(attach.afterRemove, 0);
    assert.equal(attach.emptyHidden, true, 'an empty row of attachments takes no space');
    assert.equal(attach.sendDisabled, true, 'with nothing in it the composer cannot send');
    assert.equal(pair.count, 2);
    assert.equal(pair.firstThumb, true);
    assert.equal(pair.secondIcon, true, 'a file that is not an image gets an icon and a name');
    assert.equal(pair.secondThumb, false);
    assert.equal(pair.sendEnabled, true);
    assert.equal(pair.emptyHidden, true);
});

test('a drag says what has to be held and hands over the paths it carries', { skip }, () => {
    const drag = reports.list.drag;
    assert.equal(drag.hintShown, true, 'the panel says to hold Shift while a file is over it');
    assert.equal(drag.highlighted, false, 'it lights up only for the drop that will land here');
    assert.equal(drag.hintWithShift, false, 'with Shift held the note is not needed');
    assert.equal(drag.highlightedWithShift, true);
    assert.equal(drag.filesPosted, true, 'a file from the Finder goes to the host as bytes');
    assert.deepEqual(drag.postedPaths, ['/Users/you/project/notes.md', '/Users/you/project/other.txt'],
        'a drop from the Explorer carries the real paths, with no copy');
    assert.equal(drag.afterDrop.hintShown, false, 'the note is gone once the drag is over');
});

test('a narrow panel keeps its chips inside, in the light theme as well', { skip }, () => {
    const { attach, pair, drag } = reports.narrow;
    assert.equal(attach.inside, true);
    assert.equal(attach.thumb.w, 34);
    assert.equal(pair.count, 2);
    assert.equal(pair.emptyHidden, true);
    assert.equal(drag.hintShown, true);
});

// The composer survives a reload of the webview: the chips are still there, and
// a model that cannot see images says so on the chip.
test('the chips survive a reload, and a blind model says so', { skip }, async () => {
    const paste = (name) => `(() => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], '${name}', { type: 'image/png' }));
        document.getElementById('draft').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`;
    const count = () => 'document.querySelectorAll("#attachments .chip").length';
    const blind = () => 'document.querySelector("#attachments .chip")?.dataset.blind || "off"';
    const seen = await withPage({ language: 'en', theme: 'dark', width: 320 }, async page => {
        // The page has to be there before anything is asked of it, and the bar
        // of the changes is no witness of that: it is in the HTML the panel is
        // only going to read later. The chat the host answers with is: by the
        // time it is drawn the panel has listened to everything it listens to.
        await page.waitFor('the chat drawn', `!!document.querySelector('article[data-message="2"]')`);
        await page.evaluate(paste('shot.png'));
        await page.evaluate(paste('gone.png'));
        // Two chips in the box is not enough: a chip is drawn for the bytes the
        // panel hands over and again when the host answers with the path it
        // chose, and the reload has to find the second one, because a chip of
        // bytes that were never saved is not a file the composer can give back.
        await page.waitFor('the chips of both pastes', `${count()} === 2 && !document.querySelector('#attachments .chip[data-saving]')`);
        const before = await page.evaluate(count());
        await page.send('Page.reload');
        // The composer comes back with the chip the host still has: the panel
        // asks which of its files are there, the host answers by naming the one
        // that is not, and the chip of that one is taken off. Reading the box
        // before that answer is read would count a chip on its way out as a
        // chip that survived the reload.
        await page.waitFor('the composer after the reload',
            `${count()} >= 1 && ![...document.querySelectorAll('#attachments .chip-name')].some(n => n.textContent === 'gone.png')`);
        const after = await page.evaluate(count());
        const thumb = await page.evaluate('!!document.querySelector("#attachments .chip-thumb img")');
        const names = await page.evaluate('[...document.querySelectorAll("#attachments .chip-name")].map(n => n.textContent).join(",")');
        await page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: { phase: 'ready', model: 'deepseek', vision: false } } }))`);
        await page.settled();
        const marked = await page.evaluate(blind());
        await page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: { phase: 'ready', model: 'qwen', vision: true } } }))`);
        await page.settled();
        return { before, after, thumb, names, marked, cleared: await page.evaluate(blind()) };
    });
    assert.equal(seen.before, 2, 'both pasted files are in the composer');
    assert.equal(seen.after, 1, 'the chip of the file that is gone does not come back');
    assert.equal(seen.names, 'shot.png', 'the host was asked, and answered which path is left');
    assert.equal(seen.thumb, true);
    assert.equal(seen.marked, 'true', 'a model without vision marks the chip');
    assert.equal(seen.cleared, 'off', 'and the mark goes when the model can see again');
});

// A message with an attachment is shown with its thumbnails the moment it is
// sent, from the same append message the host really posts, and the block of
// paths stays out of the chat.
test('a sent message shows its thumbnails at once, whole', { skip }, () => {
    const append = reports.list.append;
    assert.equal(append.thumb, true, 'the thumbnails come with the message, not with a reload');
    assert.equal(append.text, 'Look at the picture');
    assert.equal(append.pathsShown, false, 'the block of paths is what the model reads, not what the chat shows');
    assert.equal(append.foldHidden, true, 'a short message is not folded');
    assert.equal(append.long, false, 'a row of thumbnails does not make a long prompt');
    assert.equal(append.noLimitNotice, true, 'the display limit counts the text the reader sees');
    assert.ok(append.gap >= 4, 'the chips do not touch the composer: ' + append.gap);
    assert.equal(append.longFold.long, true, 'a long prompt still folds');
    assert.equal(append.longFold.thumb, true, 'and its thumbnails stay in sight');
    assert.equal(append.longFold.covers, false,
        'the button of a long prompt is not pulled up over the row of thumbnails');
    const plain = reports.list.plainFold;
    assert.ok(plain, 'the folded prompt was not measured: ' + String(reports.list.error));
    assert.equal(plain.long, true, 'a long prompt without attachments folds');
    assert.equal(plain.foldHidden, false, 'and its button is there');
    assert.ok(plain.fade, 'what runs past the room of a folded prompt is faded, not cut off');
    assert.ok(plain.textGap <= 2, 'the text of a folded prompt stops short of the bottom: ' + plain.textGap);
    assert.ok(Math.abs(plain.textH - plain.lineH * 3) <= 2,
        'the preview of a folded prompt is not three lines: ' + plain.textH + ' on ' + plain.lineH);
    if (!plain.foldHidden) {
        assert.ok(plain.gaps.bottom >= 6, 'the button of the fold lies against the edge: ' + JSON.stringify(plain.gaps));
        assert.ok(Math.abs(plain.gaps.bottom - plain.gaps.right) <= 1,
            'the button of the fold has more air on its right than below: ' + JSON.stringify(plain.gaps));
    }
});

test('a dropped file keeps its path, an image gets a thumbnail and ten is ten', { skip }, () => {
    const drop = reports.list.drop;
    assert.deepEqual(drop.paths, ['/Users/you/project/photo.HEIC', '/Users/you/project/notes.md']);
    assert.equal(drop.firstThumb, true, 'the chip of an image shows the picture the webview can read');
    assert.equal(drop.secondIcon, true, 'a file that is not an image keeps its icon');
    assert.equal(drop.secondThumb, false);
    assert.deepEqual(drop.resourceurls, ['/Users/you/project/a.md', '/Users/you/project/b.md'],
        'resourceurls hands over a list of URI strings');
    assert.deepEqual(drop.codeeditors, ['/Users/you/project/c.md', '/Users/you/project/100% done #1.md'],
        'a tab object hands over its own path, per cent sign and hash as they were '
        + 'named, and a tab of another scheme is not a file on this Mac');
    assert.equal(drop.room, 10, 'the host is told how many the message still has place for');
    assert.equal(drop.capped, 10, 'a drop stops at ten attachments, as a paste does');
    assert.deepEqual(reports.list.gone.names, ['keep.md'], 'a chip whose file went away is taken off');
});

test('two screenshots from the clipboard are not named the same', { skip }, () => {
    assert.deepEqual(reports.english.paste.named, ['Pasted image.png', 'Pasted image 2.png']);
    assert.deepEqual(reports.list.paste.named, ['Immagine incollata.png', 'Immagine incollata 2.png']);
    assert.deepEqual(reports.narrow.paste.named, ['Immagine incollata.png', 'Immagine incollata 2.png']);
});

// What a chip says about images follows the model the message would go to: the
// one that runs, when one runs, and the one the selector is on otherwise.
test('the chip follows the model the message would go to', { skip }, async () => {
    const seen = await withPage({ language: 'en', theme: 'dark', width: 320 }, async page => {
        await page.waitFor('the chat drawn', `!!document.querySelector('article[data-message="2"]')`);
        await page.evaluate(`(() => {
            const dt = new DataTransfer();
            dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' }));
            document.getElementById('draft').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        })()`);
        await page.waitFor('the chip of the pasted picture', `!!document.querySelector('#attachments .chip')`);
        const blind = () => 'document.querySelector("#attachments .chip")?.dataset.blind || "off"';
        const state = data => `window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: ${data} } }))`;
        // Nothing is running and the selector is on Qwen, which has its encoder.
        const choose = name => `(() => { const select = document.getElementById('model'); select.value = '${name}'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`;
        await page.evaluate(choose('qwen'));
        await page.evaluate(state(`{ phase: 'stopped', model: 'qwen', visionBy: { qwen: true, deepseek: false } }`));
        await page.settled();
        const qwen = await page.evaluate(blind());
        // The selector moves to DeepSeek: the next message goes to a model that
        // cannot see it, and the chip says so before anything is started.
        await page.evaluate(choose('deepseek'));
        await page.settled();
        const chosen = await page.evaluate(blind());
        // A model that is running answers with how it was started, not with what
        // a setting says about it now: an encoder set half way through a session
        // does not give eyes to a model that started without one.
        await page.evaluate(state(`{ phase: 'ready', model: 'qwen', vision: false, visionBy: { qwen: false, deepseek: false } }`));
        await page.settled();
        const running = await page.evaluate(blind());
        return { qwen, chosen, running };
    });
    assert.equal(seen.qwen, 'off', 'Qwen with its encoder sees the picture');
    assert.equal(seen.chosen, 'true', 'the chip follows the model the selector is on');
    assert.equal(seen.running, 'true', 'a running model answers with how it was started');
});

// A row of thumbnails shares the bubble of its message with the text and the
// button of the fold, and that bubble is capped at a part of the panel. Nothing
// may spill out of it: the text keeps a line of its own, the chips and the
// button stay inside, and the last of ten attachments stays reachable, with a
// scroll of the row or, when the prompt is open, of the bubble itself. The
// measurements are taken in three panels, a short one and a wide one.
test('a message with thumbnails keeps its bubble, from one picture to ten', { skip }, () => {
    for (const name of ['tight', 'narrow340', 'tall']) {
        const report = reports[name];
        assert.equal(report.error, undefined, name + ': ' + String(report.error));
        for (const one of report.geometry.cases) {
            const at = name + ', ' + one.count + ' attachments, ' + (one.long ? 'a long prompt' : 'a short one');
            assert.ok(one.textH > 0, at + ': the text has no height ' + JSON.stringify(one.where));
            assert.ok(one.textShown, at + ': the text of the message is not shown');
            assert.ok(one.rowInside, at + ': the row of thumbnails is out of the bubble ' + JSON.stringify(one.where));
            assert.ok(one.firstInside, at + ': the first thumbnail is out of the bubble');
            assert.ok(one.buttonInside, at + ': the button of the fold is out of the bubble ' + JSON.stringify(one.where));
            assert.ok(one.reachable, at + ': the last attachment cannot be reached ' + JSON.stringify(one.where));
            assert.equal(one.fade, !!one.long, at + ': the fade is drawn on the wrong prompt');
            if (!one.foldHidden) {
                assert.ok(one.gaps.bottom >= 6, at + ': the button of the fold lies against the edge ' + JSON.stringify(one.gaps));
                assert.ok(Math.abs(one.gaps.bottom - one.gaps.right) <= 1,
                    at + ': the button of the fold has more air on its right than below ' + JSON.stringify(one.gaps));
            }
        }
        const open = report.geometry.expanded;
        assert.equal(report.geometry.expandedClass, true, 'the prompt of the message did not open');
        assert.ok(open.textH > 0, 'an open prompt shows its text ' + JSON.stringify(open.where));
        assert.ok(open.reachable, 'the last attachment of an open prompt cannot be reached ' + JSON.stringify(open.where));
        assert.ok(open.buttonInside, 'the button of an open prompt is out of the bubble');
        const overlap = report.geometry.overlap;
        assert.ok(overlap.replyTop >= overlap.bubbleBottom,
            'the answer below the prompt is painted over by its thumbnails: ' + JSON.stringify(overlap));
    }
});

// A folded prompt is three lines of text, in a panel as short as it can be and
// in one three times taller: the preview does not grow with the room it is
// given, the fade washes the third line and no earlier, and nothing but the
// bubble's own padding is left under the text — or the row of thumbnails, the
// part that gives way above it, which never takes the last line away. Two lines
// and three are shown whole, with no button and no fade.
test('a folded prompt is three lines, in a short panel and in a tall one', { skip }, () => {
    for (const name of ['tight', 'narrow340', 'tall', 'low', 'huge']) {
        const report = reports[name];
        assert.equal(report.error, undefined, name + ': ' + String(report.error));
        for (const one of report.folds) {
            const at = name + ', ' + one.lines + ' lines, ' + one.images + ' attachments';
            assert.ok(one.textH <= one.lineH * 3 + 1, at + ': the preview is taller than three lines: ' + one.textH);
            assert.ok(one.textH >= one.lineH - 1, at + ': not even one line of text is left: ' + one.textH);
            assert.equal(one.long, one.scrollH > one.textH + 1,
                at + ': the fold does not answer what the room cannot show: ' + one.scrollH + ' of ' + one.textH);
            assert.equal(one.fade, one.long, at + ': the fade is drawn on the wrong prompt');
            assert.equal(one.foldHidden, !one.long, at + ': the button of the fold is not where the fold is');
            if (one.fade) {
                assert.ok(one.fadeLen <= one.lineH + 1, at + ': the fade washes more than the last line: ' + one.fadeLen);
                assert.ok(one.fadeStart >= one.textH - one.lineH - 1,
                    at + ': the fade climbs above the last line: ' + one.fadeStart);
            }
            if (one.lines <= 3 && !one.images) {
                assert.equal(one.long, false, at + ': three lines count as a long prompt');
                assert.equal(one.fade, false, at + ': a prompt shown whole is faded');
                assert.equal(one.foldHidden, true, at + ': a prompt shown whole has a button');
            }
            if (one.lines >= 4 && !one.images) {
                assert.equal(one.long, true, at + ': four lines do not count as a long prompt');
                assert.equal(one.foldHidden, false, at + ': a folded prompt keeps its button to itself');
                assert.ok(Math.abs(one.fadeLen - one.lineH) <= 1, at + ': the fade is not the third line alone: ' + one.fadeLen);
                assert.ok(Math.abs(one.fadeStart - one.lineH * 2) <= 1,
                    at + ': the fade does not start where the third line does: ' + one.fadeStart);
            }
            if (!one.images) assert.ok(Math.abs(one.underText - 8) <= 1, at + ': space left under the text: ' + one.underText);
            else {
                assert.ok(Math.abs(one.rowTop - 6) <= 1, at + ': the row of thumbnails does not start under the text: ' + one.rowTop);
                assert.ok(Math.abs(one.rowBottom - (one.foldHidden ? 8 : 35)) <= 1,
                    at + ': space left under the row of thumbnails: ' + one.rowBottom);
            }
            if (one.gaps) {
                assert.ok(one.gaps.bottom >= 6, at + ': the button of the fold lies against the edge: ' + JSON.stringify(one.gaps));
                assert.ok(Math.abs(one.gaps.bottom - one.gaps.right) <= 1,
                    at + ': the button of the fold has more air on its right than below: ' + JSON.stringify(one.gaps));
            }
        }
    }
});

// One row of thumbnails is all a folded prompt ever shows of them, in a panel as
// short as it can be and in one more than twice as tall: the row never shows
// more than the one row of chips it holds, the bubble of ten pictures is as tall
// as the bubble of two, and the pictures that do not fit come with a scroll
// along the row. The open prompt is not here: it shows them all, as it always
// did, and the bubble itself scrolls.
test('a folded prompt keeps one row of thumbnails, at any height', { skip }, () => {
    for (const name of ['narrow340', 'tall', 'huge']) {
        const report = reports[name];
        assert.equal(report.error, undefined, name + ': ' + String(report.error));
        const first = new Map();
        for (const one of report.folds) {
            if (!one.images) continue;
            const at = name + ', ' + one.lines + ' lines, ' + one.images + ' attachments';
            assert.ok(one.rowVisible <= 41,
                at + ': the row of thumbnails shows more than one row: ' + one.rowVisible);
            assert.ok(one.rowReach, at + ': the last thumbnail is not reached by scrolling the row');
            if (one.images >= 10) assert.ok(one.rowScrolls, at + ': the row of thumbnails does not scroll');
            const before = first.get(one.lines);
            if (!before) { first.set(one.lines, one); continue; }
            assert.ok(Math.abs(one.bubbleH - before.bubbleH) <= 1,
                at + ': the bubble is not as tall as the one with ' + before.images + ' attachments: ' +
                one.bubbleH + ' against ' + before.bubbleH);
        }
    }
});

// The same row, measured where a bar is really drawn: on a Mac with a mouse
// connected, or with "Show scroll bars: Always", the horizontal bar of the row
// appears and asks for eleven pixels. The row does not give them: a chip of
// forty pixels would be left twenty nine of them, and the picture of thirty
// four cut above and below. Nor is the row made taller for the bar, because in
// a panel 850x300 the button of the fold goes out of the bubble for it. The
// chat is the witness that a bar is really drawn: a long chat has something to
// scroll either way, and the width taken out of it is the width of the bar.
test('a row of thumbnails keeps its chips when the scrollbars are shown', { skip }, () => {
    for (const name of ['bars340', 'bars520', 'bars850']) {
        const report = reports[name];
        assert.equal(report.error, undefined, name + ': ' + String(report.error));
        assert.ok(report.bars.over > 0, name + ': the chat has nothing to scroll at all: ' + JSON.stringify(report.bars));
        assert.ok(report.bars.taken > 0,
            name + ': no scrollbar is drawn, so the row would pass for nothing: ' + JSON.stringify(report.bars));
        const first = new Map();
        for (const one of report.folds) {
            if (!one.images) continue;
            const at = name + ', ' + one.lines + ' lines, ' + one.images + ' attachments';
            assert.equal(one.rowShown, 40, at + ': the row does not keep the room of one row of chips: ' + one.rowShown);
            assert.equal(one.chipH, 40, at + ': the chip is not forty pixels tall: ' + one.chipH);
            assert.ok(one.pictureShown, at + ': the picture is cut above or below by the row it sits in');
            assert.ok(one.rowReach, at + ': the last thumbnail is not reached by scrolling the row');
            if (one.images >= 10) assert.ok(one.rowScrolls, at + ': the row of thumbnails does not scroll');
            if (one.gaps) {
                assert.ok(one.gaps.bottom >= 6, at + ': the button of the fold lies against the edge ' + JSON.stringify(one.gaps));
                assert.ok(Math.abs(one.gaps.bottom - one.gaps.right) <= 1,
                    at + ': the button of the fold has more air on its right than below ' + JSON.stringify(one.gaps));
            }
            const before = first.get(one.lines);
            if (!before) { first.set(one.lines, one); continue; }
            assert.ok(Math.abs(one.bubbleH - before.bubbleH) <= 1,
                at + ': the bubble is not as tall as the one with ' + before.images + ' attachments: ' +
                one.bubbleH + ' against ' + before.bubbleH);
        }
    }
});

// One row of chips is all the row ever shows, and the rest of them come back
// with a scroll along it, with no bar drawn to say so: an ordinary mouse has to
// answer that. A wheel over the row is a vertical one, so the panel turns it
// into a scroll along the row until the last thumbnail is in sight; from there
// on the same wheel scrolls the chat again, because the row has nothing left to
// give. The other way round as well: at the first thumbnail the wheel goes back
// to the chat, and the row is not dragged along with it.
test('a wheel over the row of thumbnails brings the rest of them back', { skip }, async () => {
const rowOf = 'document.querySelector(\'article[data-message="71"] .message-files\')';
const seen = await withPage({ language: 'en', theme: 'dark', width: 340, height: 640, scrollbars: true }, async page => {
    const read = '(() => { const row = ' + rowOf + ', main = document.querySelector("main");' +
        'const shown = row.getBoundingClientRect(), last = row.lastElementChild.getBoundingClientRect(),' +
        ' first = row.firstElementChild.getBoundingClientRect();' +
        'return { left: Math.round(row.scrollLeft), max: Math.round(row.scrollWidth - row.clientWidth),' +
        ' chipH: Math.round(row.firstElementChild.getBoundingClientRect().height),' +
        ' bar: main.offsetWidth - main.clientWidth, chat: Math.round(main.scrollTop),' +
        ' lastIn: last.right <= shown.right + 0.5 && last.left >= shown.left - 0.5,' +
        ' firstIn: first.left <= shown.right + 0.5 && first.right >= shown.left - 0.5 }; })()';
    const centre = '(() => { const r = ' + rowOf + '.getBoundingClientRect();' +
        ' return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()';
    await page.waitFor('the chat drawn', `!!document.querySelector('article[data-message="2"]')`);
    await page.evaluate('(() => { const send = data => window.dispatchEvent(new MessageEvent("message", { data }));' +
        'const pictures = Array.from({ length: 10 }, (unused, i) => ({ path: "/Users/you/Library/Proxima/attachments/ab12cd34/p" + i + ".png", uri: window.__picture }));' +
        'const long = ("A long prompt to fold the body of the message. " + String.fromCharCode(10)).repeat(20).trim();' +
        'send({ type: "append", id: 71, role: "user", text: long, display: long, images: pictures, files: [] });' +
        'for (let i = 80; i < 96; i++) send({ type: "append", id: i, role: "assistant",' +
        ' text: "A reply that makes the chat long enough to have something to scroll." }); })()');
    // The fold is decided when the bubble is laid out again, not when the
    // message arrives: the wheel is only tested on a row that has its room.
    await page.waitFor('the prompt folded', 'document.querySelector(\'article[data-message="71"]\').hasAttribute("data-prompt-long")', 25000);
    // The chat is drawn scrolled to its end, where a new answer leaves it: a
    // wheel down would have nothing to scroll there and the handover of the
    // wheel from the row to the chat would be tested on a chat that cannot
    // move. It is put in the middle of its own room, able to go both ways.
    const chat = async fraction => {
        await page.evaluate('(() => { const main = document.querySelector("main");' +
            ' main.scrollTop = Math.round((main.scrollHeight - main.clientHeight) * ' + fraction + '); })()');
        await page.sleep(80);
        return page.evaluate(centre);
    };
    let at = await chat(0.4);
    const wheel = async deltaY => { await page.wheel(at.x, at.y, deltaY); await page.sleep(60); };
    // One wheel at a time, until the row stops answering. The state returned is
    // the last one where the row really moved: the wheel that came after it is
    // the first one the row left to the chat.
    const along = async (deltaY, limit) => {
        let last = await page.evaluate(read), steps = 0;
        for (let i = 0; i < limit; i++) {
            await wheel(deltaY); steps++;
            const now = await page.evaluate(read);
            if (now.left === last.left) return { state: last, steps };
            last = now;
        }
        return { state: last, steps };
    };
    const start = await page.evaluate(read);
    const down = await along(120, 30);
    // The chat now, with the row at the end of its road.
    for (let i = 0; i < 6; i++) await wheel(120);
    const chatDown = await page.evaluate(read);
    // The same road backwards: the chat is put back in the middle of its room,
    // the row is still at the end it had reached, and the wheel has to bring
    // the first thumbnail back before it takes the chat up again.
    at = await chat(0.5);
    const chatReset = await page.evaluate(read);
    const up = await along(-120, 40);
    for (let i = 0; i < 6; i++) await wheel(-120);
    const chatUp = await page.evaluate(read);
    return { start, down, chatDown, chatReset, up, chatUp };
});
assert.ok(seen.start.lastIn === false && seen.start.left === 0, 'the row does not start at its first thumbnail: ' + JSON.stringify(seen.start));
assert.ok(seen.start.bar > 0, 'no scrollbar is drawn, the wheel would be tested on a page without any: ' + seen.start.bar);
assert.ok(seen.start.max > 0, 'the row of thumbnails has nothing to scroll at all');
assert.equal(seen.start.chipH, 40, 'the chip is not forty pixels tall: ' + seen.start.chipH);
assert.ok(seen.down.state.left >= seen.down.state.max - 1,
    'the row did not scroll to its end in ' + seen.down.steps + ' wheels: ' + JSON.stringify(seen.down.state));
assert.equal(seen.down.state.lastIn, true, 'the last thumbnail is still out of sight at the end of the row');
assert.equal(seen.down.state.chat, seen.start.chat, 'the chat moved while the row had room of its own to give');
assert.ok(seen.chatDown.chat > seen.down.state.chat, 'the wheel does not go on scrolling the chat at the end of the row');
assert.equal(seen.up.state.left, 0, 'the row did not come back to its first thumbnail: ' + JSON.stringify(seen.up.state));
assert.equal(seen.up.state.firstIn, true, 'the first thumbnail is out of sight at the start of the row');
assert.equal(seen.up.state.chat, seen.chatReset.chat, 'the chat moved while the row was on its way back');
assert.ok(seen.chatUp.chat < seen.chatReset.chat, 'the wheel does not go on scrolling the chat at the start of the row');
});

// The host cuts a list of files to the room the message has left, and the panel
// says what did not make it: a file lost in silence is a file the user thinks
// he sent. The + button asks with that room as well, so the host prepares no
// more pictures than the two places a message with eight chips still has.
test('a file the limit throws away is not lost in silence', { skip }, () => {
    const limit = reports.list.limit;
    assert.equal(limit.room, 10, 'the + button tells the host how many the message still has place for');
    assert.equal(limit.chips, 10, 'a dialog of twenty-four files stops at ten attachments');
    assert.match(limit.notice, /10/, 'and the panel says so');
    assert.equal(limit.afterEight.room, 2, 'eight chips leave two places for the files of the dialog');
    assert.equal(limit.afterEight.chips, 10, 'and two files land');
    assert.match(limit.afterEight.notice, /10/, 'the files left out are said as well');
    assert.equal(limit.full.room, 0, 'a full message asks with no place left');
    assert.equal(limit.full.chips, 10, 'the drop lands on nothing');
    assert.match(limit.full.notice, /10/, 'and that is said too');
});

// The flow rail is measured with real events, not with a mock DOM. The same
// fixture covers the flat flow and a scroll through the render cache in both
// languages and in the high-contrast themes.
test('the flow rail keeps its marks, labels and geometry', { skip }, async () => {
    const checkGeometry = (measure, name, width) => {
        assert.deepEqual(measure.outside, [], name + ': a mark or label left the message');
        assert.equal(measure.overlaps, 0, name + ': marks or labels overlap');
        assert.equal(measure.rail.left, '8px', name + ': the rail moved');
        assert.equal(measure.rail.width, '1px', name + ': the rail is not one pixel wide');
        assert.equal(measure.paddingLeft, '20px', name + ': the message does not reserve the rail');
        assert.equal(measure.mark.w, 9, name + ': the mark is not nine pixels wide');
        assert.equal(measure.mark.h, 9, name + ': the mark is not nine pixels high');
        assert.ok(Math.abs(measure.alignment) <= 1.1, name + ': the mark is not on the first line: ' + measure.alignment);
        assert.ok(Math.abs((measure.mark.x + measure.mark.w / 2) - (measure.article.x + 8.5)) <= 1,
            name + ': the mark is not centred on the rail');
        assert.ok(measure.article.left >= 0 && measure.article.right <= width,
            name + ': the message leaves the panel');
        assert.deepEqual(measure.centers, [8.5], name + ': the marks are not on one vertical line');
        for (const offset of measure.firstLine) assert.ok(Math.abs(offset) <= 1, name + ': a mark is not on the first line of its row: ' + measure.firstLine);
    };
    for (const options of reports.flow) {
        const report = await renderedReport(options);
        const name = report.language + ' ' + report.theme + ' ' + report.width + 'px';
        assert.equal(report.error, undefined, String(report.error));
        assert.ok(report.flow, name + ': the flow report is missing');
        const flow = report.flow;
        assert.equal(flow.turnFlow, true, name + ': the turn was not marked as flow');
        assert.equal(flow.bodyClass, report.theme.startsWith('vscode-') ? report.theme : 'vscode-' + report.theme, name + ': theme class');
        assert.equal(flow.groups, 0, name + ': steps were folded into a group');
        assert.deepEqual(flow.steps.map(step => step.state), ['done', 'ignored', 'done', 'error', 'interrupted'], name + ': step states');
        assert.deepEqual(flow.steps.map(step => step.mark), report.language === 'it'
            ? ['Completato', 'Ignorato', 'Completato', 'Completato con errori', 'interrotto']
            : ['Done', 'Ignored', 'Done', 'Completed with errors', 'interrupted'], name + ': localized step labels');
        assert.equal(flow.marks.length, 5, name + ': missing step marks');
        for (const mark of flow.marks) {
            assert.ok(mark.label && mark.aria === mark.label, name + ': a mark has no localized accessible label');
        }
        checkGeometry(flow.flat, name, report.width);
        checkGeometry(flow.afterScroll, name + ' after scroll', report.width);
        assert.ok(flow.cache.stores > 0 && flow.cache.empty > 0, name + ': the scroll did not unload cached blocks: ' + JSON.stringify(flow.cache));
        if (report.theme.startsWith('vscode-high-contrast')) {
            assert.notEqual(flow.flat.markStyle.background, 'rgba(0, 0, 0, 0)', name + ': invisible high-contrast mark');
            assert.match(flow.flat.markStyle.border, /solid/, name + ': high-contrast mark has no border');
        }
    }
});

test('the flow rail survives cached blocks being restored', { skip }, async () => {
    const seen = await withPage({ language: 'it', theme: 'dark', width: 240, height: 860, flow: true }, async page => {
        await page.waitFor('the flow transcript', `document.querySelectorAll('article[data-message="3"] .step-mark').length >= 5`, 10000);
        await page.waitFor('cached blocks', 'window.__cacheStores > 0', 5000);
        await page.evaluate(`(() => { const conversation = document.getElementById('conversation'); conversation.scrollTop = conversation.scrollHeight; })()`);
        await page.sleep(300);
        await page.evaluate(`(() => { const conversation = document.getElementById('conversation'); conversation.scrollTop = 0; })()`);
        await page.waitFor('cached blocks restored', 'window.__cacheReads > 0', 5000);
        return page.evaluate(`(() => {
            const article = document.querySelector('article[data-message="3"]');
            const rail = getComputedStyle(article, '::before');
            return {
                reads: window.__cacheReads, stores: window.__cacheStores,
                marks: article.querySelectorAll('.step-mark').length,
                railLeft: rail.left, railWidth: rail.width,
                padding: getComputedStyle(article).paddingLeft,
                states: [...article.querySelectorAll('details.tool')].map(tool => tool.dataset.state),
                right: article.getBoundingClientRect().right
            };
        })()`);
    });
    assert.ok(seen.reads > 0 && seen.stores > 0, 'the live scroll did not restore a cached block');
    assert.equal(seen.marks, 5, 'restoring a block removed a flow mark');
    assert.equal(seen.railLeft, '8px');
    assert.equal(seen.railWidth, '1px');
    assert.equal(seen.padding, '20px');
    assert.deepEqual(seen.states, ['done', 'error', 'interrupted']);
    assert.ok(seen.right <= 240, 'the restored transcript leaves the narrow panel');
});

// The flow must not cost the dynamic rendering its biggest blocks: the text of a
// long reasoning is cached as it was before the rail, and a plain tool-call row
// of an agent without events comes back from the cache with its mark and state.
test('reasoning and tool-call rows are cached and come back with their marks', { skip }, async () => {
    const reply = '\x1b]7770;think\x07' + Array.from({ length: 60 }, (_, i) => 'Reasoning line ' + (i + 1)).join('\n') + '\n\x1b]7770;/think\x07' +
        '🛠️ Reading src/a.js 1:200...\n🛠️ $ npm test...\n' +
        Array.from({ length: 300 }, (_, i) => 'Line ' + (i + 1)).join('\n') + '\n';
    const seen = await withPage({ language: 'it', theme: 'dark', width: 320, height: 860, reply }, async page => {
        // The panel opens at the end, where the top of the reply is already unloaded.
        await page.waitFor('the transcript', `!!document.querySelector('article[data-message="3"] .message-actions')`, 10000);
        await page.evaluate(`(() => { document.getElementById('conversation').scrollTop = 0; })()`);
        await page.waitFor('rows at the top', `document.querySelectorAll('article[data-message="3"] p.tool-call').length === 2`, 5000);
        await page.evaluate(`(() => { const c = document.getElementById('conversation'); c.scrollTop = c.scrollHeight; })()`);
        await page.waitFor('reasoning unloaded', `!!document.querySelector('article[data-message="3"] details.thinking .render-block[style*="height"]')`, 5000);
        await page.waitFor('tool-call rows unloaded', `!document.querySelector('article[data-message="3"] p.tool-call')`, 5000);
        await page.evaluate(`(() => { document.getElementById('conversation').scrollTop = 0; })()`);
        await page.waitFor('rows restored', `document.querySelectorAll('article[data-message="3"] p.tool-call').length === 2`, 5000);
        return page.evaluate(`(() => [...document.querySelectorAll('article[data-message="3"] p.tool-call')].map(row => ({
            state: row.dataset.state, aria: row.getAttribute('aria-label'),
            mark: row.querySelector(':scope > .step-mark')?.dataset.state, label: row.querySelector(':scope > .step-mark')?.getAttribute('aria-label'),
            left: row.querySelector(':scope > .step-mark')?.getBoundingClientRect().left - row.getBoundingClientRect().left
        })))()`);
    });
    assert.equal(seen.length, 2);
    for (const row of seen) {
        assert.equal(row.state, 'neutral');
        assert.equal(row.mark, 'neutral', 'a restored tool-call row lost its mark');
        assert.ok(row.label, 'a restored mark has no label');
        assert.match(row.aria, /, /, 'a restored tool-call row lost its state in the accessible name');
        assert.ok(row.left < 0, 'a restored mark is not on the rail');
    }
});

// The output of a closed row is a cached block like any other: opening the row
// brings it back. The page's own clock runs here, as the observer needs it to.
test('an opened tool row shows its whole output, from the render cache too', { skip }, async () => {
    const seen = await withPage({ language: 'it', theme: 'dark', width: 240, height: 860, toolRows: true }, async page => {
        await page.waitFor('the tool row', `!!document.querySelector('article[data-message="3"] details.tool .tool-preview:not([hidden])')`, 10000);
        await page.evaluate(`document.querySelector('article[data-message="3"] details.tool').open = true`);
        await page.waitFor('the opened output', `document.querySelector('article[data-message="3"] .tool-body').textContent.includes('line 6')`, 5000);
        return page.evaluate(`document.querySelector('article[data-message="3"] .tool-body').textContent`);
    });
    for (let i = 1; i <= 6; i++) assert.ok(seen.includes('line ' + i), 'line ' + i + ' is missing from the opened row');
});

// Reasoning reads as text, not as an aside: no italics. A reasoning with
// nothing to open is a static row: no chevron, no pointer, out of the Tab order.
test('reasoning is upright, and an empty reasoning is a static row', { skip }, async () => {
    const reply = '\x1b]7770;events\x07\x1b]7770;think\x07## Plan\n- read `src/a.js:12`\n\x1b]7770;/think\x07' +
        'Between\n\x1b]7770;think\x07\x1b]7770;/think\x07Done\n';
    const seen = await withPage({ language: 'it', theme: 'light', width: 280, height: 860, reply }, async page => {
        await page.waitFor('the reply', `!!document.querySelector('article[data-message="3"] .message-actions')`, 10000);
        return page.evaluate(`[...document.querySelectorAll('article[data-message="3"] details.thinking')].map(d => {
            const summary = d.querySelector(':scope > summary'), block = d.querySelector('.render-block');
            return { empty: d.classList.contains('empty'), open: d.open, fontStyle: block ? getComputedStyle(block).fontStyle : '',
                heading: !!d.querySelector('p.heading'), link: !!d.querySelector('a.file-ref'), tabIndex: summary.tabIndex,
                disabled: summary.getAttribute('aria-disabled'), cursor: getComputedStyle(summary).cursor,
                chevron: getComputedStyle(summary, '::after').visibility };
        })`);
    });
    assert.equal(seen.length, 2);
    const [full, empty] = seen;
    assert.equal(full.empty, false);
    assert.equal(full.fontStyle, 'normal', 'reasoning is still in italics');
    assert.ok(full.heading && full.link, 'reasoning lost its Markdown');
    assert.equal(full.tabIndex, 0);
    assert.equal(empty.empty, true);
    assert.equal(empty.open, false);
    assert.equal(empty.tabIndex, -1, 'an empty reasoning stays in the Tab order');
    assert.equal(empty.disabled, 'true');
    assert.equal(empty.cursor, 'default');
    // No chevron to see, but its room is kept so the marks of the rows line up.
    assert.equal(empty.chevron, 'hidden');
});

// Steps stay on the rail as they end: nothing folds them away, while the turn
// runs or after it. From a row, the arrows walk the rows that are on screen.
test('steps stay on the rail as they end, and the arrows walk the rows', { skip }, async () => {
    const seen = await withPage({ language: 'en', theme: 'dark', width: 320, height: 860 }, async page => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        await page.waitFor('the chat', `!!document.querySelector('article[data-message="2"]')`, 10000);
        const append = text => page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'append', id: 4, role: 'assistant', text: ${JSON.stringify(text)} } }))`);
        const read = `(() => { const a = document.querySelector('article[data-message="4"]'); return {
            groups: a.querySelectorAll('details.steps').length,
            loose: [...a.children].filter(n => n.matches('details.tool')).map(n => n.dataset.state),
            halo: [...a.querySelectorAll('.step-mark')].map(m => getComputedStyle(m).animationName).filter(name => name !== 'none') }; })()`;
        await append('\x1b]7770;events\x07🛠️ Reading src/a.js 1:200...\n\x1b]7770;run 1 read\x07one\n\x1b]7770;done 1 b=4\x07' +
            '\x1b]7770;run 2 bash\x07ok\n\x1b]7770;done 2 b=2\x07\x1b]7770;run 3 read\x07two\n');
        await page.sleep(50);
        const running = await page.evaluate(read);
        await append('\x1b]7770;done 3 b=4\x07');
        await page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: { phase: 'ready', model: 'deepseek' } } }))`);
        await page.sleep(50);
        const finished = await page.evaluate(read);
        await page.evaluate(`document.querySelector('article[data-message="4"] details.tool > summary').focus()`);
        const focused = () => page.evaluate(`(() => { const f = document.activeElement; return f.closest('details')?.classList[0] + ':' + (f.closest('details')?.dataset.kind || ''); })()`);
        const walk = [await focused()];
        for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End']) { await page.key(key); await page.sleep(40); walk.push(await focused()); }
        return { running, finished, walk };
    });
    assert.deepEqual(seen.running, { groups: 0, loose: ['done', 'done', 'running'], halo: ['px-halo'] }, 'the steps did not stay on the rail while the turn ran, or the running step does not breathe');
    assert.deepEqual(seen.finished, { groups: 0, loose: ['done', 'done', 'done'], halo: [] }, 'the steps were folded at the end of the turn, or a mark still breathes');
    assert.deepEqual(seen.walk, ['tool:read', 'tool:term', 'tool:read', 'tool:read', 'tool:term', 'tool:read', 'tool:read']);
});

// A command is a box of shell, highlighted, with the head of its output under
// it, and stays on screen with the row closed. An edit opens on its diff, whose
// lines are tinted. Mistral writes "$" and "edit path=" with the arguments on
// the lines after: they still give the command and the file of the row.
test('a command is a highlighted box, an edit opens on its diff, and Mistral arguments name the row', { skip }, async () => {
    const reply = '\x1b]7770;events\x07🛠️ $ git status --short && echo "done"...\n\x1b]7770;run 1 bash\x07\n M a.js\n M b.js\n\x1b]7770;done 1 b=12 err why=exit 1\x07' +
        '🛠️ edit src/a.js...\n- const a = 1;\n+ const a = 2;\n\x1b]7770;run 1 edit\x07\x1b]7770;done 1 b=40\x07' +
        '🛠️ $ \nls -la docs\n🛠️ edit  path=\ndocs/manual.md\n- before\n+ after\n\x1b]7770;run 1 bash\x07README\n- item\n\x1b]7770;done 1 b=6\x07\x1b]7770;run 2 edit\x07\x1b]7770;done 2 b=9\x07Done\n';
    const seen = await withPage({ language: 'it', theme: 'dark', width: 320, height: 1200, reply }, async page => {
        await page.waitFor('the reply', `!!document.querySelector('article[data-message="3"] .message-actions')`, 10000);
        return page.evaluate(`[...document.querySelectorAll('article[data-message="3"] details.tool')].map(d => {
            const summary = d.querySelector(':scope > summary'), command = summary.querySelector('.tool-command'), card = summary.querySelector('.tool-card');
            const add = d.querySelector('.tool-line.add');
            const box = card && getComputedStyle(card).display !== 'none' ? card : d.querySelector('.tool-body');
            return { kind: d.dataset.kind, open: d.open, label: summary.querySelector('.tool-label').textContent,
                command: command?.textContent ?? null, highlighted: !!command?.querySelector('.tok-s'),
                card: card ? getComputedStyle(card).display !== 'none' : false, cardBorder: card ? getComputedStyle(card).borderTopStyle : '',
                preview: summary.querySelector('.tool-preview').textContent, previewShown: getComputedStyle(summary.querySelector('.tool-preview')).display !== 'none',
                lines: [...d.querySelectorAll('.tool-line')].map(line => line.textContent),
                tint: add ? getComputedStyle(add).backgroundColor : '', border: getComputedStyle(box).borderTopColor,
                signs: [...d.querySelectorAll('.tool-line .diff-mark')].map(m => m.textContent),
                tokens: [...d.querySelectorAll('.tool-line .diff-text [class^=tok-]')].map(t => t.className + ':' + t.textContent),
                diffRows: d.querySelectorAll('.tool-line.add, .tool-line.del').length };
        })`);
    });
    const [bash, edit, mistralBash, mistralEdit] = seen;
    assert.deepEqual([bash.kind, bash.open, bash.label, bash.command], ['term', false, 'git status', 'git status --short && echo "done"']);
    assert.ok(bash.highlighted, 'the command is not highlighted as shell');
    assert.ok(bash.card && bash.cardBorder === 'solid', 'the command is not in a box');
    assert.equal(bash.preview, ' M a.js\n M b.js', 'the preview keeps blank lines or loses the output');
    assert.ok(bash.previewShown);
    assert.deepEqual([edit.kind, edit.open, edit.label], ['edit', true, 'src/a.js'], 'an edit does not open on its diff');
    assert.deepEqual(edit.lines, ['- const a = 1;', '+ const a = 2;'], 'a diff line lost its text');
    assert.deepEqual(edit.signs, ['- ', '+ '], 'the signs of the diff are not in their column');
    assert.ok(edit.tokens.includes('tok-k:const') && edit.tokens.includes('tok-n:2'), 'the diff of a .js file is not highlighted: ' + edit.tokens);
    assert.notEqual(bash.border, mistralBash.border, 'a failed command looks like one that succeeded');
    assert.equal(mistralBash.diffRows, 0, 'the output of a command is coloured as a diff');
    assert.notEqual(edit.tint, 'rgba(0, 0, 0, 0)', 'an added line is not tinted');
    assert.equal(mistralBash.command, 'ls -la docs', 'the command on the line after "$" is not in the box');
    assert.equal(mistralBash.label, 'ls', 'the command on the line after "$" does not title the row');
    assert.ok(!mistralBash.lines.includes('ls -la docs'), 'the command is also printed as output');
    assert.equal(mistralEdit.label, 'docs/manual.md', 'the path on the line after "path=" does not name the edit');
    assert.deepEqual(mistralEdit.lines, ['- before', '+ after']);
});

// A prompt that starts with "/" lists the commands the panel runs, from the
// list the page came with: arrows and Enter pick one, a name typed in full
// closes the list so that Enter sends it, and the list never leaves the panel.
test('the composer lists the commands for a prompt that starts with a slash', { skip }, async () => {
    const seen = await withPage({ language: 'it', theme: 'dark', width: 280, height: 860 }, async page => {
        // The first sync of the host lands after the composer exists, and can take
        // the focus from it: the list is typed into once the chat is there.
        await page.waitFor('the chat', `!!document.querySelector('article[data-message="2"]')`, 10000);
        await page.sleep(100);
        const type = value => page.evaluate(`(() => { const d = document.getElementById('draft'); d.focus(); d.value = ${JSON.stringify(value)}; d.setSelectionRange(d.value.length, d.value.length); d.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        const list = `(() => { const s = document.getElementById('reference-suggestions'), r = s.getBoundingClientRect();
            return { hidden: s.hidden, label: s.getAttribute('aria-label'), names: [...s.querySelectorAll('.command-name')].map(n => n.textContent),
                text: s.querySelector('.command-text')?.textContent || '', selected: s.querySelector('[aria-selected=true] .command-name')?.textContent || '',
                left: r.left, right: r.right, width: document.documentElement.getBoundingClientRect().width, posted: (window.__posted || []).filter(m => m.type === 'referenceSuggestions').length }; })()`;
        await type('/');
        const all = await page.evaluate(list);
        await type('/re');
        const some = await page.evaluate(list);
        await page.key('ArrowDown'); await page.sleep(30);
        const moved = await page.evaluate(list);
        await page.key('Enter'); await page.sleep(30);
        const picked = await page.evaluate(`({ value: document.getElementById('draft').value, hidden: document.getElementById('reference-suggestions').hidden })`);
        await type('/status');
        const full = await page.evaluate(list);
        await type('hello /');
        const inside = await page.evaluate(list);
        return { all, some, moved, picked, full, inside };
    });
    assert.equal(seen.all.hidden, false);
    assert.equal(seen.all.label, 'Comandi');
    assert.deepEqual(seen.all.names, ['/status', '/diff', '/file', '/commit', '/rewind', '/clear', '/reset', '/help']);
    assert.equal(seen.all.text, 'Mostra il modello, il suo stato e la cartella del progetto');
    assert.equal(seen.all.posted, 0, 'the command list asked the host');
    assert.ok(seen.all.left >= 0 && seen.all.right <= seen.all.width + 1, 'the command list leaves the panel');
    assert.deepEqual(seen.some.names, ['/rewind', '/reset']);
    assert.equal(seen.moved.selected, '/reset');
    assert.deepEqual(seen.picked, { value: '/reset', hidden: true });
    assert.equal(seen.full.hidden, true, 'a command typed in full keeps the list open, and Enter would not send it');
    assert.equal(seen.inside.hidden, true, 'a slash inside the prompt opened the command list');
});

// The composer shows the session mode as a pill: icon and name where there is
// room, the icon alone in a narrow panel, and nothing in the row overflows. It
// follows the mode the host reports, and a choice goes to the host, which
// switches (or asks first), so the pill keeps the mode in force until then.
test('the composer pill shows the session mode and switches it through the host', { skip }, async () => {
    const rows = [];
    for (const width of [240, 280, 320, 420, 560]) {
        rows.push(await withPage({ language: 'it', theme: 'dark', width, height: 860 }, async page => {
            await page.waitFor('the pill', `document.getElementById('mode-pill').dataset.mode === 'edit'`, 10000);
            return page.evaluate(`(() => { const row = document.querySelector('.compose-actions'), pill = document.getElementById('mode-pill'),
                select = document.getElementById('mode-pill-select'), model = document.getElementById('model');
                return { width: ${width}, pill: pill.getBoundingClientRect().width, textColor: getComputedStyle(select).color,
                    icon: pill.checkVisibility() && !!pill.querySelector('.mode-icon svg'), model: model.getBoundingClientRect().width,
                    overflow: row.scrollWidth > row.clientWidth + 1,
                    right: Math.max(...[...row.children].map(c => c.getBoundingClientRect().right)), rowRight: row.getBoundingClientRect().right }; })()`);
        }));
    }
    for (const row of rows) {
        assert.equal(row.overflow, false, row.width + 'px: the composer row overflows');
        assert.ok(row.right <= row.rowRight + 1, row.width + 'px: a control leaves the composer row');
        assert.ok(row.model >= 40, row.width + 'px: the model selector lost its room (' + row.model + ')');
    }
    // Three stages: hidden in the narrowest panel (the menu still has the mode),
    // then the icon alone, then icon and name. The model's name has the room
    // first, so the mode's name waits for a wide panel.
    assert.deepEqual(rows.map(row => row.icon), [false, true, true, true, true], 'the pill is not where the room allows it');
    assert.deepEqual(rows.slice(1).map(row => row.textColor === 'rgba(0, 0, 0, 0)'), [true, true, true, false], 'the name shows only where there is room');
    assert.ok(rows[4].pill > rows[1].pill + 20, 'the wide pill is not wider than the icon alone');
    assert.ok(rows[3].model >= 110, 'the model name is cut in a 420 px panel (' + rows[3].model + ')');
    const seen = await withPage({ language: 'it', theme: 'dark', width: 420, height: 860 }, async page => {
        await page.waitFor('the pill', `document.getElementById('mode-pill').dataset.mode === 'edit'`, 10000);
        await page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: { phase: 'ready', model: 'deepseek', selectedMode: 'plan' } } }))`);
        await page.sleep(60);
        const followed = await page.evaluate(`({ mode: document.getElementById('mode-pill').dataset.mode, value: document.getElementById('mode-pill-select').value,
            menu: document.getElementById('session-mode').value, title: document.getElementById('mode-pill').title })`);
        await page.evaluate(`(() => { window.__posted = []; const s = document.getElementById('mode-pill-select'); s.value = 'full'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        await page.sleep(30);
        const asked = await page.evaluate(`({ posted: window.__posted.filter(m => m.type === 'sessionMode'), value: document.getElementById('mode-pill-select').value })`);
        return { followed, asked };
    });
    assert.deepEqual(seen.followed, { mode: 'plan', value: 'plan', menu: 'plan', title: 'Modalità sessione: Piano' });
    assert.equal(seen.asked.posted.length, 1);
    assert.equal(seen.asked.posted[0].value, 'full');
    assert.equal(seen.asked.value, 'plan', 'the pill shows a mode the host has not switched to yet');
});

// What only the extension knows goes into the reply as events and comes back
// as rows of the flow: a permission answered, a compaction, an interruption.
// They sit on the rail with the steps, and the arrows reach them.
test('interruption, compaction and permissions are rows of the flow', { skip }, async () => {
    const reply = '\x1b]7770;events\x07' +
        '🛠️ Reading src/a.js 1:200...\n\x1b]7770;run 1 read\x07\x1b]7770;done 1 b=4 read=1-1\x07' +
        '🛠️ Reading src/b.js 1:200...\n\x1b]7770;run 1 read\x07\x1b]7770;done 1 b=4 read=1-1\x07' +
        '\x1b]7770;compacted\x07' +
        '🛠️ visit https://example.com...\n\x1b]7770;run 1 visit_page\x07\x1b]7770;allowed browser.start by=full\x07page\n\x1b]7770;done 1 b=4\x07' +
        '\x1b]7770;denied browser.start why=expired\x07' +
        '🛠️ $ npm test...\n\x1b]7770;run 1 bash\x07\x1b]7770;done 1 b=0 err why=interrupted\x07\x1b]7770;interrupted\x07';
    const seen = await withPage({ language: 'it', theme: 'vscode-high-contrast', width: 240, height: 860, reply }, async page => {
        await page.waitFor('the reply', `!!document.querySelector('article[data-message="3"] .meta-row[data-meta=interrupted]')`, 10000);
        await page.sleep(100);
        const rows = await page.evaluate(`(() => { const a = document.querySelector('article[data-message="3"]');
            return [...a.children].map(n => n.matches('.meta-row') ? 'meta:' + n.dataset.meta + ':' + n.dataset.state + ':' + n.textContent :
                n.matches('details.tool') ? 'tool:' + n.dataset.state : '').filter(Boolean); })()`);
        const marks = await page.evaluate(`[...document.querySelectorAll('article[data-message="3"] .meta-row')].map(r => {
            const m = r.querySelector('.step-mark'), rb = r.getBoundingClientRect(), mb = m.getBoundingClientRect();
            return { left: mb.left - rb.left, first: Math.abs((mb.top + mb.height / 2) - (rb.top + 11)), right: rb.right, color: getComputedStyle(m).backgroundColor };
        })`);
        await page.evaluate(`(() => { const r = document.querySelector('article[data-message="3"] .meta-row[data-meta=compacted]'); r.tabIndex = -1; r.focus(); })()`);
        await page.key('ArrowDown'); await page.sleep(40);
        const next = await page.evaluate(`(() => { const f = document.activeElement; return f.matches('.meta-row') ? 'meta:' + f.dataset.meta : (f.closest('details')?.classList[0] || f.tagName); })()`);
        return { rows, marks, next };
    });
    assert.deepEqual(seen.rows, [
        'tool:done',
        'tool:done',
        'meta:compacted:done:Contesto compattato',
        'tool:done',
        'meta:allowed:done:Consentito: Chrome · Accesso completo',
        'meta:denied:error:Negato: Chrome · nessuna risposta entro 30 s',
        'tool:interrupted',
        'meta:interrupted:interrupted:Turno interrotto'
    ]);
    for (const mark of seen.marks) {
        assert.ok(mark.left < 0, 'a meta row is not on the rail');
        assert.ok(mark.first <= 1, 'a meta mark is not on the first line of its row');
        assert.ok(mark.right <= 240, 'a meta row leaves the narrow panel');
    }
    assert.equal(seen.next, 'tool', 'the arrows do not go from a meta row to the next step');
});

test('tool rows keep long paths and clamp the raw output', { skip }, async () => {
    const richPath = '/Users/you/projects/exporter/src/a very long directory with a file name that will wrap.js';
    const output = Array.from({ length: 6 }, (_, i) => 'line ' + (i + 1)).join('\n');
    for (const options of reports.toolRows) {
        const report = await renderedReport(options);
        const name = report.language + ' ' + report.theme + ' ' + report.width + 'px';
        assert.equal(report.error, undefined, String(report.error));
        assert.ok(report.toolRows, name + ': the tool row report is missing');
        const { closed, expanded, afterClose } = report.toolRows;
        assert.equal(closed.dir, '/Users/you/projects/exporter/src/', name + ': directory');
        assert.equal(closed.name, 'a very long directory with a file name that will wrap.js', name + ': file name');
        assert.equal(closed.extra, '1:200', name + ': range');
        assert.equal(closed.fullPath, richPath, name + ': full path tooltip');
        assert.equal(closed.nameWhiteSpace, 'nowrap', name + ': the label wraps');
        assert.ok(closed.nameHeight <= 22, name + ': the label is taller than one line: ' + closed.nameHeight);
        assert.equal(closed.headOverflow, false, name + ': the head of the row overflows');
        if (closed.nameCut) assert.ok(closed.dirWidth < 1, name + ': the name was cut while the folder still shows');
        assert.deepEqual(closed.outside, [], name + ': tool row leaves the message');
        assert.equal(closed.summaryWrap, 'wrap', name + ': summary cannot wrap');
        // The label stays on the line of its icon, centred with it.
        assert.ok(Math.abs(closed.labelTop - closed.glyphTop) < 2, name + ': the label left the line of its icon (' + closed.labelTop + ' vs ' + closed.glyphTop + ')');
        assert.ok(closed.previewTop > closed.labelTop, name + ': the preview is not below the label');
        assert.equal(closed.dirWeight, '400', name + ': directory is not quiet');
        assert.equal(closed.nameWeight, '600', name + ': file name is not bold');
        assert.match(closed.extraFamily, /Menlo|monospace/, name + ': range is not monospaced');
        assert.equal(closed.previewText, output, name + ': preview is not the raw output');
        assert.equal(closed.previewLines, 6, name + ': missing output lines');
        assert.equal(closed.previewHidden, false, name + ': preview is hidden while closed');
        assert.equal(closed.previewDisplay, 'block', name + ': preview is not drawn');
        assert.ok(closed.previewHeight <= closed.previewLineHeight * 2 + 1, name + ': preview is taller than two lines');
        assert.ok(closed.previewScrollHeight > closed.previewClientHeight, name + ': the clamp has no overflow to fade');
        assert.equal(closed.previewLong, true, name + ': long preview was not measured');
        assert.notEqual(closed.previewMask, 'none', name + ': long preview has no fade');
        assert.equal(expanded.previewDisplay, 'none', name + ': preview remains visible with details open');
        assert.equal(afterClose.previewDisplay, 'block', name + ': preview did not return after closing');
        assert.equal(afterClose.previewLong, true, name + ': long preview was not remeasured');
        assert.notEqual(afterClose.previewMask, 'none', name + ': fade did not return');
    }
});

// A measure taken too early is a measure of nothing at all: the chip the host
// answers, the row a list draws, the bubble that has to decide its own fold all
// arrive after the event that asks for them. The harness waits for the thing it
// reads instead of for a minute of its own clock, and says which wait ran out:
// a page that never answered is a different fault than a number out of place.
test('the harness measures only what it waited for', { skip }, () => {
    for (const [name, report] of Object.entries(reports)) {
        if (!('waits' in report)) continue;   // one report is a part of another
        assert.deepEqual(report.waits, [],
            name + ': a measure was taken on a page that never answered ' + JSON.stringify(report.waits));
    }
});

// Finished reasoning is a card on the label column. A long one shows its first
// lines and Show more; a short one shows all of it with no button. The card
// keeps the blocks of a long reasoning together, and the answer starts apart.
test('finished reasoning folds when long and opens with Show more', { skip }, async () => {
    const E = event => '\x1b]7770;' + event + '\x07';
    const paragraph = 'First I need to see how exportRecords picks a format, then add a branch before the CSV one.\n\n';
    const seen = await withPage({ language: 'en', theme: 'dark', width: 360, height: 900 }, async page => {
        await page.waitFor('the panel', `document.getElementById('mode-pill').dataset.mode === 'edit'`, 10000);
        const reply = text => E('events') + E('think') + text + E('/think') + 'The answer.';
        const sync = { type: 'sync', configured: true, scrollToEnd: false, dynamicRendering: true, maxResponseCharacters: 0, model: 'deepseek', partial: false,
            state: { phase: 'ready', model: 'deepseek', mode: 'edit', selectedMode: 'edit', cwd: '/x' }, activity: { kind: 'idle' }, changes: [],
            messages: [{ id: 1, role: 'user', text: 'Short' }, { id: 2, role: 'assistant', text: reply('One line.\n') },
                { id: 3, role: 'user', text: 'Long' }, { id: 4, role: 'assistant', text: reply(paragraph.repeat(30)) }] };
        await page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: ${JSON.stringify(sync)} }))`);
        await page.waitFor('the long reasoning', `!!document.querySelector('article[data-message="4"] .think-body[data-long]')`, 5000);
        const read = () => page.evaluate(`(() => {
            const card = n => document.querySelector('article[data-message="' + n + '"] details.thinking');
            const more = d => d.querySelector(':scope > .think-more');
            const label = d => d.querySelector('summary .tool-label').getBoundingClientRect().left;
            const body = d => d.querySelector(':scope > .think-body');
            const answer = document.querySelector('article[data-message="2"] details.thinking + .render-block');
            return { shortButton: more(card(2)).checkVisibility(), longButton: more(card(4)).checkVisibility(), longText: more(card(4)).textContent,
                expanded: more(card(4)).getAttribute('aria-expanded'), longH: body(card(4)).getBoundingClientRect().height,
                full: body(card(4)).scrollHeight, blocks: body(card(4)).querySelectorAll('.render-block').length,
                column: Math.abs(body(card(2)).getBoundingClientRect().left - label(card(2))) < 2,
                gap: answer.getBoundingClientRect().top - body(card(2)).getBoundingClientRect().bottom };
        })()`);
        const folded = await read();
        await page.evaluate(`document.querySelector('article[data-message="4"] .think-more').click()`);
        await page.settled();
        return { folded, opened: await read() };
    });
    assert.equal(seen.folded.shortButton, false, 'a short reasoning offers Show more');
    assert.equal(seen.folded.longButton, true, 'a long reasoning has no Show more');
    assert.equal(seen.folded.longText, 'Show more');
    assert.ok(seen.folded.longH < seen.folded.full - 40, 'the long reasoning is not folded');
    assert.ok(seen.folded.blocks > 1, 'the long reasoning was not sealed into several blocks');
    assert.equal(seen.folded.column, true, 'the reasoning card is off the label column');
    assert.ok(seen.folded.gap >= 14, 'the answer sticks to the reasoning (' + seen.folded.gap + ' px)');
    assert.equal(seen.opened.longText, 'Show less');
    assert.equal(seen.opened.expanded, 'true');
    assert.ok(seen.opened.longH >= seen.opened.full - 1, 'Show more does not open the whole reasoning');
});

// The output of a command lives in a box of limited height. When there is
// more, the open row says so: Show more opens the box in place and Open in
// editor asks the host for the whole output of that run, by its order.
test('long command output opens in place or in an editor', { skip }, async () => {
    const E = event => '\x1b]7770;' + event + '\x07';
    const lines = Array.from({ length: 200 }, (_, i) => 'line ' + (i + 1)).join('\n') + '\n';
    const seen = await withPage({ language: 'en', theme: 'dark', width: 360, height: 900 }, async page => {
        await page.waitFor('the panel', `document.getElementById('mode-pill').dataset.mode === 'edit'`, 10000);
        // As the agent writes a round: the calls first, then each run in order.
        const text = E('events') + '🛠️ $ ls\n🛠️ $ npm test\n' + E('run 1 bash') + 'a.js\n' + E('done 1') + E('run 2 bash') + lines + E('done 2') + 'Done.';
        const sync = { type: 'sync', configured: true, scrollToEnd: false, dynamicRendering: true, maxResponseCharacters: 0, model: 'deepseek', partial: false,
            state: { phase: 'ready', model: 'deepseek', mode: 'edit', selectedMode: 'edit', cwd: '/x' }, activity: { kind: 'idle' }, changes: [],
            messages: [{ id: 41, role: 'user', text: 'Run' }, { id: 42, role: 'assistant', text }] };
        await page.evaluate(`window.dispatchEvent(new MessageEvent('message', { data: ${JSON.stringify(sync)} }))`);
        await page.waitFor('two tools', `document.querySelectorAll('article[data-message="42"] details.tool').length === 2`, 5000);
        // Closed, the row already shows that it opens: its chevron points right.
        const closed = await page.evaluate(`(() => { const s = getComputedStyle(document.querySelectorAll('article[data-message="42"] details.tool')[1].querySelector('summary'), '::after');
            return { opacity: Number(s.opacity), visibility: s.visibility, transition: s.transitionProperty }; })()`);
        await page.evaluate(`document.querySelectorAll('article[data-message="42"] details.tool').forEach(d => d.open = true)`);
        await page.settled();
        const bars = await page.evaluate(`[...document.querySelectorAll('details.tool > .more-bar')].map(b => b.checkVisibility())`);
        await page.evaluate(`(() => { window.__posted = []; document.querySelectorAll('article[data-message="42"] details.tool')[1].querySelectorAll('.more-bar button')[1].click(); })()`);
        const posted = await page.evaluate(`window.__posted.filter(m => m.type === 'openToolOutput')`);
        const body = `document.querySelectorAll('article[data-message="42"] details.tool')[1].querySelector('.tool-body')`;
        const before = await page.evaluate(`${body}.getBoundingClientRect().height`);
        await page.evaluate(`document.querySelectorAll('article[data-message="42"] details.tool')[1].querySelector('.more-bar button').click()`);
        await page.settled();
        const after = await page.evaluate(`({ h: ${body}.getBoundingClientRect().height, full: ${body}.scrollHeight,
            label: document.querySelectorAll('article[data-message="42"] details.tool')[1].querySelector('.more-bar button').textContent })`);
        return { closed, bars, posted, before, after };
    });
    assert.ok(seen.closed.opacity >= .4 && seen.closed.visibility === 'visible', 'a closed command hides its chevron');
    assert.match(seen.closed.transition, /transform/, 'the chevron does not turn when the row opens');
    assert.deepEqual(seen.bars, [false, true], 'the bar shows under a short output, or not under a long one');
    assert.deepEqual(seen.posted.map(m => [m.id, m.ordinal]), [[42, 1]], 'Open in editor did not ask for the second run of the reply');
    assert.ok(seen.before < seen.after.full - 100, 'the long output was not in a box of limited height');
    assert.ok(seen.after.h >= seen.after.full - 1, 'Show more did not open the whole output');
    assert.equal(seen.after.label, 'Show less');
});

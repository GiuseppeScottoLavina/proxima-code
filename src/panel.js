'use strict';

const {randomBytes} = require('node:crypto');

function attribute(value) {
    return String(value).replace(/[&"<>]/g, char => ({
        '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;'
    })[char]);
}

function icon(path) {
    return '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+path+'"/></svg>';
}

const { translations, translator } = require('./localization');
const { SLASH_COMMANDS } = require('./slash-commands');

function panelHtml(vscode, webview, mediaUri, language = 'en', preference = 'auto') {
    const t = translator(language);
    const sliders = 'M4 7h7m4 0h5M4 17h2m4 0h10 M15 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M10 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0';
    const closeIcon = icon('M6 6l12 12 M18 6 6 18');
    const resource = name => attribute(webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, name)));
    const nonce = randomBytes(24).toString('hex');
    return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${attribute(webview.cspSource)} blob:; style-src ${attribute(webview.cspSource)}; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<link rel="stylesheet" href="${resource('panel.css')}">
<title>Proxima</title>
</head>
<body data-look="nova" data-translations="${attribute(JSON.stringify(translations(language)))}">
<header>
    <div class="toolbar"><strong id="thread-title">${attribute(t("New chat"))}</strong>
    <button id="thread-lines" type="button" hidden><span class="a"></span><span class="d"></span></button>
    <span id="turn-spinner" role="img" aria-label="${attribute(t("Working"))}" title="${attribute(t("Working"))}" hidden></span>
    <button id="history" title="${attribute(t("Chat history"))}" aria-label="${attribute(t("Chat history"))}" aria-expanded="false">${icon('M3.5 10a8.5 8.5 0 1 1 1.4 7 M3.5 4.5v5.6h5.6 M12 7.3v5l3.3 2')}</button>
    <button id="fresh" title="${attribute(t("New chat"))}" aria-label="${attribute(t("New chat"))}"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M12 4.5H7a3 3 0 0 0-3 3v9.5a3 3 0 0 0 3 3h9.5a3 3 0 0 0 3-3v-5"/><path class="pencil" d="m10 14 .8-3.5 7.8-7.8a1.5 1.5 0 0 1 2.1 2.1l-7.8 7.8L10 14z"/></svg></button>
    <button id="tune" title="${attribute(t("Model settings"))}" aria-haspopup="dialog" aria-label="${attribute(t("Model settings"))}">${icon(sliders)}</button>
    <details id="tools"><summary title="${attribute(t("Session options"))}" aria-label="${attribute(t("Session options"))}">${icon('M4 12h.01 M12 12h.01 M20 12h.01')}</summary>
        <div class="actions settings-panel">
            <div class="settings-head">
                <span id="dot" class="indicator"></span><strong id="phase" role="status"></strong>
                <button id="tools-close" type="button" aria-label="${attribute(t("Close"))}">${closeIcon}</button>
            </div>
            <!-- The groups go from what a session uses most to what it needs
                 once. Stop is here too, far from the button beside the model:
                 it is the way to turn off one that is in the middle of a turn. -->
            <div class="menu-group">
                <div class="menu-header">${attribute(t("Chat"))}</div>
                <button id="search-chat" type="button">${attribute(t('Search chat'))}</button>
                <button id="attach" title="${attribute(t("Insert the active file or selection"))}">${attribute(t("Attach from editor"))}</button>
                <button id="rewind" type="button" title="${attribute(t("Take the files back to the start of any turn in this chat"))}">${attribute(t("Rewind"))}</button>
                <button id="export-chat" type="button" title="${attribute(t("Save this chat as a Markdown file"))}">${attribute(t("Export chat"))}</button>
            </div>
            <div class="menu-group">
                <div class="menu-header">${attribute(t("Model"))}</div>
                <button id="stop" type="button" title="${attribute(t("Stop the model and free its memory"))}" hidden>${attribute(t("Stop model"))}</button>
                <button id="restart" type="button" title="${attribute(t("Close this session and restart the model"))}">${attribute(t("Restart"))}</button>
                <button id="browse-model" type="button" title="${attribute(t("Choose a GGUF file for the selected profile"))}">${attribute(t("Choose model file"))}</button>
                <button id="native" type="button" title="${attribute(t("Open an interactive terminal for native commands such as /save"))}">${attribute(t("New native terminal"))}</button>
            </div>
            <div class="menu-group">
                <div class="menu-header">${attribute(t("Preferences"))}</div>
                <div class="menu-setting"><label for="panel-language">${attribute(t('Language'))}</label><select id="panel-language" title="${attribute(t('Auto follows the language of VS Code'))}">
                    <option value="auto"${preference==='auto' ? ' selected' : ''}>${attribute(t('Auto'))}</option>
                    <option value="en"${preference==='en' ? ' selected' : ''}>English</option>
                    <option value="it"${preference==='it' ? ' selected' : ''}>Italiano</option>
                </select></div>
            </div>
            <div class="menu-group">
                <div class="menu-header">${attribute(t("Diagnostics"))}</div>
                <button type="button" id="status">${attribute(t("Status and diagnostics"))}</button>
                <button id="logs" type="button">${attribute(t("Diagnostics log"))}</button>
                <button id="check-setup" type="button">${attribute(t("Check setup"))}</button>
            </div>
            <small id="detail" hidden></small>
        </div>
    </details></div>
    <section id="history-pop" aria-label="${attribute(t("Chat history"))}" hidden><div class="search-row"><span class="search-box">${icon('M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20.5 20.5l-4.5-4.5')}<input id="history-search" type="search" placeholder="${attribute(t("Search chats…"))}" aria-label="${attribute(t("Search chat history"))}" role="combobox" aria-expanded="true" aria-controls="history-list" autocomplete="off"><button id="history-clear" type="button" title="${attribute(t("Clear search"))}" aria-label="${attribute(t("Clear search"))}" hidden>${icon('M6 6l12 12 M18 6 6 18')}</button></span></div><div id="history-list" role="listbox" aria-label="${attribute(t("Chat history"))}"></div></section>
</header>
<dialog id="tuning-dialog" class="settings-panel" aria-labelledby="tuning-title">
    <form id="tuning-form">
        <div class="settings-head">
            ${icon(sliders)}<strong id="tuning-title">${attribute(t("Model settings"))}</strong>
            <button id="tuning-close" type="button" aria-label="${attribute(t("Close"))}">${closeIcon}</button>
        </div>
        <div class="settings-body">
            <label class="profile-setting">${attribute(t("Profile to configure"))}<select id="tuning-model" autofocus><option value="qwen">Qwen3.8 Flash Next</option><option value="deepseek">DeepSeek V4 Flash</option><option value="mistral">Mistral 5 Nano</option></select></label>
            <div id="tuning-fields"></div>
            <p id="tuning-note" aria-live="polite"></p>
        </div>
        <div class="settings-foot">
            <small>${attribute(t("Saved for this project. Applies at the next model start."))}</small>
            <div class="settings-buttons">
                <button type="button" id="tuning-reset">${attribute(t("Restore defaults"))}</button>
                <button type="button" id="tuning-cancel">${attribute(t("Cancel"))}</button>
                <button type="submit" class="primary" id="tuning-save">${attribute(t("Save"))}</button>
            </div>
        </div>
    </form>
</dialog>
<dialog id="discard-dialog" class="settings-panel" aria-labelledby="discard-title">
    <strong id="discard-title">${attribute(t("Discard unsaved changes?"))}</strong>
    <form method="dialog" class="settings-buttons">
        <button value="keep" autofocus>${attribute(t("Keep editing"))}</button>
        <button value="discard">${attribute(t("Discard"))}</button>
    </form>
</dialog>
<main id="conversation" tabindex="0" aria-label="${attribute(t("Conversation"))}">
    <div id="empty">${attribute(t("Start a model to work in this folder."))}</div>
    <div id="messages" role="log" aria-live="off" aria-label="${attribute(t("Messages"))}"></div>
    <!-- The messages the model has not taken yet, at the end of the chat they are going to. -->
    <section id="queue" aria-label="${attribute(t("Queued messages"))}" hidden>
        <ul id="queue-list"></ul>
        <div id="queue-held" hidden><span>${attribute(t("Paused"))}</span><button id="queue-resume" class="link" type="button">${attribute(t("Resume"))}</button></div>
    </section>
    <div id="notice" role="status" hidden></div>
    <section id="issue" aria-labelledby="issue-title" hidden>
        <div class="issue-heading">${icon('M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 11.5v5 M12 7.8h.01')}<strong id="issue-title"></strong><button id="issue-close" class="icon" type="button" title="${attribute(t("Dismiss alert"))}" aria-label="${attribute(t("Dismiss alert"))}">${closeIcon}</button></div>
        <p id="issue-message" role="status"></p>
        <div class="issue-actions"><button id="issue-retry" hidden>${attribute(t("Retry"))}</button><button id="issue-logs">${attribute(t("Open Diagnostics"))}</button></div>
    </section>
</main>
<div class="return-anchor"><button id="return-live" type="button" aria-controls="conversation" hidden><span aria-hidden="true"></span>${attribute(t("Back to activity"))}<small id="return-queued"></small>${icon('M12 4v16m-6-6 6 6 6-6')}</button></div>
<section id="review" hidden>
    <div class="changes-head">
        <button id="changes-toggle" type="button" aria-expanded="false" aria-controls="change-list"><span class="chev" aria-hidden="true"></span><span id="change-title"></span><span id="change-stats" class="diffbar"></span></button>
        <div class="change-actions">
            <button id="review-all" type="button" class="icon" title="${attribute(t('Review every change in one multi-diff editor'))}" aria-label="${attribute(t('Review changes'))}">${icon('M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z')}</button>
            <button id="undo-all" type="button" class="icon" title="${attribute(t('Undo the turn: restore every file to its state before it'))}" aria-label="${attribute(t('Undo the turn'))}">${icon('M9 14 4 9l5-5 M4 9h10.5a5.5 5.5 0 0 1 0 11H11')}</button>
            <button id="commit-turn" type="button" title="${attribute(t('Commit these files with git, using the prompt as the message'))}" aria-label="${attribute(t('Commit the turn'))}">${icon('M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z M12 2.5v3.3 M12 18.2v3.3')}<span>${attribute(t('Commit'))}</span></button>
            <button id="keep-all" type="button" title="${attribute(t('Keep the changes and hide this list'))}">${icon('M5 12.5l4.5 4.5L19 7')}<span>${attribute(t('Keep'))}</span></button>
        </div>
    </div>
    <div id="change-list" hidden>
        <ul id="change-files"></ul>
        <small id="partial" hidden>${attribute(t("The comparison covers only the text files captured for this turn."))}</small>
    </div>
</section>
<div id="turn-actions" hidden><button id="implement-plan" type="button" class="primary">${attribute(t("Implement plan"))}</button><small>${attribute(t("Switches to Edit mode and asks the agent to proceed."))}</small></div>
<div id="turn-stats" tabindex="0" aria-label="${attribute(t("Agent statistics"))}" hidden></div>
<div id="announcer" class="sr-only" role="status" aria-live="polite"></div>
<div id="launch-progress" hidden></div>
<!-- Everything about a message is in one box: the text, and under it a row with
     what to attach and run on the left and what acts on the text on the right.
     The menus of the row open over the box, so none covers the text. -->
<footer>
    <div id="reference-suggestions" class="compose-menu" role="listbox" aria-label="${attribute(t('Project file and folder suggestions'))}" data-commands="${attribute(JSON.stringify(SLASH_COMMANDS.map(([name, text, menu]) => [name, t(text), menu || ''])))}" hidden></div>
    <section id="mode-menu" class="compose-menu" role="group" aria-label="${attribute(t('Session mode'))}" hidden></section>
    <section id="model-menu" class="compose-menu" role="group" aria-label="${attribute(t('Model and reasoning'))}" hidden></section>
    <section id="context-menu" class="compose-menu end" role="group" aria-label="${attribute(t('Context window'))}" hidden></section>
    <div id="drop-veil" aria-hidden="true">${icon('M12 4v11 M7 10l5 5 5-5 M5 20h14')}<span>${attribute(t("Drop to attach"))}</span></div>
    <div id="attachments" role="group" aria-label="${attribute(t("Attachments"))}"></div><label class="sr-only" for="draft">${attribute(t("Message for Proxima"))}</label>
    <textarea id="draft" rows="1" placeholder="${attribute(t("Ask Proxima…"))}" maxlength="250000" spellcheck="false" aria-describedby="keys" aria-controls="reference-suggestions" aria-autocomplete="list"></textarea>
    <div class="compose-actions">
        <button id="files" type="button" title="${attribute(t("Attach files from your Mac, or drop them here\nFrom the VS Code Explorer, hold Shift while you drop"))}" aria-label="${attribute(t("Attach files"))}">${icon('M12 5v14 M5 12h14')}</button>
        <button id="commands" type="button" aria-expanded="false" aria-controls="reference-suggestions" title="${attribute(t('Commands'))}" aria-label="${attribute(t('Commands'))}">${icon('M8 3h8a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5z M14 8l-4 8')}</button>
        <button id="mode-chip" class="compose-chip" type="button" aria-expanded="false" aria-controls="mode-menu"></button>
        <button id="model-chip" class="compose-chip" type="button" aria-expanded="false" aria-controls="model-menu"><span id="engine-dot" aria-hidden="true"></span><span id="model-name"></span></button>
        <button id="power" type="button">${icon('M7 4l13 8-13 8z')}</button>
        <span class="compose-gap"></span>
        <button type="button" id="context-meter" aria-expanded="false" aria-controls="context-menu" aria-label="${attribute(t("Context window"))}"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20"><circle class="track" cx="10" cy="10" r="7.5"/><circle id="context-fill" cx="10" cy="10" r="7.5" pathLength="100" stroke-dasharray="0 100" transform="rotate(-90 10 10)"/></svg></button>
        <button id="voice" type="button" title="${attribute(t("Dictate a message or speak a command"))}" aria-label="${attribute(t("Dictation"))}">${icon('M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0 M12 18v4 M8 22h8')}</button>
        <button id="queue-follow-up" type="button" hidden title="${attribute(t('Queue message'))}" aria-label="${attribute(t('Queue message'))}">${icon('M6 6h12M6 12h12M6 18h5m5 0h6m-3-3v6')}</button>
        <button id="interrupt-follow-up" type="button" hidden title="${attribute(t('Interrupt and send'))}" aria-label="${attribute(t('Interrupt and send'))}">${icon('M11 3 4 13h7l-1 8 10-11h-8l1-7z')}</button>
        <button id="interrupt" type="button" hidden title="${attribute(t("Interrupt this turn"))}" aria-label="${attribute(t("Interrupt turn"))}">${icon('M7 7h10v10H7z')}</button>
        <button id="send" type="button" class="primary" title="${attribute(t("Send"))}" aria-label="${attribute(t("Send"))}" disabled>${icon('M12 19V5 M5.5 11.5 12 5l6.5 6.5')}</button>
    </div>
    <div id="keys" class="sr-only">${attribute(t("Enter to send · Shift+Enter for a new line · ↑ and ↓ to recall sent prompts · Shift+Tab to change mode"))}</div>
</footer>
<div id="hover-tip" role="tooltip" hidden></div>
<script nonce="${nonce}" src="${resource('highlight.js')}"></script>
<script nonce="${nonce}" src="${resource('panel.js')}"></script>
</body>
</html>`;
}

module.exports = { panelHtml };

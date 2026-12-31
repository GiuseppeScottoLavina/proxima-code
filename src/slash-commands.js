'use strict';

// The commands the panel runs itself, in the order the composer lists them when
// a prompt starts with "/". handleInput in src/extension.js runs each of them;
// test/slash-commands.test.js keeps the two lists the same. Commands of the
// native terminal (/steer, /strip, …) are left out: the panel only says that
// they need the terminal. A third word names the menu of the composer that the
// command opens: the panel does that by itself.
const SLASH_COMMANDS = Object.freeze([
    ['/clear', 'Start an empty chat'],
    ['/diff', 'Review the files the last turn changed'],
    ['/commit', 'Commit the files of the last turn'],
    ['/rewind', 'Take the files back to the start of an earlier turn'],
    ['/file', 'Attach files from your Mac'],
    ['/model', 'Choose the model and its settings', 'model'],
    ['/mode', 'Choose what Proxima may do', 'mode'],
    ['/context', 'See how much context is left', 'context'],
    ['/compact', 'Summarize the chat to free its context'],
    ['/status', 'Show the model, its state and the project folder'],
    ['/reset', 'Restart the model with an empty chat'],
    ['/help', 'List the commands']
]);

// Words of ds4's terminal for what the panel does under another name.
const ALIASES = Object.freeze({ '/new': '/clear', '/think': '/model', '/power': '/model' });
/** The command a text asks for, or the text itself. @param {string} text */
const commandOf = text => { const word = text.trim(); return Object.hasOwn(ALIASES, word) ? ALIASES[word] : word; };

module.exports = { SLASH_COMMANDS, commandOf };

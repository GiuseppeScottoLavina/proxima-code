'use strict';

// The commands the panel runs itself, in the order the composer lists them when
// a prompt starts with "/". handleInput in src/extension.js runs each of them;
// test/slash-commands.test.js keeps the two lists the same. Commands of the
// native terminal (/save, /switch, …) are left out: the panel only says that
// they need the terminal.
const SLASH_COMMANDS = Object.freeze([
    ['/status', 'Show the model, its state and the project folder'],
    ['/diff', 'Review the files the last turn changed'],
    ['/file', 'Attach files from your Mac'],
    ['/commit', 'Commit the files of the last turn'],
    ['/rewind', 'Take the files back to the start of an earlier turn'],
    ['/clear', 'Start the session again with an empty chat'],
    ['/reset', 'Close this session and restart the model'],
    ['/help', 'List the commands']
]);

module.exports = { SLASH_COMMANDS };

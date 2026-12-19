'use strict';

// Permission requests from the companion agent. They only reach the panel in
// Full access, whose confirmation already names writes, the network and Chrome:
// what that confirmation covers is answered without asking a second time, so a
// turn left alone does not stop at a question nobody is there to answer.
// Any other kind asks, one request at a time. "Allow for this session" answers
// the current request and keeps the answer for later requests of the same kind.
// It lasts until the model stops, so a restart asks again.

const BROWSER = 'browser.start';

/** The kinds the Full access confirmation names. @param {string} kind */
const grantedByFullAccess = kind => kind === BROWSER;

/**
 * The options for one request, in the order VS Code shows them: the safe
 * answer first. The session option only appears when that kind is not allowed
 * for the session yet, so the list never grows.
 * @param {boolean} remembered
 * @returns {{key:string,allow:boolean,remember:boolean}[]}
 */
function choices(remembered) {
    const list = [
        { key: 'Deny', allow: false, remember: false },
        { key: 'Allow', allow: true, remember: false }
    ];
    if (!remembered) list.push({ key: 'Allow for this session', allow: true, remember: true });
    return list;
}

/**
 * What the panel remembers for one model run: the kinds the user allowed for
 * the session. Cleared when the model stops, so a restart asks again.
 */
class AllowedKinds {
    constructor() { this.allowed = new Set(); }
    remembered(kind) { return this.allowed.has(kind); }
    remember(kind) { this.allowed.add(kind); return kind; }
    clear() { this.allowed.clear(); }
    get kinds() { return [...this.allowed].sort(); }
}

module.exports = { choices, grantedByFullAccess, AllowedKinds, BROWSER };

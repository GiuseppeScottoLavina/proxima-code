'use strict';

// Permission requests from the companion agent. The panel answers one request
// at a time, which is right for a first approval but noisy for a long research
// turn that asks for the same thing again. "Allow for this session" answers the
// current request and keeps the answer for later requests of the same kind.
// It lasts until the model stops, so a restart asks again.

const BROWSER = 'browser.start';

/**
 * The options for one request, in the order VS Code shows them: the safe
 * answer first. The session option only appears when that kind is not allowed
 * for the session yet, so the list never grows.
 * @param {string} kind @param {boolean} remembered
 * @returns {{key:string,allow:boolean,remember:boolean}[]}
 */
function choices(kind, remembered) {
    const browser = kind === BROWSER;
    const list = [
        { key: 'Deny', allow: false, remember: false },
        { key: browser ? 'Allow Chrome' : 'Allow', allow: true, remember: false }
    ];
    if (!remembered) list.push({
        key: browser ? 'Allow Chrome for this session' : 'Allow for this session',
        allow: true, remember: true
    });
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

module.exports = { choices, AllowedKinds, BROWSER };

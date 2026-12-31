'use strict';
// The messages written while the model works. They stay here, where they can
// still be changed, until the moment the model takes them: after the tools of a
// round, or when the turn is over. Whatever stops the work holds the ones that
// were waiting: they leave again when their user says so, never by themselves.

const { splitBlock } = require('./attachments');
const { SLASH_COMMANDS } = require('./slash-commands');

const PREVIEW = 240;
const isCommand = text => SLASH_COMMANDS.some(([name]) => name === text.trim());

/** Several messages in one prompt, in the words the agent uses for its own queue. */
const joined = texts => texts.length === 1 ? texts[0]
    : texts.map((text, index) => 'Queued user message ' + (index + 1) + ':\n' + text).join('\n\n');

/** @typedef {{id:number, text:string, held:boolean, now:boolean, leaving:boolean}} Queued */
class MessageQueue {
    /** @param {() => void} [changed] called after every change */
    constructor(changed = () => {}) {
        /** @type {Queued[]} */
        this.items = [];
        this.changed = changed;
        this.lastId = 0;
        // Where a message taken back to be edited was: before this one.
        this.place = undefined;
    }

    /** The messages of an earlier session of VS Code. They wait for their user. */
    load(saved) {
        if (!Array.isArray(saved)) return;
        this.items = saved.filter(text => typeof text === 'string' && text.trim())
            .map(text => ({ id: ++this.lastId, text, held: true, now: false, leaving: false }));
    }

    texts() { return this.items.map(item => item.text); }

    find(id) { return this.items.find(item => item.id === id); }

    /** @param {string} text @param {boolean} [now] whether it goes before the others */
    add(text, now = false) {
        const item = { id: ++this.lastId, text, held: false, now, leaving: false };
        const before = this.place === undefined ? -1 : this.items.findIndex(other => other.id === this.place);
        this.place = undefined;
        this.items.splice(now ? 0 : before < 0 ? this.items.length : before, 0, item);
        this.changed();
        return item;
    }

    /** Out of the queue, back to its user. Undefined when it already left. */
    take(id) {
        const at = this.items.findIndex(item => item.id === id && !item.leaving);
        if (at < 0) return undefined;
        const [item] = this.items.splice(at, 1);
        this.place = this.items[at]?.id;
        this.changed();
        return item;
    }

    remove(id) {
        const kept = this.items.filter(item => item.id !== id || item.leaving);
        if (kept.length === this.items.length) return false;
        this.items = kept;
        this.changed();
        return true;
    }

    /** This one goes before the others, as soon as the model can take it. */
    first(id) {
        const item = this.find(id);
        if (!item || item.leaving) return undefined;
        Object.assign(item, { now: true, held: false });
        this.items = [item, ...this.items.filter(other => other !== item)];
        this.changed();
        return item;
    }

    /** The work stopped: whoever still waits here goes on waiting. */
    hold() {
        const free = this.items.filter(item => !item.held && !item.leaving);
        for (const item of free) Object.assign(item, { held: true, now: false });
        if (free.length) this.changed();
    }

    resume() {
        for (const item of this.items) item.held = false;
        this.changed();
    }

    /**
     * What the model gets next: a message sent before the others goes alone, a
     * command of the panel too, and the rest goes together in its order.
     * @param {boolean} [commands] whether a command can run now
     * @returns {Queued[]}
     */
    next(commands = false) {
        if (this.items.some(item => item.leaving)) return [];
        const waiting = this.items.filter(item => !item.held);
        if (!waiting.length) return [];
        if (isCommand(waiting[0].text)) return commands ? [waiting[0]] : [];
        if (waiting[0].now) return [waiting[0]];
        const stop = waiting.findIndex(item => isCommand(item.text));
        return stop < 0 ? waiting : waiting.slice(0, stop);
    }

    /** On their way to the model: their user cannot change them any more. */
    leave(items) {
        for (const item of items) item.leaving = true;
        this.changed();
    }

    /** The model did not take them: they are back, and held. */
    back() {
        const items = this.items.filter(item => item.leaving);
        for (const item of items) Object.assign(item, { held: true, now: false, leaving: false });
        if (items.length) this.changed();
    }

    /** The model has the messages that were leaving. */
    left() {
        const gone = this.items.filter(item => item.leaving);
        this.items = this.items.filter(item => !item.leaving);
        if (gone.length) this.changed();
        return gone;
    }

    /** The rows of the panel: enough to recognize a message, not all of it. */
    view() {
        return this.items.map(({ id, text, held, now, leaving }) => {
            const { display, images, files } = splitBlock(text);
            const name = [...images, ...files][0]?.split('/').pop() || '';
            return { id, text: (display.replace(/\s+/g, ' ').trim() || name).slice(0, PREVIEW),
                attached: images.length + files.length, held, now, leaving };
        });
    }
}

module.exports = { MessageQueue, isCommand, joined };

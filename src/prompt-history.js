'use strict';

// Newest-first prompt recall bounded by count and total characters.
class PromptHistory {
    constructor({ maxItems = 100, maxChars = 1024 * 1024, maxPrompt = 250000 } = {}) {
        /** @type {string[]} Mutated in place; callers may keep a reference. */
        this.items = [];
        this.chars = 0;
        this.maxItems = maxItems;
        this.maxChars = maxChars;
        this.maxPrompt = maxPrompt;
    }

    remember(text) {
        if (typeof text !== 'string' || !text.trim() || text.length > this.maxPrompt || this.items[0] === text) return;
        this.items.unshift(text);
        this.chars += text.length;
        while (this.items.length > this.maxItems || this.chars > this.maxChars) this.chars -= this.items.pop().length;
    }

    /** Take away the prompts `gone` says yes to. @param {(text:string)=>boolean} gone @returns {boolean} whether one went */
    forget(gone) {
        const kept = this.items.filter(text => !gone(text));
        if (kept.length === this.items.length) return false;
        this.items.splice(0, this.items.length, ...kept);
        this.chars = kept.reduce((sum, text) => sum + text.length, 0);
        return true;
    }

    // Saved lists are newest first; replay them oldest first.
    load(saved) {
        for (const text of [...saved].reverse()) this.remember(text);
    }
}

module.exports = { PromptHistory };

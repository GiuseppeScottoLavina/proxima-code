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

    // Saved lists are newest first; replay them oldest first.
    load(saved) {
        for (const text of [...saved].reverse()) this.remember(text);
    }
}

module.exports = { PromptHistory };

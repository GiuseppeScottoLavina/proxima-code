'use strict';
// The panel draws a frame for each message it gets, and while the model writes
// every frame is GPU time taken from it. Words therefore leave in small groups,
// eight times a second, and the speed twice. Any other message goes at once,
// after what was waiting, so the order never changes.

const TEXT_MS = 120, USAGE_MS = 500;

class Outbox {
    /** @param {(message:object)=>void} send */
    constructor(send, now = () => performance.now()) {
        this.send = send; this.now = now;
        this.text = this.usage = this.timer = undefined;
        this.sentText = this.sentUsage = -Infinity;
    }

    post(message) {
        if (message.type === 'append' && message.role === 'assistant') {
            if (this.text && this.text.id !== message.id) this.flush();
            this.text = this.text ? { ...message, text: this.text.text + message.text } : message;
            this.wait();
        } else if (message.type === 'usage') {
            this.usage = message;
            this.wait();
        } else {
            this.flush();
            this.send(message);
        }
    }

    // The first word after a pause leaves at once: nobody waits for a timer.
    wait() {
        clearTimeout(this.timer);
        this.timer = undefined;
        const now = this.now();
        const textLeft = this.sentText + TEXT_MS - now, usageLeft = this.sentUsage + USAGE_MS - now;
        if (this.text && textLeft <= 0) this.sendText();
        if (this.usage && usageLeft <= 0) this.sendUsage();
        const left = Math.min(this.text ? textLeft : Infinity, this.usage ? usageLeft : Infinity);
        if (left < Infinity) this.timer = setTimeout(() => this.wait(), Math.ceil(left));
    }

    sendText() {
        const { text } = this;
        this.text = undefined; this.sentText = this.now();
        this.send(text);
    }

    sendUsage() {
        const { usage } = this;
        this.usage = undefined; this.sentUsage = this.now();
        this.send(usage);
    }

    flush() {
        clearTimeout(this.timer);
        this.timer = undefined;
        if (this.text) this.sendText();
        if (this.usage) this.sendUsage();
    }

    dispose() { clearTimeout(this.timer); this.text = this.usage = this.timer = undefined; }
}

module.exports = { Outbox, TEXT_MS, USAGE_MS };

'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

class RenderCache {
    constructor() {
        this.directory = undefined;
        this.pending = Promise.resolve();
    }

    run(action) {
        const operation = this.pending.then(action);
        this.pending = operation.catch(()=>{});
        return operation;
    }

    reset() {
        return this.run(async()=>{
            if (!this.directory) return;
            await fs.rm(this.directory,{recursive:true,force:true});
            this.directory = undefined;
        });
    }

    store(id, html) {
        return this.run(async()=>{
            if (!this.directory) this.directory = await fs.mkdtemp(path.join(os.tmpdir(),'proxima-render-'));
            await fs.writeFile(path.join(this.directory,id),html,{mode:0o600});
        });
    }

    read(id) {
        return this.run(async()=>{
            if (!this.directory) throw Error('Render cache unavailable');
            return fs.readFile(path.join(this.directory,id),'utf8');
        });
    }
}

module.exports = {RenderCache};

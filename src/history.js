'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function loadHistory(dir, legacy) {
    const byId = new Map(legacy.map(chat=>[chat.id,chat]));
    if (dir && fs.existsSync(dir)) {
        for (const name of fs.readdirSync(dir)) {
            if (!name.endsWith('.json') || !uuid.test(name.slice(0,-5))) continue;
            try {
                const chat=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
                if (chat.id===name.slice(0,-5) && Array.isArray(chat.messages) &&
                    chat.time >= (byId.get(chat.id)?.time || 0)) byId.set(chat.id,chat);
            } catch (e) { if (!(e instanceof SyntaxError) && e.code!=='ENOENT') throw e; }
        }
    }
    // Earlier versions stamped a chat with the current time whenever it was
    // opened. A message file changes only when the message grows, so its
    // modification time gives the real last activity.
    if (dir) for (const chat of byId.values()) {
        let last = 0;
        for (const message of chat.messages || []) {
            if (!message.bytes) continue;
            try { last = Math.max(last, fs.statSync(messagePath(dir,chat.id,message.id)).mtimeMs); } catch {}
        }
        if (last && last < chat.time) chat.time = Math.round(last);
    }
    return [...byId.values()].sort((a,b)=>b.time-a.time).slice(0,30);
}

function messagePath(dir, id, messageId) {
    if (!uuid.test(id) || !Number.isSafeInteger(messageId) || messageId < 0)
        throw Error('Invalid message ID.');
    return path.join(dir,id+'.blocks',messageId+'.txt');
}

function messageText(dir, id, message) {
    if (!message.bytes) return message.text || '';
    const fd = fs.openSync(messagePath(dir,id,message.id),'r');
    try {
        if (!Number.isSafeInteger(message.bytes) || message.bytes < 0 ||
            fs.fstatSync(fd).size < message.bytes) throw Error('Saved transcript block is incomplete.');
        const bytes = Buffer.alloc(message.bytes);
        let offset = 0;
        while (offset < bytes.length) {
            const count = fs.readSync(fd,bytes,offset,bytes.length-offset,offset);
            if (!count) throw Error('Saved transcript block is incomplete.');
            offset += count;
        }
        return bytes.toString('utf8') + (message.text || '');
    } finally { fs.closeSync(fd); }
}

function checkpoint(dir, chat) {
    if (!uuid.test(chat.id)) throw Error('Invalid conversation ID.');
    fs.mkdirSync(path.join(dir,chat.id+'.blocks'),{recursive:true,mode:0o700});
    const messages = chat.messages.map(message=>{
        const bytes = message.bytes || 0;
        if (!message.text) return {id:message.id,role:message.role,bytes};
        const addition = Buffer.from(message.text);
        const filename = messagePath(dir,chat.id,message.id);
        const fd = fs.openSync(filename,fs.constants.O_CREAT | fs.constants.O_WRONLY,0o600);
        try {
            if (fs.fstatSync(fd).size < bytes) throw Error('Saved transcript block is incomplete.');
            fs.ftruncateSync(fd,bytes);
            let offset=0;
            while (offset<addition.length) offset+=fs.writeSync(fd,addition,offset,addition.length-offset,bytes+offset);
        } finally { fs.closeSync(fd); }
        return {id:message.id,role:message.role,bytes:bytes+addition.length};
    });
    const tmp=path.join(dir,'.'+randomUUID()+'.tmp');
    try {
        fs.writeFileSync(tmp,JSON.stringify({...chat,messages}),{mode:0o600,flag:'wx'});
        fs.renameSync(tmp,path.join(dir,chat.id+'.json'));
    } finally {fs.rmSync(tmp,{force:true});}
    return messages;
}

/**
 * Change the title of a saved chat without touching its messages. The
 * checkpoint file is what wins when VS Code starts again, so a rename that only
 * updates the list in memory comes back as the old title after a restart.
 * @returns {boolean} false when that chat has no file yet
 */
function renameCheckpoint(dir, id, title, named) {
    if (!dir || !uuid.test(id)) return false;
    const file = path.join(dir, id + '.json');
    let chat;
    try { chat = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return false; throw e; }
    if (chat.id !== id || !Array.isArray(chat.messages)) return false;
    const tmp = path.join(dir, '.' + randomUUID() + '.tmp');
    try {
        fs.writeFileSync(tmp, JSON.stringify({ ...chat, title, named: named ? true : undefined }), { mode: 0o600, flag: 'wx' });
        fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
    return true;
}

function removeCheckpoint(dir,id) {
    if (!uuid.test(id)) return;
    fs.rmSync(path.join(dir,id+'.json'),{force:true});
    fs.rmSync(path.join(dir,id+'.blocks'),{recursive:true,force:true});
}
/**
 * The context a saved chat was left with, for the ring to show before the model
 * runs again. The number only means something for the native session it was
 * measured with, so a chat without one, or a file saved by an older version that
 * never recorded it, has nothing to show.
 * @returns {{used:number,capacity:number}|undefined}
 */
function savedContext(chat) {
    const context = chat?.context;
    if (!context || !/^[a-f0-9]{40}$/.test(chat.nativeSession || '')) return undefined;
    const { used, capacity } = context;
    if (!Number.isFinite(used) || used < 0 || !Number.isFinite(capacity) || capacity <= 0) return undefined;
    return { used, capacity };
}

function recentTranscript(messages, maxBytes = 6000, read = message=>message.text) {
    const tail = [];
    let remaining = maxBytes;
    for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
        const message = messages[i];
        const {role} = message;
        if (role === 'system') continue;
        const text = read(message);
        if (!text) continue;
        const line = Buffer.from(role + ': ' + text + '\n');
        let start = Math.max(0, line.length - remaining);
        while (start < line.length && (line[start] & 0xc0) === 0x80) start++;
        tail.push(line.toString('utf8',start));
        remaining -= line.length;
    }
    return tail.reverse().join('').trimEnd();
}
/**
 * What the agent saved of a chat: the session on the disk, how many messages of
 * the chat it covers, the context it was left with and the session mode the
 * model was last told. The chat can go on after the save, so the messages that
 * follow are the ones the model has to be told again. A file of an older
 * version has only the session, which then covered the whole chat.
 * @returns {{sha:string, count:number, usage?:{used:number,capacity:number}, told?:string}|undefined}
 */
function savedMemory(chat) {
    const sha = chat?.nativeSession;
    if (!/^[a-f0-9]{40}$/.test(sha || '')) return undefined;
    const total = (chat.messages || []).length, count = chat.nativeMessages;
    return {
        sha, usage: savedContext(chat),
        count: Number.isSafeInteger(count) && count >= 0 && count <= total ? count : total,
        told: typeof chat.nativeMode === 'string' ? chat.nativeMode : undefined
    };
}

/**
 * Put a saved chat in the history, newest activity first. Opening or
 * switching chats saves them too, so an unchanged chat keeps the time of its
 * last message instead of jumping to the top.
 */
function placeChat(history, current, previous) {
    const signature = chat => chat.messages.map(m => m.id + ':' + (m.bytes ?? String(m.text || '').length)).join(',');
    if (previous && signature(previous) === signature(current)) current.time = previous.time;
    if (previous) history.splice(history.indexOf(previous), 1);
    const at = history.findIndex(h => h.time <= current.time);
    history.splice(at < 0 ? history.length : at, 0, current);
}

module.exports={loadHistory,checkpoint,recentTranscript,messageText,removeCheckpoint,placeChat,renameCheckpoint,savedContext,savedMemory};

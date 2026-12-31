'use strict';

(() => {
    const host = acquireVsCodeApi();
    const language = document.documentElement.lang;
    const catalog = JSON.parse(document.body.dataset.translations || '{}');
    const t = text => Object.hasOwn(catalog,text) ? catalog[text] : text;
    const $ = id => document.getElementById(id);
    const el = (tag, className) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        return node;
    };
    const names = {qwen: 'Qwen3.8 Flash Next', deepseek: 'DeepSeek V4 Flash', mistral: 'Mistral 5 Nano'};
    const shortNames = {mistral: 'Nano', qwen: 'Qwen', deepseek: 'DeepSeek'};
    const phases = {
        stopped: t('Session stopped'), loading: t('Loading model'), ready: t('Ready'),
        busy: t('Working'), stopping: t('Stopping'), error: t('Error'), terminal: t('Native terminal open')
    };
    const records = new Map();
    const stored = host.getState() || {};
    const draft = $('draft');
    const conversation = $('conversation');
    let state = {phase: 'stopped'};
    // The settings of each profile that the model menu shows, from the host.
    let profiles = {};
    let system, setup = {agent:true, models:{}};
    let configured = 'qwen';
    let preferred = null;
    let sentDraft = null;
    let outgoing = null;
    // The messages the host keeps until the model takes them.
    let queued = [];
    const svg = path => '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+path+'"/></svg>';
    // An attachment is a file the model can open: a path the user chose with
    // the + button or dropped from the Explorer, or a copy Proxima saved for a
    // screenshot from the clipboard or a file dragged from the Finder. The
    // webview never knows where a pasted file came from, so its bytes go to the
    // host and the path comes back.
    const PER_MESSAGE = 10;
    const baseName = path => String(path).split('/').pop();
    const looksLikeImage = path => /\.(png|jpe?g|jpeg|gif|webp|heic|heif|tiff?|bmp)$/i.test(path);
    const ICON_FILE = svg('M13 3v5h5 M13 3H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9z');
    const ICON_IMAGE = svg('M4 5h16v14H4z M4 15l4.5-4.5L12 14l3-3 5 5');
    const ICON_SPINNER = svg('M12 4a8 8 0 0 1 8 8');
    let attachments = (Array.isArray(stored.attachments) ? stored.attachments : [])
        .filter(item => item && item.path && !item.saving)
        .map(item => ({ path: item.path, name: item.name || baseName(item.path), image: !!item.image,
            uri: item.uri || '', copy: !!item.copy, size: Number(item.size) || 0 }));
    let saving = 0, saveToken = 0, pathsChecked = false;
    // Whether the model can see images. While one runs the answer is how it was
    // started, not what a setting says about it now; with nothing running it is
    // the answer for the profile the selector is on, which is where the next
    // message would go.
    const activeModel = () => ['ready','busy','loading','stopping'].includes(state.phase)
        ? state.model : (preferred || configured || state.model);
    const visionFor = () => {
        const map = state.visionBy, key = activeModel();
        if (!map) return state.vision;
        return Object.hasOwn(map, key) ? Boolean(map[key]) : state.vision;
    };
    const blindModel = () => visionFor() === false;
    // Qwen has its encoder on the disk, but its switch is off.
    const imagesOff = () => Boolean(state.visionOff) && activeModel() === 'qwen';
    // What a file is, said by the colour of its badge: code, data, writing,
    // archives. The badge itself carries the extension.
    const FAMILIES = {
        code: /^(js|mjs|cjs|jsx|ts|tsx|py|c|h|cc|cpp|hpp|m|mm|metal|swift|rs|go|java|kt|rb|php|sh|zsh|lua|sql|html|css|scss|vue|svelte)$/,
        data: /^(json|jsonl|ya?ml|toml|xml|csv|tsv|xlsx?|numbers|db|sqlite|ini|env|lock|plist)$/,
        text: /^(md|txt|pdf|docx?|pages|rtf|log|tex|pptx?|key)$/,
        pack: /^(zip|gz|tgz|tar|7z|rar|dmg|pkg|gguf|bin|vsix)$/
    };
    const extensionOf = name => (/[^.]\.([a-z0-9]{1,8})$/i.exec(name)?.[1] || '').toLowerCase();
    const familyOf = extension => Object.keys(FAMILIES).find(family => FAMILIES[family].test(extension)) || 'other';
    const fileSize = bytes => {
        const [value, unit] = bytes < 1000 ? [bytes, 'B'] : bytes < 1e6 ? [bytes / 1e3, 'KB'] : bytes < 1e9 ? [bytes / 1e6, 'MB'] : [bytes / 1e9, 'GB'];
        return value.toLocaleString(language, { maximumFractionDigits: value < 10 && unit !== 'B' ? 1 : 0 }) + ' ' + unit;
    };
    /** The folder that tells two files of the same name apart. A copy of ours
        has none worth reading. */
    function folderOf(item) {
        const path = String(item.path || '');
        if (item.copy || /\/attachments\/[0-9a-f]{8}\//.test(path)) return '';
        const folder = path.slice(0, path.lastIndexOf('/')), root = state.cwd;
        if (root && folder === root) return '';
        if (root && folder.startsWith(root + '/')) return folder.slice(root.length + 1);
        return folder.split('/').pop();
    }
    /** A long name gives way in its middle: its end tells it from the others. */
    function fileName(name) {
        const box = el('span', 'chip-name'), head = el('span'), tail = el('span');
        const at = name.length > 16 ? name.length - Math.min(9, extensionOf(name).length + 4) : name.length;
        head.textContent = name.slice(0, at); tail.textContent = name.slice(at);
        box.append(head, tail);
        return box;
    }
    /**
     * One file, the same in the composer and in the message it was sent with: a
     * picture is a square of itself and opens in the viewer, any other file is a
     * card with its type, its name and where it is, and opens in the editor.
     */
    function fileTile(item, pictures) {
        const tile = el('span', 'chip');
        tile.dataset.kind = item.image ? 'image' : 'file';
        tile.dataset.tip = [item.name, item.size ? fileSize(item.size) : '', item.copy ? '' : item.path].filter(Boolean).join('\n');
        const open = el('button', 'chip-open');
        open.type = 'button';
        open.disabled = !item.path;
        const name = fileName(item.name);
        if (item.image && item.uri) {
            open.classList.add('chip-thumb');
            const picture = document.createElement('img');
            picture.src = item.uri; picture.alt = ''; picture.draggable = false;
            name.classList.add('sr-only');
            open.append(picture, name);
            open.setAttribute('aria-label', t('Look at ') + item.name);
            open.onclick = () => showPicture(pictures().filter(other => other.image && other.uri), item, open);
        } else {
            const extension = extensionOf(item.name), badge = el('span', 'chip-icon');
            badge.dataset.family = item.image ? 'image' : familyOf(extension);
            badge.setAttribute('aria-hidden', 'true');
            if (item.image || !extension || extension.length > 5) badge.innerHTML = item.image ? ICON_IMAGE : ICON_FILE;
            else badge.textContent = extension;
            const text = el('span', 'chip-text'), meta = el('span', 'chip-meta');
            meta.textContent = [item.size ? fileSize(item.size) : '', folderOf(item)].filter(Boolean).join(' · ');
            text.append(name);
            if (meta.textContent) text.append(meta);
            open.append(badge, text);
            open.setAttribute('aria-label', t('Open ') + item.name + ' ' + t('in the editor'));
            open.onclick = () => post('openAttachment', { path: item.path });
        }
        tile.append(open);
        return tile;
    }
    /** The files of a message, above its bubble. */
    function messageFiles(entries) {
        const row = el('div', 'message-files');
        row.dataset.count = entries.length;
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', t('Attachments'));
        row.append(...entries.map(entry => fileTile(entry, () => entries)));
        return row;
    }
    // The picture, as large as the panel allows. It grows out of the square it
    // was opened from; the arrows go through the pictures of the same message.
    function showPicture(pictures, item, from) {
        let at = Math.max(0, pictures.indexOf(item));
        const viewer = el('dialog', 'viewer'), picture = document.createElement('img'), bar = el('div', 'viewer-bar');
        const name = el('span', 'viewer-name'), count = el('span', 'viewer-count');
        const control = (label, path, act) => {
            const b = el('button', 'viewer-button');
            b.type = 'button'; b.innerHTML = svg(path); b.title = label; b.setAttribute('aria-label', label);
            b.addEventListener('click', act);
            return b;
        };
        const draw = () => {
            const now = pictures[at];
            picture.src = now.uri; picture.alt = now.name;
            name.textContent = now.name;
            count.textContent = pictures.length > 1 ? (at + 1) + ' / ' + pictures.length : '';
            viewer.setAttribute('aria-label', now.name);
        };
        const step = by => {
            if (pictures.length < 2) return;
            at = (at + by + pictures.length) % pictures.length;
            draw();
            if (canAnimate()) picture.animate([{opacity:0, translate:by * 14 + 'px 0'}, {opacity:1, translate:'0 0'}], {duration:180, easing:EASE, id:'nova-picture'});
        };
        const previous = control(t('Previous picture'), 'M15 5l-7 7 7 7', () => step(-1)), next = control(t('Next picture'), 'M9 5l7 7-7 7', () => step(1));
        previous.classList.add('viewer-previous'); next.classList.add('viewer-next');
        previous.hidden = next.hidden = pictures.length < 2;
        count.setAttribute('aria-live', 'polite');
        bar.append(name, count, control(t('Open in the editor'), 'M14 4h6v6 M20 4l-8 8 M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4',
            () => { post('openAttachment', { path: pictures[at].path }); viewer.close(); }),
            control(t('Close'), 'M6 6l12 12 M18 6L6 18', () => viewer.close()));
        viewer.append(picture, previous, next, bar);
        // The keys are the viewer's while it is open, and Escape closes it alone.
        viewer.addEventListener('keydown', event => {
            event.stopPropagation();
            if (event.key === 'ArrowLeft') step(-1); else if (event.key === 'ArrowRight') step(1);
        });
        viewer.addEventListener('click', event => { if (event.target === viewer) viewer.close(); });
        viewer.addEventListener('close', () => { viewer.remove(); if (from.isConnected) from.focus(); });
        draw();
        viewer.tabIndex = -1;
        document.body.append(viewer);
        viewer.showModal();
        viewer.focus();
        if (canAnimate()) {
            const start = from.getBoundingClientRect(), x = start.x + start.width / 2 - innerWidth / 2, y = start.y + start.height / 2 - innerHeight / 2;
            picture.animate([{translate:x + 'px ' + y + 'px', scale:'.2', opacity:.4}, {translate:'0 0', scale:'1', opacity:1}], {duration:260, easing:EASE, id:'nova-viewer'});
            viewer.animate([{backgroundColor:'transparent'}, {}], {duration:200, easing:EASE, id:'nova-viewer'});
        }
    }
    const drawnAttachments = new WeakSet(attachments);
    let removedAll = null, removedTimer;
    const changedAttachments = () => { drawAttachments(); persist(); refreshControls(); };
    function forgetRemoved() { clearTimeout(removedTimer); removedAll = null; }
    /** What the tray holds, once there is more than a glance can count, and
        what the model cannot do with it. */
    function trayHead(blind) {
        const images = attachments.filter(item => item.image).length, files = attachments.length - images;
        if (!removedAll && attachments.length < 3 && !(blind && images)) return null;
        const head = el('div', 'tray-head'), text = el('span', 'tray-text');
        head.append(text);
        const action = (label, act) => {
            const b = el('button', 'link tray-action');
            b.type = 'button'; b.textContent = label; b.addEventListener('click', act);
            head.append(b);
        };
        if (removedAll) {
            text.textContent = t('Attachments removed');
            action(t('Undo'), () => { attachments = removedAll; forgetRemoved(); changedAttachments(); draft.focus(); });
            return head;
        }
        if (blind && images) {
            head.dataset.blind = 'true';
            const off = imagesOff();
            text.textContent = off ? t('Image input is off for Qwen: it gets the path, not the picture.')
                : t('This model cannot see images: it gets the path, not the picture.');
            if (off) action(t('Turn it on'), () => $('tune').click());
        }
        else {
            const size = attachments.reduce((sum, item) => sum + (item.size || 0), 0);
            text.textContent = [images ? images + ' ' + t(images === 1 ? 'picture' : 'pictures') : '', files ? files + ' ' + t(files === 1 ? 'file' : 'files') : '',
                size ? fileSize(size) : ''].filter(Boolean).join(' · ');
        }
        if (attachments.length > 2) action(t('Remove all'), () => {
            // A file still on its way has nothing to come back to.
            const kept = attachments.filter(item => item.path);
            forgetRemoved();
            attachments = []; removedAll = kept.length ? kept : null;
            removedTimer = setTimeout(() => { forgetRemoved(); drawAttachments(); }, 8000);
            changedAttachments(); announce(t('Attachments removed')); draft.focus();
        });
        return head;
    }
    function trayEdges(row) {
        const left = row.scrollLeft > 4, right = row.scrollLeft < row.scrollWidth - row.clientWidth - 4;
        row.dataset.more = left && right ? 'both' : left ? 'left' : right ? 'right' : '';
    }
    function drawAttachments() {
        const box = $('attachments');
        if (attachments.length) forgetRemoved();
        const scrolled = box.querySelector('.tray-row')?.scrollLeft || 0;
        const blind = blindModel(), head = trayHead(blind);
        box.replaceChildren();
        box.hidden = !attachments.length && !head;
        if (head) box.append(head);
        if (!attachments.length) return;
        // One row, whatever the number, so the composer keeps its height:
        // pictures first, as the model gets them, and what does not fit is one
        // scroll away behind an edge that fades.
        const row = el('div', 'tray-row'), fresh = [];
        box.append(row);
        const sorted = [...attachments.filter(item => item.image), ...attachments.filter(item => !item.image)];
        for (const item of sorted) {
            const chip = fileTile(item, () => sorted);
            if (item.saving) {
                chip.dataset.saving = 'true';
                const state = el('span', 'chip-state');
                state.innerHTML = ICON_SPINNER;
                const said = el('span', 'sr-only'); said.textContent = t('Saving…');
                state.append(said);
                chip.append(state);
            }
            if (item.image && blind) chip.dataset.blind = 'true';
            const remove = el('button', 'chip-remove');
            remove.type = 'button';
            remove.innerHTML = '<svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 2l6 6M8 2l-6 6"/></svg>';
            remove.title = t('Remove');
            remove.setAttribute('aria-label', t('Remove attachment ') + item.name);
            remove.onclick = () => {
                const place = [...row.children].indexOf(chip);
                const places = new Map([...row.children].map(node => [node.dataset.key, node.getBoundingClientRect().x]));
                attachments = attachments.filter(other => other !== item);
                changedAttachments();
                announce(t('Attachment removed: ') + item.name);
                // The next file takes the place, and the keyboard goes on from there.
                const now = [...$('attachments').querySelectorAll('.chip')];
                (now[Math.min(place, now.length - 1)]?.querySelector('.chip-remove') || draft).focus({ preventScroll: true });
                if (canAnimate()) for (const node of now) {
                    const by = places.get(node.dataset.key) - node.getBoundingClientRect().x;
                    if (Math.abs(by) > 1) node.animate([{translate:by + 'px 0'}, {translate:'0 0'}], {duration:220, easing:EASE, id:'nova-close-up'});
                }
            };
            chip.dataset.key = item.path || String(item.id);
            chip.append(remove);
            row.append(chip);
            if (!drawnAttachments.has(item)) { drawnAttachments.add(item); fresh.push(chip); }
        }
        row.scrollLeft = scrolled;
        row.addEventListener('scroll', () => trayEdges(row), { passive: true });
        // An ordinary wheel goes along the row while the row has room to give.
        row.addEventListener('wheel', event => {
            if (event.deltaX || event.shiftKey || event.ctrlKey) return;
            const before = row.scrollLeft;
            row.scrollLeft = before + event.deltaY;
            if (row.scrollLeft !== before) event.preventDefault();
        }, { passive: false });
        fresh[0]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        trayEdges(row);
        if (fresh.length && canAnimate()) fresh.forEach((chip, index) => chip.animate([{opacity:0, scale:'.86', translate:'0 6px'}, {opacity:1, scale:'1', translate:'0 0'}],
            {id:'nova-attachment', duration:220, delay:index * 30, fill:'backwards', easing:EASE}));
    }
    new ResizeObserver(() => { const row = $('attachments').querySelector('.tray-row'); if (row) trayEdges(row); }).observe($('attachments'));
    /**
     * The chips for files the host answered with. `dropped` is how many of the
     * files the host already threw away for the limit before answering: it cut
     * the list to what the message has place for, and a file that went out of
     * the message without a word is a file the user thinks he sent.
     */
    function addItems(items, dropped) {
        const fresh = items.filter(item => item.path && !attachments.some(other => other.path === item.path));
        const room = Math.max(0, PER_MESSAGE - attachments.length);
        const taken = fresh.slice(0, room);
        attachments.push(...taken.map(item => ({ path: item.path, name: item.name || baseName(item.path),
            image: item.image ?? looksLikeImage(item.path), uri: item.uri || '', copy: !!item.copy, size: Number(item.size) || 0 })));
        drawAttachments(); refreshControls(); persist();
        if (dropped || taken.length < fresh.length) notice(t('A message carries at most 10 attachments.'));
    }
    function attachmentBlock() {
        const ready = attachments.filter(item => item.path);
        const images = ready.filter(item => item.image), files = ready.filter(item => !item.image);
        const blind = blindModel() && images.length;
        const lines = [];
        if (ready.some(item => item.copy)) lines.push('Attached copies: Proxima saved these in its own folder; the originals are elsewhere on this Mac.');
        if (images.length) {
            lines.push(blind ? 'Attached images (this model cannot see images, so do not describe them):'
                : 'Attached images (open each one with view_image before answering):');
            lines.push(...images.map(item => JSON.stringify(item.path)));
        }
        if (files.length) {
            if (images.length) lines.push('');
            lines.push('Attached local files (read from disk):', ...files.map(item => JSON.stringify(item.path)));
        }
        return lines.join('\n');
    }
    drawAttachments();
    let lastId;
    let maxResponseCharacters = 0;
    let followScroll = true;
    let scrollTicket = 0;

    const post = (type, fields = {}) => host.postMessage({type, ...fields});
    const button = (id, fn) => $(id).addEventListener('click', fn);
    function persist() {
        host.setState({attachments,draft: draft.value, preferred, tools: $('tools').open, review: changesOpen});
    }
    draft.value = typeof stored.draft === 'string' ? stored.draft.slice(0, 250000) : '';
    preferred = Object.hasOwn(names, stored.preferred) ? stored.preferred : null;
    $('tools').open = !!stored.tools;
    let changesOpen = !!stored.review;
    function setChangesOpen(open) {
        changesOpen = open;
        $('changes-toggle').setAttribute('aria-expanded', String(open));
        $('change-list').hidden = !open;
        persist();
    }
    setChangesOpen(changesOpen);
    $('changes-toggle').addEventListener('click', () => setChangesOpen(!changesOpen));
    $('tools').addEventListener('toggle', persist);

    let issueKey, dismissedIssue;
    function clearIssue() {
        issueKey = undefined;
        dismissedIssue = undefined;
        $('issue').hidden = true;
    }
    function presentIssue(detail, processError) {
        const key = String(detail || t('Process error'));
        if (key === dismissedIssue || (key === issueKey && !$('issue').hidden)) return;
        issueKey = key;
        const lock = key.match(/another ds4 process is already running(?: \(pid (\d+)\))?/i);
        const full = processError && key.includes('GPU out of memory');
        $('issue-title').textContent = lock ? t('Agent already in use') : full ? t('GPU memory is full') : processError ? t('Session interrupted') : t('Operation failed');
        $('issue-message').textContent = lock
            ? t('Stop the existing ds4 session') + (lock[1] ? ' (PID '+lock[1]+')' : '') + t(', then try again.')
            : full ? t('The model and its context do not fit in the memory macOS gives to the GPU. Lower the context or turn on SSD streaming in Model settings, or close the apps that use the GPU, then try again.')
            : processError ? t('Open Diagnostics for details, then try again.') : key;
        $('issue-retry').hidden = !processError;
        $('issue').hidden = false;
        notice('');
        requestFollow();
    }
    button('issue-close',()=>{dismissedIssue=issueKey;$('issue').hidden=true;});
    button('issue-logs',()=>post('logs'));
    button('issue-retry',()=>requestStart(state.model || configured));
    function notice(text) {
        const atEnd = nearEnd();
        $('notice').textContent = String(text || '').slice(0, 2000);
        $('notice').hidden = !$('notice').textContent;
        if (atEnd) conversation.scrollTop = conversation.scrollHeight;
    }
    function active() {
        return ['ready','loading','busy','stopping'].includes(state.phase);
    }
    const tip = $('hover-tip');
    let hovered;
    function describe(control) {
        if (control.getAttribute('aria-expanded')==='true' && control.closest('footer')) return '';
        const said = control.dataset.tip || control.title || control.getAttribute('aria-label');
        // A tip that repeats a label already in full view only covers the panel.
        return said || (control.scrollWidth > control.clientWidth ? control.textContent.trim() : '');
    }
    function showTip(control) {
        if (!control) return hideTip();
        hovered = control;
        tip.textContent = describe(control);
        tip.hidden = !tip.textContent;
        control.setAttribute('aria-describedby','hover-tip');
        const r = control.getBoundingClientRect();
        tip.style.left = Math.max(4,Math.min(innerWidth-tip.offsetWidth-4,r.left+(r.width-tip.offsetWidth)/2))+'px';
        tip.style.top = (r.top>tip.offsetHeight+8 ? r.top-tip.offsetHeight-5 : r.bottom+5)+'px';
    }
    function hideTip() {
        hovered?.removeAttribute('aria-describedby');
        hovered = null; tip.hidden = true;
    }
    const controlOf = el => el?.closest?.('[data-tip],button,select,summary');
    document.addEventListener('pointerover', e=>{const c=controlOf(e.target);if(c!==hovered){hideTip();if(c)showTip(c);}});
    document.addEventListener('pointerout', e=>{if(controlOf(e.relatedTarget)!==hovered)hideTip();});
    document.addEventListener('focusin', e=>{hideTip();showTip(controlOf(e.target));});
    document.addEventListener('focusout', hideTip);
    document.addEventListener('keydown', e=>{if(e.key==='Escape')hideTip();});
    // Live activity from the extension: kind, optional label and start time.
    let activity, ticker;
    const LIVE = new Set(['loading','saving','waitingSave','prefill','thinking','preparing','tool','results','writing','compacting','finalizing','stopping','opening']);
    // These usually end within a blink, and a name that flashes by tells nothing.
    const BRIEF = new Set(['saving','finalizing']);
    let brief;
    const activityNames = {
        stopping:t('Stopping the turn'), loading:t('Loading model'), saving:t('Saving session'), waitingSave:t('Waiting for the session save'), prefill:t('Reading your request'),
        thinking:t('Thinking'), preparing:t('Preparing'), tool:t('Running'), results:t('Reading the results'), writing:t('Writing the reply'),
        compacting:t('Making room in the context'), finalizing:t('Checking the changed files'), opening:t('Opening a new chat')
    };
    function activityText(a) {
        return a.label && a.kind!=='loading' ? stepText(a.label) : activityNames[a.kind] || '';
    }
    function duration(ms) {
        if (ms < 10000) return (Math.max(0, ms) / 1000).toLocaleString(language, {maximumFractionDigits:1}) + ' s';
        const total = Math.round(ms / 1000);
        if (total < 60) return total + ' s';
        return Math.floor(total / 60) + ' min ' + String(total % 60).padStart(2, '0') + ' s';
    }
    const elapsed = since => duration(Date.now() - since);
    function announce(text) {
        $('announcer').textContent = '';
        setTimeout(() => { $('announcer').textContent = text; }, 50);
    }
    // The step in words: the verb, then the file or the command it works on.
    function doing(a) {
        const info = a.kind==='tool' || a.kind==='preparing' ? toolInfo(a.label || '') : null;
        if (!info) return {verb:activityNames[a.kind] || '', what:''};
        const writing = a.kind==='preparing';
        if (info.job) return {info, verb:info.text, what:info.extra};
        if (info.kind==='term') return {info, mono:true, verb:writing ? t('Preparing') : t('Running'), what:info.command ? commandTitle(info.command) || info.command.split('\n')[0] : t('a command')};
        if (info.kind==='edit') return {info, verb:t('Editing'), what:info.path ? info.text : t('a file')};
        if (info.icon==='search') return {info, verb:info.list ? t('Listing') : t('Searching'), what:info.extra};
        if (info.kind==='web') return {info, verb:t('Consulting'), what:info.text};
        if (info.kind==='read') return {info, verb:info.more ? info.text : t('Reading'), what:info.path ? info.text : info.more ? '' : t('a file')};
        return {info, verb:writing ? t('Preparing') : t('Running'), what:info.text};
    }
    // The same, with the whole path, for a tooltip and for a screen reader. A
    // command is already as clear as it can be.
    function stepText(label) {
        const {info, verb, what} = doing({kind:'tool', label});
        if (info.command !== undefined) return label;
        return [verb, info.path ? info.path + (info.extra ? ' ' + info.extra : '') : what].filter(Boolean).join(' ');
    }
    function setActivity(next) {
        clearTimeout(brief);
        const left = BRIEF.has(next?.kind) && activity ? 500 - (Date.now() - next.since) : 0;
        if (left > 0) { brief = setTimeout(applyActivity, left, next); return; }
        applyActivity(next);
    }
    // The steps the model spends on the GPU. The panel rests in them and moves
    // only with the words; while a tool runs the GPU is free, and it lights up.
    const ON_GPU = new Set(['prefill','thinking','preparing','results','writing','compacting','opening']);
    function applyActivity(next) {
        const wasLive = activity && LIVE.has(activity.kind) && activity.kind !== 'loading';
        if (wasLive && next?.kind === 'idle' && next.summary)
            announce((next.summary.interrupted ? t('Turn interrupted') : t('Reply complete')) + ' · ' + duration(next.summary.duration) + (next.summary.tools ? ' · ' + next.summary.tools + ' ' + (next.summary.tools === 1 ? t('tool') : t('tools')) : ''));
        activity = next || undefined;
        document.body.toggleAttribute('data-quiet', ON_GPU.has(activity?.kind) || !!activity?.reread);
        const live = activity && LIVE.has(activity.kind);
        if (live && !ticker) ticker = setInterval(() => { renderUsage(); renderProgress(); }, 1000);
        if (!live && ticker) { clearInterval(ticker); ticker = undefined; }
        refreshControls();
        if (next?.kind === 'idle') showRecap(next.summary, wasLive);
    }
    // Where the time of a turn went, as a small bar in the line of the recap.
    // The words and the numbers are its tooltip and its name.
    function turnPhases(summary) {
        const p = summary.phases;
        if (!p || !(summary.duration > 0)) return;
        const parts = [['read', t('Prompt reading'), p.readMs], ['write', t('Writing'), p.writeMs], ['tool', t('Tools'), p.toolMs]].filter(part => part[2] >= 100);
        if (summary.duration < 2000 || !parts.length) return;
        const rest = summary.duration - parts.reduce((sum, part) => sum + part[2], 0);
        if (rest >= 1000) parts.push(['rest', t('Other'), rest]);
        const bar = el('span','phase-bar');
        for (const [kind,, ms] of parts) { const part = el('i'); part.dataset.phase = kind; part.style.flexGrow = String(ms); bar.append(part); }
        const lines = parts.map(([, name, ms]) => name + ' ' + duration(ms) + ' · ' + Math.round(100 * ms / Math.max(summary.duration, summary.duration - rest)) + '%');
        if (p.writeMs >= 500 && summary.tokens) lines.push(num(summary.tokens) + ' ' + t('tokens') + ' · ' + decimal(summary.tokens * 1000 / p.writeMs) + ' tok/s');
        if (p.prompt > 0) lines.push(t('Already in memory: ') + Math.floor(100 * p.cached / p.prompt) + '%' + t(' of ') + num(p.prompt) + ' ' + t('tokens'));
        bar.dataset.tip = lines.join('\n');
        bar.tabIndex = 0;
        bar.setAttribute('role','img');
        bar.setAttribute('aria-label', t('Time of the turn') + ': ' + lines.join(', '));
        return bar;
    }
    function showRecap(summary, live) {
        if (summary?.replyId == null || state.phase !== 'ready') return;
        const record = records.get(String(summary.replyId));
        if (!record?.assistant || record.recap) return;
        const cut = [...record.article.querySelectorAll('[data-meta=interrupted]')].pop();
        const stopped = summary.interrupted || cut;
        // The recap says the same with the time, so the row of the event goes.
        if (cut) cut.hidden = true;
        const row = el('div','turn-recap');
        row.dataset.outcome = stopped ? 'interrupted' : 'complete';
        row.innerHTML = glyph(stopped ? 'stop' : 'check');
        const text = el('span');
        text.textContent = (stopped ? t('Turn interrupted') + ' · ' : t('Completed in') + ' ') + duration(summary.duration);
        row.append(text);
        const diff = summary.diff;
        if (diff?.files) {
            const files = el('span');
            files.textContent = '· ' + (diff.files === 1 ? t('1 file') : num(diff.files) + ' ' + t('files'));
            row.append(files, lineCounts(diff.added,diff.removed));
        }
        if (diff?.partial) row.append('· ' + t('partial'));
        const phases = turnPhases(summary);
        if (phases) row.append(phases);
        record.recap = row;
        if (record.actions) record.actions.before(row); else record.article.append(row);
        if (live && canAnimate()) row.animate([{opacity:0,translate:'0 3px'},{opacity:1,translate:'0 0'}],
            {duration:220, easing:EASE, id:'nova-recap'});
        if (live && !stopped && canAnimate()) {
            const path = row.querySelector('.glyph path'), length = path.getTotalLength();
            path.animate([{strokeDasharray:length, strokeDashoffset:length}, {strokeDasharray:length, strokeDashoffset:0}],
                {duration:380, delay:120, fill:'backwards', easing:EASE, id:'nova-check'});
            document.querySelector('footer').animate([{boxShadow:'0 0 0 0 color-mix(in srgb, var(--nova-fire, transparent) 45%, transparent)'}, {boxShadow:'0 0 0 7px transparent'}],
                {duration:700, easing:EASE, id:'nova-complete'});
        }
        renderUsage();
        if (live) requestFollow();
    }
    // What the engine is doing at each stage of src/load-stages.js, and the
    // stars that are lit by then. The weights are most of the wait.
    const LOAD_STEPS = [t('Starting the agent'), t('Starting the agent'), t('Loading the weights'),
        t('Preparing the GPU'), t('Reserving memory for the context'), t('Preparing the session')];
    const LIT = [0, 1, 2, 5, 6, 7];
    function renderProgress() {
        const progress = $('launch-progress');
        const again = state.phase==='loading' && activity?.kind==='loading' ? activity.reread : undefined;
        const loadingModel = requestedModel || (state.phase==='loading' && state.model);
        const hero = $('empty').querySelector('.empty-hero.loading');
        // One place says it: the empty chat, or the line over the composer.
        const inHero = !!hero && $('empty').checkVisibility();
        progress.hidden = !loadingModel || inHero;
        if (!loadingModel) { delete progress.dataset.kind; return; }
        const launch = activity?.kind==='loading' ? activity : undefined;
        const stage = Math.min(launch?.stage || 0, LOAD_STEPS.length - 1);
        // A wait long enough to look away says how long it usually is, until the
        // launch outlasts it: then the number would only be wrong.
        const usual = launch?.usual >= 5000 && Date.now() - launch.since < launch.usual ? t('usually ') + duration(Math.round(launch.usual / 1000) * 1000) : '';
        const facts = [launch?.since ? elapsed(launch.since) : '', usual,
            system && system.read - system.firstRead > 2**28 ? gigabytes(system.read - system.firstRead) + t(' read from SSD') : ''].filter(Boolean).join(' · ');
        if (hero) {
            const lit = LIT[stage];
            hero.querySelectorAll('.constellation circle').forEach((star, index) => {
                star.dataset.star = index < lit ? 'lit' : index === lit ? 'next' : 'off';
            });
            hero.querySelectorAll('.constellation path').forEach(line => { line.classList.toggle('lit', Number(line.dataset.to) < lit); });
            hero.querySelector('.load-step').textContent = LOAD_STEPS[stage];
            hero.querySelector('.load-facts').textContent = facts;
        }
        let title = t('Starting ') + (names[loadingModel] || loadingModel) + '…' + (facts ? ' ' + facts : '');
        let detail = LOAD_STEPS[stage];
        let share = 0;
        if (again) {
            // The numbers of the text count only after the last picture.
            const text = prefill?.at >= again.since && again.done === again.pictures && prefill.total > 0 ? prefill : undefined;
            const left = text?.rate > 0 ? (text.total - text.done) / text.rate * 1000 : 0;
            share = text ? text.done / text.total : 0;
            title = t('Reading the chat again') + ' · ' + elapsed(again.since);
            detail = again.done < again.pictures ? t('Image ') + (again.done + 1) + t(' of ') + again.pictures + t(', then ') + num(again.tokens) + ' ' + t('tokens')
                : text ? Math.floor(share * 100) + '% · ' + (left >= 60000 ? '~' + Math.ceil(left / 60000) + ' min · ' : left >= 1000 ? '~' + Math.ceil(left / 1000) + ' s · ' : '')
                    + num(text.done) + t(' of ') + num(text.total) + ' ' + t('tokens')
                : num(again.tokens) + ' ' + t('tokens');
        }
        // The words of the engine stay one hover away.
        (hero || progress).dataset.tip = progress.title = launch?.label || '';
        // The nodes stay while the numbers change, so the button can be reached.
        const kind = !again ? 'start' : again.pictures ? 'pictures' : 'text';
        if (progress.dataset.kind !== kind) {
            progress.dataset.kind = kind;
            progress.replaceChildren(el('span'), el('small'));
            if (again) {
                const why = el('small','why');
                why.textContent = t('This chat was saved without the state of the model, so this start reads all of it.');
                const fresh = el('button','secondary');
                fresh.type = 'button'; fresh.textContent = t('Start a new chat instead');
                fresh.dataset.tip = t('It starts in seconds. This chat stays in the history.');
                fresh.onclick = () => { fresh.disabled = true; post('fresh'); requestStart(state.model); };
                progress.append(why, fresh);
                announce(t('Reading the chat again') + ' · ' + num(again.tokens) + ' ' + t('tokens'));
            }
        }
        progress.style.setProperty('--read', Math.floor(share * 100) + '%');
        const [head, line] = progress.children;
        if (head.textContent !== title) head.textContent = title;
        if (line.textContent !== detail) line.textContent = detail;
    }
    function renderUsage() {
        const meter = $('context-meter'), u=state.usage;
        const percent=u ? Math.min(100,Math.round(100*u.used/u.capacity)) : 0;
        $('context-fill').setAttribute('stroke-dasharray',percent+' 100');
        meter.dataset.available=String(Boolean(u));
        meter.dataset.level=percent>=90?'high':percent>=70?'mid':'low';
        const n=v=>v.toLocaleString(language);
        // A resumed chat shows the context it was saved with, which is not a
        // measurement of the model that is running now.
        meter.title=u ? t('Context window')+' · '+percent+t('% used')+'\n'+n(u.used)+t(' of ')+n(u.capacity)+
            (u.saved ? t(' tokens · where this chat was left') : t(' tokens · latest ds4 sample')) :
            state.phase==='terminal' ? t('See the native terminal status bar for context usage') : t('Context window · waiting for a sample from ds4');
        meter.setAttribute('aria-label',meter.title);
        if (openMenu==='context') drawContextMenu();
        renderStats(u, percent);
        if(hovered===meter)showTip(meter);
    }
    const gigabytes = bytes => (bytes / 2**30).toLocaleString(language, {maximumFractionDigits:1, minimumFractionDigits:1}) + ' GB';
    // Icons in the codicon style, 24 px grid.
    const PATHS = {
        check: 'M4 12l5 5L20 6',
        open: 'M14 4h6v6 M20 4l-8 8 M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4',
        clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7.5V12l3 2',
        first: 'M3 12h11 M10 7.5l4.5 4.5-4.5 4.5 M19.5 5v14',
        zap: 'M13 2.5 4.5 14H11l-1 7.5L19.5 10H13z',
        tools: 'M14.7 6.3a4 4 0 0 0-5.3 5.3L3.5 17.5l3 3 5.9-5.9a4 4 0 0 0 5.3-5.3l-2.5 2.5-2.4-.6-.6-2.4z',
        disk: 'M3 7h18v10H3z M7 12h5 M16.5 12h.01',
        chip: 'M7 7h10v10H7z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4',
        warn: 'M12 3.5 2.5 20h19z M12 10v4 M12 17h.01',
        read: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
        edit: 'M4 20l1-4.5L16 4.5a2.1 2.1 0 0 1 3 3L8 18.5z',
        term: 'M3 5h18v14H3z M7 10l3 2-3 2 M13 15h4',
        search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20.5 20.5l-4.5-4.5',
        think: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M18.5 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
        file: 'M14 3H6v18h12V7z M14 3v4h4',
        web: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3.5 9h17 M3.5 15h17 M12 3c2.4 2.6 3.6 5.6 3.6 9s-1.2 6.4-3.6 9c-2.4-2.6-3.6-5.6-3.6-9S9.6 5.6 12 3z',
        trash: 'M4.5 7.5h15 M9 7.5V4.5h6v3 M6.5 7.5l1 12h9l1-12',
        plan: 'M9 6h11 M9 12h11 M9 18h11 M4.5 6h.01 M4.5 12h.01 M4.5 18h.01',
        stop: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M9.5 9.5h5v5h-5z',
        unlock: 'M6 11h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z M8 11V8a4 4 0 0 1 7.7-1.5',
        down: 'M6 9l6 6 6-6',
        up: 'M12 19V5 M5.5 11.5 12 5l6.5 6.5',
        shield: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z',
        fold: 'M4 12h16 M12 3v5.5 M9.5 6l2.5 2.5L14.5 6 M12 21v-5.5 M9.5 18l2.5-2.5 2.5 2.5'
    };
    const glyph = (name, cls = '') => '<svg class="glyph' + (cls ? ' ' + cls : '') + '" aria-hidden="true" viewBox="0 0 24 24"><path d="' + PATHS[name] + '"/></svg>';
    const num = v => v.toLocaleString(language);
    const decimal = v => v.toLocaleString(language, {maximumFractionDigits:1});
    function chip(icon, text, tip, cls = '') {
        const node = el('span', 'stat' + (cls ? ' ' + cls : ''));
        node.dataset.tip = tip;
        node.innerHTML = icon ? glyph(icon) : '';
        if (text instanceof Node) node.append(text); else node.append(String(text));
        return node;
    }
    const unit = text => { const u = el('span','unit'); u.textContent = text; return u; };
    const pair = (...parts) => { const f = document.createDocumentFragment(); f.append(...parts); return f; };
    // Generation speed over the turn, drawn as a sparkline: one sample for each
    // second of writing, whatever else makes the panel draw itself.
    let speedSamples = [], speedAt = -Infinity, speedTurn;
    function newSpeedTurn() {
        const turn = activity?.turnStarted || (state.phase==='busy' || sentDraft!==null ? 'busy' : undefined);
        if (turn === speedTurn) return;
        speedTurn = turn; speedSamples = []; speedAt = -Infinity; prefill = undefined;
    }
    function sampleSpeed(m) {
        newSpeedTurn();
        const rate = m?.stage==='generation' ? m.currentTps || m.generationTps : 0;
        if (!(rate > 0) || performance.now() - speedAt < 950) return;
        speedAt = performance.now();
        speedSamples.push(rate);
        if (speedSamples.length > 30) speedSamples.shift();
    }
    // Live prompt processing from the companion agent: {done, total, rate, at}.
    let prefill;
    function sparkline(values) {
        const w = 28, h = 10, max = Math.max(...values, 1), min = Math.min(...values);
        const span = Math.max(max - min, max * 0.25, 1);
        const pts = values.map((v, i) => [values.length === 1 ? w : i * w / (values.length - 1), h - 1 - (v - min) / span * (h - 2)]);
        const line = pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
        const end = pts[pts.length - 1];
        const node = el('span','spark');
        node.innerHTML = '<svg aria-hidden="true" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '"><polyline points="' + line + '"/><circle cx="' + end[0].toFixed(1) + '" cy="' + end[1].toFixed(1) + '" r="1.6"/></svg>';
        return node;
    }
    function meterBar(fraction) {
        const bar = el('span','meter-bar');
        const fill = el('i');
        fill.style.width = Math.round(Math.min(1, Math.max(0, fraction)) * 100) + '%';
        bar.append(fill);
        return bar;
    }
    const rateText = bytes => bytes >= 2**30 ? decimal(bytes / 2**30) + ' GB/s' : Math.round(bytes / 2**20) + ' MB/s';
    // Short, readable form of a tool header such as "Reading src/a.js 1:200" or "$ npm test".
    // Paths are parsed from the right where a suffix is known: spaces belong to
    // the path, not to a separator that would discard the rest of the name.
    function toolPath(path) {
        const value = String(path || '').trim();
        const slash = value.lastIndexOf('/');
        return {dir:slash >= 0 ? value.slice(0,slash + 1) : '', text:slash >= 0 ? value.slice(slash + 1) : value, path:value};
    }
    // The programs a command runs, for the title of its row: "git status · git log",
    // "npm run test". The command is split where the shell would run another
    // program (;, &&, ||, |, &, a new line), never inside quotes, $( ) or a
    // heredoc. Builtins that only move or print are left out.
    const COMMAND_SKIP = new Set(['cd','pushd','popd','echo','printf','true','false',':','set','export','source','.','for','case','esac','done','fi','sleep','wait','local','read','shift','return','exit','unset']);
    const COMMAND_PREFIX = new Set(['sudo','env','time','command','exec','nohup','xargs','do','then','else','if','while','until','!','{','(']);
    // Filters at the end of a pipe say little next to the program they read.
    const COMMAND_FILTER = new Set(['head','tail','wc','sort','uniq','tee','cut','tr','less','more','column','nl','fold']);
    const COMMAND_SUB = new Set(['git','npm','pnpm','yarn','bun','npx','cargo','go','docker','kubectl','brew','swift','xcrun','gh','uv','pip','pip3','deno','make','dotnet','mvn','gradle']);
    function commandParts(command) {
        let text = String(command);
        const heredoc = /<<-?\s*['"]?\w+/.exec(text);
        if (heredoc) { const end = text.indexOf('\n', heredoc.index); if (end >= 0) text = text.slice(0, end); }
        const parts = [];
        let current = '', quote = '', depth = 0;
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (quote) {
                current += c;
                if (c === '\\' && quote === '"') current += text[++i] ?? '';
                else if (c === quote) quote = '';
            } else if (c === '\\') current += c + (text[++i] ?? '');
            else if (c === "'" || c === '"') { quote = c; current += c; }
            else if (c === '(' && depth + (text[i - 1] === '$' ? 1 : 0) > 0 || (c === '(' && text[i - 1] === '$')) { depth++; current += c; }
            else if (c === ')' && depth) { depth--; current += c; }
            else if (!depth && (c === ';' || c === '\n' || c === '|' || (c === '&' && text[i - 1] !== '>' && text[i + 1] !== '>'))) {
                parts.push(current); current = '';
                if ((c === '|' || c === '&') && text[i + 1] === c) i++;
            } else current += c;
        }
        parts.push(current);
        return parts;
    }
    function commandTitle(command) {
        const names = [];
        for (const part of commandParts(command)) {
            const words = part.match(/(?:\\.|[^\s'"\\]+|'[^']*'|"(?:\\.|[^"\\])*")+|[({]/g) || [];
            while (words.length && (COMMAND_PREFIX.has(words[0]) || /^[A-Za-z_]\w*=/.test(words[0]))) words.shift();
            const head = (words[0] || '').replace(/^.*\/(?=.)/, '');
            if (!head || COMMAND_SKIP.has(head) || !/^[A-Za-z_][\w.+-]*$/.test(head)) continue;
            let name = head;
            const next = words[1] || '', third = words[2] || '';
            if (COMMAND_SUB.has(head) && /^[a-z][\w:-]*$/.test(next)) {
                name += ' ' + next;
                if (/^(npm|pnpm|yarn|bun)$/.test(head) && next === 'run' && /^[\w:.-]+$/.test(third)) name += ' ' + third;
            }
            if (!names.includes(name)) names.push(name);
        }
        const main = names.filter(name => !COMMAND_FILTER.has(name));
        if (main.length) names.splice(0, names.length, ...main);
        return names.length > 3 ? names.slice(0, 3).join(' · ') + ' …' : names.join(' · ');
    }
    function toolInfo(label) {
        let m;
        // A saved run from an older agent may contain only the tool name.
        if (label === 'read') return {icon:'read', kind:'read', text:t('Read')};
        if (label === 'bash') return {icon:'term', kind:'term', text:t('Terminal')};
        if ((m = /^bash_(status|stop)\b\s*(.*)$/.exec(label)))
            return {icon:'term', kind:m[2] ? 'other' : 'term', text:m[1]==='stop' ? t('Stop the command') : t('State of the command'), extra:m[2], job:true};
        if (label === 'google_search') return {icon:'web', kind:'web', text:t('Web search')};
        if (label === 'visit_page') return {icon:'web', kind:'web', text:t('Web page')};
        if (/^view_image\b/.test(label)) {
            const path = label.replace(/^view_image\b\s*/i, '').trim();
            return path ? {icon:'read', kind:'read', ...toolPath(path), extra:''} : {icon:'read', kind:'read', text:t('Image'), extra:''};
        }
        if ((m = /^google\s+(?:query=)?(.*)$/i.exec(label))) return {icon:'web', kind:'web', text:m[1] || label, extra:''};
        if ((m = /^visit\s+(?:url=)?(\S+)/i.exec(label))) return {icon:'web', kind:'web', text:m[1].replace(/^https?:\/\//, '').replace(/\/$/, ''), extra:''};
        if (/^more\b/i.test(label)) return {icon:'read', kind:'read', text:t('Continue reading'), extra:'', more:true};
        if ((m = /^Reading\s+(.+)$/i.exec(label))) {
            let path = m[1].trim(), extra = '';
            const whole = /\s+\(whole file\)$/i.exec(path);
            const range = /\s+(\d+:(?:\d+|EOF))$/.exec(path);
            if (whole) path = path.slice(0,whole.index).trim();
            else if (range) { extra = range[1]; path = path.slice(0,range.index).trim(); }
            return {icon:'read', kind:'read', ...toolPath(path), extra};
        }
        if ((m = /^(?:edit|write|create|patch|apply_patch|replace)\b\s*(.*)$/i.exec(label))) {
            // Mistral writes "edit path=" and puts the path on a line of its own.
            const path = m[1].replace(/(?:^|\s)path=\s*$/, '').trim();
            return path ? {icon:'edit', kind:'edit', ...toolPath(path), extra:''} : {icon:'edit', kind:'edit', text:t('Edit'), extra:'', wantsPath:true};
        }
        // A command is shown in a box of its own, highlighted as shell. Mistral
        // writes "$" alone and the command on the lines that follow.
        if ((m = /^\$\s*([\s\S]*)$/.exec(label))) return {icon:'term', kind:'term', text:t('Terminal'), extra:'', command:m[1].trim()};
        if ((m = /^(search|grep|find|glob|list|ls)\b\s*(.*)$/i.exec(label))) {
            const list = /^(?:list|ls)$/i.test(m[1]);
            return {icon:'search', kind:'read', text:list ? t('List') : t('Search'), list, extra:m[2].replace(/\b(?:path|pattern|query)=/g, '')};
        }
        return {icon:'tools', kind:'other', text:label, extra:''};
    }
    // Memory, SSD and throttling: shown only when they explain a slowdown.
    function systemChips(busy) {
        if (!system || !['loading','ready','busy'].includes(state.phase)) return [];
        const chips = [];
        const ram = system.ram || 0;
        const used = gigabytes(system.footprint) + (ram ? ' / ' + Math.round(ram / 2**30) + ' GB' : '');
        if (system.pressure !== 'normal') {
            const label = system.pressure === 'critical' ? t('Memory pressure critical') : t('Memory pressure high');
            chips.push(chip('chip', pair(meterBar(ram ? system.footprint / ram : 1), used), label + ' · ' + t('Memory') + ' ' + used + '\n' + t('macOS is short of memory: generation slows down. Close other apps, or lower context or expert cache in Model settings.'), 'warn'));
        }
        const swapGrowth = system.swap - system.swapStart;
        if (swapGrowth > 2**30) chips.push(chip('warn', t('swap') + ' +' + gigabytes(swapGrowth), t('Swap grown since launch') + ': +' + gigabytes(swapGrowth), 'warn'));
        if (busy && system.throttledShare > 0.2) chips.push(chip('warn', t('Throttled'), t('Agent throttled by macOS') + '\n' + t('macOS ran the agent at background priority for part of this turn, which slows generation. Keep VS Code in the foreground or check Low Power Mode.'), 'warn'));
        if (system.thermal === 'serious' || system.thermal === 'critical')
            chips.push(chip('warn', t(system.thermal === 'critical' ? 'Overheating' : 'Hot'), t(system.thermal === 'critical' ? 'Thermal state critical' : 'Thermal state serious') + '\n' + t('The Mac is lowering CPU and GPU clocks to cool down, so generation slows. Give it airflow, or lower GPU power in Model settings.'), 'warn'));
        // Fair is where the GPU clock already starts to fall: it is said during a turn, without the yellow.
        if (busy && system.thermal === 'fair')
            chips.push(chip('warn', t('Warming up'), t('Thermal state: slightly warm') + '\n' + t('The Mac is warming up and may already be lowering its GPU clock, so writing slows. Raise it and keep its vents clear.')));
        if (busy && system.lowPower) chips.push(chip('warn', t('Low Power'), t('Low Power Mode is on') + '\n' + t('macOS caps CPU and GPU speed in Low Power Mode, so generation slows. Turn it off in System Settings › Battery.'), 'warn'));
        if (busy && system.readRate > 2**20) chips.push(chip('disk', rateText(system.readRate), t('Reading model weights from the SSD') + ': ' + rateText(system.readRate)));
        return chips;
    }
    function systemSummary() {
        if (!system) return '';
        const ram = system.ram ? ' / ' + Math.round(system.ram / 2**30) + ' GB' : '';
        const thermal = {nominal:t('thermal normal'), fair:t('slightly warm'), serious:t('Thermal state serious'), critical:t('Thermal state critical')}[system.thermal || 'nominal'];
        return t('Memory') + ' ' + gigabytes(system.footprint) + ram + ' · ' + (system.pressure === 'normal' ? t('pressure normal') : system.pressure === 'critical' ? t('Memory pressure critical') : t('Memory pressure high')) + ' · ' + thermal;
    }
    function renderStats(u, percent) {
        const stats = $('turn-stats');
        const m = sentDraft!==null && state.phase!=='busy' ? undefined : u?.metrics;
        const busy = state.phase==='busy' || sentDraft!==null;
        const live = activity && LIVE.has(activity.kind) && activity.kind!=='loading';
        const chips = [];
        const details = [];
        let step;
        if (u) details.push(t('Context ') + num(u.used) + ' / ' + num(u.capacity) + ' (' + percent + '%)');
        if (m && busy) {
            if (m.prompt!==undefined) details.push(t('Prompt ') + num(m.prompt) + t(' tokens · ') + num(m.cached) + t(' cached') + (m.cached>0 ? ' (' + Math.floor(100*m.cached/m.prompt) + '%)' : ''));
            if (m.prefillTps>0) details.push(t('Prefill ') + decimal(m.prefillTps) + ' tok/s');
            if (m.stage==='generation' || m.stage==='finished') details.push(t('Generated ') + num(m.generated) + t(' tokens'));
            if (m.round>0) details.push(t('Tool round ') + m.round);
        }
        newSpeedTurn();
        const generating = busy && m?.stage==='generation' && m.generationTps>0;
        const speed = generating ? m.currentTps || m.generationTps : 0;
        // Keep the accent tied to the latest native sample. A stale sample from
        // a previous turn must not light the composer when generation stops.
        const composer = document.querySelector('footer');
        if (generating && Number.isFinite(speed))
            composer.style.setProperty('--nova-energy', String(Math.min(1, speed / 40)));
        else composer.style.removeProperty('--nova-energy');
        const speedChip = () => chip('zap', pair(decimal(speed), unit('tok/s'), ...(speedSamples.length > 1 ? [sparkline(speedSamples)] : [])),
            t('Generation') + ' ' + decimal(speed) + ' tok/s' + (m.currentTps ? ' · ' + t('average') + ' ' + decimal(m.generationTps) : '') + (details.length ? '\n' + details.join('\n') : ''));
        if (live) {
            const {verb, what, info, mono} = doing(activity);
            const key = [activity.kind, verb, what].join('\n');
            // The same step keeps its node, so its light does not start again
            // at every tick; only a new step comes in moving.
            if (stats.firstElementChild?.dataset.step === key) step = stats.firstElementChild;
            else {
                step = el('span','stat now');
                step.dataset.step = key;
                step.append(el('span','spinner'));
                step.insertAdjacentHTML('beforeend', glyph(info ? info.icon : ({thinking:'think', writing:'edit', compacting:'fold', stopping:'stop', saving:'disk', waitingSave:'disk', finalizing:'file', opening:'think'})[activity.kind] || 'read', info?.kind));
                const text = el('span','label');
                const name = el('span','doing');
                name.textContent = verb;
                text.append(name);
                if (what) {
                    const object = el('span','object' + (mono ? ' mono' : ''));
                    object.textContent = what;
                    text.append(' ', object);
                }
                step.append(text, unit(''));
                if (canAnimate()) text.animate([{opacity:0, translate:'0 7px'}, {opacity:1, translate:'0 0'}],
                    {duration:200, easing:EASE, id:'nova-step'});
            }
            step.lastElementChild.textContent = elapsed(activity.since);
            step.dataset.tip = activityText(activity) + ' · ' + elapsed(activity.since);
            chips.push(step);
            if (activity.turnStarted && activity.turnStarted!==activity.since)
                chips.push(chip('clock', elapsed(activity.turnStarted), t('Turn') + ' ' + elapsed(activity.turnStarted)));
            const reading = activity.kind==='prefill' || activity.kind==='results';
            const processing = reading && prefill && prefill.total > 0 && Date.now() - prefill.at < 5000 && prefill.done < prefill.total;
            if (generating) chips.push(speedChip());
            else if (processing) {
                const fraction = prefill.done / prefill.total, rest = prefill.rate > 0 ? (prefill.total - prefill.done) / prefill.rate * 1000 : 0;
                chips.push(chip('zap', pair(meterBar(fraction), Math.round(fraction * 100) + '%', ' ', num(prefill.rate), unit('tok/s'), ...(rest >= 1000 ? [unit('· ~' + duration(rest))] : [])),
                    t('Processing the prompt') + ': ' + num(prefill.done) + ' / ' + num(prefill.total) + ' ' + t('tokens') + ' · ' + num(prefill.rate) + ' tok/s' + (rest >= 1000 ? ' · ' + t('about') + ' ' + duration(rest) + ' ' + t('left') : '')));
            }
            else if (m?.stage==='prefill' && m.prefillTps>0) chips.push(chip('zap', pair(decimal(m.prefillTps), unit('tok/s')), t('Prefill ') + decimal(m.prefillTps) + ' tok/s' + '\n' + details.join('\n')));
        } else if (!busy && state.phase==='ready') {
            const ready = el('span','stat');
            ready.append(t('Ready'));
            ready.dataset.tip = [t('Ready') + (names[state.model] ? ' · ' + names[state.model] : ''), ...details, systemSummary()].filter(Boolean).join('\n');
            chips.push(ready);
            const sum = activity?.summary;
            if (sum) {
                // The recap under the reply has the time, and the steps are above it.
                const told = records.get(String(sum.replyId))?.recap;
                if (!told) chips.push(chip('clock', duration(sum.duration), t('Last turn') + ' ' + duration(sum.duration)));
                if (sum.firstOutput!==undefined) chips.push(chip('first', duration(sum.firstOutput), t('first output') + ' ' + duration(sum.firstOutput)));
                if (sum.tools && !told) chips.push(chip('tools', sum.tools, sum.tools + ' ' + (sum.tools===1 ? t('tool') : t('tools'))));
                if (sum.tokens) chips.push(chip('', pair(num(sum.tokens), unit('tok')), num(sum.tokens) + ' ' + t('tokens')));
            }
        } else if (busy) {
            const now = el('span','stat now');
            const text = el('span','label');
            text.textContent = generating ? t('Generation') : m?.stage==='prefill' ? t('Reading prompt…') : m?.stage==='compacting' ? t('Compacting context…') :
                m?.stage==='finished' ? t('Generation complete') : t('Waiting for generation…');
            now.append(el('span','spinner'), text);
            now.dataset.tip = [text.textContent, ...details].join('\n');
            chips.push(now);
            if (generating) chips.push(speedChip());
        }
        chips.push(...systemChips(busy || state.phase==='loading'));
        if (step?.parentNode === stats) {
            while (step.nextSibling) step.nextSibling.remove();
            stats.append(...chips.slice(1));
        } else stats.replaceChildren(...chips);
        stats.hidden = !chips.length;
        const summary = chips.map(c => c.dataset.tip.split('\n')[0]).join(' · ');
        stats.setAttribute('aria-label', t('Agent statistics') + ': ' + summary);
        stats.dataset.tip = chips.map(c => c.dataset.tip).join('\n');
        stats.classList.toggle('warn', chips.some(c => c.classList.contains('warn')));
        $('engine-dot').dataset.state = state.phase==='loading' || requestedModel ? 'loading' : active() ? (chips.some(c => c.classList.contains('warn')) ? 'warn' : busy ? 'busy' : 'ready') : 'off';
        if (hovered && stats.contains(hovered)) showTip(hovered);
    }
    let historyItems=[], currentChatId, activeId, historyWanted;
    // The list arrives for two reasons: the button asked for it, and then the
    // popover opens, or a rename or a delete refreshed it while it was open.
    // Only the first one may clear the search and take the focus.
    function closeHistory(focus=false) {
        $('history-pop').hidden=true; $('history').setAttribute('aria-expanded','false');
        if(focus) $('history').focus();
    }
    // The age of the last message in the short form of a session list: now, 5m,
    // 2h, 3d, 4mo, 1y. The full date stays in the tooltip, and the singular has
    // its own key so Italian can say "1 mese" while the plural says "4 mesi".
    function age(value, unit) {
        return t(value===1 ? '1'+unit : '{n}'+unit).replace('{n}', value);
    }
    function chatAge(time) {
        const seconds = Math.max(0, Math.round((Date.now()-time)/1000));
        if (seconds < 60) return t('now');
        const minutes = Math.round(seconds/60);
        if (minutes < 60) return age(minutes,'m');
        const hours = Math.round(minutes/60);
        if (hours < 24) return age(hours,'h');
        const days = Math.round(hours/24);
        if (days < 30) return age(days,'d');
        const months = Math.round(days/30.44);
        if (months < 12) return age(months,'mo');
        return age(Math.round(months/12),'y');
    }
    function visibleChats() {
        const query=$('history-search').value.trim().toLocaleLowerCase();
        return historyItems.filter(chat=>(chat.title||'').toLocaleLowerCase().includes(query));
    }
    function openChat(chat) { historyWanted=false; closeHistory(); post('history',{id:chat.id}); }
    // Rename in the row itself: Enter confirms, Escape puts the old title back,
    // and the search field takes the focus again with the row still highlighted.
    // The palette command still asks in its own input. What is being typed lives
    // outside the row, because a refresh of the list rebuilds every row while
    // the title is half written.
    let editing, rebuilding;
    function startRename(row, chat) {
        if (editing || row.querySelector('.history-edit')) return;
        editing = { id: chat.id, value: chat.title || '', start: 0, end: (chat.title || '').length, fresh: true };
        mountEditor(row, chat);
    }
    function mountEditor(row, chat) {
        const open = row.querySelector('.history-open');
        if (!open) return;
        row.dataset.editing = '1';
        const editor = el('input', 'history-edit');
        editor.type = 'text'; editor.value = editing.value; editor.maxLength = 90;
        editor.setAttribute('aria-label', t('Chat title'));
        open.replaceWith(editor);
        editor.focus();
        // The whole title is selected the first time, because the person is
        // about to replace it. A redraw only puts the cursor back where it was.
        if (editing.fresh) { editor.select(); editing.fresh = false; }
        else editor.setSelectionRange(editing.start, editing.end);
        const finish = confirmed => {
            const value = editor.value.trim(), id = chat.id;
            editing = undefined;
            if (confirmed && value && value !== chat.title) {
                // The row carries the new title at once; a list that comes back
                // with the old one, after a save that failed, takes it back.
                const saved = historyItems.find(item => item.id === id);
                if (saved) saved.title = value;
                activeId = id;
                post('renameChat', { id, title: value });
            }
            drawHistory();
            historySearch.focus();
        };
        const remember = () => { if (editing) { editing.value = editor.value; editing.start = editor.selectionStart; editing.end = editor.selectionEnd; } };
        editor.oninput = remember;
        editor.onkeyup = editor.onclick = remember;
        editor.onblur = () => {
            if (rebuilding || !editing || editing.id !== chat.id) return;
            // The click that takes the focus away has to land: rebuilding the list
            // here would pull the row under the pointer out of the page while the
            // button is still held down, and the click never reaches it. Only the
            // field goes back, the rows stay where they are.
            editing = undefined;
            delete row.dataset.editing;
            editor.replaceWith(open);
        };
        editor.onkeydown = e => {
            e.stopPropagation();
            if (e.key === 'Enter') finish(true);
            else if (e.key === 'Escape') finish(false);
        };
    }
    function drawHistory() {
        const list = $('history-list');
        // A redraw throws away every row, the one under the cursor with them. If
        // the focus was inside the list it goes back to the field that drives it;
        // a focus that was somewhere else, like the prompt, stays where it is.
        const hadFocus = $('history-pop').contains(document.activeElement);
        const backToSearch = () => {
            if (hadFocus && !editing && !$('history-pop').contains(document.activeElement)) historySearch.focus();
        };
        rebuilding = true;
        list.replaceChildren();
        const rows = visibleChats();
        $('history-clear').hidden = !$('history-search').value;
        if (editing && !rows.some(chat => chat.id === editing.id)) editing = undefined;
        if (!rows.length) {
            activeId = undefined; $('history-search').removeAttribute('aria-activedescendant');
            list.textContent = $('history-search').value.trim() ? t('No matching chats') : t('No saved chats');
            rebuilding = false;
            backToSearch();
            return;
        }
        if (!rows.some(chat => chat.id === activeId)) activeId = rows[0].id;
        for (const chat of rows) {
            const row = el('div', 'history-row');
            row.id = 'history-row-' + chat.id; row.setAttribute('role', 'option');
            row.setAttribute('aria-selected', chat.id === activeId ? 'true' : 'false');
            if (chat.id === currentChatId) { row.dataset.active = 'true'; row.setAttribute('aria-current', 'true'); }
            if (chat.id === activeId) row.dataset.highlighted = 'true';
            const open = el('button', 'history-open'); open.type = 'button';
            const title = el('span', 'history-title'); title.textContent = chat.title; title.title = chat.title;
            open.append(title);
            const meta = el('div', 'history-meta');
            const when = el('span', 'history-age'); when.textContent = chatAge(chat.time);
            when.title = new Intl.DateTimeFormat(language, { dateStyle: 'full', timeStyle: 'short' }).format(chat.time);
            meta.append(when);
            const actions = el('div', 'history-actions');
            for (const [name, label, action] of [['edit', t('Rename chat'), 'rename'], ['trash', t('Delete chat'), 'delete']]) {
                const action$ = el('button', 'icon'); action$.type = 'button'; action$.innerHTML = glyph(name);
                action$.title = label; action$.setAttribute('aria-label', label + ' · ' + chat.title);
                action$.onclick = () => {
                    if (action === 'rename') startRename(row, chat);
                    // A delete keeps the list open: the answer comes back as a
                    // refreshed list, and the row that is gone is the only news.
                    else post('deleteChat', { id: chat.id });
                };
                actions.append(action$);
            }
            meta.append(actions);
            row.append(open, meta);
            row.onclick = e => { if (row.dataset.editing || e.target.closest('.history-actions')) return; openChat(chat); };
            list.append(row);
            if (editing && chat.id === editing.id) mountEditor(row, chat);
        }
        rebuilding = false;
        $('history-search').setAttribute('aria-activedescendant', 'history-row-' + activeId);
        backToSearch();
    }
    const historySearch=$('history-search');
    historySearch.oninput=()=>{ activeId=undefined; drawHistory(); };
    // The list is a listbox and the field keeps the focus: the arrows move the
    // highlight with aria-activedescendant, Enter opens the highlighted row.
    historySearch.onkeydown=e=>{
        const rows=visibleChats();
        if (!rows.length) return;
        if (e.key==='ArrowDown'||e.key==='ArrowUp') {
            e.preventDefault();
            const at=rows.findIndex(chat=>chat.id===activeId);
            const next=e.key==='ArrowDown' ? Math.min(rows.length-1,at+1) : Math.max(0,at-1);
            activeId=rows[next].id; drawHistory();
            const row=document.getElementById('history-row-'+activeId);
            if (row) row.scrollIntoView({block:'nearest'});
            return;
        }
        if (e.key==='Enter'&&activeId) { e.preventDefault(); openChat(rows.find(chat=>chat.id===activeId)); }
    };
    $('history-clear').onclick=()=>{ historySearch.value=''; activeId=undefined; drawHistory(); historySearch.focus(); };
    historySearch.onfocus=()=>{ if (!$('history-pop').hidden) drawHistory(); };
    $('history').onclick=()=>{ if(!$('history-pop').hidden) return closeHistory(true); historyWanted=true; post('history'); };
    document.addEventListener('pointerdown',e=>{
        if(!e.target.closest('#history-pop,#history')) closeHistory();
        if(!e.target.closest('#tools')) $('tools').open=false;
    });
    document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(!$('history-pop').hidden)closeHistory(true);$('tools').open=false;}});
    const languageSelector = $('panel-language');
    const languagePreference = languageSelector.value;
    languageSelector.addEventListener('change', () => {
        const value = languageSelector.value;
        languageSelector.value = languagePreference;
        if (value === languagePreference) return;
        $('tools').open = false;
        persist();
        post('language',{value});
    });
    $('tools').addEventListener('click',e=>{if(e.target.closest('button'))$('tools').open=false;});
    function resizeDraft(){
        const atEnd = nearEnd();
        draft.style.height='auto';
        draft.style.height=Math.ceil(draft.scrollHeight)+'px';
        if (atEnd) requestFollow();
    }
    new ResizeObserver(()=>{ resizeDraft(); fitRow(); }).observe(document.documentElement);
    let requestedModel;
    // The ways a draft can reach a model that is working, the first one with
    // Enter; and whether a draft waits for the model that is starting.
    let followUpWays = [], waiting = false;
    const PLAY = $('power').innerHTML, POWER = PLAY.replace(/ d="[^"]*"/, ' d="M12 3v8.5 M7 6.6a8 8 0 1 0 10 0"');
    const ARROW = $('send').innerHTML, CLOCK = svg('M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7.5V12l3 2');
    function requestStart(model) {
        if(requestedModel) return;
        requestedModel=model;
        refreshControls();
        post('selectModel',{model});
    }
    // With one prompt the pinned prompt already says it all: the header shows the project folder instead.
    function drawTitle() {
        const title = $('thread-title'), full = title.dataset.full || '';
        const folder = String(state.cwd || '').split('/').filter(Boolean).pop();
        const echo = !title.dataset.custom && title.classList.contains('echo') && folder;
        title.textContent = echo ? folder : full || t('New chat');
        title.classList.toggle('folder', !!echo);
        title.title = echo ? state.cwd : full;
    }
    function refreshControls() {
        resizeDraft();
        drawTitle();
        renderUsage();
        const loadingModel=requestedModel || (state.phase==='loading' && state.model);
        renderProgress();
        $('stop').hidden = $('restart').hidden = !requestedModel && !active() && state.phase !== 'terminal';
        const runningTurn=state.phase==='busy' || sentDraft!==null;
        languageSelector.disabled = runningTurn || !!state.pending || !!loadingModel ||
            state.phase==='stopping' || $('voice').getAttribute('aria-pressed')==='true';
        const processing = state.phase === 'busy' ||
            (state.phase === 'ready' && (state.pending || sentDraft !== null));
        const spinner = $('turn-spinner');
        if (!processing && !spinner.hidden && state.phase === 'ready' && canAnimate()) {
            const star = el('span','settling-star');
            star.setAttribute('aria-hidden','true');
            $('history').append(star);
            star.animate([{transform:'scale(1)'},{transform:'scale(.15)',opacity:0}],
                {duration:280,easing:'ease-in',id:'nova-settle'}).finished.then(() => star.remove(), () => star.remove());
        }
        spinner.hidden = !processing;
        $('history').hidden = processing;
        if (processing && !$('history-pop').hidden) closeHistory();
        const hasDraft = Boolean(draft.value.trim() || attachments.some(item => item.path));
        const canFollowUp = state.phase==='busy' && !state.compacting && !state.pending && sentDraft===null && hasDraft && !saving;
        followUpWays = canFollowUp ? ['queue', state.canCancel && 'interrupt'].filter(Boolean) : [];
        $('queue-follow-up').hidden = !followUpWays.includes('queue');
        $('interrupt-follow-up').hidden = !followUpWays.includes('interrupt');
        $('queue-follow-up').title = t('Queue message') + ' (↵)';
        $('interrupt-follow-up').title = t('Interrupt and send') + ' (⌘↵)';
        // A message written during a summary waits for it, like for a model that loads.
        // One button beside the model, always there: it starts a stopped one and
        // turns off one that is loaded, after its turn if there is one. The
        // square on the right stops the turn alone.
        const on = !!requestedModel || active() || state.phase==='terminal', power = $('power');
        power.disabled = state.phase==='stopping' || !!state.closing;
        if (power.dataset.act !== (on ? 'stop' : 'start')) {
            power.dataset.act = on ? 'stop' : 'start';
            power.innerHTML = on ? POWER : PLAY;
        }
        power.title = !on ? t('Start the selected model') : state.phase==='busy' && state.canCancel ? t('Stop the turn, then the model, and free its memory') : t('Stop the model and free its memory');
        power.setAttribute('aria-label', on ? t('Stop model') : t('Start model'));
        $('send').hidden=runningTurn && !(state.compacting && hasDraft);
        $('interrupt').hidden=!runningTurn;
        $('interrupt').disabled=state.phase==='busy' && !state.canCancel;
        $('interrupt').title=$('interrupt').disabled?t('This executable does not support interrupting a single turn'):t('Interrupt this turn');
        // A stopped model starts and then gets the message; one that is still
        // loading gets it as soon as it is ready.
        const starts = !!requestedModel || ['stopped','error','loading'].includes(state.phase), waits = starts || !!state.compacting;
        const missing = !active() && (!setup.agent || setup.models[preferred || configured] === false);
        $('send').disabled = !hasDraft || !!saving || !!state.pending || sentDraft !== null || missing || (state.phase !== 'ready' && !waits);
        $('send').setAttribute('aria-pressed', String(waiting));
        $('send').innerHTML = waiting ? CLOCK : ARROW;
        $('send').title = waiting ? t('It is sent when the model is ready. Press to keep it here.') : state.compacting ? t('Send after the summary') : starts ? t('Start the model and send') : t('Send');
        $('send').setAttribute('aria-label', $('send').title);
        drawChips();
        drawQueue();
        $('stop').disabled = state.phase === 'stopping';
        $('restart').disabled = state.phase === 'stopping';
        // Rewind works on any quiet moment of this chat, even after a stop.
        $('rewind').disabled = processing || !!state.pending || !(state.turns > 0);
        $('dot').dataset.phase = state.phase;
        const status = state.pending && state.phase === 'ready' ? t('Preparing turn') : phases[state.phase] || t('Waiting');
        $('phase').textContent = status + (active() && names[state.model] ? ' · ' + names[state.model] : '');
        // The header already names the folder: its whole path is the tooltip
        // of the session state, at the head of the menu.
        $('phase').title = state.cwd || '';
        $('detail').hidden = !state.detail;
        $('detail').textContent = String(state.says || state.detail || '').slice(0, 700);
        $('status').title = state.pid ? t('Check agent status · PID ') + state.pid : t('Check agent status');
        drawEmpty();
        conversation.setAttribute('aria-busy', String(processing));
        conversation.toggleAttribute('data-writing', state.phase === 'busy' && activity?.kind === 'writing');
        updateReturnButton();
        const lastRecord = records.get(lastId);
        const idle = state.phase === 'ready' && !processing && !requestedModel;
        for (const resend of document.querySelectorAll('.message-actions .resend')) resend.disabled = !idle;
        $('turn-actions').hidden = !(idle && state.mode === 'plan' && lastRecord?.assistant);
    }
    // The Proxima mark: a P whose bowl is an orbit, a star at its centre and a planet on the ring.
    const BRAND_MARK = '<svg class="brand-mark" aria-hidden="true" viewBox="0 0 24 24"><defs>'
        + '<linearGradient id="brand-ink" gradientUnits="userSpaceOnUse" x1="18" y1="3" x2="7" y2="21"><stop offset="0"/><stop offset=".45"/><stop offset="1"/></linearGradient>'
        + '<mask id="brand-gap" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle class="brand-orbit" cx="15.9" cy="5.1" r="2.7" fill="#000"/></mask></defs>'
        // The gap in the ring travels with the planet.
        + '<g fill="none" stroke="url(#brand-ink)" stroke-width="2" stroke-linecap="round" mask="url(#brand-gap)"><path class="brand-stem" pathLength="1" d="M7 20.6V4.2"/>'
        + '<path class="brand-ring" pathLength="1" d="M12.2 4.2a4.9 4.9 0 1 1 0 9.8a4.9 4.9 0 1 1 0-9.8"/></g>'
        + '<circle class="brand-star" cx="12.2" cy="9.1" r="1.45"/><g class="brand-orbit"><circle class="brand-planet" cx="15.9" cy="5.1" r="1.45"/></g></svg>';
    let emptySince = performance.now();
    function drawEmpty() {
        const empty = $('empty');
        const model = preferred || configured;
        const quiet = !active() && !requestedModel && state.phase !== 'terminal';
        const missing = quiet && (!setup.agent || setup.models[model] === false);
        draft.placeholder = missing ? t('Finish the setup to start a chat') : state.phase==='busy' ? t('Add something…') : t('Ask Proxima…');
        const key = [missing ? 'setup' : requestedModel || state.phase === 'loading' ? 'loading' : quiet ? 'start' : 'idle',
            missing || quiet ? model : requestedModel || (state.phase === 'loading' && state.model) || '', setup.agent, setup.models[model] !== false].join(' ');
        if (empty.dataset.key === key) return;
        const focused = empty.contains(document.activeElement);
        const arrived = empty.dataset.key?.startsWith('loading') && state.phase === 'ready';
        // The mark draws itself when an empty chat opens, not when its model
        // changes, and the planet goes on from where it was.
        const planet = empty.querySelector('g.brand-orbit');
        const turn = planet && new DOMMatrix(getComputedStyle(planet).transform);
        if (performance.now() - emptySince > 1200) empty.classList.add('settled');
        empty.style.setProperty('--orbit-at', turn ? (Math.atan2(turn.b, turn.a) / (2 * Math.PI) + 1) % 1 : 0);
        empty.dataset.key = key;
        const loading = key.startsWith('loading');
        const hero = el('div','empty-hero' + (loading ? ' loading' : ''));
        hero.innerHTML = '<svg class="constellation" aria-hidden="true" viewBox="0 0 200 70">'
            // One line for each pair of stars, lit when its second star is.
            + '<path pathLength="1" data-to="1" d="M9 49 34 22"/><path pathLength="1" data-to="2" d="M34 22 58 31"/><path pathLength="1" data-to="3" d="M58 31 74 9"/>'
            + '<path pathLength="1" data-to="5" d="M128 54 149 31"/><path pathLength="1" data-to="6" d="M149 31 176 38"/><path pathLength="1" data-to="7" d="M176 38 191 14"/>'
            + '<circle cx="9" cy="49" r="1"/><circle cx="34" cy="22" r="2"/><circle cx="58" cy="31" r="1.5"/><circle cx="74" cy="9" r="1"/>'
            + '<circle cx="128" cy="54" r="1"/><circle cx="149" cy="31" r="1.5"/><circle cx="176" cy="38" r="2"/><circle cx="191" cy="14" r="1"/></svg>' + BRAND_MARK;
        const button = (label, primary, act) => {
            const b = el('button', primary ? 'primary' : '');
            b.type = 'button'; b.textContent = label; b.addEventListener('click', act);
            return b;
        };
        if (!missing) {
            const text = el('div'); text.textContent = loading ? names[requestedModel || state.model] || t('Loading model…') : t('What are we working on?');
            hero.append(text);
            if (loading) {
                const status = el('div','load-status');
                status.append(el('span','load-step'), el('span','load-facts'));
                hero.append(status);
            }
            if (quiet) {
                // Starting has its button beside the model: here it is enough to say
                // that nobody has to press it.
                const hint = el('p','empty-hint');
                hint.textContent = t('Write and send: ') + names[model] + t(' starts by itself.');
                hero.append(hint);
            }
            empty.replaceChildren(hero);
            if (loading) renderProgress();
            // The last star lights when the model is ready, and Proxima with it.
            if (arrived && canAnimate()) {
                hero.querySelector('.brand-mark').animate([{scale:'1'}, {scale:'1.12', filter:'drop-shadow(0 0 22px rgba(255,140,90,.8))'}, {scale:'1'}],
                    {duration:620, easing:EASE, id:'nova-arrival'});
                hero.querySelector('.constellation').animate([{opacity:.55}, {opacity:1}], {duration:420, easing:EASE, id:'nova-lit'});
            }
            if (focused) (empty.querySelector('button') || draft).focus();
            return;
        }
        const card = el('div','setup-card');
        const title = el('strong'); title.textContent = t('Set up Proxima');
        const steps = el('ol','setup-steps');
        const chosen = setup.models[model] !== false;
        const list = [
            [t('DwarfStar agent'), setup.agent, t('The program that runs the model on this Mac.'),
                [[t('Get started'), 'walkthrough'], [t('Configure paths'), 'configure']]],
            [t('Model file'), chosen, t('A GGUF file for ') + names[model] + '.', [[t('Choose model file'), 'browseModel', { model }]]],
            [t('Start the model'), false, '', []]
        ];
        const now = list.findIndex(step => !step[1]);
        list.forEach(([name, done, hint, actions], index) => {
            const step = el('li','setup-step'), mark = el('span','setup-mark'), label = el('span','setup-name');
            step.dataset.state = done ? 'done' : index === now ? 'now' : 'todo';
            if (index === now) step.setAttribute('aria-current','step');
            mark.setAttribute('aria-hidden','true');
            if (done) mark.innerHTML = glyph('check'); else mark.textContent = String(index + 1);
            label.textContent = name;
            if (done) { const said = el('span','sr-only'); said.textContent = ', ' + t('Done'); label.append(said); }
            step.append(mark, label);
            if (index === now) {
                const text = el('p'); text.textContent = hint;
                const row = el('div','setup-actions');
                actions.forEach(([caption, type, data], at) => row.append(button(caption, !at, () => post(type, data))));
                step.append(text, row);
            }
            steps.append(step);
        });
        const check = button(t('Check setup'), false, () => post('checkSetup'));
        check.className = 'link setup-check';
        card.append(title, steps, check);
        hero.append(card);
        empty.replaceChildren(hero);
        if (focused) empty.querySelector('button').focus();
    }
    function applyState(next, model) {
        if(next?.phase!=='error' && (state.phase==='error' || next?.phase==='loading')) clearIssue();
        const vision = visionFor(), off = imagesOff();
        const before = state.phase;
        state = next || {phase: 'stopped'};
        if (before !== 'loading' && state.phase === 'loading') announce(t('Starting ') + (names[state.model] || ''));
        if (before === 'loading' && state.phase === 'ready') announce((names[state.model] || '') + ' · ' + t('Ready'));
        // Whether the model can see images decides what a chip says, so the
        // chips are drawn again when the answer changes, model to model, and a
        // screen reader hears that the answer changed under it.
        if ((visionFor() !== vision || imagesOff() !== off) && attachments.length) {
            drawAttachments();
            if (visionFor() !== vision) announce(visionFor() === false
                ? t('The model you switched to cannot see images.')
                : t('The model you switched to can see images.'));
        }
        if(state.phase==='error') presentIssue(state.detail,true);
        if (Object.hasOwn(names, model)) configured = model;
        if (preferred === configured) preferred = null;
        if (!modeTimer) wantedMode = undefined;
        if (active()) preferred = null;
        refreshControls();
        sendWaiting();
    }
    // A scroll event may arrive after another chunk or the review bar has
    // changed the height. Do not mistake our own scroll for the reader's.
    let followedTop;
    function scrollToLatest() {
        conversation.scrollTop = conversation.scrollHeight;
        followedTop = conversation.scrollTop;
    }
    // The output of a tool glides in. Text the model is writing goes to its new
    // line at once: a glide would redraw the whole chat for each line, on the
    // GPU that writes it. A gap too tall to follow with the eye is a jump too.
    function requestFollow() {
        if (!followScroll || scrollTicket) return;
        scrollTicket = requestAnimationFrame(() => {
            scrollTicket = 0;
            if (!followScroll) return;
            const gap = conversation.scrollHeight - conversation.clientHeight - conversation.scrollTop;
            if (state.phase !== 'busy' || document.body.hasAttribute('data-quiet') || gap <= 1.5 || gap > conversation.clientHeight * .6 || !canAnimate()) { scrollToLatest(); return; }
            conversation.scrollTop += Math.max(1, gap * .26);
            followedTop = conversation.scrollTop;
            requestFollow();
        });
    }
    // The reader's wheel wins over a glide that is still on its way.
    conversation.addEventListener('wheel', event => {
        if (event.deltaY >= 0 || !scrollTicket) return;
        cancelAnimationFrame(scrollTicket);
        scrollTicket = 0;
    }, {passive:true});
    // Run a change of layout and let what stays in view travel from where it
    // was, at most a short way: the eye follows it instead of finding it again.
    function travelWith(nodes, change, id) {
        const moving = canAnimate() ? nodes.filter(node => node.isConnected) : [];
        const before = moving.map(node => node.getBoundingClientRect().top);
        change();
        moving.map(node => node.getBoundingClientRect().top).forEach((top, index) => {
            const distance = Math.max(-200, Math.min(200, before[index] - top));
            if (Math.abs(distance) > 1) moving[index].animate([{translate:'0 ' + distance + 'px'}, {translate:'0 0'}], {duration:320, easing:EASE, id});
        });
    }
    function nearEnd() {
        return conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 40;
    }
    function updateReturnButton() {
        const button = $('return-live');
        const show = state.phase === 'busy' && !followScroll;
        if (button.hidden === !show) return;
        button.hidden = !show;
        if (show && canAnimate()) button.animate([{opacity:0,translate:'0 5px'},{opacity:1,translate:'0 0'}],
            {duration:160, easing:EASE, id:'nova-return'});
    }
    // Opening review or an attachment can shorten the visible chat.
    new ResizeObserver(() => {
        if (followScroll) requestFollow();
        else if (nearEnd()) { followScroll = true; updateReturnButton(); }
    }).observe(conversation);
    conversation.addEventListener('scroll', () => {
        if (!followScroll || conversation.scrollTop !== followedTop) followScroll = nearEnd();
        followedTop = undefined;
        updateReturnButton();
    }, {passive:true});
    button('return-live', event => {
        followScroll = true;
        scrollToLatest();
        if (event.detail === 0) conversation.focus({preventScroll:true});
        updateReturnButton();
        const mark = records.get(lastId)?.lastStep?.querySelector('.step-mark[data-state=running]');
        if (mark && canAnimate()) mark.animate([{translate:'0 16px',opacity:.25},{translate:'0 0',opacity:1}],
            {duration:220, easing:EASE, id:'nova-return-star'});
    });

    // Store only completed render blocks. Keep a measured shell so unloading
    // a block does not move the viewport or the parent turn's sticky prompt.
    let dynamicRendering = true;
    const blockNamespace = crypto.getRandomValues(new Uint32Array(2)).join('-');
    let nextBlockId = 0;
    let activeWrites = 0;
    const waitingWrites = new Set();
    const cachedBlocks = new Map();
    const blockByElement = new WeakMap();
    let cacheFailed = false;

    function cacheVisibility(entries) {
        for (const entry of entries) {
            const block = blockByElement.get(entry.target);
            if (!block) continue;
            block.near = entry.isIntersecting;
            block.shown = entry.boundingClientRect.height > 0;
            updateBlock(block);
        }
    }

    const blockObserver = new IntersectionObserver(cacheVisibility,{
        root:conversation,rootMargin:'1000px 0px'
    });

    function inUse(element) {
        const selection = window.getSelection();
        return element.contains(document.activeElement) || (selection && !selection.isCollapsed && selection.containsNode(element,true));
    }
    // The blocks that leave in one frame are measured before any of them goes:
    // one layout of the chat, not one for each block.
    const toUnload = new Set();
    function unloadBlocks() {
        const leaving = [...toUnload].filter(block => !block.near && !block.pending && block.element.hasChildNodes() && !inUse(block.element));
        toUnload.clear();
        const heights = leaving.map(({element}) => element.getBoundingClientRect().height);
        leaving.forEach(({element}, index) => {
            if (!heights[index]) return;
            element.style.height = heights[index]+'px';
            element.replaceChildren();
        });
    }
    function updateBlock(block) {
        waitingWrites.delete(block);
        if (cacheFailed || block.pending) return;
        const {element,id} = block;
        if (block.near && !element.hasChildNodes()) {
            block.pending = true;
            post('renderCacheRead',{id});
        } else if (!block.near && element.hasChildNodes()) {
            if (!block.shown || inUse(element)) return;
            if (block.saved) {
                if (!toUnload.size) requestAnimationFrame(unloadBlocks);
                toUnload.add(block);
            } else if (activeWrites < 4) {
                activeWrites++;
                block.pending = true;
                post('renderCacheStore',{id,html:element.innerHTML});
            } else {
                waitingWrites.add(block);
            }
        }
    }

    const cachedTags = new Set(['P','CODE','STRONG','EM','A','DIV','PRE','SPAN']);
    const cachedClasses = new Set(['tool-line','tool-line add','tool-line del','diff-mark','diff-text','word-change','code-line','tool-call','heading','codeblock','codehead','list-item','list-item nested','marker','quote','rule','table','table-row','table-row head','cell','cell center','cell end','file-ref','tok-c','tok-s','tok-n','tok-k','tok-f','tok-add','tok-del']);
    function restoreBlock(html, element) {
        // Rebuild only nodes the renderer emits. Never insert cached HTML into
        // the live document or restore arbitrary attributes from disk.
        const template = document.createElement('template');
        template.innerHTML = html;
        function copy(node, parent) {
            if (node.nodeType===Node.TEXT_NODE) { parent.append(node.data); return; }
            if (!cachedTags.has(node.tagName)) return;
            // A step mark is rebuilt from its state alone, with its localized label.
            if (node.tagName==='SPAN' && node.className==='step-mark') {
                parent.append(makeStepMark(STEP_STATE_TEXT[node.dataset.state] ? node.dataset.state : 'neutral'));
                return;
            }
            if (node.tagName==='DIV' && node.className==='codehead') {
                parent.append(codeHeader(node.dataset.info || '',node.querySelector('[data-numbers]')?.getAttribute('aria-pressed') === 'true'));
                return;
            }
            const clean = el(node.localName);
            if (cachedClasses.has(node.className)) clean.className = node.className;
            tableRole(clean, parent);
            if (node.tagName==='A') {
                if (node.className==='file-ref' && FILE_REF.test(node.dataset.file || '')) {
                    clean.dataset.file = node.dataset.file;
                    if (/^\d{1,7}$/.test(node.dataset.line || '')) clean.dataset.line = node.dataset.line;
                    clean.title = t('Open in editor');
                } else if (/^https?:\/\//.test(node.getAttribute('href') || '')) clean.href = node.getAttribute('href');
            }
            parent.append(clean);
            for (const child of node.childNodes) copy(child,clean);
            if (clean.className==='tool-call') {
                const state = clean.querySelector(':scope > .step-mark')?.dataset.state || 'neutral';
                setStepState(clean,state);
                clean.setAttribute('aria-label',clean.textContent + ', ' + stepStateText(state));
            }
        }
        for (const child of template.content.childNodes) copy(child,element);
    }

    function receiveCachedBlock(data) {
        const block = cachedBlocks.get(data.id);
        if (!block) return;
        block.pending = false;
        if (data.storing) activeWrites--;
        if (data.failed) {
            cacheFailed = true;
            post('renderCacheRecover');
            return;
        }
        if (data.storing) {
            block.saved = true;
        } else {
            restoreBlock(data.html,block.element);
            block.element.style.height = '';
        }
        updateBlock(block);
        while (activeWrites < 4 && waitingWrites.size) updateBlock(waitingWrites.values().next().value);
    }

    function sealBlock(record) {
        const blockElement = record.body;
        // A running tool's output is still coming: its block stays live.
        const active = blockElement.closest?.('details.tool.running') ||
            blockElement.querySelector?.('details.tool.running');
        // A block is text: the steps of the flow sit beside it, never inside it.
        // One that holds a step anyway is left live rather than restored without
        // it. The text of reasoning and of tool output, inside a step, is cached
        // as before; a tool-call row keeps its mark (restoreBlock rebuilds it).
        const flow = blockElement.querySelector?.('details, .ignored-call');
        if (active || flow || !dynamicRendering || cacheFailed || !record.assistant || !blockElement.hasChildNodes()) return;
        const block = {element:blockElement,start:record.blockStart,end:record.offset,id:'render-'+blockNamespace+'-'+(++nextBlockId),near:true};
        cachedBlocks.set(block.id,block);
        blockByElement.set(blockElement,block);
        blockObserver.observe(blockElement);
        record.blocks.push(block);
        record.blockStart = record.offset;
        record.body = el('div','render-block');
        blockElement.after(record.body);
    }

    // Inline Markdown subset. File references (`src/a.js:12`, src/a.js) become
    // links the host validates and opens; only http(s) URLs get an href.
    const FILE_REF = /^(?:\.{0,2}\/)?(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.[A-Za-z][\w]{0,7}(?::\d{1,7}(?::\d{1,5})?)?$/;
    const tokens = new RegExp([
        '`[^`\n]+`', '\\*\\*[^*\n]+\\*\\*', '__[^_\n]+__',
        '\\[[^\\]\n]{1,300}\\]\\(https?://[^\\s)]{1,2000}\\)', 'https?://[^\\s<>()`]{1,2000}',
        '(?<![\\w*])\\*(?![\\s*])[^*\n]{1,300}?(?<![\\s*])\\*(?![\\w*])',
        '(?<![\\w/.@-])(?:\\.{0,2}/)?(?:[\\w@.+-]+/)+[\\w@+-][\\w@.+-]*\\.[A-Za-z]\\w{0,7}(?::\\d{1,7})?(?![\\w/])',
        '(?<![\\w/.@-])[\\w@+-][\\w@.+-]*\\.[A-Za-z]\\w{0,7}:\\d{1,7}(?![\\w/])'
    ].join('|'), 'g');
    function fileLink(text, child) {
        const [, file, line] = /^(.+?)(?::(\d+))?(?::\d+)?$/.exec(text);
        const link = el('a', 'file-ref');
        link.dataset.file = file;
        if (line) link.dataset.line = line;
        link.title = t('Open in editor');
        link.append(child);
        return link;
    }
    function inline(node, line) {
        tokens.lastIndex = 0;
        let start = 0;
        for (let count = 0, match; count < 80 && (match = tokens.exec(line)); count++) {
            node.append(line.slice(start, match.index));
            const expr = match[0];
            let content;
            if (expr[0] === '`') {
                content = el('code');
                content.textContent = expr.slice(1, -1);
                if (FILE_REF.test(content.textContent)) content = fileLink(content.textContent, content);
            } else if (expr.startsWith('**') || expr.startsWith('__')) {
                content = el('strong');
                content.textContent = expr.slice(2, -2);
            } else if (expr[0] === '*') {
                content = el('em');
                content.textContent = expr.slice(1, -1);
            } else if (expr[0] === '[') {
                const split = expr.indexOf('](');
                content = el('a');
                content.href = expr.slice(split + 2, -1);
                content.textContent = expr.slice(1, split);
            } else if (/^https?:/.test(expr)) {
                const url = expr.replace(/[.,;:!?]+$/, '');
                content = el('a');
                content.href = content.textContent = url;
                tokens.lastIndex = match.index + url.length;
            } else {
                content = fileLink(expr, expr);
            }
            node.append(content);
            start = tokens.lastIndex;
        }
        node.append(line.slice(start));
    }
    function codeHeader(info, numbered) {
        const bar = el('div','codehead');
        bar.dataset.info = info.slice(0,512);
        const first = bar.dataset.info.split(/\s+/)[0];
        const explicit = /(?:^|\s)(?:filename|file|title|path)=(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(bar.dataset.info);
        const path = explicit ? explicit[1] || explicit[2] || explicit[3] :
            bar.dataset.info.split(/\s+/).find(part => FILE_REF.test(part));
        const lang = first && first !== path && !first.includes('=') ? first : languageOf(path);
        const badge = el('span','code-language');
        const badges = {javascript:'JS',typescript:'TS',python:'PY',rust:'RS',shell:'SH',bash:'SH',html:'<>',json:'{}'};
        badge.textContent = Object.hasOwn(badges,lang.toLowerCase()) ? badges[lang.toLowerCase()] :
            (lang ? lang.slice(0,4).toUpperCase() : '</>');
        // The name says more than the badge, or it stays out: never "JS js".
        const names = {js:'JavaScript',javascript:'JavaScript',jsx:'JavaScript',ts:'TypeScript',typescript:'TypeScript',tsx:'TypeScript',py:'Python',python:'Python',
            rs:'Rust',rust:'Rust',sh:'Shell',bash:'Shell',zsh:'Shell',shell:'Shell',md:'Markdown',yml:'YAML',rb:'Ruby',kt:'Kotlin',cs:'C#',json:'JSON',html:'HTML'};
        const plain = Object.hasOwn(names,lang.toLowerCase()) ? names[lang.toLowerCase()] : lang;
        const name = el('span','code-name');
        name.textContent = path ? baseName(path) : plain.toUpperCase() === badge.textContent ? '' : plain || t('Code');
        if (name.textContent) badge.setAttribute('aria-hidden','true');
        name.title = bar.dataset.info || t('Code');
        const numbers = el('button','icon');
        numbers.type = 'button';
        numbers.dataset.numbers = '1';
        numbers.setAttribute('aria-label',t('Toggle line numbers'));
        numbers.setAttribute('aria-pressed',String(numbered));
        numbers.title = t('Toggle line numbers');
        numbers.innerHTML = svg('M4 4h1v5M4 9h2M4 15a1 1 0 0 1 2 0l-2 4h2M10 6h10M10 12h10M10 18h10');
        const copy = el('button','icon');
        copy.type = 'button';
        copy.dataset.copy = '1';
        copy.title = t('Copy code block');
        copy.innerHTML = ICON_COPY;
        copy.setAttribute('aria-label',copy.title);
        bar.append(badge,name,numbers,copy);
        return bar;
    }
    // Split token spans only on demand. Newlines remain literal text and
    // CSS counters never enter the clipboard, even with wrapped lines.
    function numberCode(code) {
        if (code.querySelector('.code-line')) return;
        const fragment = document.createDocumentFragment();
        let row = el('span','code-line');
        for (const token of code.childNodes) {
            const lines = token.textContent.split('\n');
            for (let i=0;i<lines.length;i++) {
                if (i) {
                    fragment.append(row,'\n');
                    row = el('span','code-line');
                }
                if (!lines[i]) continue;
                if (token.nodeType === Node.TEXT_NODE) row.append(lines[i]);
                else {
                    const part = token.cloneNode(false);
                    part.textContent = lines[i];
                    row.append(part);
                }
            }
        }
        if (row.hasChildNodes()) fragment.append(row);
        code.replaceChildren(fragment);
    }
    function finishCode(record) {
        if (!record.code) return;
        window.highlightCodeBlock?.(record.code, record.lang);
        record.code.closest('.codeblock').querySelector('[data-numbers]').disabled = false;
        record.code = null;
    }
    function codeBlock(parent, info) {
        const block = el('div','codeblock');
        const bar = codeHeader(info,false);
        bar.querySelector('[data-numbers]').disabled = true;
        const pre = el('pre');
        const code = el('code');
        pre.append(code);
        block.append(bar, pre);
        parent.append(block);
        return code;
    }
    // Keep only the unfinished line as text. On newline it is formatted once;
    // streamed chunks never cause a re-render of the earlier conversation.
    function addPart(record, text) {
        if (!text.length) return;
        if (!record.preview) {
            if (record.code) {
                record.preview = document.createTextNode('');
                record.code.append(record.preview);
            } else {
                record.preview = el('p');
                record.previewText = document.createTextNode('');
                record.preview.append(record.previewText);
                record.body.append(record.preview);
            }
        }
        (record.previewText || record.preview).appendData(text);
        if (record.previewText && record.mode !== 'tool') shapePreview(record.preview, record.previewText);
    }
    // A line shows what it is from its first letters, instead of its dash turning
    // into a dot at the end. The row of a table waits for its last cell.
    function shapePreview(row, text) {
        if (row.shaped) return;
        const found = /^(?:([ \t]*)([-*+]|\d{1,4}[.)])[ \t]+(?=\S)|#{1,6}[ \t]+(?=\S)|>[ \t]+(?=\S)| {0,3}(\|))/.exec(text.data);
        if (!found) { row.shaped = text.data.length > 12; return; }
        row.shaped = true;
        if (found[3]) { row.hidden = true; return; }
        row.lead = found[0];
        text.data = text.data.slice(found[0].length);
        if (found[2]) row.prepend(listMarker(row, found[1], found[2]));
        else row.className = found[0][0] === '#' ? 'heading' : 'quote';
    }
    function listMarker(row, indent, sign) {
        row.className = indent.replace(/\t/g,'  ').length >= 2 ? 'list-item nested' : 'list-item';
        const marker = el('span','marker');
        marker.textContent = /\d/.test(sign) ? sign : '•';
        return marker;
    }
    // A table keeps its rows in one box, so its columns line up. Its first row is
    // the head, unless a second one comes without the line of dashes between them.
    function tableRole(node, parent) {
        const role = node.className === 'table' ? 'table' : /^table-row\b/.test(node.className) ? 'row' :
            /^cell\b/.test(node.className) ? (parent.className === 'table-row head' ? 'columnheader' : 'cell') : '';
        if (role) node.setAttribute('role', role);
    }
    function tableRow(record, line) {
        let table = record.table;
        if (!table || table.box !== record.body.lastElementChild) {
            table = record.table = {box:el('div','table'), align:null};
            tableRole(table.box);
            record.body.append(table.box);
        } else if (!table.align) {
            table.align = [];
            table.box.firstChild.replaceWith(tableLine(table.first, 'table-row', []));
        }
        table.first ??= line;
        table.box.append(tableLine(line, table.box.hasChildNodes() ? 'table-row' : 'table-row head', table.align || []));
    }
    // A bar after a backslash belongs to the text.
    const tableCells = line => line.trim().replace(/^\|/,'').replace(/(?<!\\)\|$/,'').split(/(?<!\\)\|/).map(cell => cell.trim());
    function tableLine(line, className, align) {
        const row = el('div',className);
        tableRole(row);
        for (const [i,text] of tableCells(line).entries()) {
            const cell = el('div',align[i] ? 'cell ' + align[i] : 'cell');
            tableRole(cell, row);
            inline(cell, text.replace(/\\\|/g,'|'));
            row.append(cell);
        }
        return row;
    }
    // The line of dashes says how the columns are aligned. The line above it is the
    // head, written with bars at its ends or without.
    function tableRule(record, line) {
        if (record.preview) record.preview.remove();
        const align = tableCells(line).map(cell => /^:.*:$/.test(cell) ? 'center' : cell.endsWith(':') ? 'end' : '');
        const last = record.lastLine;
        if (last?.row && last.row === record.body.lastElementChild && last.line.includes('|') && tableCells(last.line).length === align.length) {
            last.row.remove();
            tableRow(record, last.line);
        }
        const table = record.table;
        const found = table && !table.align && table.box === record.body.lastElementChild;
        // A dash in a cell is text: without a head to close, the line is put back.
        if (!found) { if (record.preview) record.body.append(record.preview); return false; }
        table.align = align;
        table.box.firstChild.replaceWith(tableLine(table.first, 'table-row head', align));
        return true;
    }
    function lineCounts(added, removed) {
        const node = el('span','line-counts');
        const plus = el('span','added'), minus = el('span','removed');
        plus.textContent = '+' + compactCount(added);
        minus.textContent = '−' + compactCount(removed);
        // A count of nothing is noise: a new file has no red zero.
        if (added || !removed) node.append(plus);
        if (added && removed) node.append(' ');
        if (removed) node.append(minus);
        node.title = '+' + num(added) + ' −' + num(removed);
        return node;
    }
    // Compare adjacent minus/plus runs by line. Keep whole-line tints for
    // large or unrelated lines and wrap only text inside the syntax spans.
    function wordDiff(before, after) {
        const split = text => text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\s]/gu) || [];
        if (before.textContent.length > 1200 || after.textContent.length > 1200) return;
        const a = split(before.textContent), b = split(after.textContent);
        if (!a.length || !b.length || a.length * b.length > 16000) return;
        const width = b.length + 1;
        const lengths = new Uint16Array((a.length + 1) * width);
        for (let i=a.length-1;i>=0;i--) for (let j=b.length-1;j>=0;j--) {
            const k = i*width+j;
            lengths[k] = a[i] === b[j] ? 1 + lengths[k+width+1] : Math.max(lengths[k+width],lengths[k+1]);
        }
        if (!lengths[0]) return;
        const sharedA = new Set(), sharedB = new Set();
        let i=0, j=0;
        while (i<a.length && j<b.length) {
            if (a[i] === b[j]) { sharedA.add(i++); sharedB.add(j++); }
            else if (lengths[(i+1)*width+j] >= lengths[i*width+j+1]) i++;
            else j++;
        }
        function mark(root, words, shared) {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            let word=0, offset=0, node;
            const nodes = [];
            while ((node=walker.nextNode())) nodes.push(node);
            for (const text of nodes) {
                let start=0, plain=0;
                const parts = [];
                while (start < text.length) {
                    const end = Math.min(text.length, start + words[word].length - offset);
                    if (!shared.has(word) && words[word].trim()) {
                        const change = el('span','word-change');
                        change.textContent = text.data.slice(start,end);
                        parts.push(text.data.slice(plain,start), change);
                        plain = end;
                    }
                    offset += end-start;
                    if (offset === words[word].length) { word++; offset=0; }
                    start = end;
                }
                if (parts.length) text.replaceWith(...parts, text.data.slice(plain));
            }
        }
        mark(before,a,sharedA);
        mark(after,b,sharedB);
    }
    function trackEdit(tool, sign, text) {
        if (sign === '-') {
            if (tool.previousSign !== '-') tool.minus = [];
            tool.removed++;
            if (tool.minus.length < 80) tool.minus.push(text);
        } else if (sign === '+') {
            tool.added++;
            const prior = tool.minus?.shift();
            if (prior) wordDiff(prior,text);
        } else tool.minus = undefined;
        tool.previousSign = sign;
    }
    const TABLE_RULE = /^ {0,3}\|?(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*:?-*:?[ \t]*\|?[ \t]*$/;
    function finishLine(record, newline) {
        const line = (record.previewText ? (record.preview.lead || '') + record.previewText.data : record.preview?.data || '').replace(/\r$/, '');
        if (record.assistant && !record.thinking && !record.running && line.startsWith(TOOL_PREFIX) && !record.code) {
            if (record.preview) record.preview.remove();
            record.preview = null; record.previewText = null;
            startTool(record, line.slice(TOOL_PREFIX.length).trim().replace(/\.\.\.$/, '').trim());
            return;
        }
        if (record.mode === 'tool') {
            if (record.activeTool && toolArgument(record.activeTool, line)) {
                if (record.preview) record.preview.remove();
                record.preview = null; record.previewText = null;
                return;
            }
            // Tool arguments and output are shown as written, without Markdown.
            // The lines of an edit are its diff: the sign in a column of its own,
            // the text highlighted as the language of the file.
            const row = record.preview || record.body.appendChild(el('p'));
            const tool = record.activeTool;
            const sign = tool?.details.dataset.kind === 'edit' && /^[+-](?: |$)/.test(line) ? line[0] : '';
            row.className = sign === '+' ? 'tool-line add' : sign === '-' ? 'tool-line del' : 'tool-line';
            if (sign) {
                const mark = el('span','diff-mark'), text = el('span','diff-text');
                mark.textContent = line.slice(0, 2);
                text.textContent = line.slice(2);
                if (tool.lang) window.highlightCodeBlock?.(text, tool.lang);
                row.replaceChildren(mark, text);
            } else row.textContent = line;
            if (tool?.details.dataset.kind === 'edit') trackEdit(tool, sign, row.lastElementChild);
            if (tool && tool.output.length < PREVIEW_CHARS) {
                tool.output = (tool.output + (tool.output ? '\n' : '') + line).slice(0, PREVIEW_CHARS);
                scheduleToolPreview(tool);
            }
            record.preview = null; record.previewText = null;
            return;
        }
        const fence = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
        if (fence) record.table = null;
        if (fence && (!record.code || (fence[1][0] === record.fence[0] &&
                                      fence[1].length >= record.fence.length && !fence[2].trim()))) {
            if (record.preview) record.preview.remove();
            if (record.code) {
                finishCode(record);
            } else {
                record.lang = fence[2].trim().split(/\s/)[0];
                if (FILE_REF.test(record.lang)) record.lang = languageOf(record.lang);
                record.code = codeBlock(record.body, fence[2].trim());
                record.fence = fence[1];
            }
        } else if (record.code) {
            if (record.preview) record.preview.data = line + (newline ? '\n' : '');
            else if (newline) record.code.append('\n');
        } else if (TABLE_RULE.test(line) && (tableRule(record, line) || line.includes('---'))) {
            record.preview?.remove();
        } else if (record.table && line.includes('|') || /^ {0,3}\|.*\|[ \t]*$/.test(line)) {
            record.preview?.remove();
            tableRow(record, line);
        } else {
            const row = record.preview || record.body.appendChild(el('p'));
            row.replaceChildren();
            row.hidden = false;
            const heading = /^(#{1,6})[ \t]+(.+)$/.exec(line);
            const item = !heading && /^([ \t]*)([-*+]|\d{1,4}[.)])[ \t]+(.+)$/.exec(line);
            const quote = !heading && !item && /^>[ \t]?(.*)$/.exec(line);
            let body = line;
            if (heading) { row.className = 'heading'; body = heading[2]; }
            else if (/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)) { row.className = 'rule'; body = ''; }
            else if (item) { row.append(listMarker(row, item[1], item[2])); body = item[3]; }
            else if (quote) { row.className = 'quote'; body = quote[1]; }
            else row.className = '';
            inline(row, body);
            record.table = null;
            record.lastLine = {row, line};
        }
        record.preview = null;
        record.previewText = null;
    }
    // Live events from the companion agent: ESC ] 7770 ; <event> BEL.
    const EVENT = /\x1b\]7770;([^\x07\x1b]{1,90})\x07/g;
    const TOOL_PREFIX = '🛠️ ';
    function append(record, text) {
        let last = 0;
        for (const match of text.matchAll(EVENT)) {
            appendText(record, text.slice(last, match.index));
            panelEvent(record, match[1]);
            last = match.index + match[0].length;
        }
        appendText(record, text.slice(last));
    }
    // A user prompt is long when its text no longer fits the room the folded bubble
    // gives it: three lines, or the room the bubble has left when that is smaller, as
    // it is for a message whose thumbnails share the bubble. The preview is as tall as
    // that room and ends in the fade panel.css draws over the button. The room is the
    // block's own laid-out height, and the button row is not there until the block is
    // known to be long — what the marking decides is exactly whether it has to be
    // there, so the measure settles on either side of it.
    // It is measured only while folded, so an open prompt keeps the button that folds it
    // again, and only while laid out, so a hidden panel does not mark every prompt long.
    // A measure makes the browser lay out the whole chat again if anything
    // changed since the last one. So a measure is two steps, a reading that
    // returns its writing, and those of one moment go together: all the readings,
    // then all the writings. A chat that opens is built first and measured once.
    let measures;
    function measureAll(readings) {
        for (const write of readings.map(read => read())) write?.();
    }
    function measure(node, reading) {
        if (measures) measures.set(node, () => reading(node));
        else reading(node)?.();
    }
    function builtTogether(build) {
        measures = new Map();
        try { build(); }
        finally { const readings = [...measures.values()]; measures = undefined; measureAll(readings); }
    }
    const measuring = (reading, of = node => node) => new ResizeObserver(entries => {
        measureAll(entries.map(entry => () => { const node = of(entry.target); return node && reading(node); }));
    });
    const overflows = node => node.scrollHeight > node.clientHeight + 1;
    function readPromptFold(record) {
        const toggle = record.promptToggle;
        if (!toggle) return;
        const box = record.article, body = record.body;
        const expanded = box.classList.contains('prompt-expanded');
        const long = !expanded && body.clientHeight ? overflows(body) : box.hasAttribute('data-prompt-long');
        return () => {
            box.toggleAttribute('data-prompt-long', long);
            toggle.parentElement.hidden = !long;
            toggle.firstElementChild.textContent = t(expanded ? 'Show less' : 'Show more');
            toggle.setAttribute('aria-expanded', String(expanded));
        };
    }
    function updatePromptFold(record) { measure(record, readPromptFold); }
    function setPromptExpanded(record, open) {
        record.article.classList.toggle('prompt-expanded', open);
        if (!open) record.article.scrollTop = 0;
        updatePromptFold(record);
    }
    // Width changes rewrap the prompt, and a panel shown again lays it out for the first time.
    const promptRecords = new WeakMap();
    const promptObserver = measuring(readPromptFold, node => promptRecords.get(node));
    // Finish the current line and continue the reply inside another container.
    function moveBody(record, container) {
        if (record.preview) finishLine(record, false);
        finishCode(record);
        record.table = null;
        const old = record.body;
        if (old.hasChildNodes()) {
            sealBlock(record);
            if (record.body === old) record.body = el('div','render-block');
        }
        container.append(record.body);
    }
    const STEP_STATE_TEXT = {
        running: 'Running', pending: 'Waiting', done: 'Done', error: 'Completed with errors',
        interrupted: 'interrupted', ignored: 'Ignored', neutral: 'State unavailable'
    };
    function stepStateText(state) { return t(STEP_STATE_TEXT[state] || STEP_STATE_TEXT.neutral); }
    // Motion belongs only to live appends. Replaying a chat or restoring a
    // cached block must never replay a tool's success or scroll its contents.
    // One curve for everything that arrives: quick to answer, slow to settle.
    const EASE = 'cubic-bezier(.2,.8,.2,1)';
    const motion = matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)');
    function canAnimate() {
        return motion.matches && !document.hidden &&
            !document.body.matches('.vscode-reduce-motion,.vscode-high-contrast,.vscode-high-contrast-light');
    }
    const travel = new WeakMap();
    function startStep(record, details) {
        setStepState(details,'running');
        const previous = record.lastStep;
        record.lastStep = details;
        if (!record.streaming || !previous || !canAnimate()) return;
        // A batch can finish several steps in one frame. Only the step still
        // running needs geometry, and even a long diff gets a short trail.
        requestAnimationFrame(() => {
            if (!details.isConnected || details.dataset.state !== 'running' || !canAnimate()) return;
            const mark = details.querySelector('.step-mark');
            const distance = mark.getBoundingClientRect().top - previous.querySelector('.step-mark').getBoundingClientRect().top;
            if (distance > 0) travel.set(mark, mark.animate([{translate:'0 -' + Math.min(distance,96) + 'px'}, {translate:'0 0'}],
                {duration:260, easing:EASE, id:'nova-travel'}));
        });
    }
    // While the model writes, the star beats once with each group of words,
    // in the frame that draws them: it keeps the model's pace and asks for no
    // frame of its own.
    let beats = 0;
    function beat(record) {
        const mark = document.body.hasAttribute('data-quiet') && canAnimate() && record.lastStep?.querySelector('.step-mark[data-state=running]');
        if (!mark) return;
        const swing = (1 - Math.cos(++beats * Math.PI / 6)) / 2;
        mark.style.setProperty('--beat', swing.toFixed(3));
    }
    function makeStepMark(state = 'neutral') {
        const mark = el('span','step-mark');
        mark.dataset.state = state;
        mark.dataset.label = stepStateText(state);
        mark.setAttribute('role','img');
        mark.setAttribute('aria-label',stepStateText(state));
        return mark;
    }
    function setStepState(node, state) {
        const next = STEP_STATE_TEXT[state] ? state : 'neutral';
        node.dataset.state = next;
        const mark = node.querySelector('.step-mark');
        if (mark) {
            if (next !== 'running' && travel.has(mark)) {
                travel.get(mark).cancel();
                travel.delete(mark);
            }
            if (next !== 'running') mark.style.removeProperty('--beat');
            mark.dataset.state = next;
            mark.dataset.label = stepStateText(next);
            mark.setAttribute('aria-label',stepStateText(next));
        }
        const summary = node.querySelector(':scope > summary');
        if (summary) {
            const result = summary.querySelector('.tool-result')?.textContent;
            const label = summary.dataset.stepLabel || summary.dataset.tip || '';
            summary.setAttribute('aria-label',[label,result,stepStateText(next)].filter(Boolean).join(', '));
        }
    }
    function flowTurn(record) { record.article.closest('.chat-turn')?.classList.add('flow'); }
    function setToolLabel(name, info, prefix = '') {
        name.replaceChildren();
        if (info.dir) {
            // A long path goes to the next line after a slash, not in a name.
            // The folder gives way first, from its left: the name stays whole.
            const dir = el('span','tool-dir'), inner = el('span');
            for (const part of info.dir.split(/(?<=\/)/)) inner.append(part, document.createElement('wbr'));
            dir.append(inner);
            name.append(dir);
        }
        const file = el('span','tool-name' + (info.command ? ' command' : ''));
        file.textContent = prefix ? prefix + ' ' + info.text : info.text;
        name.append(file);
        if (info.extra) {
            const extra = el('span','tool-extra');
            extra.textContent = info.extra;
            name.append(extra);
        }
        if (info.path) name.title = info.path;
    }
    function readToolPreview(preview) {
        const long = preview.isConnected && preview.clientHeight > 0 && overflows(preview);
        return () => { preview.toggleAttribute('data-long', long); };
    }
    const toolPreviewObserver = measuring(readToolPreview);
    const changedPreviews = new Set();
    function measurePreviewSoon(preview) {
        if (!changedPreviews.size) requestAnimationFrame(() => {
            const readings = [...changedPreviews].map(node => () => readToolPreview(node));
            changedPreviews.clear();
            measureAll(readings);
        });
        changedPreviews.add(preview);
    }
    // The closed row shows two lines and fades: the head of the output is enough,
    // and a command that prints thousands of lines must not copy them all per line.
    const PREVIEW_CHARS = 2000;
    function scheduleToolPreview(tool) {
        if (tool.previewFrame) return;
        tool.previewFrame = requestAnimationFrame(() => { tool.previewFrame = 0; updateToolPreview(tool); });
    }
    function updateToolPreview(tool) {
        if (tool.previewFrame) { cancelAnimationFrame(tool.previewFrame); tool.previewFrame = 0; }
        // Blank lines around the output would only take the two lines of the preview.
        const output = (tool.output || '').replace(/^(?:[ \t]*\n)+/, '').trimEnd();
        tool.preview.textContent = output;
        tool.preview.hidden = !output;
        if (output) tool.preview.title = output;
        else tool.preview.removeAttribute('title');
        tool.preview.removeAttribute('data-long');
        showCard(tool);
        if (output) measurePreviewSoon(tool.preview);
    }
    // The extension of a file names its language for the highlighter, which
    // knows the usual ones and leaves the others plain.
    function languageOf(path) { return (/\.([A-Za-z0-9+]+)$/.exec(String(path || '')) || [])[1]?.toLowerCase() || ''; }
    function showCard(tool) { tool.card.hidden = !tool.command?.textContent && tool.preview.hidden; }
    function drawCommand(tool) {
        const text = tool.commandText.trim();
        tool.command.textContent = text;
        window.highlightCodeBlock?.(tool.command, 'sh');
        if (text) { tool.summary.dataset.tip = '$ ' + text; tool.summary.dataset.stepLabel = '$ ' + text; tool.summary.setAttribute('aria-label', '$ ' + text); }
        const title = commandTitle(text);
        setToolLabel(tool.name, {text: title || t('Terminal'), command: !!title});
        showCard(tool);
    }
    // The lines a tool call prints before it runs are its arguments. A command
    // goes into its box; Mistral's "path=" line names the file of an edit.
    function toolArgument(tool, line) {
        if (tool.ran) return false;
        if (tool.command) {
            tool.commandText += (tool.commandText ? '\n' : '') + line;
            drawCommand(tool);
            return true;
        }
        if (!tool.wantsPath) return false;
        const value = line.trim();
        if (value === 'path=') { tool.pathNext = true; return true; }
        if (!tool.pathNext || !value || /\s/.test(value)) return false;
        tool.wantsPath = tool.pathNext = false;
        tool.lang = languageOf(value);
        setToolLabel(tool.name, toolPath(value));
        tool.summary.dataset.tip = tool.summary.dataset.stepLabel = t('Edit') + ' ' + value;
        tool.summary.setAttribute('aria-label', tool.summary.dataset.stepLabel);
        return true;
    }
    // An open tool shows its output in a box of limited height. When there is
    // more, Show more opens the box in place and Open in editor puts the whole
    // output in a tab of its own, where it can be searched and copied.
    function readTool(body) {
        const details = body.parentElement;
        if (!details?.open || details.classList.contains('output-open')) return;
        const long = overflows(body);
        return () => { body.toggleAttribute('data-long', long); };
    }
    function measureTool(body) { measure(body, readTool); }
    const toolBodyObserver = measuring(readTool);
    function foldTool(tool, record) {
        const {details, body} = tool;
        const bar = el('div','more-bar');
        const more = el('button','more-button');
        more.type = 'button';
        more.textContent = t('Show more');
        more.setAttribute('aria-expanded','false');
        more.addEventListener('click', () => {
            const open = !details.classList.contains('output-open');
            details.classList.toggle('output-open', open);
            more.textContent = t(open ? 'Show less' : 'Show more');
            more.setAttribute('aria-expanded', String(open));
            if (!open) { measureTool(body); if (details.getBoundingClientRect().top < 0) details.scrollIntoView({block:'nearest'}); }
        });
        bar.append(more);
        if (record.events) {
            const editor = el('button','more-button');
            editor.type = 'button';
            editor.innerHTML = glyph('open');
            editor.append(t('Open in editor'));
            editor.addEventListener('click', () => {
                if (tool.ordinal !== undefined) post('openToolOutput', {id: record.id, ordinal: tool.ordinal, kind: details.dataset.kind});
            });
            bar.append(editor);
        }
        body.after(bar);
        toolBodyObserver.observe(body);
    }
    function startTool(record, label, index) {
        flowTurn(record);
        if (!record.events) {
            record.activeTool = null;
            const row = record.body.appendChild(el('p','tool-call'));
            row.textContent = stepText(label);
            row.prepend(makeStepMark('neutral'));
            setStepState(row,'neutral');
            row.setAttribute('aria-label',stepText(label) + ', ' + stepStateText('neutral'));
            return;
        }
        if (!index && record.lastRun) { record.tools.clear(); record.lastRun = 0; }
        const details = el('details','tool');
        const info = toolInfo(label);
        details.dataset.kind = info.kind;
        if (info.more) details.dataset.more = '1';
        const summary = el('summary');
        const words = stepText(label);
        summary.dataset.tip = words;
        summary.dataset.stepLabel = words;
        // The head of the row is one line that never wraps: icon, label, and the
        // result with the time on the right. The box of the command goes under it.
        const head = el('span','tool-head');
        head.innerHTML = glyph(info.icon, info.kind);
        const name = el('span','tool-label');
        setToolLabel(name,info);
        const time = el('span','tool-time');
        const status = el('span','tool-state');
        const preview = el('span','tool-preview');
        preview.hidden = true;
        // The box under the row: the command, when there is one, then the head
        // of the output. Both stay on screen while the row is closed.
        const card = el('span','tool-card');
        const command = info.command !== undefined ? el('code','tool-command') : null;
        if (command) card.append(command);
        card.append(preview);
        card.hidden = true;
        const meta = el('span','tool-meta');
        meta.append(time,status);
        head.append(name,meta);
        summary.append(makeStepMark('pending'),head,card);
        summary.setAttribute('aria-label',words);
        const body = el('div','tool-body');
        details.append(summary, body);
        // A change is what an edit is for: its diff is open from the start.
        if (info.kind === 'edit') details.open = true;
        record.article.append(details);
        const tool = {details, summary, head, name, body, status, time, card, command, preview, added:0, removed:0, output:'', previewFrame:0, started: Date.now(),
            commandText: info.command || '', lang: languageOf(info.path), wantsPath: !!info.wantsPath, pathNext: !!info.wantsPath && /path=\s*$/.test(label), ran: false};
        if (command) drawCommand(tool);
        record.tools.set(index || record.tools.size + 1, tool);
        record.activeTool = tool;
        toolPreviewObserver.observe(preview);
        // An edit restored open from history fires a toggle on insertion too.
        let restoredOpen = details.open && !record.streaming;
        foldTool(tool, record);
        details.addEventListener('toggle', () => {
            // A step restored open was measured with the chat it came back with.
            if (restoredOpen) { restoredOpen = false; return; }
            measureTool(body);
            if (details.open && canAnimate())
                body.animate([{opacity:.5, translate:'0 -2px'}, {opacity:1, translate:'0 0'}],
                    {duration:160, easing:EASE, id:'nova-open'});
            readToolPreview(preview)();
            measurePreviewSoon(preview);
        });
        setStepState(details,'pending');
        moveBody(record, body);
        record.mode = 'tool';
    }
    // Rows the extension writes into the reply for what only it knows: the turn
    // was interrupted, the context was compacted, a permission was answered.
    // They sit on the rail with the steps, stay outside every group, and come
    // back with the chat from the history like the agent's own events.
    function metaRow(record, event) {
        const [kind, subject = '', ...rest] = event.split(' ');
        const fields = Object.fromEntries(rest.map(part => part.split('=')));
        const what = subject === 'browser.start' ? t('Chrome') : subject;
        let icon, text, state, tip = '';
        if (kind === 'interrupted') { icon = 'stop'; text = t('Turn interrupted'); state = 'interrupted'; }
        else if (kind === 'compacted') { icon = 'fold'; text = t('Context compacted'); state = 'done';
            tip = t('The context was close to full: the agent summarized the older turns and went on.');
            // Asked for by the user: how much room it made.
            if (subject) { text += ': ' + num(Number(subject)) + ' → ' + num(Number(rest[0])) + ' ' + t('tokens'); tip = t('The agent summarized the older turns, as you asked. Every message is still here.'); } }
        else if (kind === 'loop') { icon = 'warn'; text = t('Repeated reasoning stopped'); state = 'done';
            tip = t('The model was writing the same passage again and again. The agent closed its reasoning and let it go on.'); }
        else if (kind === 'loop-round') { icon = 'warn'; text = t('Same steps repeated'); state = 'done';
            tip = t('The model did the same reasoning and the same calls three times, with the same results. The agent asked it to try something else.'); }
        else if (kind === 'loop-stop') { icon = 'stop'; text = t('Turn stopped: the model was going in circles'); state = 'interrupted';
            tip = t('The model repeated the same steps after being asked to change. It is still loaded: tell it what to try instead.'); }
        else if (kind === 'allowed') { icon = 'shield'; state = 'done';
            text = t('Allowed') + ': ' + what + (fields.by === 'full' ? ' · ' + t('Full access') : fields.by === 'session' ? ' · ' + t('for this session') : ''); }
        else { icon = 'shield'; state = 'error';
            text = t('Denied') + ': ' + what + (fields.why === 'expired' ? ' · ' + t('no answer within 30 s') : ''); }
        const row = el('div','meta-row');
        row.dataset.meta = kind;
        row.innerHTML = glyph(icon, kind === 'denied' ? 'err' : '');
        const label = el('span','tool-label');
        label.textContent = text;
        row.append(makeStepMark(state), label);
        if (tip) row.dataset.tip = tip;
        setStepState(row, state);
        row.setAttribute('aria-label', text + ', ' + stepStateText(state));
        flowTurn(record);
        const running = record.running && record.tools.get(record.running);
        if (running) running.details.after(row);
        else if (record.thinking) record.thinking.after(row);
        else { record.article.append(row); moveBody(record, record.article); }
    }
    function panelEvent(record, event) {
        if (!record.assistant) return;
        let match;
        if (event === 'events') { record.events = true; return; }
        if (event === 'interrupted' || /^compacted(?: \d+ \d+)?$/.test(event) || /^loop(-round|-stop)?$/.test(event) || /^(allowed|denied) [a-z][a-z0-9.-]{0,47}( |$)/.test(event)) { metaRow(record, event); return; }
        if (event === 'think-tool') {
            endIgnoredCall(record);
            const row = el('div','ignored-call');
            row.innerHTML = glyph('warn');
            const name = el('span','tool-label');
            name.textContent = t('Tool call written in the reasoning, ignored');
            const time = el('span','tool-time');
            row.append(makeStepMark('ignored'),name,time);
            row.dataset.tip = t('The model wrote a tool call inside its reasoning. The agent does not run calls written there, so the model has to repeat it after the reasoning.');
            row.tabIndex = 0;
            setStepState(row,'ignored');
            flowTurn(record);
            if (record.thinking) record.thinking.after(row);
            else { record.article.append(row); moveBody(record, record.article); }
            record.ignoredCall = {row, time, started: Date.now()};
            return;
        }
        if (event === 'think') {
            if (record.thinking) return;
            const details = el('details','thinking');
            details.open = true;
            details.classList.add('live');
            const summary = el('summary');
            summary.innerHTML = glyph('think');
            const name = el('span','tool-label');
            name.textContent = t('Reasoning');
            const time = el('span','tool-time');
            summary.dataset.stepLabel = t('Reasoning');
            summary.append(makeStepMark('running'),name,time);
            // The text goes into a card of its own, so the blocks a long
            // reasoning is sealed into stay one card, with one fold.
            const body = el('div','think-body');
            details.append(summary, body);
            details.dataset.started = String(Date.now());
            record.article.append(details);
            record.thinking = details;
            startStep(record,details);
            flowTurn(record);
            record.mode = 'text';
            moveBody(record, body);
        } else if (event === '/think') {
            closeThinking(record);
            moveBody(record, record.article);
        } else if ((match = /^run ([1-9]\d*) (\S+)$/.exec(event))) {
            endIgnoredCall(record);
            const index = Number(match[1]);
            // Numbers restart each round. Mistral used to send only run/done.
            // Never reuse a previous round's card or print output as Markdown.
            record.events = true;
            if (index <= record.lastRun) record.tools.clear();
            if (!record.tools.has(index)) startTool(record, match[2], index);
            const tool = record.tools.get(index);
            tool.ran = true;
            // The host finds this run's output in the reply by the same count.
            tool.ordinal = record.runCount = (record.runCount ?? -1) + 1;
            record.activeTool = tool;
            record.lastRun = record.running = index;
            tool.details.classList.add('running');
            startStep(record,tool.details);
            tool.started = Date.now();
            tool.status.setAttribute('aria-label', t('Running'));
            record.mode = 'tool';
            moveBody(record, tool.body);
            record.mode = 'tool';
        } else if ((match = /^done (\d+)( .*)?$/.exec(event)) && Number(match[1]) === record.running) {
            const tool = record.tools.get(record.running);
            tool.details.classList.remove('running');
            // Flush even a final line without a newline in the tool's body,
            // while the record still knows which tool owns that line.
            moveBody(record, record.article);
            updateToolPreview(tool);
            measureTool(tool.body);
            record.running = 0;
            record.mode = 'text';
            record.activeTool = null;
            if (tool.added || tool.removed) {
                const counts = lineCounts(tool.added,tool.removed);
                tool.time.before(counts);
                tool.summary.dataset.stepLabel += ', ' + counts.title;
                tool.minus = undefined;
            }
            const result = showResult(tool, match[2] || '');
            const failed = !!tool.details.querySelector('.tool-result.err');
            const interrupted = result?.why === 'interrupted' || tool.details.dataset.state === 'interrupted';
            tool.details.classList.add('done');
            tool.status.innerHTML = glyph(failed ? 'warn' : 'check');
            stamp(tool.time, Date.now() - tool.started);
            markEmpty(tool.details);
            tool.status.setAttribute('aria-label', interrupted ? t('interrupted') : failed ? t('Error') : t('Done'));
            setStepState(tool.details,interrupted ? 'interrupted' : failed ? 'error' : 'done');
            if (record.streaming && !failed && !interrupted && canAnimate())
                tool.head.animate([{backgroundColor:'color-mix(in srgb, var(--px-mark-ok) 20%, transparent)'}, {backgroundColor:'transparent'}],
                    {duration:500, easing:EASE, id:'nova-success'});
        }
    }
    // Plain words for the tool errors people meet most.
    function errorReason(why) {
        if (/user denied Chrome browser start/i.test(why)) return t('Chrome start not allowed (denied, or no answer within 30 s)');
        if (/Operation not permitted|getaddrinfo|Could not resolve|connect .* failed/i.test(why)) return t('network blocked by the sandbox or unreachable');
        if (/^interrupted$/i.test(why)) return t('interrupted');
        if (/Tool unavailable in this panel mode/i.test(why)) return t('not allowed in this session mode');
        if (/^exit \d+$/.test(why)) return t('exit code ') + why.slice(5);
        return why;
    }
    // What the model received from a tool, measured by the companion agent:
    // "b=15234 read=1-487 part", "entries=14 more", "matches=0", "err".
    function showResult(tool, fields) {
        const f = {};
        // file= and why= take the rest of the line: names and reasons have spaces.
        const named = / (file|why)=(.*)$/.exec(fields);
        if (named) { f[named[1]] = named[2]; fields = fields.slice(0, named.index); }
        for (const token of fields.trim().split(/\s+/)) {
            const [key, value] = token.split('=');
            if (key) f[key] = value ?? true;
        }
        const plural = (n, one, many) => num(n) + ' ' + (n === 1 ? t(one) : t(many));
        let text = '';
        if (f.err) text = t('error') + (f.why ? ': ' + errorReason(f.why) : '');
        else if (typeof f.read === 'string') {
            const [first, last] = f.read.split('-').map(Number);
            if (last >= first) text = (tool.details.dataset.more ? t('lines') + ' ' + num(first) + '–' + num(last) : plural(last - first + 1, 'line', 'lines')) + (f.part ? ' · ' + t('partial') : '');
            const name = tool.details.dataset.more && f.file && tool.details.querySelector(':scope > summary .tool-label');
            if (name) setToolLabel(name,toolPath(f.file),t('Continue reading'));
        } else if (f.entries !== undefined) text = plural(Number(f.entries), 'entry', 'entries') + (f.more ? '+' : '');
        else if (f.matches !== undefined) text = Number(f.matches) ? plural(Number(f.matches), 'match', 'matches') : t('no matches');
        const summary = tool.details.querySelector(':scope > summary');
        if (f.why === 'interrupted') setStepState(tool.details,'interrupted');
        else if (f.err) setStepState(tool.details,'error');
        const bytes = Number(f.b);
        // The words of the system say more than ours only when the network failed.
        if (f.why && summary) summary.dataset.tip = (summary.dataset.tip || '') + '\n' + t('Error') + ': ' + errorReason(f.why) + (/getaddrinfo|resolve|connect /i.test(f.why) ? ' · ' + f.why : '');
        if (bytes > 0 && summary) {
            const size = bytes < 1024 ? bytes + ' B' : decimal(bytes / 1024) + ' KB';
            summary.dataset.tip = (summary.dataset.tip || '') + '\n' + t('Sent to the model') + ': ' + size;
        }
        if (!text || !summary) return f;
        const result = el('span', 'tool-result' + (f.err ? ' err' : ''));
        result.textContent = text;
        if (typeof f.read === 'string' && !tool.details.querySelector(':scope > summary .tool-name')) summary.querySelector('.tool-extra')?.remove();
        summary.querySelector('.tool-time').before(result);
        setStepState(tool.details,tool.details.dataset.state || 'running');
        return f;
    }
    // A tool or reasoning block with no visible text: reads and lists show
    // their result only to the model, and a round can skip reasoning.
    function blockEmpty(details) {
        const body = details.classList.contains('tool') ? details.querySelector('.tool-body') : details;
        if (!body || body.querySelector('.render-block[style*="height"]')) return false;
        for (const node of body.children) if (node.tagName !== 'SUMMARY' && node.textContent.trim()) return false;
        return true;
    }
    function markEmpty(details) {
        const empty = blockEmpty(details);
        details.classList.toggle('empty', empty);
        if (empty) details.open = false;
        const summary = details.querySelector(':scope > summary');
        summary?.setAttribute('aria-disabled', String(empty));
        // With nothing to open, the row is a static line of the flow: it leaves
        // the Tab order, and the arrow keys of the transcript still reach it.
        if (empty) summary?.setAttribute('tabindex','-1'); else summary?.removeAttribute('tabindex');
    }
    // The rows of the flow are one list for the keyboard: from a row, the arrows
    // go to the previous or next row that is on screen, Home and End to the
    // first and the last. Tab still goes
    // through the controls as before; a plain tool-call row, which Tab skips,
    // takes the focus only from the arrows.
    const STEP_ROWS = '.steps-fold, details.tool > summary, details.thinking > summary, .ignored-call, .meta-row, p.tool-call';
    const shownRow = node => node.checkVisibility ? node.checkVisibility() : node.getClientRects().length > 0;
    $('messages').addEventListener('keydown', event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
        if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
        const row = event.target instanceof Element && event.target.matches(STEP_ROWS) ? event.target : null;
        if (!row) return;
        const rows = [...$('messages').querySelectorAll(STEP_ROWS)].filter(shownRow);
        const at = rows.indexOf(row);
        const next = event.key === 'Home' ? rows[0] : event.key === 'End' ? rows.at(-1) : rows[at + (event.key === 'ArrowDown' ? 1 : -1)];
        event.preventDefault();
        if (!next || next === row) return;
        if (next.matches('p.tool-call, .meta-row') && !next.hasAttribute('tabindex')) next.tabIndex = -1;
        next.focus();
        next.scrollIntoView({block:'nearest'});
    });
    $('messages').addEventListener('click', event => {
        const summary = event.target instanceof Element && event.target.closest('summary');
        const details = summary?.parentElement;
        if (!details?.matches('details.tool, details.thinking')) return;
        if (!details.open && blockEmpty(details)) event.preventDefault();
        else details.classList.add('interactive');
    }, true);
    // Durations under 0.1 s come from replayed history and say nothing.
    function stamp(node, ms) {
        if (!node || !(ms >= 100)) return;
        node.textContent = duration(ms);
        node.dataset.ms = String(ms);
    }
    function endIgnoredCall(record) {
        if (!record.ignoredCall) return;
        stamp(record.ignoredCall.time, Date.now() - record.ignoredCall.started);
        record.ignoredCall = null;
    }
    // Finished reasoning shows its first lines and fades, like the output of
    // a tool: the answer stays close to the prompt, and Show more opens the
    // rest. Rewrapping, a block loaded back and a font change measure again.
    function readThinking(body) {
        const details = body.parentElement;
        if (!details || details.classList.contains('think-open')) return;
        const long = !details.classList.contains('live') && overflows(body);
        return () => { body.toggleAttribute('data-long', long); };
    }
    function measureThinking(body) { measure(body, readThinking); }
    const thinkingObserver = measuring(readThinking);
    function foldThinking(details) {
        const body = details.querySelector(':scope > .think-body');
        if (!body || details.querySelector(':scope > .think-more')) return;
        const more = el('button','more-button think-more');
        more.type = 'button';
        more.textContent = t('Show more');
        more.setAttribute('aria-expanded','false');
        more.addEventListener('click', () => {
            const open = !details.classList.contains('think-open');
            details.classList.toggle('think-open', open);
            more.textContent = t(open ? 'Show less' : 'Show more');
            more.setAttribute('aria-expanded', String(open));
            if (!open) { measureThinking(body); if (body.getBoundingClientRect().top < 0) details.scrollIntoView({block:'nearest'}); }
        });
        body.after(more);
        thinkingObserver.observe(body);
        measureThinking(body);
    }
    function closeThinking(record) {
        if (!record.thinking) return;
        stamp(record.thinking.querySelector('.tool-time'), Date.now() - Number(record.thinking.dataset.started));
        record.thinking.classList.remove('live');
        setStepState(record.thinking,'done');
        markEmpty(record.thinking);
        foldThinking(record.thinking);
        endIgnoredCall(record);
        record.thinking = null;
    }
    function appendText(record, text) {
        let start = 0;
        for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n',start)) {
            addPart(record, text.slice(start,end));
            record.offset += end-start+1;
            finishLine(record, true);
            if (!record.code && !record.table && record.body.childElementCount >= 48) sealBlock(record);
            start = end + 1;
        }
        addPart(record, text.slice(start));
        record.offset += text.length-start;
    }
    function finishLast() {
        const last = records.get(lastId);
        if (!last) return;
        if (last.preview) finishLine(last, false);
        finishCode(last);
        if (last.thinking) { closeThinking(last); }
        endIgnoredCall(last);
        last.running = 0;
        for (const tool of last.tools.values()) {
            tool.details.classList.remove('running');
            updateToolPreview(tool);
            if (tool.details.dataset.state === 'running' || tool.details.dataset.state === 'pending') setStepState(tool.details,'neutral');
        }
        last.activeTool = null;
        last.mode = 'text';
        sealBlock(last);
        if (last.assistant && last.events) {
            for (const tool of last.tools.values()) markEmpty(tool.details);
        }
        foldSteps(last);
        if (last.assistant && !last.actions && last.article.textContent.trim()) {
            // Outside the render blocks, so dynamic rendering never caches them.
            const actions = el('div','message-actions');
            const copy = el('button','icon');
            copy.type = 'button';
            copy.dataset.copyMessage = last.id;
            copy.title = t('Copy reply'); copy.setAttribute('aria-label', t('Copy reply'));
            copy.innerHTML = ICON_COPY;
            const resend = el('button','icon resend');
            resend.type = 'button';
            resend.dataset.resend = '1';
            resend.title = t('Send the last prompt again'); resend.setAttribute('aria-label', t('Send the last prompt again'));
            resend.innerHTML = ICON_RESEND;
            // Copy only when there is an answer: it leaves out reasoning and tools.
            const answer = [...last.article.children].some(node => node.classList.contains('render-block') &&
                (node.textContent.trim() || node.style.height));
            actions.append(...(answer ? [copy] : []), resend);
            last.article.append(actions);
            last.actions = actions;
        }
    }
    // A long turn, once it is over, is its answer: the steps before it become
    // one row that counts them, and opens them again. The rows stay where they
    // are and only leave the view, so nothing of a step has to be rebuilt.
    const FOLD_FROM = 4;
    const openedSteps = new Set();
    const FLOW_ROWS = 'details.tool, details.thinking, .ignored-call, .meta-row, p.tool-call';
    function foldSteps(record) {
        if (!record.assistant || record.fold) return;
        const nodes = [...record.article.children];
        const rows = nodes.filter(node => node.matches(FLOW_ROWS));
        const tools = rows.filter(node => node.matches('details.tool'));
        if (tools.length < FOLD_FROM) return;
        // Where a turn was cut, and one with no words after its steps, the
        // steps are what there is to read.
        const end = nodes.indexOf(rows.at(-1)) + 1;
        if (rows.some(node => node.dataset.meta === 'interrupted') ||
            !nodes.slice(end).some(node => node.classList.contains('render-block') && (node.textContent.trim() || node.style.height))) return;
        const steps = nodes.slice(nodes.indexOf(rows[0]), end).filter(node => node.dataset.meta !== 'denied');
        const count = kind => tools.filter(node => node.dataset.kind === kind).length;
        const reads = count('read'), edits = count('edit'), commands = count('term'), pages = count('web');
        const failed = tools.filter(node => node.dataset.state === 'error').length;
        const say = (n, one, many) => n ? n + ' ' + t(n === 1 ? one : many) : '';
        const parts = [say(reads,'read','reads'), say(edits,'edit','edits'), say(commands,'command','commands'), say(pages,'web page','web pages'),
            say(tools.length - reads - edits - commands - pages,'other tool','other tools')].filter(Boolean);
        const button = el('button','steps-fold');
        button.type = 'button';
        const label = el('span','tool-label');
        label.textContent = tools.length + ' ' + t('steps');
        const detail = el('span','steps-detail');
        // A number never ends a line without what it counts.
        detail.textContent = parts.map(part => part.replaceAll(' ','\u00a0')).join(' · ');
        button.append(makeStepMark('done'));
        button.insertAdjacentHTML('beforeend', glyph('tools'));
        const text = el('span','steps-text');
        text.append(label, ' ', detail);
        button.append(text);
        const errors = say(failed,'error','errors');
        if (errors) { const bad = el('span','steps-failed'); bad.textContent = errors; text.append(' ', bad); }
        button.insertAdjacentHTML('beforeend', ICON_CHEVRON);
        button.setAttribute('aria-label', [label.textContent, ...parts, errors].filter(Boolean).join(', '));
        rows[0].before(button);
        record.fold = {button, steps, open:true};
        // Whoever is reading a step keeps it: scrolled up, focus or a selection
        // inside, or a row opened by hand.
        const selection = window.getSelection();
        const reading = record.streaming && (!(followScroll || nearEnd()) || steps.some(node => node.contains(document.activeElement) ||
            node.classList.contains('interactive') || (selection && !selection.isCollapsed && selection.containsNode(node,true))));
        if (reading) openedSteps.add(record.id);
        const after = nodes.slice(end), open = openedSteps.has(record.id);
        if (record.streaming && !open) {
            travelWith(after, () => { setStepsOpen(record, false); if (followScroll) scrollToLatest(); }, 'nova-fold');
            if (canAnimate()) button.animate([{opacity:0}, {opacity:1}], {duration:320, easing:EASE, id:'nova-fold'});
        } else setStepsOpen(record, open);
        button.addEventListener('click', () => {
            travelWith([...record.article.children].slice([...record.article.children].indexOf(steps.at(-1)) + 1), () => setStepsOpen(record, !record.fold.open), 'nova-unfold');
            if (record.fold.open) openedSteps.add(record.id); else openedSteps.delete(record.id);
            if (record.fold.open && canAnimate()) steps.slice(0,10).forEach((node, index) => node.animate([{opacity:0, translate:'0 -4px'}, {opacity:1, translate:'0 0'}],
                {duration:180, delay:index * 25, fill:'backwards', easing:EASE, id:'nova-unfold'}));
        });
    }
    function setStepsOpen(record, open) {
        record.fold.open = open;
        record.fold.button.setAttribute('aria-expanded', String(open));
        for (const node of record.fold.steps) node.classList.toggle('folded', !open);
    }
    const ICON_COPY = svg('M9 9h10v10H9z M5 15V5h10');
    const ICON_RESEND = svg('M4 12a8 8 0 1 0 2.4-5.7 M4 4v4.5h4.5');
    const ICON_RESTORE = svg('M9 14 4 9l5-5 M4 9h10.5a5.5 5.5 0 0 1 0 11H11');
    const ICON_CHEVRON = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.25 8 9.75l3.5-3.5"/></svg>';
    function message(item, streaming = false) {
        if (item.id === null || item.id === undefined || typeof item.text !== 'string') return;
        const id = String(item.id);
        // The paths go to the model, but the chat shows thumbnails in their
        // place, so what the reader sees is the text with that block taken off.
        const shown = typeof item.display === 'string' ? item.display : item.text;
        let record = records.get(id);
        if (!record) {
            finishLast();
            const box = el('article','message');
            const role = item.role === 'user' ? 'user' : item.role === 'system' ? 'system' : 'assistant';
            box.dataset.role = role;
            // The chat shows a message the host names by its id; the id stays on
            // the article, so a test can ask for that message and no other.
            box.dataset.message = id;
            const author = el('div','author');
            author.textContent = role === 'user' ? t('You') : role === 'system' ? t('Session') : 'Proxima';
            const body = el('div','render-block');
            let promptToggle;
            if (role === 'user') {
                promptToggle = el('button','prompt-toggle');
                promptToggle.type = 'button';
                promptToggle.innerHTML = '<span></span>' + ICON_CHEVRON;
                promptToggle.addEventListener('click', () => setPromptExpanded(record, !box.classList.contains('prompt-expanded')));
            }
            box.append(author,body);
            if (promptToggle) {
                const fold = el('div','prompt-fold');
                fold.hidden = true;
                fold.append(promptToggle);
                box.append(fold);
            }
            const messages = $('messages');
            let group = messages.lastElementChild;
            if (role==='user' || !group) {
                group = el('div','chat-turn');
                messages.append(group);
            }
            group.append(box);
            record = {id:item.id, actions:null, lang:'', body, article:box, promptToggle, tools:new Map(), activeTool:null, mode:'text', events:false, lastRun:0, running:0, thinking:null, blocks:[], blockStart:0, offset:0, assistant:role==='assistant', displayed:0, limitNotice:null, code:null, fence:'', preview:null, previewText:null};
            if(role==='user' && !$('thread-title').dataset.named){
                const heading = shown.split('\n')[0].slice(0,80) || baseName(item.images?.[0]?.path || item.files?.[0]?.path || '');
                if (heading) { $('thread-title').dataset.full = heading; $('thread-title').dataset.named = '1'; }
            }
            if(role==='user') { $('thread-title').classList.toggle('echo', $('messages').querySelectorAll('article[data-role="user"]').length <= 1); drawTitle(); }
            records.set(id,record);
            if (promptToggle) { promptRecords.set(body, record); promptObserver.observe(body); }
            lastId = id;
            if (!$('empty').hidden) { $('empty').hidden = true; $('empty').classList.remove('settled'); renderProgress(); }
        }
        if (record.limitNotice) return;
        const limit = record.assistant && maxResponseCharacters;
        const available = limit ? limit - record.displayed : shown.length;
        let text = shown.slice(0, available);
        if (text.length < shown.length && /[\uD800-\uDBFF]$/.test(text)) text = text.slice(0,-1);
        record.streaming = streaming;
        append(record, text);
        if (streaming) beat(record);
        record.displayed += text.length;
        if (record.actions && text) record.article.append(record.actions);
        if (!record.fileRow && (item.images?.length || item.files?.length)) {
            // Above the bubble, not in it: the bubble stays in view over its
            // reply and is capped, and the files would be cut with it. Here all
            // of them are in sight, and they scroll away with the chat.
            const entries = [['images', true], ['files', false]].flatMap(([list, image]) => (item[list] || []).map(entry => {
                const path = typeof entry === 'string' ? entry : entry.path;
                return { path, name: baseName(path), image, uri: typeof entry === 'string' ? '' : entry.uri || '' };
            }));
            record.fileRow = messageFiles(entries);
            record.article.before(record.fileRow);
            // A message made only of files has no bubble to show.
            record.article.classList.toggle('bare', !shown.trim());
        }
        if (text.length < shown.length) {
            if (record.preview) finishLine(record,false);
            record.limitNotice = el('small');
            record.limitNotice.textContent = t('Display limit reached. Set Max Response Characters to 0 to show the full response.');
            record.body.after(record.limitNotice);
        }
        // Measured last, once the bubble is whole: the row of thumbnails takes
        // its room from the text, and a prompt that fits before it is not the
        // same prompt after it. The observer answers for a later relayout, but
        // the fold of a message that arrives is decided in this one.
        updatePromptFold(record);
        requestFollow();
    }
    function revealMatch(id,offset) {
        const record=records.get(String(id));
        if (!record) return;
        const block=record.blocks.find(item=>offset>=item.start && offset<item.end);
        if (offset>=record.displayed && record.limitNotice) {
            notice(t('This match is beyond the response display limit.'));
            return;
        }
        const element=block?.element || record.body;
        if (record.article.hasAttribute('data-prompt-long') && !record.article.classList.contains('prompt-expanded')) setPromptExpanded(record, true);
        if (!element.hasChildNodes() && block) {
            block.near = true;
            updateBlock(block);
        }
        followScroll=false;
        if (record.fold && !record.fold.open && element.closest('.folded')) { openedSteps.add(record.id); setStepsOpen(record, true); }
        element.scrollIntoView({block:'center'});
        element.classList.add('search-match');
        setTimeout(()=>element.classList.remove('search-match'),1600);
    }
    function resetMessages() {
        blockObserver.disconnect();
        promptObserver.disconnect();
        cachedBlocks.clear();
        waitingWrites.clear();
        toUnload.clear();
        activeWrites = 0;
        post('renderCacheReset');
        records.clear(); delete $('thread-title').dataset.named; delete $('thread-title').dataset.full; delete $('thread-title').dataset.custom; $('thread-title').classList.remove('echo'); drawTitle();
        lastId = undefined;
        $('messages').replaceChildren();
        if ($('empty').hidden) emptySince = performance.now();
        $('empty').hidden = false;
        renderProgress();
    }
    let changesKey = '';
    function setChanges(items, partial, live = false) {
        const files = $('change-files');
        const shownBefore = changesKey;
        changesKey = JSON.stringify((Array.isArray(items) ? items : []).map(change => change.relativePath));
        files.replaceChildren();
        const changes = Array.isArray(items) ? items : [];
        $('review').hidden = !changes.length && !partial;
        $('partial').hidden = !partial;
        for (const id of ['review-all','undo-all','commit-turn','keep-all']) $(id).hidden = !changes.length;
        const n = changes.length;
        $('change-title').textContent = n === 1 ? t('1 file') : n + ' ' + t('files');
        const sum = key => changes.reduce((total, change) => total + (change[key] || 0), 0);
        drawStats($('change-stats'), sum('added'), sum('removed'));
        // The title's counts open the same review, while there is one.
        $('thread-lines').disabled = !n;
        $('changes-toggle').dataset.tip = (n === 1 ? t('1 file changed') : n + t(' files changed')) + ' · +' + sum('added') + ' −' + sum('removed');
        const labels = {created:t('Created'), modified:t('Modified'), deleted:t('Deleted')};
        const letters = {created:'A', modified:'M', deleted:'D'};
        for (const change of changes.slice(0, 120)) {
            const li = el('li');
            const open = el('button','change-open');
            open.type = 'button';
            const kind = change.kind in letters ? change.kind : 'modified';
            const badge = el('span','badge '+kind);
            badge.innerHTML = glyph('file');
            badge.dataset.letter = letters[kind];
            const slash = change.relativePath.lastIndexOf('/');
            const name = el('span','name');
            name.textContent = change.relativePath.slice(slash + 1);
            const dir = el('span','dir');
            dir.textContent = slash > 0 ? change.relativePath.slice(0, slash) : '';
            const stats = el('span','diffbar');
            drawStats(stats, change.added || 0, change.removed || 0);
            stats.dataset.tip = '+' + (change.added || 0) + ' −' + (change.removed || 0);
            open.append(badge, name, dir);
            open.title = labels[kind] + ' · ' + change.relativePath;
            open.setAttribute('aria-label', labels[kind] + ' ' + change.relativePath + ', +' + (change.added || 0) + ' −' + (change.removed || 0) + '. ' + t('Open diff'));
            open.addEventListener('click', () => post('diff', {path:change.relativePath}));
            const restore = el('button','icon');
            restore.type = 'button';
            restore.innerHTML = ICON_RESTORE;
            restore.title = t('Restore file');
            restore.setAttribute('aria-label',t('Restore file')+' '+change.relativePath);
            restore.addEventListener('click',()=>post('revertChange',{path:change.relativePath}));
            li.append(open, lineCounts(change.added || 0,change.removed || 0), stats, restore);
            files.append(li);
        }
        if (changes.length > 120) {
            const li = el('li');
            const choose = el('button');
            choose.type = 'button';
            choose.textContent = t('Choose from all files…');
            choose.addEventListener('click', () => post('diff'));
            li.append(choose);
            files.append(li);
        }
        // The files of a turn arrive one after the other; the same list drawn
        // again, or a chat reopened from the history, stays still.
        if (live && changesKey !== shownBefore && canAnimate()) [...files.children].slice(0,8).forEach((row, index) =>
            row.animate([{opacity:0, translate:'-6px 0'}, {opacity:1, translate:'0 0'}],
                {duration:220, delay:index * 40, fill:'backwards', easing:EASE, id:'nova-file'}));
    }
    // Five blocks split between added and removed lines, as GitHub draws a diffstat.
    // Lines this chat added and removed, beside its title.
    function drawLines(lines) {
        const added = Math.max(0, Number(lines?.added) || 0), removed = Math.max(0, Number(lines?.removed) || 0);
        const node = $('thread-lines');
        node.hidden = !added && !removed;
        node.firstElementChild.textContent = added ? '+' + compactCount(added) : '';
        node.lastElementChild.textContent = removed ? '\u2212' + compactCount(removed) : '';
        const label = t('Lines changed in this chat') + ': +' + added + ' \u2212' + removed;
        node.setAttribute('aria-label', label);
        node.title = label + (node.disabled ? '' : ' · ' + t('Review changes'));
    }
    const compactCount = n => n >= 1000 ? Number((n / 1000).toFixed(n < 10000 ? 1 : 0)) + 'k' : String(n);
    function drawStats(node, added, removed) {
        const total = added + removed;
        const blocks = [];
        if (total) {
            const green = removed ? Math.min(4, Math.max(added ? 1 : 0, Math.round(5 * added / total))) : 5;
            const red = added ? Math.min(5 - green, Math.max(1, Math.round(5 * removed / total))) : 5;
            for (let i = 0; i < 5; i++) blocks.push(el('i', i < green ? 'a' : i < green + red ? 'd' : ''));
        }
        node.replaceChildren(...blocks);
        node.setAttribute('aria-label', '+' + added + ' −' + removed);
        node.setAttribute('role', 'img');
    }
    const copyTimers = new WeakMap();
    function copied(button, text) {
        announce(text);
        clearTimeout(copyTimers.get(button));
        button.dataset.copied = 'true';
        button.innerHTML = glyph('check');
        copyTimers.set(button, setTimeout(() => {
            delete button.dataset.copied;
            button.innerHTML = ICON_COPY;
            copyTimers.delete(button);
        }, 1300));
    }
    async function copyCode(text) {
        try {
            if (navigator.clipboard) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch { /* Fall back to the selected text in this webview. */ }
        const previous = document.activeElement;
        const copy = el('textarea','sr-only');
        copy.readOnly = true;
        copy.value = text;
        document.body.append(copy);
        copy.select();
        let success = false;
        try { success = document.execCommand('copy'); } catch {}
        copy.remove();
        if (previous instanceof HTMLElement) previous.focus({preventScroll:true});
        return success;
    }
    $('messages').addEventListener('click', async event => {
        const ref = event.target instanceof Element && event.target.closest('a.file-ref');
        if (ref) {
            event.preventDefault();
            post('openFile', {path: ref.dataset.file, line: Number(ref.dataset.line) || 0});
            return;
        }
        const action = event.target instanceof Element && event.target.closest('button[data-copy-message],button[data-resend]');
        if (action) {
            if (action.dataset.resend) post('resend'); else post('copyMessage', {id: Number(action.dataset.copyMessage)});
            return;
        }
        const numbers = event.target instanceof Element && event.target.closest('button[data-numbers]');
        if (numbers) {
            const on = numbers.getAttribute('aria-pressed') !== 'true';
            if (on) numberCode(numbers.closest('.codeblock').querySelector('code'));
            numbers.setAttribute('aria-pressed',String(on));
            // The previous cache entry may predate this choice.
            const block = blockByElement.get(numbers.closest('.render-block'));
            if (block) block.saved = false;
            return;
        }
        const target = event.target instanceof Element && event.target.closest('button[data-copy]');
        if (!target) return;
        const code = target.closest('.codeblock').querySelector('code');
        if (await copyCode(code.textContent)) copied(target, t('Code copied.'));
        else notice(t('Select and copy the code block.'));
    });
    function send(followUp) {
        if (!followUp && followUpWays.length) followUp = followUpWays[0];
        if (followUp && !followUpWays.includes(followUp)) return;
        closeMenu();
        if (!followUp) {
            if ($('send').disabled) return;
            // A mode picked with the keys a moment ago comes first.
            const changing = applyWantedMode() && state.phase==='ready';
            if (waiting) { waiting = false; refreshControls(); return; }
            if (changing || state.phase!=='ready' || requestedModel) {
                waiting = true;
                if (!active()) requestStart(preferred || configured);
                refreshControls();
                announce(t('It is sent when the model is ready.'));
                return;
            }
        }
        sentDraft = draft.value;
        notice('');
        refreshControls();
        outgoing = [sentDraft, attachmentBlock()].filter(Boolean).join('\n\n');
        post(followUp?'followUp':'send', {text:outgoing,interrupt:followUp==='interrupt'});
    }
    /**
     * The messages that wait for the model, already in the chat and in the shape
     * they will have in it. What can be done with one is beside it, in the place
     * of the word that says it waits.
     */
    let drawnQueue = '';
    function drawQueue() {
        const box = $('queue'), list = $('queue-list'), waiting = queued.filter(item => !item.held && !item.leaving);
        // A turn stops for a message only when it can: otherwise there is no such button.
        const last = state.phase==='busy' && state.canCancel && !state.compacting && !waiting.some(item => item.now) ? waiting.at(-1) : undefined;
        const key = JSON.stringify([queued, last?.id]);
        if (key===drawnQueue) return;
        drawnQueue = key;
        const focus = list.contains(document.activeElement) ? document.activeElement : null;
        const row = focus?.closest('li'), at = row ? [...list.children].indexOf(row) : -1, act = focus?.dataset.act, id = row?.dataset.id;
        const words = queued.map(item => item.held ? '' : item.now || item.leaving ? t('Sending…') : t('Queued'));
        list.replaceChildren(...queued.map((item, index) => {
            const line = el('li'), row = el('div','queue-row'), side = el('div','queue-side');
            line.dataset.id = String(item.id);
            const files = [...(item.images || []).map(file => ({...file, image:true})), ...(item.files || []).map(file => ({...file, image:false}))]
                .map(file => ({...file, name:baseName(file.path)}));
            if (files.length) line.append(messageFiles(files));
            if (item.text) {
                const text = el('div','queue-text'), lines = el('div');
                lines.textContent = item.text;
                if (item.text.length>120) text.title = item.text;
                text.append(lines);
                row.append(text);
            }
            // One word for the messages in the same state, by the last of them.
            const word = el('span','queue-word');
            word.textContent = words[index]===words[index + 1] ? '' : words[index];
            side.append(word);
            if (!item.leaving) {
                const about = ': ' + (item.text || files[0]?.name || '').slice(0,60), actions = el('div','queue-actions');
                const action = (act, icon, label) => {
                    const button = el('button','icon');
                    button.type = 'button'; button.dataset.act = act; button.innerHTML = glyph(icon);
                    button.title = label; button.setAttribute('aria-label', label + (act==='queueNow' ? '' : about));
                    button.onclick = () => {
                        if (act==='queueRemove') announce(t('Message removed from the queue'));
                        post(act,act==='queueNow' ? {} : {id:item.id});
                    };
                    actions.append(button);
                };
                action('queueRemove', 'trash', t('Remove from the queue'));
                action('queueEdit', 'edit', t('Edit'));
                if (item===last) action('queueNow', 'up', waiting.length>1 ? t('Interrupt and send all now') : t('Interrupt and send now'));
                side.append(actions);
            }
            row.append(side);
            line.append(row);
            return line;
        }));
        box.hidden = !queued.length;
        $('queue-held').hidden = !queued.some(item => item.held);
        $('return-queued').textContent = queued.length ? '· ' + queued.length + ' ' + t('queued') : '';
        // The keyboard stays on the message it was on, or on the one that took its place.
        if (focus) {
            const rows = [...list.children], next = rows.find(line => line.dataset.id===id) || rows[Math.min(at, rows.length - 1)];
            (next?.querySelector('[data-act="'+act+'"]') || draft).focus({preventScroll:true});
        }
        requestFollow();
    }
    button('queue-resume', () => { post('queueResume'); draft.focus(); });
    /** A message of the queue, back where it was written. What is there follows it. */
    function editQueued({text, items}) {
        const rest = draft.value.trim() ? '\n\n' + draft.value : '';
        recalled = -1; waiting = false;
        draft.value = text + rest;
        draft.focus(); draft.setSelectionRange(text.length,text.length);
        if (items?.length) addItems(items);
        refreshControls(); persist();
    }
    /** The message that waited for its model, once the model can take it. */
    function sendWaiting() {
        if (!waiting || requestedModel) return;
        if (state.phase==='ready' && !state.pending && (state.mode || state.selectedMode)===state.selectedMode) {
            waiting = false; refreshControls();
            if (!$('send').disabled) send();
        } else if (!active()) { waiting = false; refreshControls(); }
    }
    let prompts = [];
    let recalled = -1;
    let draftBeforeRecall;
    function recallPrompt(event) {
        if (!['ArrowUp','ArrowDown'].includes(event.key) || event.isComposing || event.keyCode===229 ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
            draft.selectionStart!==draft.selectionEnd) return;
        const older = event.key==='ArrowUp';
        // The last message still in the queue is nearer than the ones already sent.
        const last = older && recalled<0 && !draft.value && !attachments.length && queued.findLast(item => !item.leaving);
        if (last) { event.preventDefault(); post('queueEdit',{id:last.id}); return; }
        if (!prompts.length) return;
        const pos = draft.selectionStart;
        if (!older && recalled<0) return;
        // A newline proves there is another row. At the two outer paragraphs,
        // ask Chromium where the rendered line ends, including soft wrapping.
        const value = draft.value;
        if (older ? value.lastIndexOf('\n',pos-1)>=0 && pos>0 : value.indexOf('\n',pos)>=0) return;
        const edge = older ? 0 : value.length;
        if (pos!==edge) {
            const selection = window.getSelection();
            if (typeof selection?.modify!=='function') return;
            const top = draft.scrollTop;
            selection.modify('extend',older?'backward':'forward','lineboundary');
            const boundary = older ? draft.selectionStart : draft.selectionEnd;
            draft.setSelectionRange(pos,pos);
            draft.scrollTop = top;
            if (boundary!==edge) return;
        }
        event.preventDefault();
        if (recalled<0) draftBeforeRecall = {text:draft.value,pos};
        recalled = older ? Math.min(recalled+1,prompts.length-1) : recalled-1;
        draft.value = recalled<0 ? draftBeforeRecall.text : prompts[recalled];
        const caret = recalled<0 ? draftBeforeRecall.pos : 0;
        draft.setSelectionRange(caret,caret);
        refreshControls();
        persist();
    }
    const suggestions = $('reference-suggestions');
    let referenceRequest = 0, referenceTimer, referenceToken, referenceChoices=[], selectedReference=0;
    // The same popup lists the panel's own commands for a prompt that starts
    // with "/": the list comes with the page (src/slash-commands.js), the host
    // is not asked. A name typed in full closes it, so Enter sends the command.
    const COMMANDS = (() => { try { return JSON.parse(suggestions.dataset.commands || '[]'); } catch { return []; } })();
    const filesLabel = suggestions.getAttribute('aria-label');
    let referenceMode = 'file';

    function hideReferences() {
        clearTimeout(referenceTimer);
        referenceRequest++;
        referenceToken=undefined;
        referenceChoices=[];
        referenceMode='file';
        suggestions.hidden=true;
        $('commands').setAttribute('aria-expanded','false');
        suggestions.setAttribute('aria-label',filesLabel);
        draft.removeAttribute('aria-activedescendant');
    }
    // The name is searched from its start, and so is each word of what it does.
    function showCommands(typed, end) {
        const words = typed.slice(1).toLowerCase();
        const items = COMMANDS.filter(([name,text]) => name.startsWith(typed.toLowerCase()) || (words.length > 2 && (' '+text.toLowerCase()).includes(' '+words)));
        if (!items.length) return;
        closeMenu();
        referenceToken = {start:0,end};
        referenceMode = 'command';
        referenceChoices = items.map(([name]) => name);
        selectedReference = 0;
        suggestions.replaceChildren();
        for (const [index,[name,text]] of items.entries()) {
            const option = el('div');
            option.id = 'reference-'+index;
            option.setAttribute('role','option');
            const label = el('span','command-name'); label.textContent = name;
            const about = el('span','command-text'); about.textContent = text;
            option.append(label,' ',about);
            option.onmousedown = e => e.preventDefault();
            option.onclick = () => runCommand(name);
            suggestions.append(option);
        }
        suggestions.setAttribute('aria-label',t('Commands'));
        suggestions.hidden = false;
        $('commands').setAttribute('aria-expanded','true');
        markReference();
    }
    // A command runs at once: it takes nothing after its name. Its letters leave
    // the field, and a message that was being written stays.
    function runCommand(name) {
        hideReferences();
        if (/^\/[\w-]*\s*$/.test(draft.value)) { draft.value=''; persist(); refreshControls(); }
        const menu = COMMANDS.find(([known]) => known===name)?.[2];
        if (menu) return showMenu(menu, true);
        if (name==='/file') return $('files').click();
        post('command',{name});
    }
    $('commands').onmousedown = e => e.preventDefault();
    button('commands', () => {
        const open = !suggestions.hidden && referenceMode==='command';
        hideReferences();
        if (open) { if (draft.value==='/') { draft.value=''; persist(); refreshControls(); } return; }
        draft.focus();
        if (draft.value.trim()) return showCommands('/',0);
        draft.value='/'; draft.setSelectionRange(1,1);
        persist(); refreshControls(); showCommands('/',1);
    });
    function requestReferences() {
        hideReferences();
        if (draft.selectionStart!==draft.selectionEnd) return;
        const end=draft.selectionStart;
        const command=/^\/[\w-]{0,40}$/.exec(draft.value.slice(0,end));
        if (command && !draft.value.slice(end).trim()) { showCommands(command[0],end); return; }
        const match=/(?:^|\s)@([^\s"]{0,256})$/.exec(draft.value.slice(0,end));
        if (!match || /[@]/.test(match[1])) return;
        referenceToken={start:end-match[1].length-1,end};
        const request=referenceRequest;
        referenceTimer=setTimeout(()=>post('referenceSuggestions',{query:match[1],request}),180);
    }
    function markReference() {
        for (const [index,button] of [...suggestions.children].entries())
            button.setAttribute('aria-selected',String(index===selectedReference));
        draft.setAttribute('aria-activedescendant','reference-'+selectedReference);
        suggestions.children[selectedReference]?.scrollIntoView({block:'nearest'});
    }
    function insertReference(value) {
        if (!referenceToken) return;
        const text=referenceMode==='command' ? value : '@'+JSON.stringify(value)+' ';
        const {start,end}=referenceToken;
        if (draft.value.length-end+start+text.length>draft.maxLength) return;
        hideReferences();
        draft.setRangeText(text,start,end,'end');
        draft.focus();
        persist();
        refreshControls();
    }
    function showReferences(data) {
        if (data.request!==referenceRequest || !referenceToken || document.activeElement!==draft) return;
        if(draft.selectionStart!==referenceToken.end || draft.selectionEnd!==referenceToken.end) return;
        referenceChoices=data.items;
        selectedReference=0;
        suggestions.replaceChildren();
        for (const [index,value] of referenceChoices.entries()) {
            const option=el('div');
            option.id='reference-'+index;
            option.setAttribute('role','option');
            option.textContent=value;
            option.onmousedown=e=>e.preventDefault();
            option.onclick=()=>insertReference(value);
            suggestions.append(option);
        }
        suggestions.hidden=!referenceChoices.length;
        if (!suggestions.hidden) markReference();
    }
    draft.addEventListener('blur',hideReferences);
    draft.addEventListener('pointerdown',hideReferences);
    draft.addEventListener('input', () => { recalled=-1; waiting=false; persist(); refreshControls(); requestReferences(); });
    draft.addEventListener('keydown', event => {
        if (!suggestions.hidden && !event.isComposing) {
            if (event.key==='Escape') { event.preventDefault(); hideReferences(); return; }
            if (event.key==='ArrowUp' || event.key==='ArrowDown') {
                event.preventDefault();
                selectedReference=(selectedReference+(event.key==='ArrowUp'?-1:1)+referenceChoices.length)%referenceChoices.length;
                markReference(); return;
            }
            if ((event.key==='Tab' || event.key==='Enter') && !event.shiftKey) {
                event.preventDefault();
                const choice = referenceChoices[selectedReference];
                if (referenceMode==='command' && event.key==='Enter') runCommand(choice); else insertReference(choice);
                return;
            }
        }
        if (event.key==='Tab' && event.shiftKey && !event.isComposing && !modeLocked()) { event.preventDefault(); hideReferences(); nextMode(); return; }
        if (['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) hideReferences();
        recallPrompt(event);
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            if (event.metaKey && followUpWays.includes('interrupt')) send('interrupt'); else send();
        }
    });
    // The row under the message: what Proxima may do, the model and the context.
    // Each opens a menu over the box, one at a time.
    const MODES = [
        ['read','read',t('Read'),t('Reads and searches, changes nothing')],
        ['plan','plan',t('Plan'),t('Proposes, then you approve')],
        ['edit','edit',t('Edit'),t('Writes in the project, no network')],
        ['full','unlock',t('Full access'),t('Network, Chrome and other files')]
    ];
    const EFFORTS = {1:[t('Low'),t('Answers sooner')], 2:[t('High'),t('Reasons more before it writes')], 3:[t('Max'),t('For hard problems, much slower')]};
    const MENUS = {mode:['mode-chip',drawModeMenu], model:['model-chip',drawModelMenu], context:['context-meter',drawContextMenu]};
    // The model menu holds what the user picked and has not applied yet.
    let openMenu, fromKeys = false, askingFull = false, picked;
    let wantedMode, modeTimer;
    const chipModel = () => requestedModel || (active() ? state.model : preferred || configured);
    const modeLocked = () => languageSelector.disabled || state.phase==='terminal';
    function menuNode(tag, className, text) {
        const node = el(tag, className);
        if (text) node.textContent = text;
        return node;
    }
    /** New content for a menu or a chip, only when it changed; the focus stays on the same row. */
    function fill(node, ...children) {
        const next = el('div'); next.append(...children.filter(Boolean));
        if (node.drawn === next.innerHTML && node.childElementCount) return;
        node.drawn = next.innerHTML;
        const held = node.contains(document.activeElement) ? document.activeElement.dataset.key || 'first' : '';
        node.replaceChildren(...next.childNodes);
        if (held) ([...node.querySelectorAll('[data-key]')].find(item => item.dataset.key===held && !item.disabled) || firstControl(node))?.focus({preventScroll:true});
    }
    const controls = menu => [...menu.querySelectorAll('button,input')].filter(item => !item.disabled);
    const firstControl = menu => controls(menu).find(item => item.getAttribute('aria-checked')==='true') || controls(menu)[0];
    function showMenu(name, keys=false) {
        closeMenu(); hideReferences(); hideTip();
        $('tools').open = false;
        openMenu = name; fromKeys = keys;
        const menu = $(name+'-menu');
        menu.hidden = false; menu.scrollTop = 0;
        $(MENUS[name][0]).setAttribute('aria-expanded','true');
        MENUS[name][1]();
        firstControl(menu)?.focus({preventScroll:true});
    }
    // With the keys the focus goes back where it was; a pointer goes on writing.
    function closeMenu(focus=false) {
        if (!openMenu) return;
        const chip = $(MENUS[openMenu][0]);
        $(openMenu+'-menu').hidden = true;
        chip.setAttribute('aria-expanded','false');
        openMenu = picked = undefined; askingFull = false;
        if (focus) (fromKeys && chip.checkVisibility() ? chip : draft).focus();
    }
    for (const [name,[chip]] of Object.entries(MENUS))
        $(chip).addEventListener('click', e => { if (openMenu===name) closeMenu(true); else showMenu(name, !e.detail); });
    const inMenu = node => !!node?.closest?.('.compose-menu,[aria-controls="'+openMenu+'-menu"]');
    document.addEventListener('pointerdown', e => { if (openMenu && !inMenu(e.target)) closeMenu(); });
    document.addEventListener('focusout', e => { if (openMenu && e.relatedTarget && !inMenu(e.relatedTarget)) closeMenu(); });
    document.addEventListener('keydown', e => {
        if (!openMenu || !inMenu(e.target)) return;
        const menu = $(openMenu+'-menu');
        if (e.key==='Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); return; }
        const across = e.target.closest('.segments');
        const list = across && /^Arrow(Left|Right)$/.test(e.key) ? controls(across) : controls(menu);
        const at = list.indexOf(e.target);
        const next = e.key==='Home' ? 0 : e.key==='End' ? list.length-1 : e.key==='ArrowDown' || (across && e.key==='ArrowRight') ? at+1 :
            e.key==='ArrowUp' || (across && e.key==='ArrowLeft') ? (at<0 ? list.length : at)-1 : undefined;
        if (next===undefined || !list.length) return;
        e.preventDefault();
        list[(next+list.length)%list.length].focus();
    }, true);
    function menuRow(key, name, about, act, {icon='', fact='', on, disabled=false, tone=''}={}) {
        const row = el('button','menu-row'+(tone ? ' tone-'+tone : '')), text = el('span','menu-text');
        row.type = 'button'; row.dataset.key = key; row.disabled = disabled; row.onclick = act;
        if (on!==undefined) { row.setAttribute('role','radio'); row.setAttribute('aria-checked',String(on)); }
        if (icon) row.innerHTML = glyph(icon);
        text.append(menuNode('b','',name), menuNode('small','',about));
        row.append(text);
        if (fact) row.append(menuNode('span','menu-fact',fact));
        return row;
    }
    function menuButton(key, text, act, {kind='', disabled=false}={}) {
        const node = menuNode('button','menu-button'+(kind ? ' '+kind : ''),text);
        node.type = 'button'; node.dataset.key = key; node.disabled = disabled; node.onclick = act;
        return node;
    }
    function menuFoot(text, ...buttons) {
        const foot = el('div','menu-foot'), row = el('div','menu-buttons');
        if (text) foot.append(menuNode('span','',text));
        row.append(...buttons.filter(Boolean));
        if (row.childElementCount) foot.append(row);
        return foot;
    }
    const radios = (label, rows) => { const group = el('div'); group.setAttribute('role','radiogroup'); group.setAttribute('aria-label',label); group.append(...rows); return group; };
    /** What starting this model again takes here, when it is known. */
    const restartText = (model, start = t('It restarts the model')) => {
        const ms = profiles[model]?.launch;
        return start + (ms ? ', ' + t('usually ') + duration(Math.round(ms / 1000) * 1000) : '') + '. ' + t('The chat stays.');
    };

    function drawChips() {
        const mode = wantedMode || state.selectedMode || 'edit', [,icon,name] = MODES.find(([key]) => key===mode);
        const words = (long, brief) => [menuNode('span','long',long), menuNode('span','short',brief)];
        const svgNode = (...args) => { const node = el('span'); node.innerHTML = glyph(...args); return node.firstChild; };
        fill($('mode-chip'), svgNode(icon), menuNode('span','long',name), svgNode('down','chev'));
        $('mode-chip').dataset.mode = mode;
        $('mode-chip').title = t('Session mode') + ': ' + name + '\n' + t('Shift+Tab in the message changes it');
        $('mode-chip').setAttribute('aria-label', t('Session mode') + ': ' + name);
        const model = chipModel(), facts = profiles[model];
        const effort = EFFORTS[(active() && facts?.running || facts?.values)?.effort]?.[0];
        fill($('model-name'), ...words(names[model] || t('Model'), shortNames[model] || t('Model')), effort && menuNode('span','effort',effort), svgNode('down','chev'));
        $('model-chip').title = (names[model] || '') + ' · ' + (phases[state.phase] || t('Waiting')) + (effort ? '\n' + t('Reasoning') + ': ' + effort : '');
        $('model-chip').setAttribute('aria-label', t('Model') + ': ' + (names[model] || '') + (effort ? ', ' + t('Reasoning') + ' ' + effort : ''));
        fitRow();
        if (openMenu==='mode') drawModeMenu();
        if (openMenu==='model') drawModelMenu();
    }

    /** Takes from the row under the message what its width has no room for, one step
     * at a time. It measures only when the width or something in the row changed. */
    let fitted;
    function fitRow() {
        const row = $('mode-chip').parentElement, gap = row.querySelector('.compose-gap'), name = $('model-name');
        const width = row.clientWidth, seen = [...row.children].filter(node => !node.hidden).map(node => node.id);
        // A model at work leaves room for the buttons a draft brings, so that
        // nothing moves at the first letter: two of them, or Send during a summary.
        const room = $('interrupt').hidden || followUpWays.length ? 0 : !state.compacting ? 60 : $('send').hidden ? 34 : 0;
        const key = [width, seen, room, $('mode-chip').textContent, name.textContent, $('voice').getAttribute('aria-pressed')].join(' ');
        if (!width || key===fitted) return;
        fitted = key;
        gap.style.minWidth = room ? room + 'px' : '';
        const cut = () => row.scrollWidth > row.clientWidth || [...name.children].some(part => part.scrollWidth > part.clientWidth);
        row.className = 'compose-actions';
        for (let step = 1; step < 10 && cut(); step++) row.classList.add('fit-'+step);
    }

    function pickMode(value) {
        clearTimeout(modeTimer); modeTimer = undefined;
        wantedMode = undefined;
        closeMenu(true);
        if (value!==(state.selectedMode || 'edit')) post('sessionMode',{value, confirmed:true});
    }
    // Shift+Tab goes through the three modes that stay inside the project. A new
    // mode restarts the model, so it waits for the last press.
    function nextMode() {
        const order = ['read','plan','edit'];
        wantedMode = order[(order.indexOf(wantedMode || state.selectedMode || 'edit') + 1) % order.length];
        clearTimeout(modeTimer);
        modeTimer = setTimeout(applyWantedMode, 900);
        drawChips();
        announce(t('Session mode') + ': ' + MODES.find(([key]) => key===wantedMode)[2]);
    }
    function applyWantedMode() {
        clearTimeout(modeTimer); modeTimer = undefined;
        const value = wantedMode;
        if (!value || value===state.selectedMode || modeLocked()) { wantedMode = undefined; drawChips(); return false; }
        post('sessionMode',{value, confirmed:true});
        return true;
    }
    function drawModeMenu() {
        const mode = wantedMode || state.selectedMode || 'edit', locked = modeLocked();
        if (askingFull && !locked) {
            const ask = el('div','menu-ask');
            ask.append(menuNode('strong','',t('Give full access?')),
                menuNode('p','',t('It can use the network and Chrome, and write wherever your account can, until you change mode.')));
            fill($('mode-menu'), ask, menuFoot('', menuButton('cancel', t('Cancel'), () => { askingFull = false; drawModeMenu(); }),
                menuButton('give', t('Give access'), () => pickMode('full'), {kind:'risk'})));
            return;
        }
        fill($('mode-menu'), radios(t('Session mode'), MODES.map(([key,icon,name,about]) => menuRow(key, name, about,
            () => { if (key==='full' && mode!=='full') { askingFull = true; drawModeMenu(); } else pickMode(key); },
            {icon, on:key===mode, tone:key, disabled:locked && key!==mode}))),
        menuFoot(locked ? t('You can change it when the model is not working.') : t('macOS enforces these limits.') + (active() ? ' ' + restartText(state.model, t('A change restarts the model')) : '')));
    }

    function drawModelMenu() {
        const now = chipModel(), live = ['ready','busy'].includes(state.phase) && !requestedModel, moving = !live && (active() || !!requestedModel);
        picked ||= {model:now, values:{...profiles[now]?.values}};
        const {model, values} = picked, facts = profiles[model] || {values:{}, efforts:[]};
        const missing = !setup.agent || setup.models[model]===false, working = state.phase==='busy' || !!state.pending || sentDraft!==null;
        const delta = from => Object.fromEntries(Object.entries(values).filter(([key,value]) => from[key]!==undefined && from[key]!==value));
        const commit = then => {
            const changes = delta(facts.values);
            closeMenu(true);
            if (then) requestedModel = model;
            post('quickTuning',{model, values:changes, then});
            if (then) refreshControls(); else notice(t('Saved. It applies from the next chat.'));
        };
        // With no model running a choice costs nothing, so it is taken at once.
        const change = part => {
            Object.assign(values, part);
            if (!live) { const changes = delta(facts.values); Object.assign(facts.values, values); post('quickTuning',{model, values:changes}); drawChips(); }
            drawModelMenu();
        };
        const rows = Object.keys(shortNames).map(key => {
            const about = profiles[key], shown = key===model ? values : about?.values || {};
            const sees = key==='mistral' || shown.vision===1;
            return menuRow(key, names[key], setup.models[key]===false ? t('model file to choose') :
                [shown.context && shown.context / 1024 + 'K', sees && t('images')].filter(Boolean).join(' · '),
            () => {
                picked = {model:key, values:{...profiles[key]?.values}};
                if (!live) { preferred = key; drawAttachments(); persist(); refreshControls(); }
                drawModelMenu();
            }, {on:key===model, disabled:moving, fact:about?.speed ? t('about ') + Math.round(about.speed) + ' tok/s' : ''});
        });
        const settings = [];
        if (facts.efforts.length) {
            const row = el('div','menu-set wrap'), group = el('div','segments');
            group.setAttribute('role','radiogroup'); group.setAttribute('aria-label',t('Reasoning'));
            for (const level of facts.efforts) {
                const node = menuNode('button','',EFFORTS[level][0]);
                node.type = 'button'; node.dataset.key = 'effort-'+level; node.title = EFFORTS[level][1]; node.disabled = moving;
                node.setAttribute('role','radio'); node.setAttribute('aria-checked',String(level===values.effort));
                node.onclick = () => change({effort:level});
                group.append(node);
            }
            row.append(menuNode('b','',t('Reasoning')), group);
            settings.push(row);
        }
        const toggle = (key, name, about, act) => {
            const row = el('label','menu-set'), text = el('span','menu-text'), input = el('input','switch');
            input.type = 'checkbox'; input.dataset.key = key; input.disabled = moving;
            input.setAttribute('role','switch'); input.toggleAttribute('checked', values[key]===1);
            input.onchange = () => act(input.checked);
            text.append(menuNode('b','',name), menuNode('small','',about));
            row.append(text, input);
            settings.push(row);
        };
        if (values.mtp!==undefined) toggle('mtp', 'MTP', t('writes faster'), on => change({mtp:on ? 1 : 0}));
        // DSpark needs all the weights in memory, and that is not a quick choice.
        if (values.dspark!==undefined && (values.cache===0 || values.dspark)) toggle('dspark', 'DSpark', t('needs its support file'), on => change({dspark:on ? 1 : 0}));
        if (model==='qwen') toggle('vision', t('Images'), facts.tight ? t('with SSD streaming, slower') : t('uses more memory'), on => change({vision:on ? 1 : 0,
            ...(facts.tight && on && !values.streaming ? {streaming:1, mtp:0} : facts.tight && !on && values.streaming===1 && !values.mtp ? {streaming:0, mtp:1} : {})}));
        const all = menuButton('all', t('All settings…'), () => { closeMenu(); $('tune').click(); requestTuning(model); }, {kind:'link'});
        const running = model===state.model && facts.running ? delta(facts.running) : {}, unsaved = Object.keys(delta(facts.values)).length > 0;
        const later = unsaved && menuButton('later', t('From the next chat'), () => commit());
        const choose = missing && menuButton('file', t('Choose model file'), () => { closeMenu(true); post('browseModel',{model}); }, {kind:'main'});
        let foot;
        if (moving) foot = menuFoot(phases[state.phase]===phases.stopped ? t('Starting ') + names[now] : phases[state.phase], all);
        else if (!live) foot = menuFoot('', all, choose || menuButton('start', t('Start ') + shortNames[model], () => { closeMenu(true); requestStart(model); }, {kind:'main'}));
        else if (model!==state.model) foot = menuFoot(working ? t('You can change it when the model is not working.') : shortNames[model] + ' ' + t('starts in a new chat. This one stays in the history.'),
            choose || menuButton('start', t('Start ') + shortNames[model], () => commit('start'), {kind:'main', disabled:working}));
        else if (Object.hasOwn(running,'effort')) foot = menuFoot(t('A chat keeps the reasoning it began with.'), later,
            menuButton('fresh', t('New chat now'), () => commit('fresh'), {kind:'main', disabled:working}));
        else if (Object.keys(running).length) foot = menuFoot(restartText(model), later, menuButton('apply', t('Apply now'), () => commit('apply'), {kind:'main', disabled:working}));
        else if (unsaved) foot = menuFoot('', all, later);
        else foot = menuFoot('', all);
        const line = settings.length && el('div','menu-line');
        fill($('model-menu'), radios(t('Model'), rows), line, ...settings, foot);
    }

    function drawContextMenu() {
        const u = state.usage, percent = u ? Math.min(100, Math.round(100 * u.used / u.capacity)) : 0;
        const head = el('div','menu-set'), text = el('span','menu-text');
        text.append(menuNode('b','',u ? num(u.used) + t(' of ') + num(u.capacity) : t('Context window')),
            menuNode('small','',u ? u.saved ? t('tokens, where this chat was left') : t('tokens') : t('It is measured when the model starts.')));
        head.append(text, menuNode('b','',u ? percent + '%' : ''));
        const bar = u && el('div','menu-gauge');
        if (bar) { const part = el('i'); part.style.width = percent + '%'; bar.dataset.level = percent>=90 ? 'high' : percent>=70 ? 'mid' : 'low'; bar.append(part); }
        // A summary keeps the recent part word for word: in a short chat it frees nothing.
        const from = active() && state.compactFrom, short = from && (!u || u.used <= from);
        fill($('context-menu'), head, bar, menuFoot(t('When it fills up, the agent summarizes the chat by itself and goes on.') +
            (short ? ' ' + t('Doing it now helps from') + ' ' + num(Math.ceil(from / 1000) * 1000) + ' ' + t('tokens') + '.' : from ? ' ' + t('Doing it now takes a minute or more.') : ''),
            from && menuButton('compact', t('Summarize now'), () => { closeMenu(true); post('command',{name:'/compact'}); },
                {disabled:short || state.phase!=='ready' || !!state.pending}),
            menuButton('fresh', t('New chat'), () => { closeMenu(true); post('fresh'); }, {disabled:modeLocked()})));
    }

    // Model settings. A choice between off and on is a switch; the SSD
    // streaming field is a switch with the cache budget beside it, since its
    // zero means "off" and every other value is a size. Sections follow what
    // a setting costs: context, memory, speed.
    const dialog=$('tuning-dialog'), discardDialog=$('discard-dialog');
    // Within a section, the setting changed most often comes first.
    const SECTIONS=[['Context',['context']],['Memory',['streaming','cache','vision']],['Performance',['effort','mtp','dspark','prefill','power']]];
    const HINTS={streaming:'Streaming saves RAM. Disk reads can slow generation.',cache:'Streaming saves RAM. Disk reads can slow generation.',dspark:'DSpark needs a matching support GGUF.',vision:'Lets Qwen see pictures. Its encoder takes 0.6 GB of GPU memory.',effort:'Low answers sooner. Max reasons longer on hard tasks.'};
    let tuningFields=[], tuningSaved={}, tuningProfile, tuningRunning;
    const budgetField=f=>f.key==='streaming'||f.key==='cache';
    const switchField=f=>!budgetField(f)&&f.choices.length===2&&f.choices.includes(0)&&f.choices.includes(1);
    const choiceName=(f,n)=>f.labels?.[n]?t(f.labels[n]):n.toLocaleString(language);
    const choiceText=(f,n)=>choiceName(f,n)+(n===f.initial?t(' · default'):'');
    function readField(f) {
        const control=$('tuning-'+f.key);
        if(budgetField(f)) return $('tuning-'+f.key+'-on').checked?Number(control.value):0;
        if(switchField(f)) return control.checked?1:0;
        return control?Number(control.value):f.initial;
    }
    function writeField(f,value) {
        const control=$('tuning-'+f.key);
        if(budgetField(f)) {
            $('tuning-'+f.key+'-on').checked=value!==0;
            if(value!==0) control.value=String(value);
        } else if(switchField(f)) control.checked=value===1;
        else if(control) control.value=String(value);
    }
    const tuningValues=()=>Object.fromEntries(tuningFields.map(f=>[f.key,readField(f)]));
    const tuningDirty=()=>{ const now=tuningValues(); return tuningFields.some(f=>now[f.key]!==tuningSaved[f.key]); };
    function refreshTuning() {
        for(const f of tuningFields.filter(budgetField)) {
            const on=$('tuning-'+f.key+'-on').checked;
            $('tuning-'+f.key).disabled=!on;
            $('tuning-'+f.key).closest('.setting-row').classList.toggle('off',!on);
        }
        // A model that is running keeps the settings it started with.
        for(const f of tuningFields) {
            const note=$('tuning-'+f.key+'-running'); if(!note) continue;
            const used=tuningRunning?.values?.[f.key], chunk=f.key==='prefill'&&tuningRunning?.chunk;
            const differs=used!==undefined&&used!==readField(f);
            note.textContent=differs?t('Running with ')+(chunk?chunk.toLocaleString(language):switchField(f)?t(used?'Enabled':'Disabled'):choiceName(f,used)):
                chunk&&!used?t('Now ')+chunk.toLocaleString(language):'';
            note.hidden=!note.textContent;
        }
        $('tuning-save').disabled=!tuningFields.length||!tuningDirty();
        $('tuning-reset').disabled=!tuningFields.length||tuningFields.every(f=>readField(f)===f.initial);
    }
    // Leaving with changes that were never saved asks first; keeping them
    // gives the focus back to the dialog as it was.
    function leaveTuning(then, undo) {
        if(!tuningFields.length||!tuningDirty()) return then();
        discardDialog.returnValue='';
        discardDialog.onclose=()=>{ if(discardDialog.returnValue==='discard') then(); else undo?.(); };
        discardDialog.showModal();
    }
    const closeTuning=()=>leaveTuning(()=>dialog.close());
    function requestTuning(model) {
        tuningProfile=model;
        $('tuning-model').value=model;
        $('tuning-save').disabled=true;
        post('openTuning',{model});
    }
    button('tune',()=>{ if(!dialog.open) dialog.showModal(); requestTuning(chipModel()); });
    button('tuning-close',closeTuning);
    button('tuning-cancel',closeTuning);
    dialog.addEventListener('cancel',e=>{ e.preventDefault(); closeTuning(); });
    // A click on the dialog itself, not on its form, is a click on the backdrop.
    dialog.addEventListener('click',e=>{ if(e.target===dialog) closeTuning(); });
    dialog.addEventListener('close',()=>{ tuningFields=[]; });
    $('tuning-model').onchange=e=>{
        const next=e.target.value;
        e.target.value=tuningProfile;
        leaveTuning(()=>requestTuning(next));
    };
    $('tuning-fields').addEventListener('change',refreshTuning);
    button('tuning-reset',()=>{ for(const f of tuningFields) writeField(f,f.initial); refreshTuning(); });
    $('tuning-form').onsubmit=e=>{
        e.preventDefault();
        if(!tuningDirty()) return;
        post('saveTuning',{model:tuningProfile,values:tuningValues()});
    };
    function tuningRow(f) {
        const row=el('div','setting-row'), text=el('div','setting-text');
        const [name,unit]=t(f.title).split(' · ');
        const id='tuning-'+f.key;
        const using=el('small','setting-running'); using.id=id+'-running'; using.hidden=true;
        if(budgetField(f)) {
            // The switch says whether weights stream from the SSD; the row
            // under it sizes the cache in RAM and is idle while it is off.
            const label=el('label'); label.htmlFor=id+'-on'; label.textContent=t('SSD streaming');
            const hint=el('small','setting-hint'); hint.id=id+'-hint'; hint.textContent=t(HINTS[f.key]);
            const toggle=el('input','switch'); toggle.type='checkbox'; toggle.id=id+'-on'; toggle.setAttribute('role','switch');
            toggle.setAttribute('aria-describedby',hint.id);
            text.append(label); row.append(text,hint,toggle,using);
            const sub=el('div','setting-row sub'), subText=el('div','setting-text');
            const subLabel=el('label'); subLabel.htmlFor=id; subLabel.textContent=t('Expert cache in RAM');
            const select=el('select'); select.id=id;
            for(const n of f.choices.filter(n=>n!==0)) select.add(new Option(choiceText(f,n),String(n)));
            select.value=String(f.initial||f.choices.find(n=>n!==0));
            subText.append(subLabel); sub.append(subText,select);
            return [row,sub];
        }
        const label=el(f.choices.length===1?'span':'label',f.choices.length===1?'setting-name':'');
        label.textContent=name;
        text.append(label);
        if(unit&&f.choices.length>1) { const u=el('span','setting-unit'); u.textContent=unit; text.append(u); }
        if(HINTS[f.key]) { const hint=el('small','setting-hint'); hint.id=id+'-hint'; hint.textContent=t(HINTS[f.key]); row.append(text,hint); }
        else row.append(text);
        if(f.choices.length===1) {
            const value=el('span','setting-value'); value.textContent=f.choices[0].toLocaleString(language)+(unit==='%'?' %':'')+' · '+t('Fixed');
            row.append(value);
        } else if(switchField(f)) {
            label.htmlFor=id;
            const toggle=el('input','switch'); toggle.type='checkbox'; toggle.id=id; toggle.setAttribute('role','switch');
            if(HINTS[f.key]) toggle.setAttribute('aria-describedby',id+'-hint');
            row.append(toggle);
        } else {
            label.htmlFor=id;
            const select=el('select'); select.id=id;
            for(const n of f.choices) select.add(new Option(choiceText(f,n),String(n)));
            row.append(select);
        }
        row.append(using);
        return [row];
    }
    function populateTuning(data) {
        if(data.model!==tuningProfile) return;
        tuningFields=data.fields;
        tuningRunning=data.running;
        tuningSaved=Object.fromEntries(tuningFields.map(f=>[f.key,data.values[f.key]??f.initial]));
        const container=$('tuning-fields'); container.replaceChildren();
        for(const [title,keys] of SECTIONS) {
            // A field the list does not know yet goes with the last section.
            const rank=f=>keys.includes(f.key)?keys.indexOf(f.key):keys.length;
            const fields=tuningFields.filter(f=>keys.includes(f.key)||(title==='Performance'&&!SECTIONS.some(([,k])=>k.includes(f.key)))).sort((a,b)=>rank(a)-rank(b));
            if(!fields.length) continue;
            const section=el('section','settings-section'), heading=el('h3'), card=el('div','settings-card');
            heading.textContent=t(title); heading.id='tuning-section-'+title.toLowerCase();
            section.setAttribute('aria-labelledby',heading.id);
            for(const f of fields) card.append(...tuningRow(f));
            section.append(heading,card); container.append(section);
        }
        for(const f of tuningFields) writeField(f,tuningSaved[f.key]);
        $('tuning-note').textContent=data.model==='mistral'?t('Mistral 5 Nano includes vision and MTP. SSD streaming is optional; lower the context or enable streaming if memory pressure is high.'):data.model==='deepseek'?t('DeepSeek V4 Flash 0731 requires resident weights for DSpark. Disable SSD streaming only if the model and support GGUF fit in RAM. V4.1 supports DSpark with SSD streaming.'):t('On a 64 GB Mac, a 32K context with MTP and without image input is what fits in memory. For pictures or a longer context, turn on SSD streaming and turn MTP off.');
        refreshTuning();
    }
    // The second click of a double click would undo the first.
    button('power', event => {
        if (event.detail > 1) return;
        if ($('power').dataset.act==='stop') post('stop'); else requestStart(preferred || configured);
    });
    button('search-chat',()=>post('searchChat'));
    button('review-all',()=>post('diff',{path:'*'}));
    button('thread-lines',()=>post('diff',{path:'*'}));
    button('undo-all',()=>post('revertAll'));
    button('commit-turn',()=>post('commitTurn'));
    button('keep-all',()=>post('keepChanges'));
    button('rewind',()=>post('rewind'));
    button('export-chat',()=>post('exportChat'));
    button('browse-model',()=>post('browseModel'));
    button('implement-plan',()=>post('implementPlan'));
    button('check-setup',()=>post('checkSetup'));
    button('send',()=>send());
    button('queue-follow-up',()=>send('queue'));
    button('interrupt-follow-up',()=>send('interrupt'));
    button('interrupt',()=>post('interrupt'));
    for (const id of ['fresh','voice']) button(id,()=>post(id));
    // The + button hands the ask to the host, which answers with the files of
    // its own dialog. The room the message still has goes with the ask, so the
    // host cuts the list where the message runs out of place and says so.
    button('files', () => post('files', { room: Math.max(0, PER_MESSAGE - attachments.length) }));
    button('native', () => post('native',{model:chipModel()}));
    for (const id of ['attach','logs','status','stop','restart']) button(id, () => post(id));

    // Pasting and dropping. A screenshot from the clipboard has no path the
    // webview could know, so its bytes go to the host and the saved path comes
    // back; a file dropped from the Explorer or an editor already has a path
    // and is never copied. Both work with the model stopped and during a turn.
    /** A name the clipboard invents for a picture it has no name for. */
    const clipboardName = name => !name || /^blob$/i.test(name) || /^image\.\w{1,4}$/i.test(name);
    /** `Immagine incollata.png`, numbered when the message already holds one. */
    function pastedName(used) {
        const stem = t('Pasted image');
        let name = stem + '.png';
        for (let n = 2; used.has(name); n++) name = stem + ' ' + n + '.png';
        used.add(name);
        return name;
    }
    function takeBytes(files) {
        const accepted = files.slice(0, Math.max(0, PER_MESSAGE - attachments.length));
        const used = new Set(attachments.map(item => item.name));
        for (const file of accepted) {
            const named = clipboardName(file.name) && /^image\//i.test(file.type || '');
            const name = named ? pastedName(used) : (file.name || 'image.png');
            const item = { id: ++saveToken, path: '', name,
                image: /^image\//i.test(file.type) || looksLikeImage(name), uri: '', copy: true, saving: true, size: file.size };
            // The clipboard already holds the picture: it is shown while it is written.
            if (/^image\/(png|jpeg|gif|webp)$/i.test(file.type)) item.uri = URL.createObjectURL(file);
            attachments.push(item);
            saving++;
            file.arrayBuffer().then(bytes => post('attachBytes', { id: item.id, name, bytes }),
                () => {
                    saving = Math.max(0, saving - 1);
                    attachments = attachments.filter(other => other !== item);
                    drawAttachments(); refreshControls();
                    notice(t('The file could not be read.'));
                });
        }
        drawAttachments(); refreshControls(); persist();
        if (accepted.length < files.length) notice(t('A message carries at most 10 attachments.'));
        return accepted.length;
    }
    /** The path of a file: URI, from the Explorer, an editor tab or the Finder. */
    function uriPath(value) {
        const text = String(value).replace(/^file:\/?/, 'file://');
        try {
            const url = new URL(text);
            return url.protocol === 'file:' ? decodeURIComponent(url.pathname) : '';
        } catch { return ''; }
    }
    /** The path inside an entry of a dropped list: a URI string, a URI object,
        or a tab that wraps one of them. */
    function pathOf(entry) {
        if (typeof entry === 'string') return uriPath(entry);
        if (!entry || typeof entry !== 'object') return '';
        const wrapped = entry.resource ?? entry.uri;
        if (wrapped !== undefined) return pathOf(wrapped);
        // A URI as VS Code writes it down into a dropped list: `fsPath` is a
        // path on this Mac already, with a per cent sign or a hash left as the
        // user named it, so it is used as it stands. Another scheme is not a
        // file on this Mac at all, and a tab of one is not a file to attach.
        if (entry.scheme && entry.scheme !== 'file') return '';
        const plain = entry.fsPath ?? entry.path;
        if (typeof plain === 'string' && plain.startsWith('/')) return plain;
        return uriPath(plain ?? '');
    }
    function editorPaths(event) {
        const raw = event.dataTransfer.getData('application/vnd.code.uri-list') ||
            event.dataTransfer.getData('resourceurls') || event.dataTransfer.getData('codeeditors');
        if (!raw) return [];
        if (raw.trim().startsWith('[')) {
            // An editor hands over a JSON list: `resourceurls` holds URI strings,
            // `codeeditors` holds its own tab objects. Both end in a path.
            try {
                const tabs = JSON.parse(raw);
                return [...new Set(tabs.map(pathOf).filter(Boolean))];
            } catch { return []; }
        }
        return [...new Set(raw.split(/[\r\n]+/).map(uriPath).filter(Boolean))];
    }
    const carriesFiles = event => {
        const types = event.dataTransfer ? [...event.dataTransfer.types] : [];
        return types.some(type => ['Files', 'text/uri-list', 'application/vnd.code.uri-list', 'resourceurls', 'codeeditors'].includes(type));
    };
    let dragDepth = 0;
    const endDrag = () => {
        dragDepth = 0;
        document.body.classList.remove('dropping');
    };
    // A drag that reaches the panel is the panel's, Shift or not. VS Code reads
    // the same events on the window, one step above, and on a drag from outside
    // it would answer by making the panel deaf until Shift is held: a drag that
    // is handled and goes no further leaves it nothing to answer. One that
    // starts in its own Explorer is taken before it gets here, and that one
    // still needs Shift.
    const takeDrag = event => {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'copy';
        document.body.classList.add('dropping');
    };
    document.addEventListener('dragenter', event => {
        if (!carriesFiles(event)) return;
        dragDepth++;
        takeDrag(event);
    });
    document.addEventListener('dragover', event => { if (carriesFiles(event)) takeDrag(event); });
    document.addEventListener('dragleave', () => { if (--dragDepth <= 0) endDrag(); });
    document.addEventListener('drop', event => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        endDrag();
        const paths = editorPaths(event);
        // How many the message still has place for: the host converts a picture
        // it is asked for, and one it will only throw away is not worth it.
        if (paths.length) { post('attachPaths', { paths, room: Math.max(0, PER_MESSAGE - attachments.length) }); return; }
        const files = [...(event.dataTransfer?.files || [])];
        if (files.length) takeBytes(files);
    });
    draft.addEventListener('paste', event => {
        const items = event.clipboardData ? [...event.clipboardData.items].filter(item => item.kind === 'file' || /^image\//i.test(item.type)) : [];
        const files = items.map(item => item.getAsFile()).filter(Boolean);
        if (!files.length) return;     // only text: the native paste stays, undo works
        const text = event.clipboardData.getData('text/plain') || '';
        const markup = event.clipboardData.getData('text/html') || '';
        // Copying cells in Excel or text in Word also puts a picture of the
        // selection on the clipboard. The user wants the cells, not a
        // screenshot of them, as long as the markup holds no image of its own.
        const spreadsheetOrWord = /<table\b/i.test(markup) || /urn:schemas-microsoft-com:office|Word\.Document/i.test(markup);
        if (files.every(file => /^image\//i.test(file.type)) && text.trim() && spreadsheetOrWord && !/<img\b/i.test(markup)) return;
        event.preventDefault();
        takeBytes(files);
    });

    window.addEventListener('message', ({data}) => {
        if (!data || typeof data !== 'object') return;
        switch (data.type) {
            case 'historyList':
                if ($('history').hidden) break;
                historyItems=data.items; currentChatId=data.chatId;
                if (!historyWanted) { if (!$('history-pop').hidden) drawHistory(); break; }
                historyWanted=false; $('history-search').value=''; activeId=undefined;
                drawHistory();
                $('tools').open=false;$('history-pop').hidden=false;$('history').setAttribute('aria-expanded','true');$('history-search').focus();break;
            case 'referenceSuggestions': showReferences(data);break;
            case 'revealMatch': revealMatch(data.id,data.offset);break;
            case 'renderCacheResult': receiveCachedBlock(data);break;
            case 'sync': {
                // A chip can outlive its file: a reload of the webview keeps the
                // composer, the copy on disk may not still be there. The host is
                // asked once, and answers with the paths that went away.
                if (!pathsChecked) {
                    pathsChecked = true;
                    const paths = attachments.map(item => item.path).filter(Boolean);
                    if (paths.length) post('checkAttachments', { paths });
                }
                dynamicRendering = data.dynamicRendering !== false;
                system = data.system || undefined;
                setup = data.setup || {agent:data.configured !== false, models:{}};
                maxResponseCharacters = data.maxResponseCharacters || 0;
                const previousTop = conversation.scrollTop;
                const atEnd = data.scrollToEnd || nearEnd();
                resetMessages();
                profiles = data.profiles || {};
                activity = data.activity || undefined;
                queued = data.queue || [];
                applyState(data.state,data.model);
                setActivity(activity);
                builtTogether(() => {
                    for (const item of data.messages || []) message(item);
                    if (state.phase !== 'busy') finishLast();
                });
                // A chat the user renamed keeps its own title in the header, even
                // with one prompt, where the header would otherwise show the folder.
                if (data.named) { const head = $('thread-title'); head.dataset.full = String(data.named).slice(0, 80); head.dataset.custom = '1'; drawTitle(); }
                if (activity?.kind === 'idle') showRecap(activity.summary, false);
                setChanges(data.changes, data.partial);
                drawLines(data.lines);
                followScroll = atEnd;
                updateReturnButton();
                if (atEnd) scrollToLatest();
                else conversation.scrollTop = previousTop;
                break;
            }
            case 'tuning': populateTuning(data);break;
            case 'tuningSaved': tuningFields=[]; if(dialog.open)dialog.close();notice(t('Settings saved for ')+names[data.model]+t('. Changes take effect at the next start.'));break;
            case 'queue': {
                const more = data.items.length > queued.length, fewer = data.items.length < queued.length;
                queued = data.items;
                // One the model has taken comes back as a message of the chat a
                // moment later: both in one frame, or it would blink on the way.
                if (fewer) requestAnimationFrame(drawQueue); else drawQueue();
                if (more && sentDraft!==null) announce(t('Message queued'));
                break;
            }
            case 'queueEdit': editQueued(data);break;
            case 'launchSettled': requestedModel=undefined;refreshControls();sendWaiting();break;
            case 'openMenu': showMenu(data.menu, true);break;
            case 'openHistory': if ($('history-pop').hidden && !$('history').hidden) $('history').click(); break;
            case 'state':
                if (data.profiles) profiles = data.profiles;
                applyState(data.state,data.model);
                if (!['busy','loading'].includes(state.phase)) { finishLast(); requestFollow(); }
                break;
            case 'append':
                message(data,true);
                break;
            case 'changes':
                setChanges(data.changes,data.partial,true);
                drawLines(data.lines);
                break;
            case 'lines':
                drawLines(data.lines);
                break;
            case 'insert': {
                const addition = String(data.text || '');
                if (draft.value.length - (draft.selectionEnd - draft.selectionStart) + addition.length > draft.maxLength) {
                    notice(t('The selected text exceeds the message limit.'));
                    break;
                }
                recalled=-1;
                draft.setRangeText(addition, draft.selectionStart, draft.selectionEnd, 'end');
                draft.focus();
                refreshControls();
                persist();
                break;
            }
            case 'usage': {
                const before = state.usage?.metrics, now = data.usage?.metrics;
                state={...state,usage:data.usage};
                sampleSpeed(now);
                // The numbers of a reply being written change ten times a second.
                // The tick of each second draws them: more would only cost frames.
                if (!ticker || !(before?.generationTps > 0) || now?.stage!==before.stage || now?.round!==before.round) renderUsage();
                break;
            }
            case 'activity': setActivity(data.activity);break;
            case 'setup': setup = data.setup; refreshControls(); break;
            case 'system': system = data.system || undefined; renderUsage(); renderProgress(); break;
            case 'prefill': prefill = data.progress; renderUsage(); if (state.phase==='loading') renderProgress(); break;
            case 'voice': $('voice').setAttribute('aria-pressed',String(data.active)); $('voice').title=data.active?t('Finish dictation'):t('Start dictation'); refreshControls(); break;
            case 'issue': sentDraft=null;presentIssue(data.text,state.phase==='error');refreshControls();break;
            case 'replyCopied': {
                const copy = records.get(String(data.id))?.actions?.querySelector('[data-copy-message]');
                if (copy) copied(copy, t('Reply copied.'));
                break;
            }
            case 'notice':
                sentDraft = null;
                notice(data.text);
                refreshControls();
                break;
            case 'files': addItems(data.items || (data.paths || []).map(path => ({ path })), data.dropped);break;
            case 'attachmentsGone': {
                const gone = new Set(data.paths || []);
                const before = attachments.length;
                attachments = attachments.filter(item => !gone.has(item.path));
                if (attachments.length !== before) { drawAttachments(); refreshControls(); persist(); }
                break;
            }
            case 'attachmentSaved': {
                saving = Math.max(0, saving - 1);
                const item = attachments.find(other => other.id === data.id);
                if (item?.uri.startsWith('blob:')) URL.revokeObjectURL(item.uri);
                if (item) Object.assign(item, { size: Number(data.size) || item.size, path: data.path, name: data.name || baseName(data.path),
                    image: data.image !== false, uri: data.uri || '', saving: false });
                drawAttachments(); refreshControls(); persist();
                announce(t('Attachment ready: ') + (data.name || ''));
                break;
            }
            case 'attachmentFailed': {
                saving = Math.max(0, saving - 1);
                const lost = attachments.find(other => other.id === data.id);
                attachments = attachments.filter(other => other.id !== data.id);
                drawAttachments(); refreshControls(); persist();
                if (lost) announce(t('Attachment not added: ') + lost.name);
                break;
            }
            case 'promptHistory': prompts=data.items; recalled=-1; break;
            case 'promptRecorded':
                if (data.length && prompts[0]!==data.text) prompts.unshift(data.text);
                prompts.length=data.length;
                recalled=-1;
                break;
            case 'sent':
                recalled=-1;
                if(outgoing===data.text){ attachments=[];forgetRemoved();drawAttachments();data.text=sentDraft;outgoing=null; }
                if (typeof data.text === 'string' && draft.value.trim() === data.text.trim() &&
                    (sentDraft === null || sentDraft === draft.value)) {
                    draft.value = '';
                }
                sentDraft = null;
                // Whoever sends a message wants to see it, wherever they were reading.
                followScroll = true; updateReturnButton(); requestFollow();
                notice('');
                refreshControls();
                persist();
                break;
        }
    });
    refreshControls();
    post('ready');
})();

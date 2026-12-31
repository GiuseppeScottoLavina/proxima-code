'use strict';
const vscode = require('vscode');
const {loadHistory,checkpoint,recentTranscript,messageText,removeCheckpoint,placeChat,renameCheckpoint,savedMemory}=require('./history');
const path = require('node:path');
const {directProfile,absolute,dsparkOptions,visionEncoder,visionArgs,readableFolders} = require('./installation');
const fs = require('node:fs/promises');
const { stripVTControlCharacters } = require('node:util');
const {StreamParser,TurnActivity,turnText,visibleText,excerptText,answerText,toolOutput,stopText,stepWords}=require('./activity');
const {LoadStages,LaunchTimes}=require('./load-stages');
const {checkSetup,isConfigured,setupSteps}=require('./setup');
const {watchProcess}=require('./monitor');
const {Outbox}=require('./outbox');
const {fieldsFor,overrides,readSaved,settingOf,chunkInUse,modelArgs}=require('./tuning');
const {SLASH_COMMANDS,commandOf}=require('./slash-commands');
const {startDictation}=require('./dictation');
const { launchCommand, AgentSession, MODES, PROFILES, modeNote, pruneSystemCaches, removeNativeSession, removeNativeLogs, agentEnvironment, resolveLauncher } = require('./runtime');
const { captureWorkspace, compareWorkspace, lineStats } = require('./diffs');
const { panelHtml } = require('./panel');
const {RenderCache} = require('./render-cache');
const {restoreFile} = require('./revert-file');
const {readInstructions, instructionPrompt} = require('./instructions');
const {push: pushTurn, mergeChanges, totals, dropNewest, forgetFile, forgetWindowFile, emptyStack} = require('./turn-stack');
const {choices: approvalChoices, grantedByFullAccess, AllowedKinds} = require('./approvals');
const {MAX_BYTES,limitToRoom,IMAGE_LIMITS,batchId,save:writeAttachment,thumbnail,cleanOrphans,splitBlock,batchesIn,sidecar,COPYABLE,safeName,recognise,needsConversion,dimensions,resample} = require('./attachments');

const labels = { stopped:'Stopped', loading:'Loading', ready:'Ready', busy:'Working', stopping:'Stopping', error:'Error', terminal:'Native terminal open' };
// A path a reply mentions that is bigger than this is not opened from the chat:
// the editor would spend seconds parsing a log or a generated bundle for nothing.
const MAX_REFERENCE_BYTES = 8 * 1024 * 1024;
// A development window runs the agent built in its own folder: a branch that
// needs a newer one is tried beside the installed agent, not in place of it.
let ownAgent = '';
const config = () => {
    const settings = vscode.workspace.getConfiguration('proxima');
    return ownAgent ? { get:(key, fallback) => key==='agentPath' ? ownAgent : settings.get(key, fallback),
        inspect:key => settings.inspect(key), update:(key, value, target) => settings.update(key, value, target) } : settings;
};
const {within,resolveReference,referenceIndex} = require('./references');
const {PromptHistory} = require('./prompt-history');
const {MessageQueue, isCommand, joined} = require('./message-queue');
let deactivateAgent;

const { resolveLanguage, translator, explainer } = require('./localization');

function activate(context) {
    const built = path.join(context.extensionPath,'native','proxima-agent');
    ownAgent = context.extensionMode===vscode.ExtensionMode?.Development && require('node:fs').existsSync(built) ? built : '';
    let language = resolveLanguage(config().get('language','auto'),vscode.env.language);
    const t = text => translator(language)(text);
    // For the sentences that other modules, the agent and macOS write in English.
    const explain = text => explainer(language)(text);
    const session = new AgentSession();
    const renderCache = new RenderCache();
    const log = vscode.window.createOutputChannel('Proxima');
    if (ownAgent) log.appendLine('Development window: the agent is '+ownAgent);
    const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 30);
    statusBar.command = 'proxima.status';
    const media = vscode.Uri.joinPath(context.extensionUri, 'media');
    let model = context.workspaceState.get('model', 'qwen');
    if (!Object.hasOwn(PROFILES, model)) model = 'qwen';
    // Full access is never kept: it is given for a run of the model, and what
    // is saved is the mode it goes back to.
    const savedMode = () => { const saved = context.workspaceState.get('sessionMode','edit'); return MODES.includes(saved) && saved!=='full' ? saved : 'edit'; };
    let mode = savedMode();
    if (context.workspaceState.get('sessionMode')==='full') void context.workspaceState.update('sessionMode',mode);
    /** The Full access in force: the folder it was given for, and whether a model was started with it.
        @type {{root: string, used?: boolean} | undefined} */
    let fullAccess;
    let view, viewReady = false, terminal, termState, turn, diffTask = Promise.resolve();
    let messages = [], nextId = 0, assistantId, changes = [], partial = false, changesRoot, engineRoot;
    // Lines added and removed by this chat's earlier turns; the last turn's changes stay in `changes`
    // until the next turn starts, so undoing them still lowers the total.
    let chatLines = {added:0, removed:0};
    // The prompt of the finished turn, offered as the message of the commit.
    let lastTurnPrompt = '';
    // The turns of this chat, oldest first, so the files can go back to any
    // point of the session and not only to the last turn. In memory, like the
    // render cache: a reload starts a fresh rewind window.
    let turnStack = emptyStack();
    // Permission kinds the user allowed for this model run, so a long research
    // turn does not ask for the same thing again.
    const approvals = new AllowedKinds();
    // The running turn's lines so far, measured against its starting snapshot after each tool.
    let liveLines, liveTask, liveAgain = false;
    let launchStarted;
    // Whether each profile accepts images: Qwen needs its separate encoder,
    // while Mistral's vision tower is embedded in its GGUF.
    const visionCache = { qwen: undefined, deepseek: undefined, mistral: true };
    let visionOff = false;
    // How the session that runs now was started. An encoder given half way
    // through a session does not give eyes to a model that started without one.
    let runningVision = false;
    // A chat that carries an image cannot have its native session saved, which
    // is said once and not again every turn of that chat.
    let imageSaveNoticed=false;
    // Bumped every time the user asks to stop. A launch checks it after each
    // wait and before it starts the process: Stop always wins, even when the
    // agent takes its time to close and the launch is already past that wait.
    let stopAsked = 0;
    let sequence = Promise.resolve(), capturing = false, diffVersion = 0, disposed = false;
    let chatId = require('node:crypto').randomUUID(), resumeText = '', archivedCwd = '', voice;
    // What the agent saved of this chat, as savedMemory in history.js describes
    // it: the session, how many messages it covers and the context it was left
    // with, which is what the ring shows while nothing is running.
    let memory;
    // The chat as it was when the agent last became ready. A save ends later,
    // when another message may be there already, and covers only this much.
    let covered;
    // The context the engine measured last.
    let lastUsage;
    // The session mode the model was last told, and what the mode is now: a
    // chat opened again in another mode still begins with the old one.
    let told;
    const modeNow = () => mode + (engineRoot ? ' locked' : '');
    // How the running process was started, to tell whether a new chat can stay
    // in it, and the values it runs with.
    let launchSignature = '', running;
    // Since when a new chat is opening in the model that is already loaded.
    let openingSince = 0;
    // Since when the agent summarizes the chat on request, and whether it was stopped.
    let compacting;
    const historyDir=context.storageUri && path.join(context.storageUri.fsPath,'history');
    // A pasted file has no path the webview could know, so its bytes are written
    // here: a folder of the extension, outside the project, where a name from
    // the clipboard can never reach outside it. Files the user chose with the +
    // button are not kept here and are never removed.
    const attachmentsDir=context.storageUri && path.join(context.storageUri.fsPath,'attachments');
    const attachmentsRoot=attachmentsDir && vscode.Uri.file(attachmentsDir);
    /** The batch folders one saved chat refers to. */
    function citedBy(chat) {
        if (!historyDir || !attachmentsDir) return [];
        const found=new Set();
        for (const message of chat?.messages||[]) {
            let text='';
            try { text=messageText(historyDir,chat.id,message); } catch { continue; }
            for (const batch of batchesIn(text,attachmentsDir)) found.add(batch);
        }
        return [...found];
    }
    // The messages written while the model works, until it takes them.
    const line = new MessageQueue(()=>{
        post({type:'queue',items:line.view(shownFiles)});
        void context.workspaceState.update('messageQueue',line.texts());
    });
    line.load(context.workspaceState.get('messageQueue'));
    /** The batch folders every saved chat, or a message in the queue, still refers to. */
    const citedBatches = () => new Set([...history.flatMap(citedBy),
        ...attachmentsDir ? line.texts().flatMap(text=>batchesIn(text,attachmentsDir)) : []]);
    /**
     * The batches a chat can still reach, the open one included even when its
     * newest message has not reached its checkpoint yet. Two chats quoting the
     * same message share the same copies, and deleting one of them leaves the
     * other with a file it still names.
     */
    const stillCited = () => {
        const found = citedBatches();
        if (attachmentsDir) for (const message of messages)
            for (const batch of batchesIn(readMessage(message), attachmentsDir)) found.add(batch);
        return found;
    };
    /** The addresses of the thumbnails the panel was given, each kept with the
        file it was made of: a folder of ours goes with a chat, and what the
        panel was told about a picture inside it goes with the folder. */
    const thumbCache = new Map();
    /** Forget the thumbnails that lived in `folder`, now on its way out. */
    const forgetThumbs = folder => {
        for (const [file, entry] of thumbCache)
            if (entry.thumb.startsWith(folder + path.sep)) thumbCache.delete(file);
    };
    /**
     * Take away the folders nothing cites any more. `batches` are the ones the
     * chats that go out of sight were the last to name: the history has shrunk
     * and their checkpoints are gone before this runs, so what is still cited
     * by a chat that stays, the open one included, is kept.
     */
    async function removeUncited(batches) {
        const kept = stillCited();
        await removeAttachments(batches.filter(batch => !kept.has(batch)));
    }
    async function removeAttachments(batches) {
        if (!attachmentsDir) return;
        for (const batch of batches) {
            // Only a folder of ours is ever removed, and only inside the folder:
            // a file the user chose with the + button stays where it is.
            if (!/^[a-f0-9]{8}$/.test(batch)) continue;
            const folder = path.join(attachmentsDir,batch);
            await fs.rm(folder,{recursive:true,force:true}).catch(()=>{});
            // A message recalled with the up arrow asks for its picture again.
            // An address kept of a folder that is gone is a broken image then,
            // where the icon of the file would have been right.
            forgetThumbs(folder);
        }
    }
    /** The webview can show a file of this folder; a file of the user, not. */
    const attachmentUri = file => attachmentsDir && view && file.startsWith(attachmentsDir+path.sep)
        ? view.webview.asWebviewUri(vscode.Uri.file(file)).toString() : '';
    const legacy=context.workspaceState.get('chatHistory',[]);
    const history=loadHistory(historyDir,legacy);
    // Newest first. Seed existing workspaces from their archived user messages.
    const savedPrompts = context.workspaceState.get('promptHistory');
    const prompts = new PromptHistory();
    const promptHistory = prompts.items;
    const rememberPrompt = text => prompts.remember(text);
    if (Array.isArray(savedPrompts)) prompts.load(savedPrompts);
    else {
        for (const chat of [...history].reverse())
            for (const message of chat.messages) if (message.role==='user') rememberPrompt(messageText(historyDir,chat.id,message));
    }
    // Old folders nothing cites any more go away at startup. A folder written a
    // moment ago keeps its chance to land in a message, and nothing outside this
    // folder is ever touched.
    if (attachmentsDir) void fs.mkdir(attachmentsDir,{recursive:true,mode:0o700})
        .then(()=>cleanOrphans(attachmentsDir,citedBatches()))
        .then(gone=>{ if(gone?.length) log.appendLine('Removed '+gone.length+' old attachment folder(s).'); })
        .catch(()=>{});
    const readMessage = message => messageText(historyDir,chatId,message);
    const shownFiles = names => names.map(file=>({path:file,uri:attachmentUri(file) || thumbUri(file)}));
    /** What the panel needs of one message: the text the model reads, the text
        a reader sees instead of it, and the files between the two as thumbnails
        the webview can show. The same fields go with a live message, so a chat
        shows its thumbnails at once and not after a reload. */
    const messageFields = message => {
        const text=readMessage(message);
        const {display,images,files}=splitBlock(text);
        return {text,display,images:shownFiles(images),files:shownFiles(files)};
    };
    const liveTranscript = () => messages.map(message=>({id:message.id,role:message.role,...messageFields(message)}));
    const resumeExcerpt = (from=0) => recentTranscript(messages.slice(from),6000,message=>
        message.role==='assistant' ? excerptText(readMessage(message)).trim() : readMessage(message));
    /** Whether the saved session has every message of the chat. */
    const allSaved = () => Boolean(memory) && !messages.slice(memory.count).some(message=>message.role!=='system');
    /** Remove what the agent saved for a chat that is gone, unless another chat needs it. */
    async function forgetSession(sha) {
        if (!sha || memory?.sha===sha || history.some(item=>item.id!==chatId && item.nativeSession===sha)) return;
        for (const line of await removeNativeSession(sha)) log.appendLine('Saved state not removed: '+line);
    }
    // Sessions this chat left behind when it was cut or read again: their logs
    // are still about it.
    let pastSessions = [];
    let checkpointTimer;
    function saveChat() {
        clearTimeout(checkpointTimer); checkpointTimer=undefined;
        const previous=history.find(h=>h.id===chatId);
        const first=messages.find(m=>m.role==='user');
        if (!messages.length || (!first && !previous)) return;
        const current={id:chatId,model,cwd:archivedCwd || session.state.cwd,title:previous?.title || visibleLine(readMessage(first)).slice(0,90),named:previous?.named||undefined,lines:lineTotals(),messages:messages.map(m=>({...m})),nativeSession:memory?.sha,nativePast:pastSessions.length ? pastSessions.slice() : undefined,nativeMessages:memory?.count,nativeMode:memory?.told,context:memory?.usage,time:Date.now()};
        if(historyDir) {
            current.messages=checkpoint(historyDir,current);
            messages=current.messages.map(message=>({...message,text:''}));
        }
        placeChat(history,current,previous);
        const evicted=history.splice(30);
        if(historyDir) for(const old of evicted){
            // The folders are read before the checkpoint goes: once the messages
            // are gone nothing remembers which copies this chat was citing.
            const batches = citedBy(old);
            removeCheckpoint(historyDir,old.id);
            // A chat leaving the history takes the files it pasted with it,
            // but only those a chat that stays has no further use for.
            void removeUncited(batches);
        }
        for(const old of evicted) void forgetSession(old.nativeSession);
        if(!historyDir || evicted.some(old=>legacy.some(h=>h.id===old.id))) return context.workspaceState.update('chatHistory',history.slice());
    }
    function scheduleCheckpoint() {
        if(checkpointTimer || disposed) return;
        checkpointTimer=setTimeout(()=>{
            try { saveChat(); } catch(e) { showNotice(t('Could not save history: ')+explain(e.message)); }
        },750);
    }
    /** The list of the chats, asked for with the voice or with a word of ds4's terminal. */
    function openHistory() {
        if (session.state.phase==='busy') showNotice(t('The list of the chats opens when the model is not working.'));
        else post({type:'openHistory'});
    }
    async function historyAction(id) {
        await saveChat();
        if (!id) {
            post({type:'historyList',items:history.map(({id,title,time,model})=>({id,title,time,model})),chatId});
            return;
        }
        const h=history.find(item=>item.id===id);
        if(!h) return;
        if(!(await allowInterrupt())) return;
        await stop(); await saveChat();

        model=h.model; chatId=h.id; archivedCwd=h.cwd; turnStack=emptyStack();
        pastSessions=Array.isArray(h.nativePast) ? h.nativePast.slice() : [];
        messages=h.messages.map(m=>({...m})); nextId=Math.max(nextId,...messages.map(m=>m.id));
        assistantId=undefined;
        resumeText=resumeExcerpt();
        // The ring shows the context this chat was left with before the model
        // runs again. The number belongs to the session that is being restored,
        // and a chat saved by an older version simply has none.
        memory=savedMemory(h);covered=undefined;lastUsage=undefined;
        post({type:'usage',usage:memory?.usage && { ...memory.usage, saved: true }});
        clearDiffs();chatLines=savedLines(h.lines);
        // A reopened chat has already heard what it needs to hear, or has not
        // heard it at all: the images of its own messages decide which.
        imageSaveNoticed=messages.some(m=>m.role==='user' && splitBlock(readMessage(m)).images.length>0);
        sync(true);showNotice(t('Chat reopened. Start the model to continue this conversation.'));
    }
    async function toggleVoice() {
        if(voice){voice.finish();return;}
        // The microphone opens a moment after the program, and much later the first
        // time, when macOS downloads its speech model: the program says when to speak.
        const steps={download:t('macOS is downloading its speech model for English. It happens once: speak when the message changes.'),
            listening:t('Speak in English, then select Finish dictation. Voice commands include “agent stop”, “agent history” and “agent status”.')};
        const mine=voice=startDictation(path.join(context.extensionPath,'voice','dictate'),language,{
            step:name=>{ if(voice===mine && Object.hasOwn(steps,name)) showNotice(steps[name]); },
            done:guarded(async({text,error,refused})=>{
                if(voice===mine) voice=undefined;
                post({type:'voice',active:false});if(disposed)return;
                if(refused) return showNotice(t('macOS stopped dictation: it does not let VS Code ask for speech recognition. From macOS 26 dictation does not need it.'));
                if(error) return showNotice(explain(error));
                if(Object.values(steps).includes(lastNotice)) showNotice('');
                if(!text) return;
                const command=text.toLowerCase().replace(/[.!?]+$/,'');
                const spoken={'agent stop':actions.stop,'agent history':openHistory,'agent status':actions.status, 'agente stop':actions.stop, 'agente cronologia':openHistory, 'agente storico':openHistory, 'agente stato':actions.status};
                if(Object.hasOwn(spoken,command)) await spoken[command](); else insert(text);
            })});
        post({type:'voice',active:true});
    }
    const inserts = [], docs = new Map();
    const outbox = new Outbox(m => { if (viewReady && view && !disposed) void view.webview.postMessage(m); });
    const post = m => outbox.post(m);
    const state = () => {
        const s = { ...(termState || session.state), selectedMode:mode, pending: Boolean(capturing || turn?.finishing), closing: Boolean(endTurnNow), turns: turnStack.entries.length };
        // A reopened chat shows the context it was left with, and a model that
        // is not running has no sample of its own to answer with.
        if (!s.usage && memory?.usage) s.usage = { ...memory.usage, saved:true };
        // Whether the model can see images decides what the panel says about an
        // attachment. While a model runs the answer is how it was started: an
        // encoder set half way through a session does not give eyes to a model
        // that started without one. The map answers for another profile as
        // well, so a stopped model follows the profile the selector is on.
        const running = ['ready','busy','loading','stopping'].includes(s.phase);
        s.visionOff = visionOff;
        // The panel looks for the words of the agent in `detail`, and shows these.
        if (s.detail) s.says = explain(s.detail);
        s.visionBy = { qwen: Boolean(visionCache.qwen), deepseek: Boolean(visionCache.deepseek), mistral: true };
        if (running && s.model) s.visionBy[s.model] = runningVision;
        s.vision = running ? runningVision : Boolean(visionCache[s.model || model]);
        return s;
    };
    // What the menus over the composer show of each profile: the settings its
    // next start would use, and what it did on this Mac.
    const quickKeys = ['context','effort','mtp','dspark','vision','streaming','cache'];
    const profileFacts = () => Object.fromEntries(Object.keys(PROFILES).map(key => {
        const values = savedTuning(key), fields = fieldsFor(key);
        return [key, {
            values:Object.fromEntries(fields.filter(f=>quickKeys.includes(f.key)).map(f=>[f.key, values[f.key] ?? f.initial])),
            efforts:fields.find(f=>f.key==='effort')?.choices || [],
            running:running?.model===key ? running.values : undefined,
            launch:launchTimes.usual(key), speed:writingSpeeds.usual(key),
            // Qwen's image encoder does not fit beside its weights in 64 GB.
            tight:key==='qwen' && require('node:os').totalmem() <= 64*2**30
        }];
    }));
    const savedTuning = key => { try { return readSaved(key,context.workspaceState.get('tuning.'+key,{})); } catch { return {}; } };
    const shortChanges = () => changes.map(({ relativePath, kind, added, removed }) => ({ relativePath, kind, added, removed }));
    const addLines = (total, lines) => ({added: total.added + (lines?.added || 0), removed: total.removed + (lines?.removed || 0)});
    const lineTotals = () => addLines(changes.reduce(addLines, chatLines), liveLines);
    const postChanges = () => post({type:'changes', changes:shortChanges(), partial, lines:lineTotals()});
    const sync = (scrollToEnd=false) => post({ type:'sync', activity:currentActivity(), system, setup:setupSteps(config()), scrollToEnd, dynamicRendering:config().get('dynamicRendering',true), maxResponseCharacters:config().get('maxResponseCharacters',0), state:state(), profiles:profileFacts(), model, messages:liveTranscript(), changes:shortChanges(), partial, lines:lineTotals(), named:chatNamed(), queue:line.view(shownFiles) });
    const postSetup = () => post({type:'setup', setup:setupSteps(config())});
    // A download or a build may finish while VS Code is in the background.
    context.subscriptions.push(vscode.window.onDidChangeWindowState(state=>{ if (state.focused) postSetup(); }));
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event=>{
        if (['maxResponseCharacters','dynamicRendering','agentPath','launcherDirectory'].some(key=>event.affectsConfiguration('proxima.'+key))) sync();
        if (['qwenModel','deepseekModel','mistralModel','modelsDirectory'].some(key=>event.affectsConfiguration('proxima.'+key))) postSetup();
        if (['qwenVisionModel','modelsDirectory'].some(key=>event.affectsConfiguration('proxima.'+key))) void refreshVision();
    }));
    let lastNotice = '', stopNotice = '', notices = 0, shownPhase;
    /** `logged`: what Diagnostics keeps of it, when the text names something private. */
    const showNotice = (text, logged=text) => { lastNotice = text; notices++; log.appendLine(logged); post({ type:'notice', text }); };
    // Live activity: what the agent is doing now, shown in the panel and status bar.
    let stdoutParser = new StreamParser();
    const activity = new TurnActivity();
    // Memory and SSD activity of the agent process (monitor/monitor helper).
    const monitorHelper = path.join(context.extensionPath,'monitor','monitor');
    let system, stopMonitor, monitoredPid, turnSystem;
    function watchAgent(s) {
        const pid = ['loading','ready','busy'].includes(s.phase) ? s.pid : undefined;
        if (pid===monitoredPid) return;
        stopMonitor?.(); stopMonitor = undefined; monitoredPid = pid; system = undefined;
        post({type:'system', system});
        if (!pid || !require('node:fs').existsSync(monitorHelper)) return;
        stopMonitor = watchProcess(monitorHelper, pid, sample => {
            if (monitoredPid!==pid || disposed) return;
            if (system?.pressure!==sample.pressure && sample.pressure!=='normal') log.appendLine('Memory pressure: '+sample.pressure);
            if ((system?.thermal || 'nominal')!==sample.thermal) log.appendLine('Thermal state: '+sample.thermal);
            system = {...sample, ram: require('node:os').totalmem()};
            if (turnSystem) turnSystem.peak = Math.max(turnSystem.peak, sample.footprint);
            post({type:'system', system});
        });
    }
    let lastSummary, savingSince = 0, launchWall = 0, loadLine = '', postedActivity = '', loadTimer;
    // The saved chat that the model reads again from its start, while it does.
    let reread;
    const loadStages = new LoadStages(), launchTimes = new LaunchTimes(context.globalState);
    // How fast each model wrote its last replies on this Mac, for the model menu.
    const writingSpeeds = new LaunchTimes(context.globalState,'writingSpeeds');
    const activityNames = {
        stopping:'Stopping the turn', loading:'Loading model', saving:'Saving session', waitingSave:'Waiting for the session save', prefill:'Reading your request',
        thinking:'Thinking', preparing:'Preparing', tool:'Running', results:'Reading the results', writing:'Writing the reply',
        compacting:'Making room in the context', finalizing:'Checking the changed files', opening:'Opening a new chat'
    };
    function currentActivity() {
        const phase = session.state.phase;
        if (phase==='loading') return {kind:'loading', label:loadLine, stage:loadStages.stage, since:launchWall, usual:launchTimes.usual(session.state.model), reread};
        if (turn && !turn.finishing && turn.stopping && phase==='busy') return {kind:'stopping', since:turn.stopping, turnStarted:activity.stats.started};
        if (turn && !turn.finishing && activity.current) return {...activity.current, turnStarted:activity.stats.started};
        if (turn?.finishing) return {kind:'finalizing', since:turn.finalizingWall};
        if (compacting) return {kind:compacting.stopped ? 'stopping' : 'compacting', since:compacting.stopped || compacting.since};
        if (openingSince) return {kind:savingSince ? 'saving' : 'opening', since:savingSince || openingSince};
        if (savingSince && phase==='ready') return {kind:'saving', since:savingSince, summary:lastSummary};
        if (phase==='ready' && lastSummary) return {kind:'idle', summary:lastSummary};
        return undefined;
    }
    function describeActivity(a) {
        if (!a || !activityNames[a.kind]) return '';
        if (a.label && a.kind!=='loading') { const [verb,what] = stepWords(a.label); return (t(verb)+' '+what).trim(); }
        return t(a.reread ? 'Reading the chat again' : activityNames[a.kind]);
    }
    function publishActivity() {
        const a = currentActivity();
        const key = JSON.stringify(a || null);
        if (key===postedActivity) return;
        postedActivity = key;
        post({type:'activity', activity:a});
        updateStatusBar(a);
    }
    function updateStatusBar(a = currentActivity()) {
        const s = state();
        const label = PROFILES[s.model || model]?.label || model;
        const doing = describeActivity(a);
        // It turns while something else than the model works: a spinner redraws
        // the window for the whole reply, on the GPU the model is using.
        const turning = a && ['loading','tool','saving','waitingSave','finalizing','opening'].includes(a.kind);
        statusBar.text = (doing ? turning ? '$(loading~spin) ' : '$(sparkle) ' : '$(hubot) ') + label + ' · ' + (doing || t(labels[s.phase] || s.phase));
    }
    /** What each model would see, for the chips and the prompt of a stopped model. */
    async function refreshVision() {
        const keys = /** @type {('qwen'|'deepseek')[]} */ (['qwen','deepseek']);
        const found = await Promise.all(keys.map(async key =>
            (await visionEncoder(config(),key).catch(()=>({file:undefined}))).file));
        if (disposed) return;
        // Image input can be off while the encoder is there: the panel then says
        // where to turn it on, instead of that the model has no eyes.
        const off = settingOf('qwen',context.workspaceState.get('tuning.qwen',{}),'vision') === 0;
        visionOff = Boolean(off && found[0]);
        visionCache.qwen = off ? undefined : found[0]; visionCache.deepseek = found[1];
        updateState();
    }
    function updateState() {
        const s = state();
        updateStatusBar();
        statusBar.tooltip = ['Proxima', s.cwd, s.pid && 'PID ' + s.pid, s.says].filter(Boolean).join('\n');
        statusBar.show();
        post({ type:'state', state:s, model, profiles:profileFacts() });
        // The command palette offers to stop only what is running.
        if (s.phase!==shownPhase) { shownPhase = s.phase; void vscode.commands.executeCommand('setContext','proxima.phase',s.phase); }
        publishActivity();
    }
    function append(role,text,id) {
        if (!text) return id;
        let item = messages.at(-1);
        if (id === undefined || item?.id !== id) {
            item = {id:++nextId,role,text:''};
            messages.push(item);
        }
        item.text = (item.text || '') + text;
        // A prompt with attachments is shown with thumbnails the moment it is
        // sent, so the fields of the message travel with the text it is handed.
        const fields = role==='user' ? messageFields(item) : null;
        post({type:'append', id:item.id, role, text,
            display:fields?.display, images:fields?.images, files:fields?.files});
        return item.id;
    }
    // A line of the flow that the extension knows and the agent does not say
    // (an interruption, a compaction, the answer to a permission request). It
    // goes into the reply as an event, where the agent's own events go, so a
    // chat reopened from the history shows it in the same place.
    function flowEvent(event) {
        if (!turn && assistantId === undefined) return;
        const opening = assistantId===undefined && session.state.canEvents ? '\x1b]7770;events\x07' : '';
        assistantId = append('assistant', opening + '\x1b]7770;' + event + '\x07', assistantId);
        scheduleCheckpoint();
    }
    function queue(action) {
        const asked = stopAsked;
        const result = sequence.then(async()=>{
            working++; stopSeen = asked;
            try { return await action(); } finally { working--; await settleMode(); }
        });
        sequence = result.catch(()=>{});
        return result;
    }
    // Full access lasts as long as the model it was given for, through the
    // restarts Proxima makes by itself. It ends when the model is off and no
    // operation is about to start it again.
    let working = 0;
    /** The stop counter when the running operation was asked for: a Stop after that wins, also if it had to wait its turn. */
    let stopSeen = 0;
    function settleFull() {
        if (working || terminal || !fullAccess?.used) return;
        // Off, or still on in the mode of before: the start with it did not happen.
        if (modelOn() && session.state.mode==='full') return;
        endFull();
    }
    const modelOn = () => ['ready','busy','loading'].includes(session.state.phase);
    const RANK = {read:0,plan:0,edit:1,full:2};
    /**
     * However an operation ended, refused, failed or half done: no model goes on,
     * in the chat or in the native terminal, with more than the mode on the
     * screen allows.
     */
    async function settleMode() {
        const running = terminal ? termState?.mode : modelOn() ? session.state.mode : undefined;
        if (running && RANK[running]>RANK[mode]) await stop();
        settleFull();
    }
    function endFull() {
        if (mode!=='full') return;
        mode=savedMode(); fullAccess=undefined;
        if (disposed) return;
        showNotice(t('Full access is over. The mode now is ')+t({read:'Read',plan:'Plan',edit:'Edit'}[mode])+'.');
        updateState();
    }
    /** The user's own choice to hide the home folder holds in every project: a project can add it, not take it away. */
    function hidesHome() {
        const set = config().inspect('hideHomeFromAgent');
        return [config().get('hideHomeFromAgent',false),set?.globalValue,set?.workspaceValue,set?.workspaceFolderValue].includes(true);
    }
    /** The project a model would work in. @param {string} [known] a folder already chosen, which asks nothing */
    async function projectFolder(known) {
        const folders = vscode.workspace.workspaceFolders || [];
        if (!vscode.workspace.isTrusted || !folders.length || vscode.env.remoteName)
            throw Error(t('Open a trusted local folder in VS Code to start Proxima.'));
        let folder;
        if (known) {
            for (const item of folders)
                if (await fs.realpath(item.uri.fsPath).catch(()=>'')===known) folder = item;
            if (!folder) return;
        }
        folder ||= folders.length === 1 ? folders[0] : vscode.window.activeTextEditor && vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri);
        if (!folder) folder = await vscode.window.showWorkspaceFolderPick({placeHolder:t('Choose a project for Proxima')});
        if (!folder) return;
        if (folder.uri.scheme !== 'file') throw Error(t('Choose a folder on local disk for this model.'));
        return fs.realpath(folder.uri.fsPath);
    }
    /** @param {any} key @param {string} [known] */
    async function folderForLaunch(key, known) {
        const cwd = await projectFolder(known);
        if (!cwd) return;
        const dir = config().get('launcherDirectory');
        /** @type {{launcher: string, runtime: string, baseArgs: string[], env?: Record<string,string>, modelFile?: string}} */
        let profile;
        /** The launcher's own folder stays readable: a shell script is read by
            /bin/sh under the sandbox, and the model file is read by the engine. */
        let launcherFile = '';
        if (config().get('agentPath')) {
            profile = await directProfile(config(),key);
        } else {
            if (!dir) throw Error(t('Run Proxima: Configure Paths and set the executable and GGUF model.'));
            const launcher = await fs.realpath(resolveLauncher(dir,key)).catch(()=>{ throw Error('Launcher missing. Check proxima.launcherDirectory.'); });
            await fs.access(launcher, require('node:fs').constants.X_OK);
            launcherFile = launcher;
            profile = {launcher, runtime:path.dirname(path.dirname(launcher)), baseArgs:PROFILES[key].args};
        }
        const runtime = profile.runtime;
        const isEngine = await fs.access(path.join(runtime,'ds4_agent.c')).then(()=>true,()=>false);
        const protectedRoot = isEngine && (within(runtime,cwd) || within(cwd,runtime)) ? runtime : undefined;
        if (!(await fs.stat(cwd)).isDirectory()) throw Error(t('The working directory is unavailable.'));
        // Optional privacy hardening: hide the rest of the user's home from the
        // agent's file reads. Only the project and what the engine needs stay readable.
        const home = require('node:os').homedir();
        // Qwen can be given an encoder for its images; DeepSeek V4 Flash 0731
        // has no vision and the engine refuses to start when it gets one.
        const tuning = readSaved(key,context.workspaceState.get("tuning."+key,{}));
        const encoder = settingOf(key,tuning,'vision') === 0 ? {} : await visionEncoder(config(),key,profile.modelFile && path.dirname(profile.modelFile));
        if (encoder.error) throw Error(t('Vision encoder: ')+explain(encoder.error));
        const dspark = key === "deepseek" ? await dsparkOptions(config(),profile.modelFile,tuning) : {};
        // The encoder sits with the models and the pasted files sit under the
        // home, so both are hidden by this setting unless named with the rest.
        const readable = hidesHome() ? readableFolders({
            home, runtime,
            launcher: launcherFile && path.dirname(launcherFile),
            model: profile.modelFile && path.dirname(profile.modelFile),
            encoder: encoder.file && path.dirname(encoder.file),
            support: dspark.file && path.dirname(dspark.file),
            attachments: attachmentsDir
        }) : undefined;
        const instructions = await readInstructions(cwd,{
            setting: config().get('instructions','auto'),
            maxBytes: config().get('instructionsBytes',8192)
        }).catch(error=>{ throw Error(t('Project instructions: ')+explain(error.message)); });
        return { model:key, launcherDir:dir, ...profile,
            baseArgs:[...profile.baseArgs, ...visionArgs(key,encoder.file), ...(dspark.args || [])],
            cwd, protectedRoot, readable, instructions, vision:encoder.file, dspark:dspark.file, tuning };
    }
    function diffUris(index) {
        const { relativePath, before, after } = changes[index];
        const scope = '/'+diffVersion+'/'+index+'/';
        const make = side => vscode.Uri.from({scheme:'proxima-diff',path:scope+side+'/'+relativePath});
        const a=make('before'), b=make('after');
        docs.set(a.toString(),before);
        docs.set(b.toString(),after);
        return [a,b];
    }
    function openDiff(relativePath) {
        const index = changes.findIndex(a => a.relativePath === relativePath);
        if (index < 0) return;
        const [a,b] = diffUris(index);
        return vscode.commands.executeCommand('vscode.diff',a,b,relativePath+' · Proxima',{preview:true,preserveFocus:true});
    }
    // One multi-diff editor for the whole turn.
    function openAllDiffs() {
        if (!changes.length || !changesRoot) return;
        const entries = changes.map((change,index)=>[vscode.Uri.file(path.join(changesRoot,change.relativePath)),...diffUris(index)]);
        return vscode.commands.executeCommand('vscode.changes',t('Changes in last turn')+' · Proxima',entries);
    }
    const docProvider = vscode.workspace.registerTextDocumentContentProvider('proxima-diff',{
        provideTextDocumentContent:uri=>docs.get(uri.toString()) || ''
    });
    /** A saved total, or zero for a chat saved before totals were kept. */
    function savedLines(lines) {
        const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
        return {added:count(lines?.added), removed:count(lines?.removed)};
    }
    function clearDiffs() {
        // Keep the virtual documents already open in an editor readable.
        const open = new Set(vscode.workspace.textDocuments.map(d=>d.uri.toString()));
        for (const key of docs.keys()) if (!open.has(key)) docs.delete(key);
        chatLines=lineTotals(); changes=[]; partial=false; changesRoot=undefined; diffVersion++;
        postChanges();
    }
    function measureTurn() {
        const current = turn;
        if (!current?.snapshot || current.finishing) return;
        if (liveTask) { liveAgain = true; return; }
        liveTask = (async()=>{
            try {
                const result = await compareWorkspace(vscode, current.uri, current.snapshot);
                if (turn !== current || current.finishing) return;
                liveLines = result.changes.map(change=>lineStats(change.before, change.after)).reduce(addLines, {added:0, removed:0});
                post({type:'lines', lines:lineTotals()});
            } catch(e) { log.appendLine('Live diff: '+e.message); }
            finally { liveTask = undefined; if (liveAgain) { liveAgain = false; measureTurn(); } }
        })();
    }
    function finishTurn() {
        if (!turn || turn.finishing) return diffTask;
        const current = turn; current.finishing = true; current.finalizingAt = performance.now(); current.finalizingWall = Date.now();
        lastSummary = activity.summary();
        // Keep the measurements tied to this reply, even after Keep or Undo.
        if (lastSummary) Object.assign(lastSummary, { replyId:assistantId, interrupted:!!current.cancelRequested });
        const cpu = turnSystem && system && system.cpu > turnSystem.cpu ? (system.throttledCpu-turnSystem.throttledCpu)/(system.cpu-turnSystem.cpu) : 0;
        const io = turnSystem && system ? ', SSD read '+((system.read-turnSystem.read)/1e9).toFixed(1)+' GB, peak memory '+(turnSystem.peak/1e9).toFixed(1)+' GB, CPU at background priority '+Math.round(cpu*100)+'%' : '';
        if (cpu > 0.05) showNotice(t('macOS ran the agent at background priority for part of this turn, which slows generation. Keep VS Code in the foreground or check Low Power Mode.'));
        turnSystem = undefined;
        // A few words say nothing about the speed of a model.
        const wrote = lastSummary?.phases?.writeMs;
        if (wrote>=3000 && lastSummary.tokens>=60) writingSpeeds.add(session.state.model, lastSummary.tokens*1000/wrote);
        if (lastSummary) log.appendLine('Turn: '+turnText(lastSummary)+io);
        updateState();
        diffTask = (async()=>{
            try {
                const result = current.snapshot
                    ? await compareWorkspace(vscode, current.uri, current.snapshot)
                    : {changes:[],partial:false};
                changes = result.changes; partial = result.partial; changesRoot=current.uri.fsPath; liveLines=undefined;
                lastTurnPrompt = current.prompt || lastTurnPrompt;
                for (const change of changes) Object.assign(change, lineStats(change.before, change.after));
                if (lastSummary && current.snapshot) lastSummary.diff = {
                    files:changes.length, partial, ...changes.reduce(addLines, {added:0, removed:0})
                };
                // Keep the turn so the files can go back to before it later, with
                // only the fields a restore needs: the paths and the two texts.
                turnStack = pushTurn(turnStack, {
                    at: current.finalizingWall, prompt: current.prompt, messageCount: current.messageCount ?? messages.length,
                    root: current.uri.fsPath,
                    changes: changes.map(({ relativePath, kind, before, after, added, removed }) => ({ relativePath, kind, before, after, added, removed }))
                });
                postChanges();
                log.appendLine('Diff finalization: '+Math.round(performance.now()-current.finalizingAt)+' ms');
                if (!disposed && changes.length===1 && config().get('autoOpenDiff')) await openDiff(changes[0].relativePath);
            } catch(e) { liveLines=undefined; postChanges(); showNotice(t('File comparison: ')+explain(e.message)); }
            finally { await saveChat(); if (turn===current) turn=undefined; if (!disposed) { updateState(); notifyDone(current); } }
        })();
        return diffTask;
    }
    // Long local turns: tell the user when one ends while they work elsewhere.
    function notifyDone(current) {
        const summary = lastSummary;
        if (!summary || line.next(true).length || vscode.window.state.focused || !config().get('notifyWhenDone',true) || summary.duration < 15000) return;
        const files = changes.length ? ' · '+changes.length+' '+t(changes.length===1 ? 'file changed' : 'files changed') : '';
        const text = (current.cancelRequested ? t('Turn interrupted') : t('Turn finished'))+' · '+Math.round(summary.duration/1000)+' s'+files;
        void vscode.window.showInformationMessage('Proxima · '+text, t('Show')).then(choice=>{ if (choice) void actions.open(); });
    }
    session.on('nativeSaving', ()=>{ savingSince = Date.now(); publishActivity(); });
    session.on('nativeSaved', sha=>{
        if (savingSince) log.appendLine('Session save: '+(Date.now()-savingSince)+' ms');
        savingSince = 0;
        if (turn && activity.current?.kind==='waitingSave') activity.set({kind:'prefill'});
        publishActivity();
        // A chat that was cleared or cut meanwhile has no use for this.
        if (covered?.chat!==chatId) { void forgetSession(sha); return; }
        memory = {sha, count:covered.count, told, usage:lastUsage && {used:lastUsage.used, capacity:lastUsage.capacity}};
        scheduleCheckpoint();
    });
    session.on('compacted', ({before, after, stopped})=>{
        log.appendLine('Chat summarized on request: '+before+' to '+after+' tokens in '+Math.round((Date.now()-(compacting?.since || Date.now()))/1000)+' s');
        if (after===before) { showNotice(t(stopped ? 'Summary stopped. The chat is as it was, and the model reads it again with your next message.' : 'This chat is still short: a summary would free nothing.')); return; }
        // A row of its own in the chat, like the one of a summary during a turn.
        assistantId = undefined;
        append('assistant', '\x1b]7770;events\x07\x1b]7770;compacted '+before+' '+after+'\x07');
        scheduleCheckpoint();
    });
    session.on('round', round=>{
        if (!activity.round(round)) return;
        // The trace of an older agent can end after the turn it belongs to.
        if (lastSummary && (!turn || turn.finishing)) {
            const { tokens, phases } = activity.summary();
            Object.assign(lastSummary, { tokens, phases });
            updateState();
        }
    });
    session.on('chunk', reported=>{ if (!running) return; running.chunk = chunkInUse(running.values.prefill,reported); log.appendLine('Prefill chunk: '+running.chunk+' tokens'); });
    session.on('reread', progress=>{
        if (!reread) log.appendLine('Reading the saved chat again: '+progress.tokens+' tokens, '+progress.pictures+' images');
        reread = {since:Date.now(), ...reread, ...progress};
        publishActivity();
    });
    session.on('nativeRestore', restored=>{
        if (reread) log.appendLine('Saved chat read again: '+Math.round((Date.now()-reread.since)/1000)+' s');
        if (restored) {
            // The model has the chat up to the save, and still believes in the
            // mode of that time. What came after the save goes with the next prompt.
            told = memory?.told;
            resumeText = memory ? resumeExcerpt(memory.count) : '';
        } else {
            memory = undefined;
            showNotice(t('Native session unavailable. Continuing with recent chat text.'));
        }
    });
    session.on('nativeSaveFailed', ({images})=>{
        savingSince = 0;
        if (turn && activity.current?.kind==='waitingSave') activity.set({kind:'prefill'});
        publishActivity();
        // An agent built before DwarfStar f2593ef8 cannot save a session that
        // carries images, and it says so at every save. A chat with images hears
        // it once, whether you attached them or the agent opened them; any other
        // failure keeps its own notice.
        if (images) {
            if (imageSaveNoticed) return;
            imageSaveNoticed = true;
            showNotice(t('This chat contains an image, and this agent cannot save such a session. The chat is kept, but after a stop the model starts again from its recent text. Rebuild the companion agent to save it whole.'));
            return;
        }
        showNotice(t('Native session could not be saved. The chat transcript is still available.'));
    });
    session.on('prefill', progress=>post({type:'prefill', progress:{...progress, at:Date.now()}}));
    session.on('usage', usage=>{
        lastUsage = usage;
        // The count of a turn can arrive after the save of that turn.
        if (memory && covered && memory.count===covered.count && (!turn || turn.finishing)) memory.usage = {used:usage.used, capacity:usage.capacity};
        post({type:'usage',usage});
        if (turn && !turn.finishing) { activity.usage(usage.metrics); publishActivity(); }
        // One row for each compaction, however many reports it sends.
        const compacting = usage.metrics?.stage === 'compacting';
        if (turn && !turn.finishing && compacting && !turn.compacting) flowEvent('compacted');
        if (turn) turn.compacting = compacting;
    });
    session.on('output', ({stream,text}) => {
        if (stream==='stderr') {
            const clean = stripVTControlCharacters(text);
            log.append(clean);
            // While the model loads, show the engine's latest progress line.
            if (session.state.phase==='loading') loadStages.feed(clean);
            const line = session.state.phase==='loading' && clean.split(/[\r\n]/).map(part=>part.trim()).filter(Boolean).pop();
            if (line) {
                loadLine = line.replace(/^ds4(?:-agent)?:\s*/,'').slice(0,160);
                if (!loadTimer) loadTimer = setTimeout(()=>{ loadTimer = undefined; publishActivity(); },250);
            }
            return;
        }
        const parsed = stdoutParser.feed(text);
        if (turn || assistantId !== undefined) {
            if (turn && visibleText(parsed.text).trim()) {
                const now = performance.now();
                if (!turn.firstOutput) log.appendLine('Submit to first output: '+Math.round(now-turn.submittedAt)+' ms');
                turn.firstOutput ||= now;
                turn.lastOutput = now;
            }
            if (turn && !turn.finishing) {
                for (const line of activity.feed(parsed)) log.appendLine(line);
                publishActivity();
                // Reading and searching leave the files as they were.
                if (activity.wrote) { activity.wrote = false; measureTurn(); }
                handOver();
            }
            // Tell the renderer this reply carries live events, also when it is reopened later.
            const opening = assistantId===undefined && session.state.canEvents ? '\x1b]7770;events\x07' : '';
            assistantId=append('assistant',opening+parsed.text,assistantId);scheduleCheckpoint();
        }
        else log.append(visibleText(parsed.text));
    });
    session.on('approval', guarded(async ({kind, message, answer, signal}) => {
        const cancellation = new vscode.CancellationTokenSource();
        const cancel = () => cancellation.cancel();
        signal.addEventListener('abort', cancel, {once:true});
        let allow = false, closeNotice = () => {}, outcome = '';
        try {
            if (grantedByFullAccess(kind)) { allow = true; outcome = 'allowed ' + kind + ' by=full'; log.appendLine(t('Allowed by Full access: ') + kind); return; }
            if (approvals.remembered(kind)) { allow = true; outcome = 'allowed ' + kind + ' by=session'; log.appendLine(t('Allowed for this session: ') + kind); return; }
            const question = explain(message.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\(y\/n\)\s*$/i,'').trim());
            if (!question) return;
            // A progress notification closes with the request it announces. A plain
            // message cannot be closed from here, and would go on saying that the
            // agent is waiting after the request is over.
            if (!vscode.window.state.focused) {
                const closed = new Promise(resolve => { closeNotice = () => resolve(undefined); });
                void vscode.window.withProgress({
                    location:vscode.ProgressLocation.Notification,
                    title:'Proxima · '+t('The agent is waiting for your permission.')
                }, () => closed);
            }
            const options = approvalChoices(false).map(choice => ({ ...choice, label: t(choice.key) }));
            const selection = await vscode.window.showQuickPick(options,{
                title:t('Proxima · Agent permission'),
                placeHolder:question,
                ignoreFocusOut:true
            },cancellation.token);
            if (signal.reason === 'expired') {
                outcome = 'denied ' + kind + ' why=expired';
                const expired = t('No answer within 30 seconds: the request was denied and the agent went on without it. ') + question;
                log.appendLine(expired);
                void vscode.window.showWarningMessage('Proxima · '+expired);
                return;
            }
            allow = selection?.allow === true;
            if (selection?.remember) approvals.remember(kind);
            // A request that an interruption ended says nothing: the turn says it.
            if (!signal.aborted) outcome = (allow ? 'allowed ' : 'denied ') + kind + (selection?.remember ? ' by=session' : '');
        } finally {
            if (outcome) flowEvent(outcome);
            closeNotice();
            signal.removeEventListener('abort', cancel);
            cancellation.dispose();
            answer(allow);
        }
    }));
    session.on('state', s => {
        watchAgent(s);
        if (s.phase==='loading' && !launchWall) { launchWall = Date.now(); loadLine = ''; loadStages.reset(); stdoutParser = new StreamParser(); }
        // A model that starts again takes the word of its stop away.
        if (s.phase==='loading' && stopNotice) {
            if (lastNotice===stopNotice) post({type:'notice', text:lastNotice=''});
            stopNotice = '';
        }
        // Minutes spent on one long chat say nothing about the usual launch.
        if (s.phase!=='busy') compacting = undefined;
        // Before the count: the row of an interruption is in what gets saved.
        if (s.phase==='ready' && turn?.cancelRequested && !turn.interruptShown) { turn.interruptShown = true; flowEvent('interrupted'); }
        if (s.phase==='ready') covered = {chat:chatId, count:messages.length};
        if (s.phase==='ready' && launchWall) { if (!reread) launchTimes.add(s.model, Date.now()-launchWall); void pruneSystemCaches(); }
        if (s.phase!=='loading') { launchWall = 0; reread = undefined; }
        if (['stopped','error'].includes(s.phase)) { running = undefined; launchSignature = ''; }
        if (['stopped','error','stopping'].includes(s.phase)) { savingSince = 0; approvals.clear(); if (!turn) lastSummary = undefined; }
        if (s.phase==='ready' && launchStarted) {
            log.appendLine('Launch to ready: '+Math.round(performance.now()-launchStarted)+' ms');
            launchStarted=undefined;
        }
        if (s.phase==='ready' && turn?.lastOutput && !turn.finishing)
            log.appendLine('Last output to ready: '+Math.round(performance.now()-turn.lastOutput)+' ms');
        if (['stopped','error','stopping'].includes(s.phase)) {
            if (entering) enterChat();
            if (!goingOn) { line.back(); line.hold(); }
        }
        if (s.phase==='error') log.appendLine(s.detail || 'Process error Proxima.');
        if (!disposed && turn && ['ready','error','stopped'].includes(s.phase)) void finishTurn();
        settleFull();
        if (!disposed) updateState();
        if (s.phase==='ready') sendQueue();
    });
    // The agent asks for the messages of the queue between the tools of a round
    // and the next one: until then their user can still change them.
    session.on('step', give=>{
        const batch=line.next();
        if (!turn || turn.finishing || !batch.length) return;
        line.leave(batch);
        give(modePrompt(joined(batch.map(item=>item.text))));
    });
    // An agent that does not ask gets them when a tool starts, in the queue of
    // its own that it empties when the tools of the round are over.
    function handOver() {
        const { canStep, canQueue, canEvents, queued, phase } = session.state;
        if (canStep || !canQueue || !canEvents || queued || phase!=='busy' || !activity.running || !turn || turn.cancelRequested) return;
        const batch=line.next();
        if (!batch.length) return;
        session.enqueue(modePrompt(joined(batch.map(item=>item.text))));
        line.leave(batch);
    }
    let entering;
    // What the tools wrote comes on another pipe, and can be a moment late: the
    // message goes below it, where the model reads it.
    session.on('queueTaken', ()=>{
        let tries=8;
        const enter=()=>{ if (activity.running && tries--) entering=setTimeout(enter,50); else enterChat(); };
        entering=setTimeout(enter,50);
    });
    session.on('queueLost', ()=>line.back());
    /** What can be asked of the queue. */
    const queueActs = new Map(Object.entries({queueAdd:followUp,queueEdit:editQueued,queueRemove:dropQueued,queueNow:sendQueueNow,queueResume:resumeQueue}));
    /** The messages the model has just taken become part of the chat. */
    function enterChat() {
        clearTimeout(entering); entering=undefined;
        const items=line.left();
        if (!items.length) return;
        assistantId=undefined;
        void guarded(()=>recordPrompts(items.map(item=>item.text),true))();
    }
    // The first messages of the queue, for a model that waits for one.
    let sendingQueue=false, goingOn=false;
    function sendQueue() {
        if (disposed || sendingQueue || endTurnNow || terminal || session.state.phase!=='ready' || !line.next(true).length) return;
        sendingQueue=true;
        void guarded(()=>queue(async()=>{
            try {
                for (let batch; session.state.phase==='ready' && !terminal && (batch=line.next(true)).length;) {
                    line.leave(batch);
                    if (isCommand(batch[0].text)) {
                        line.left();
                        // What a command stops or empties is not a reason to hold the rest.
                        goingOn=true;
                        try { await handleInput(batch[0].text,true); } finally { goingOn=false; }
                    } else {
                        let sent=false;
                        try { sent=await send(batch.map(item=>item.text),true); } finally { if (!sent) line.back(); }
                        if (!sent) break;
                    }
                }
            } catch(error) { line.hold(); throw error; }
            finally { sendingQueue=false; }
        }))();
    }
    /** What waits goes now, and the turn stops for it. */
    async function sendQueueNow() {
        if (line.hurry()) await stopForQueue();
    }
    async function stopForQueue() {
        if (session.state.phase==='busy' && !session.state.compacting) cancelTurn();
        await leaveNow();
    }
    /** What a stop held goes on, and a model that is off starts for it. */
    async function resumeQueue() {
        line.resume();
        await leaveNow();
    }
    async function leaveNow() {
        if (terminal) { line.hold(); throw Error(t('Start a model in the chat and wait for Ready.')); }
        if (session.state.phase==='ready') return sendQueue();
        if (!['stopped','error'].includes(session.state.phase)) return;
        await queue(async()=>{
            goingOn=true;
            try { await launch(model); }
            catch(error) { line.hold(); throw error; }
            finally { goingOn=false; }
        });
    }
    /** Back to the composer. A message that left a moment ago is not here any more. */
    function editQueued(id) {
        const item=line.take(id);
        if (!item) return;
        const {display,images,files,copies}=splitBlock(item.text);
        const describe=image=>file=>({path:file,name:path.basename(file),image,uri:attachmentUri(file) || thumbUri(file),
            copy:Boolean(copies && attachmentsDir && file.startsWith(attachmentsDir+path.sep)),
            size:require('node:fs').statSync(file,{throwIfNoEntry:false})?.size || 0});
        post({type:'queueEdit',text:display,items:[...images.map(describe(true)),...files.map(describe(false))]});
    }
    // A message taken away by mistake is still one press of the up arrow away.
    async function dropQueued(id) {
        const item=line.find(id);
        if (!item || !line.remove(id)) return;
        await keepPrompt(item.text);
    }
    async function stopTerminal() {
        if (!terminal) return;
        const old=terminal;
        /** @type {Promise<void>} */
        const closed=new Promise((resolve,reject)=>{
            const subscription=vscode.window.onDidCloseTerminal(t=>{
                if(t!==old) return;
                clearTimeout(timer); subscription.dispose(); resolve();
            });
            const timer=setTimeout(()=>{subscription.dispose();reject(Error(t('The previous terminal is still open.')));},10000);
        });
        old.dispose();
        await closed;
    }
    async function allowInterrupt() {
        if (session.state.phase!=='busy' && !terminal) return true;
        return await vscode.window.showWarningMessage(t('End this session and stop the agent process?'),t('End Session')) === t('End Session');
    }
    async function stop() {
        await stopTerminal();
        await session.stop();
        if (turn) await finishTurn();
        await diffTask;
    }
    // How long a turn has to stop by itself before its model is closed anyway:
    // a piece of a long prompt that is being read cannot be cut in the middle.
    const TURN_END = 15000;
    let endTurnNow;
    /**
     * The turn ends before its model does, and what it did is saved with the
     * session. Whoever asks a second time does not wait for it.
     */
    async function endTurn() {
        if (endTurnNow) return endTurnNow();
        if (session.state.phase!=='busy' || !session.state.canCancel) return;
        const onState=s=>{ if (s.phase!=='busy') endTurnNow?.(); };
        let timer;
        try {
            await new Promise(resolve=>{
                endTurnNow=()=>resolve(undefined);
                timer=setTimeout(endTurnNow,TURN_END);
                session.on('state',onState);
                interruptTurn();
                updateState();
            });
        } finally { clearTimeout(timer); session.off('state',onState); endTurnNow=undefined; }
    }
    // The user stopping the model, from the panel or the palette.
    async function stopModel() {
        const asked=++stopAsked, wasRunning=['loading','ready','busy','stopping'].includes(session.state.phase), wasFull=mode==='full';
        await endTurn();
        const midTurn=session.state.phase==='busy' || Boolean(turn && !turn.finishing);
        await stop();
        // Here, and not when the operation that was starting the model is over.
        endFull();
        await saveChat();resumeText=resumeExcerpt();
        if (wasRunning && asked===stopAsked && session.state.phase==='stopped')
            showNotice(stopNotice=t(stopText({chat:messages.length>0, saved:allSaved() && !midTurn, off:config().get('nativeSnapshotFrequency')==='off'}))+
                (wasFull && mode!=='full' ? ' · '+t('Full access is over. The mode now is ')+t({read:'Read',plan:'Plan',edit:'Edit'}[mode])+'.' : ''));
    }
    // The user asking to stop the running turn, from the panel button or from
    // the command palette: the same path, so both answer the same way.
    function interruptTurn() {
        line.hold();
        cancelTurn();
    }
    function cancelTurn() {
        if (capturing) cancelCapture = true;
        if (session.interrupt()) {
            if (turn) { turn.cancelRequested = true; turn.stopping = Date.now(); }
            if (compacting) compacting.stopped = Date.now();
            publishActivity();
        }
    }
    async function launch(key, native=false, restart=false, keepChat=false, options={}) {
        // The stop counter of the caller, which may have stopped the model itself,
        // or of the moment this start was asked for: any later Stop wins.
        const { asked=working ? stopSeen : stopAsked } = options;
        // A start that fails or is refused uses up the permission as well.
        const given = fullAccess && !fullAccess.used ? fullAccess.root : undefined;
        if (fullAccess) fullAccess.used=true;
        if (!key) {
            // The context the model would really start with, saved or default.
            const contextOf=id=>settingOf(id,context.workspaceState.get('tuning.'+id,{}),'context')/1024+'K';
            // The model menu says the same of each one.
            const about=id=>[t('Context')+' '+contextOf(id), (id==='mistral' || id==='qwen' && savedTuning(id).vision===1) && t('images'),
                writingSpeeds.usual(id) && t('about ')+Math.round(writingSpeeds.usual(id))+' tok/s'].filter(Boolean).join(' · ');
            const choice=await vscode.window.showQuickPick(Object.entries(PROFILES).map(([id,p])=>({id,label:p.label,description:about(id)})),{placeHolder:t('Choose a local model')});
            key=choice?.id;
            if (!key) return;
        }
        if (!Object.hasOwn(PROFILES,key)) throw Error(t('Unknown model.'));
        if (native && !['edit','full'].includes(mode)) throw Error(t('Switch to Edit mode to open the native terminal.'));
        if (!restart && terminal && native && key===model) { terminal.show(); return; }
        const opt=await folderForLaunch(key, options.folder || given);
        if (!opt) return;
        if (!restart && !native && !terminal && session.state.model===key && session.state.mode===mode && session.state.cwd===opt.cwd && ['ready','busy','loading'].includes(session.state.phase)) return;
        if (!(await allowInterrupt())) return;
        // The permission was for one folder: another one starts without it.
        if (fullAccess && fullAccess.root!==opt.cwd) {
            endFull();
            if (native && mode!=='edit') throw Error(t('Switch to Edit mode to open the native terminal.'));
        }
        await stop();
        await saveChat();
        if (asked !== stopAsked) return;   // the user stopped while the model closed
        // A restart with keepChat is a rewind: the panel keeps its transcript
        // and the model starts again from the resume text.
        const restoring=messages.length > 0 && key===model && opt.cwd===archivedCwd && !native && (!restart || keepChat);
        if(restoring) resumeText = resumeExcerpt();
        model=key; await context.workspaceState.update('model',key);
        if(!restoring) emptyChat();
        if (disposed) return;
        archivedCwd=opt.cwd;engineRoot=opt.protectedRoot;assistantId=undefined; if(restoring) clearDiffs(); sync();
        log.appendLine('\n'+PROFILES[key].label+' · '+opt.cwd);
        if (opt.instructions) log.appendLine('Project instructions: '+opt.instructions.name+
            ' · '+opt.instructions.bytes+' bytes'+(opt.instructions.truncated?' (truncated by proxima.instructionsBytes)':''));
        if (opt.readable) log.appendLine('Home folder hidden from the agent, except the project, the engine, the models, the attachments, ~/.ds4 and two files of Git (proxima.hideHomeFromAgent).');
        visionCache[key] = key==='mistral' || Boolean(opt.vision);
        if (opt.vision) log.appendLine('Vision encoder: '+opt.vision);
        if (opt.dspark) log.appendLine('DSpark support: '+opt.dspark);
        if (opt.protectedRoot) showNotice(t("Read-only ds4 checkout · outbound network disabled for this session."));
        const tuning=opt.tuning;
        // The last check before a process appears: a Stop that arrived while the
        // old agent was closing must not be answered with a new agent starting.
        if (asked !== stopAsked) return;
        if (native) {
            const cmd=launchCommand(opt.launcher,modelArgs(key,opt.baseArgs,tuning),{protectedRoot:opt.protectedRoot,mode,cwd:opt.cwd,readable:opt.readable});
            const open = mode==='full' && !opt.protectedRoot;
            const nativeTerminal = vscode.window.createTerminal({name:'Proxima · '+PROFILES[key].label,cwd:opt.cwd,shellPath:cmd.executable,shellArgs:cmd.args,isTransient:true,
                ...(open ? {env:opt.env} : {strictEnv:true,env:{COLORTERM:'truecolor',...agentEnvironment(process.env,false),...opt.env}})});
            runningVision = key==='mistral' || Boolean(opt.vision);
            terminal=nativeTerminal; termState={phase:'terminal',model:key,mode,cwd:opt.cwd,pid:null,detail:t('Interactive session in the integrated terminal')};
            nativeTerminal.show(); updateState();
            void nativeTerminal.processId.then(pid=>{if (nativeTerminal===terminal) {termState.pid=pid;updateState();}});
        } else {
            launchStarted=performance.now();
            runningVision = key==='mistral' || Boolean(opt.vision);
            // A new process reads the mode in its system prompt. A saved session
            // that comes back brings the one of its own time: see nativeRestore.
            told = modeNow();
            const signature = signatureOf(opt);
            await session.start({...opt, vision:runningVision, instructions:instructionPrompt(opt.instructions), tuning, nativeSession:memory?.sha, mode, snapshotFrequency:config().get('nativeSnapshotFrequency'), measureContext:true, savedUsage:memory?.usage});
            launchSignature = signature;
            running = {model:key, values:Object.fromEntries(fieldsFor(key).map(field=>[field.key,settingOf(key,tuning,field.key)]))};
        }
    }
    /** Everything a new process would be started with. */
    const signatureOf = opt => JSON.stringify([opt.model, opt.launcher, opt.launcherDir, opt.baseArgs, opt.env, opt.cwd, opt.protectedRoot, opt.readable,
        instructionPrompt(opt.instructions), opt.vision, opt.dspark, opt.tuning, mode, config().get('nativeSnapshotFrequency')]);
    /** The panel without a chat. The one before it stays in the history. */
    function emptyChat() {
        chatId=require('node:crypto').randomUUID(); pastSessions=[];
        messages=[]; assistantId=undefined; resumeText=''; memory=undefined; covered=undefined; lastUsage=undefined;
        lastSummary=undefined; lastTurnPrompt=''; turnStack=emptyStack(); imageSaveNoticed=false; approvals.clear();
        if (!goingOn) line.hold();
        clearDiffs(); chatLines=savedLines(); postChanges();
    }
    /**
     * An empty session in the model that is already loaded, when a new process
     * would be started exactly as this one was: a second or less, instead of
     * loading the model again. The session accepts prompts after `ready()`.
     * @returns {Promise<{ready: () => void} | undefined>}
     */
    async function newSessionInPlace() {
        const { phase, canNew, cwd, model:loaded, mode:active } = session.state;
        if (terminal || phase!=='ready' || !canNew || loaded!==model || active!==mode) return;
        const opt = await folderForLaunch(model,cwd).catch(()=>undefined);
        if (!opt || signatureOf(opt)!==launchSignature || session.state.phase!=='ready') return;
        const started = performance.now();
        openingSince = Date.now(); publishActivity();
        try {
            const opened = await session.newChat();
            log.appendLine(opened ? 'New chat in the loaded model: '+Math.round(performance.now()-started)+' ms' : 'New chat: the model has to start again');
            if (opened) { told = modeNow(); return opened; }
        } finally { openingSince = 0; savingSince = 0; publishActivity(); }
    }
    // New chat. With a model ready it stays loaded, or starts again when its
    // settings, the instructions of the project or the agent have changed.
    async function freshChat() {
        if (!(await allowInterrupt())) return;
        await diffTask;
        if (session.state.phase==='ready' && !terminal) {
            const opened = await newSessionInPlace();
            if (!opened) return launch(model,false,true);
            await saveChat();
            emptyChat(); sync();
            opened.ready();
            return;
        }
        await stop(); await saveChat();
        emptyChat(); archivedCwd=''; sync();
    }
    /** Free the context now, without waiting until it is full. */
    async function compactChat() {
        await diffTask;
        const { phase, compactFrom } = session.state;
        if (terminal || phase!=='ready') throw Error(t('The model can summarize the chat when it is ready.'));
        if (!compactFrom) throw Error(t('Rebuild the companion agent to summarize a chat on request.'));
        compacting = {since:Date.now()};
        if (!session.compact()) compacting = undefined;
        publishActivity();
    }
    let cancelCapture=false;
    /**
     * The messages the model got become part of the chat, all at once: what it
     * writes next goes below them. `queued`: they do not come from the composer,
     * which has a text of its own.
     */
    async function recordPrompts(texts, queued=false) {
        for (const text of texts) append('user',text);
        if (!queued) post({type:'sent',text:texts[0]});
        await saveChat();
        for (const text of texts) await keepPrompt(text);
    }
    function keepPrompt(text) {
        rememberPrompt(text);
        post({type:'promptRecorded',text:promptHistory[0],length:promptHistory.length});
        return context.workspaceState.update('promptHistory',promptHistory.slice());
    }
    function savePrompts() {
        post({type:'promptHistory',items:promptHistory});
        return context.workspaceState.update('promptHistory',promptHistory.slice());
    }
    /** The messages of a deleted chat leave the recall too, except those another chat, or the queue, has. */
    async function forgetPrompts(texts) {
        const gone = new Set(texts);
        for (const text of line.texts()) gone.delete(text);
        const sizes = new Set([...gone].map(text=>Buffer.byteLength(text)));
        const keep = (id,list) => { for (const message of list) {
            if (message.role!=='user' || !sizes.has((message.bytes || 0)+Buffer.byteLength(message.text || ''))) continue;
            try { gone.delete(messageText(historyDir,id,message)); } catch { /* A message that cannot be read keeps nothing. */ }
        } };
        for (const chat of history) keep(chat.id,chat.messages);
        keep(chatId,messages);
        if (prompts.forget(text=>gone.has(text))) await savePrompts();
    }
    async function clearRecall() {
        if (!promptHistory.length) return showNotice(t('There are no messages to recall.'));
        const yes = t('Clear');
        if (await vscode.window.showWarningMessage(t('Clear the messages you recall with the up arrow?'),{modal:true,detail:t('The chats stay as they are.')},yes)!==yes) return;
        prompts.forget(()=>true);
        await savePrompts();
        showNotice(t('Recalled messages cleared.'));
    }
    function validatePrompt(text) {
        if (typeof text!=='string' || !text.trim() || text.length>256*1024 || /[\0\x03\x1a\x1c-\x1f]/.test(text))
            throw Error(t('Enter a prompt between 1 and 262,144 characters.'));
    }
    // Commands that only open or show something: they do not wait for the model.
    const ANY_TIME = ['/status','/diff','/help','/model','/mode','/context','/file'];
    async function followUp(text, now) {
        validatePrompt(text);
        if (ANY_TIME.includes(commandOf(text))) return handleInput(text);
        if (notForModel(text)) return;
        line.add(commandOf(text),now);
        post({type:'sent',text});
        // The model stopped a moment ago: its user decides what happens to it.
        if (endTurnNow || ['stopped','stopping','error'].includes(session.state.phase)) line.hold();
        else if (now) await stopForQueue();
        else sendQueue();
    }
    function modePrompt(text) {
        if (mode==='plan') return 'Plan mode: inspect the project and return a proposed implementation plan. Wait for approval before changes.\n\n'+text;
        if (mode==='read') return 'Read mode: answer using read-only project inspection.\n\n'+text;
        return text;
    }
    // `confirmed`: the user picked the mode in the panel, which says what it allows.
    async function chooseMode(value, confirmed=false) {
        if (value!==undefined && !MODES.includes(value) || value===mode) return;
        const activeMode = session.state.mode;
        if (terminal || state().pending || ['busy','loading','stopping'].includes(session.state.phase)) {
            showNotice(t('Finish the current activity before switching mode.'));
            return;
        }
        // From the command palette: the menu of the panel, as a list of VS Code.
        if (value===undefined) {
            const names={read:[t('Read'),t('Reads and searches, changes nothing')],plan:[t('Plan'),t('Proposes, then you approve')],
                edit:[t('Edit'),t('Writes in the project, no network')],full:[t('Full access'),t('Network, Chrome and other files')]};
            const choice=await vscode.window.showQuickPick(MODES.map(id=>({id,label:names[id][0],description:id===mode ? t('current') : '',detail:names[id][1]})),
                {placeHolder:t('Choose what Proxima may do')});
            if (!choice || choice.id===mode) return;
            value=choice.id;
        }
        // The folder of the running model, whatever file is open in the editor.
        const wasRunning=session.state.phase==='ready', root=wasRunning ? session.state.cwd : value==='full' ? await projectFolder() : undefined;
        if (value==='full' && !root) return;
        // Full access is asked here every time, whoever wants it: the panel does
        // not have a say in it.
        if (value==='full' || !confirmed && RANK[value]>Math.max(RANK[mode],RANK[activeMode] ?? 0)) {
            const approve=value==='full' ? t('Allow full access') : t('Enable editing');
            const question=value==='full'
                ? t('Allow the agent to write anywhere your account can, use the network and open Chrome? It lasts until the model stops.')
                : t('Allow the agent to edit files and run shell commands in this project? Writes outside the project and network access stay blocked.');
            if (await vscode.window.showWarningMessage(question,{modal:true,...(root ? {detail:root} : {})},approve)!==approve) return;
        }
        mode=value;
        fullAccess=value==='full' ? {root} : undefined;
        if (value!=='full') await context.workspaceState.update('sessionMode',value);
        updateState();
        if (wasRunning) await launch(model,false,false,false,{folder:root});
    }
    /**
     * @param {string|string[]} text one message, or those of the queue that go together
     * @param {boolean} [queued] whether they come from the queue
     * @returns {Promise<boolean>} false when a stop came before the model had it
     */
    async function send(text, queued=false) {
        const started=performance.now(), texts=Array.isArray(text) ? text : [text];
        await diffTask;
        texts.forEach(validatePrompt);
        if (session.state.phase!=='ready' || terminal || session.state.mode!==mode) throw Error(t('Start a model in the chat and wait for Ready.'));
        cancelCapture=false; capturing=true; updateState();
        try {
            const uri=vscode.Uri.file(session.state.cwd);
            // In Read and Plan the agent cannot write: there is nothing to compare.
            const snapshot=['edit','full'].includes(mode) && config().get('diffMode','full')==='full' ? await captureWorkspace(vscode,uri) : undefined;
            if(cancelCapture){showNotice(t("Send canceled."));return false;}
            if (session.state.phase!=='ready') throw Error(t('The session closed during preparation.'));
            log.appendLine('Prompt preparation: '+Math.round(performance.now()-started)+' ms');
            clearDiffs(); liveLines=undefined; turn={uri,snapshot,submittedAt:performance.now(),prompt:texts[0],messageCount:messages.length}; assistantId=undefined;
            lastSummary = undefined; activity.begin(savingSince ? 'waitingSave' : 'prefill'); publishActivity();
            turnSystem = system ? {read:system.read, peak:system.footprint, cpu:system.cpu, throttledCpu:system.throttledCpu} : undefined;
            const note = told===modeNow() ? '' : modeNote(mode,Boolean(engineRoot),runningVision);
            const earlier = resumeText && (memory ? 'The end of this conversation, which is not in your memory (excerpt):\n' : 'Previous conversation (recent excerpt):\n')+resumeText+'\n\nCurrent request:\n';
            try {session.send(note+earlier+modePrompt(joined(texts))); resumeText=''; told=modeNow();} catch(e) {turn=undefined;throw e;}
            if (queued) line.left();
            await recordPrompts(texts,queued);
            return true;
        } finally {capturing=false;updateState();}
    }
    const MAX_MATCHES = 1000;
    async function searchChat() {
        const query = await vscode.window.showInputBox({prompt:t('Search the current chat')});
        if (!query?.trim()) return;
        const escaped = query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
        const expression = new RegExp(escaped,'giu');
        /** @type {(import('vscode').QuickPickItem & {id:number, offset:number})[]} */
        const matches = [];
        const searchedChat = chatId;
        for (const message of messages) {
            const text = visibleText(readMessage(message));
            for (const match of text.matchAll(expression)) {
                const start = Math.max(0,match.index-40);
                const end = Math.min(text.length,match.index+query.length+65);
                matches.push({label:text.slice(start,end).replace(/\s+/g,' '),description:message.role,id:message.id,offset:match.index});
                if (matches.length===MAX_MATCHES) break;
            }
            if (matches.length===MAX_MATCHES) break;
        }
        if (!matches.length) { showNotice(t('No matches in this chat.'));return; }
        const selected=await vscode.window.showQuickPick(matches,{placeHolder:t('Choose a match to reveal in the chat')+(matches.length===MAX_MATCHES ? ' · '+t('the first ')+MAX_MATCHES : '')});
        if (selected && chatId===searchedChat) post({type:'revealMatch',id:selected.id,offset:selected.offset});
    }
    async function revertChange(relativePath) {
        await diffTask;
        if (['busy','loading','stopping'].includes(session.state.phase) || terminal)
            throw Error(t('Finish the current activity before restoring a file.'));
        const change=changes.find(item=>item.relativePath===relativePath);
        if (!change || !changesRoot) return;
        const confirm=t('Restore file');
        const prompt=change.kind==='created' ? t('Move this newly created file to the Trash?') : t('Restore this file to its state before the turn?');
        if (await vscode.window.showWarningMessage(relativePath,{modal:true,detail:prompt},confirm)!==confirm) return;
        await restoreChange(change);
        changes=changes.filter(item=>item!==change);
        turnStack=forgetFile(turnStack,relativePath);
        postChanges();
        showNotice(t('File restored.'));
    }
    // Undo the whole turn: restore every file, keeping the ones that changed since.
    async function revertAll() {
        await diffTask;
        if (['busy','loading','stopping'].includes(session.state.phase) || terminal)
            throw Error(t('Finish the current activity before restoring a file.'));
        if (!changes.length || !changesRoot) return;
        const confirm=t('Undo changes');
        const detail=t('Restore the files this turn changed and move the files it created to the Trash?')+'\n\n'+changes.slice(0,12).map(c=>c.relativePath).join('\n')+(changes.length>12 ? '\n…' : '');
        if (await vscode.window.showWarningMessage(t('Undo all changes from the last turn?'),{modal:true,detail},confirm)!==confirm) return;
        const failed=[];
        const restored=[];
        for (const change of changes.slice()) {
            try { await restoreChange(change); changes=changes.filter(item=>item!==change); restored.push(change.relativePath); }
            catch(error) { failed.push(change.relativePath+': '+error.message); }
        }
        // The turn is behind us now, so it leaves the rewind window. When some
        // files would not go back, keep the turn but drop only what really moved.
        turnStack = failed.length ? restored.reduce((stack,file)=>forgetFile(stack,file), turnStack) : dropNewest(turnStack,1);
        postChanges();
        if (failed.length) { log.appendLine(failed.join('\n')); throw Error(t('Some files were not restored because they changed after the turn: ')+failed.map(f=>f.split(':')[0]).join(', ')); }
        showNotice(t('Changes undone.'));
    }
    async function restoreChange(change, root = changesRoot) {
        try { await restoreFile(root,change,
            filename=>vscode.workspace.fs.delete(vscode.Uri.file(filename),{useTrash:true}),
            filename=>{
                if ((engineRoot && within(engineRoot,filename)) ||
                    vscode.workspace.textDocuments.some(doc=>doc.uri.scheme==='file' && doc.uri.fsPath===filename && doc.isDirty))
                    throw Error(t('Save unsaved edits before restoring. Engine checkout files are protected.'));
            }); } catch(error) { throw Error(explain(error.message)); }
    }
    // The model keeps its own memory of the conversation, so taking the chat
    // back has to start the session again: without that it still answers as if
    // the removed turns had happened. The panel transcript stays as it is.
    // `force` starts the model even when it is stopped, which is the case after
    // the user's Stop ended a running turn for us, and `asked` carries the stop
    // counter of the caller, so a Stop asked during this operation still wins.
    async function restartSession(force=false, asked=stopAsked) {
        // The session starts again from the transcript, so what was saved of
        // the old one, and its context, say nothing about the new one.
        const dropped = memory?.sha;
        if (dropped && messages.length && !pastSessions.includes(dropped)) pastSessions.push(dropped);
        memory = covered = lastUsage = undefined;
        assistantId = undefined;
        resumeText = resumeExcerpt();
        if (!terminal && (force || ['ready','busy','loading'].includes(session.state.phase))) {
            const opened = await newSessionInPlace();
            if (opened) { if (!messages.length) emptyChat(); sync(); opened.ready(); }
            else await launch(model, false, true, true, { asked });
        }
        await forgetSession(dropped);
    }
    // A chat with nothing left in it has no reason to stay in the history: the
    // entry and its saved file go, or the turns that were cut from the chat
    // would come back from that file when VS Code starts again.
    function discardChat(id) {
        const at = history.findIndex(item => item.id === id);
        if (at >= 0) history.splice(at, 1);
        if (historyDir) removeCheckpoint(historyDir, id);
        return context.workspaceState.update('chatHistory', history.slice());
    }
    // Rewind: go back to the start of any turn of this chat, not only the last
    // one. Files a turn created go to the Trash, files it changed take the text
    // they had before the window, and the chat can be cut back to that point.
    async function rewindChat() {
        await diffTask;
        if (['busy','loading','stopping'].includes(session.state.phase) || terminal)
            throw Error(t('Finish the current activity before restoring a file.'));
        const entries = turnStack.entries;
        if (!entries.length) throw Error(t('Nothing to rewind yet in this chat.'));
        /** @type {(import('vscode').QuickPickItem & {index:number})[]} */
        const picks = entries.map((entry,index)=>{
            const lines = totals([entry]);
            return {
                index,
                label: entry.prompt ? visibleLine(entry.prompt).slice(0,72) : t('A turn with no prompt'),
                description: entry.changes.length
                    ? entry.changes.length+' '+t(entry.changes.length===1 ? 'file' : 'files')+
                      ' · +'+lines.added+' · −'+lines.removed
                    : t('no file changes'),
                detail: new Date(entry.at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})
            };
        }).reverse();
        const pick = await vscode.window.showQuickPick(picks,
            {title:t('Rewind to the start of a turn'),placeHolder:t('Files go back to before the turn you choose')});
        if (!pick) return;
        const window = entries.slice(pick.index);
        const files = mergeChanges(window);
        const restore = t('Restore files');
        const both = t('Restore files and cut the chat');
        const detail = t('Files go back to the text they had before these turns, and files a turn created go to the Trash.')+
            '\n\n'+window.length+' '+t(window.length===1 ? 'turn' : 'turns')+'\n'+
            files.slice(0,12).map(change=>change.relativePath).join('\n')+(files.length>12 ? '\n…' : '');
        const answer = await vscode.window.showWarningMessage(t('Rewind the files to before the chosen turn?'),{modal:true,detail},restore,both);
        if (answer !== restore && answer !== both) return;
        const failed = [];
        const restored = [];
        const root = window.at(-1).root || changesRoot || session.state.cwd || archivedCwd;
        for (const change of files) {
            try { await restoreChange(change, root); restored.push(change.relativePath); }
            catch (error) { failed.push(change.relativePath + ': ' + error.message); }
        }
        // A file that would not go back keeps its turns on the stack: the user
        // saves the editor and rewinds the same window again. The files that did
        // go back leave every turn of this window, or the next attempt would
        // offer them again with a text that no longer matches the disk.
        if (failed.length) {
            turnStack = restored.reduce((stack, file) => forgetWindowFile(stack, file, window.length), turnStack);
            clearDiffs();
            log.appendLine(failed.join('\n'));
            throw Error(t('Some files were not restored because they changed after the turn: ') + failed.map(f => f.split(':')[0]).join(', '));
        }
        // The line totals of the rewound turns leave the chat, and so do the
        // turns themselves: the window now ends where the user chose.
        const rewound = totals(window);
        clearDiffs();
        chatLines = { added: Math.max(0, chatLines.added - rewound.added), removed: Math.max(0, chatLines.removed - rewound.removed) };
        turnStack = dropNewest(turnStack, window.length);
        if (answer === both) {
            const cut = messages.slice(0, entries[pick.index].messageCount);
            // A cut back to the first turn leaves the chat empty. saveChat skips
            // an empty transcript, so the saved chat would keep every message
            // that was cut: the entry goes with them, model running or not.
            if (!cut.length) await discardChat(chatId);
            messages = cut;
            await restartSession();
        }
        await saveChat();
        sync(true);
        showNotice(t('Rewound to before the chosen turn.')+(answer === both ? ' '+t('The chat was cut back to that point.') : ''));
    }
    // Commit the files this turn changed. The prompt is offered as the message,
    // and only these paths go in, so the user's own staged work is untouched.
    async function commitTurn() {
        await diffTask;
        if (['busy','loading','stopping'].includes(session.state.phase) || terminal)
            throw Error(t('Finish the current activity before committing.'));
        if (!changes.length || !changesRoot) throw Error(t('No project changes to commit from the last turn.'));
        const files = changes.map(change => change.relativePath);
        const suggested = commitMessage(lastTurnPrompt);
        const message = await vscode.window.showInputBox({
            prompt: t('Commit message') + ' · ' + files.length + ' ' + t(files.length===1 ? 'file' : 'files'),
            value: suggested, valueSelection: [suggested.length, suggested.length],
            placeHolder: t('Summary of what the turn did')
        });
        if (message === undefined) return;
        const trimmed = message.replace(/\s+/g,' ').trim();
        if (!trimmed) throw Error(t('Enter a commit message.'));
        const { commitFiles } = require('./git-commit');
        const result = await commitFiles(changesRoot, files, trimmed);
        const gone = result.skipped ? ' ' + t('Files deleted since the turn were left out.') : '';
        log.appendLine('Committed '+result.sha+' · '+result.paths+' files'+(result.skipped?' · '+result.skipped+' left out':''));
        clearDiffs();
        showNotice(t('Committed ')+result.sha+' · '+result.paths+' '+t(result.paths===1 ? 'file changed' : 'files changed')+'.'+gone);
    }
    /** First line of the prompt, short enough for `git log --oneline`. A turn
        that carried only attachments has no text of its own: the default
        message says what it can, instead of naming the block of paths. */
    function commitMessage(prompt) {
        const line = splitBlock(prompt).display.replace(/\r/g,'').split('\n').map(part=>part.trim()).filter(Boolean)[0] || '';
        const text = line.replace(/^(plan mode|read mode):/i,'').replace(/\s+/g,' ').trim();
        if (!text) return t('Changes from the last turn');
        return text.length <= 72 ? text : text.slice(0,71).trimEnd()+'…';
    }
    // Rename a chat. The panel edits the title in the row and passes it, so the
    // prompt is only for the palette command and the native terminal.
    async function renameChat(id, title) {
        const chat = history.find(item=>item.id===id) || (id===chatId ? {id:chatId,title:chatTitle()} : undefined);
        if (!chat) return;
        if (title === undefined) {
            title = await vscode.window.showInputBox({
                prompt: t('Chat title'), value: chat.title || '', placeHolder: t('A short name for this chat')
            });
            if (title === undefined) return;
        }
        const trimmed = title.trim().slice(0,90);
        if (!trimmed) throw Error(t('Enter a chat title.'));
        const target = history.find(item=>item.id===chat.id);
        const before = target ? { title: target.title, named: target.named } : undefined;
        if (target) { target.title = trimmed; target.named = true; }
        // The saved file wins over the list when VS Code starts again, so the
        // title goes to the file as well: the current chat through its own
        // checkpoint, any other chat by rewriting just its title.
        try {
            if (chat.id === chatId) await saveChat();
            else renameCheckpoint(historyDir, chat.id, trimmed, true);
            await persistHistory();
        } catch (e) {
            // The panel shows the typed title right away, so a save that failed
            // has to take it back rather than leave a name nothing has stored.
            if (target) Object.assign(target, before);
            post({type:'historyList',items:history.map(({id,title,time,model})=>({id,title,time,model})),chatId});
            throw e;
        }
        post({type:'historyList',items:history.map(({id,title,time,model})=>({id,title,time,model})),chatId});
        if (chat.id === chatId) sync();
        showNotice(t('Chat renamed.'));
    }
    async function deleteChat(id) {
        if (!id) return;
        const at = history.findIndex(item=>item.id===id);
        if (at < 0) throw Error(t('Chat not found.'));
        const chat = history[at];
        const batches = citedBy(chat);
        const written = chat.messages.filter(message=>message.role==='user').flatMap(message=>{
            try { return [messageText(historyDir,chat.id,message)]; } catch { return []; }
        });
        // Read the stop counter and the phase before anything changes: a Stop
        // asked during the dialog or while the model closes has to end with the
        // model off, and a model that was already closing is not started again.
        const asked = stopAsked;
        const closing = session.state.phase === 'stopping';
        const running = Boolean(terminal) || ['busy','loading','stopping'].includes(session.state.phase);
        const confirm = t('Delete chat');
        // One confirmation for the whole operation: when the model is working on
        // this chat, the dialog says what happens to it, instead of a second
        // question after the chat was already gone.
        const detail = t('The transcript, its attachments, its saved state and the DwarfStar logs that belong to it are removed. Files you attached with + stay where they are.')+
            (running && id===chatId ? '\n\n'+t('The model stops and starts again with an empty chat, and the answer of the running turn is lost.') : '');
        if (await vscode.window.showWarningMessage(chat.title,{modal:true,detail},confirm)!==confirm) return;
        const sessions = new Set([chat.nativeSession,...chat.nativePast || []]);
        if (id===chatId) {
            // Everything asked for: now the state changes, and nothing is left
            // half done when the user refuses.
            if (running) await stop();
            // After the stop: the model may have saved the chat on its way out.
            for (const sha of [memory?.sha,...pastSessions]) sessions.add(sha);
            emptyChat();
            await restartSession(running && !closing, asked);
            sync();
        }
        history.splice(at,1);
        if (historyDir) removeCheckpoint(historyDir,id);
        await removeUncited(batches);
        await forgetPrompts(written);
        const shared = sha => memory?.sha===sha || history.some(item=>item.nativeSession===sha || item.nativePast?.includes(sha));
        for (const sha of sessions) await forgetSession(sha);
        const logs = await removeNativeLogs([...sessions].filter(sha=>!shared(sha)));
        await persistHistory();
        post({type:'historyList',items:history.map(({id,title,time,model})=>({id,title,time,model})),chatId});
        showNotice(t('Chat deleted: ')+chat.title+(logs.complete ? '' : ' · '+t('Copies of its text may remain in the DwarfStar logs, in ~/.ds4/chatlogs.')),
            'Chat deleted · DwarfStar logs removed: '+logs.removed+(logs.complete ? '' : ', others may remain'));
    }
    // /clear: an empty chat in the same project. The question about the running
    // turn comes before anything is cleared, so refusing it changes nothing, and
    // the answer of a turn that was stopped cannot land in the new chat.
    async function clearChat() {
        const asked = stopAsked;
        const closing = session.state.phase === 'stopping';
        const running = Boolean(terminal) || ['busy','loading','stopping'].includes(session.state.phase);
        if (running && !(await allowInterrupt())) return;
        if (session.state.phase==='ready' && !terminal) return freshChat();
        if (running) await stop();
        await saveChat();
        emptyChat();
        await restartSession(running && !closing, asked);
        sync();
    }
    async function persistHistory() {
        await context.workspaceState.update('chatHistory',history.slice());
    }
    /** The title the user chose for this chat, or undefined when it is still unnamed. */
    function chatNamed() {
        const stored = history.find(item=>item.id===chatId);
        return stored?.named ? stored.title : undefined;
    }
    function chatTitle() {
        const named = chatNamed();
        if (named) return named;
        const first = messages.find(message=>message.role==='user');
        if (!first) return t('New chat');
        return visibleLine(readMessage(first)).slice(0,90) || t('New chat');
    }
    /** The first line a reader sees of a prompt: its own text, with the block of
        paths taken off, or the name of the first file when that block is all the
        message holds. The title of a chat, the message of a commit and the list
        of a rewind all ask for the same thing, so none of them shows the block
        of paths by accident. */
    function visibleLine(text) {
        const { display, images, files } = splitBlock(text);
        const line = display.split('\n').map(part => part.trim()).filter(Boolean)[0] || '';
        return line || path.basename([...images, ...files][0] || '');
    }
    /** A message for the Markdown export: the text, then the names of its files. The
        document is made to be shared, and where they are says who the user is. */
    function attachmentText(text) {
        const {display,images,files} = splitBlock(text);
        const list = [...images,...files].map(file=>'- `'+path.basename(file)+'`');
        return [display,...list].filter(Boolean).join('\n').trim();
    }
    // Save the transcript as Markdown, so a chat can be reviewed or archived.
    async function exportChat() {
        if (!messages.length) throw Error(t('Nothing to export yet.'));
        const when = new Date().toISOString().slice(0,16).replace('T',' ').replace(':','').slice(0,15);
        const target = await vscode.window.showSaveDialog({
            title: t('Export chat as Markdown'),
            defaultUri: vscode.Uri.file(path.join(session.state.cwd || archivedCwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd(), 'proxima-'+when+'.md')),
            filters: { Markdown: ['md'] }
        });
        if (!target) return;
        const head = ['# '+chatTitle(), '', '_Proxima · '+(PROFILES[model]?.label||model)+
            ' · '+path.basename(session.state.cwd||archivedCwd||'')+' · '+new Date().toLocaleString()+'_', '',
            '_'+t('Reasoning and tool output are left out.')+'_'];
        const body = messages.filter(message=>message.role!=='system').map(message=>{
            const text = message.role==='assistant' ? answerText(readMessage(message)).trim() : attachmentText(readMessage(message));
            return text ? '## '+(message.role==='user' ? t('You') : 'Proxima')+'\n\n'+text : undefined;
        }).filter(Boolean);
        await fs.writeFile(target.fsPath, [...head,...body].join('\n\n')+'\n',{mode:0o600});
        await vscode.commands.executeCommand('vscode.open', target);
        showNotice(t('Chat exported: ')+path.basename(target.fsPath)+' · '+t('Read it before you share it.'));
    }
    // Pick a GGUF file for the selected profile, from the file picker instead
    // of typing a path. Relative paths are kept when the models folder fits.
    async function browseModel(key) {
        const setting = {qwen:'qwenModel', deepseek:'deepseekModel', mistral:'mistralModel'}[Object.hasOwn(PROFILES,key) ? key : model];
        const settings = config();
        const modelsDir = settings.get('modelsDirectory');
        const start = modelsDir ? path.dirname(absolute(modelsDir,'modelsDirectory')) : session.state.cwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const picked = await vscode.window.showOpenDialog({
            canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
            openLabel: t('Use this model'), filters: { GGUF: ['gguf'] },
            defaultUri: start && vscode.Uri.file(start)
        });
        if (!picked?.[0]) return;
        const file = picked[0];
        let value = file.fsPath;
        if (modelsDir) {
            const relative = path.relative(absolute(modelsDir,'modelsDirectory'), file.fsPath);
            if (relative && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative)) value = relative;
        }
        await settings.update(setting, value, vscode.ConfigurationTarget.Global);
        showNotice(t('Model file set: ')+path.basename(file.fsPath)+t('. Start the model again to use it.'));
    }
    // Plan mode: switch to Edit, keep the conversation and ask the agent to proceed.
    async function implementPlan() {
        if (mode!=='plan' || session.state.phase!=='ready' || terminal) return;
        await queue(()=>chooseMode('edit'));
        if (mode!=='edit') return;
        await waitForReady();
        await queue(()=>handleInput(t('Implement the plan above.')));
    }
    function waitForReady() {
        if (session.state.phase==='ready' && session.state.mode===mode) return Promise.resolve();
        /** @type {Promise<void>} */
        const ready = new Promise((resolve,reject)=>{
            const check=s=>{
                if (s.phase==='ready') { session.off('state',check); resolve(); }
                else if (['stopped','error'].includes(s.phase)) { session.off('state',check); reject(Error(t('The model stopped before the plan could be sent.'))); }
            };
            session.on('state',check);
        });
        return ready;
    }
    async function copyMessage(id) {
        const message=messages.find(item=>item.id===id);
        if (!message) return;
        const text=answerText(readMessage(message));
        if (!text) return showNotice(t('This reply has no text to copy.'));
        await vscode.env.clipboard.writeText(text);
        post({type:'replyCopied', id});
    }
    // The whole output of one command or tool, in an editor tab where it can be
    // searched and copied: the panel shows it in a box of limited height.
    async function openToolOutput(id, ordinal, kind) {
        const message=messages.find(item=>item.id===id && item.role==='assistant');
        if (!message) return;
        const text=toolOutput(readMessage(message), ordinal);
        if (text===undefined) return;
        const document=await vscode.workspace.openTextDocument({content:text, language:kind==='edit'?'diff':'log'});
        await vscode.window.showTextDocument(document,{preview:true});
    }
    async function resendLast() {
        const last=[...messages].reverse().find(item=>item.role==='user');
        if (!last) return;
        await handleInput(readMessage(last));
    }
    // Setup check: show each requirement and open the setting to fix it.
    async function setupCheck() {
        const items=await checkSetup(config());
        postSetup();
        const icons={ok:'$(pass)',warn:'$(warning)',error:'$(error)'};
        const problems=items.filter(item=>item.status==='error').length, warnings=items.filter(item=>item.status==='warn').length;
        log.appendLine('Setup check: '+problems+' problems, '+warnings+' warnings');
        for (const item of items) log.appendLine('  '+item.status.padEnd(5)+' '+item.label+' · '+item.detail);
        const title=problems ? t('Proxima setup · problems to fix: ')+problems : warnings ? t('Proxima setup · ready, with notes') : t('Proxima setup · ready');
        const picked=await vscode.window.showQuickPick(items.map(item=>({label:icons[item.status]+' '+t(item.label),detail:explain(item.detail),setting:item.setting})),
            {title,placeHolder:t('Select an item to open its setting'),matchOnDetail:true});
        if (picked?.setting) await vscode.commands.executeCommand('workbench.action.openSettings','proxima.'+picked.setting);
        post({type:'setupChecked'});
    }
    async function showChanges(which) {
        await diffTask;
        if(which===false) return changes.map(c=>({...c}));
        if(which==='*') return openAllDiffs();
        if(typeof which==='string') return openDiff(which);
        if(!changes.length) return vscode.window.showInformationMessage(partial?t('No changes found in the captured text files.'):t('No text files changed during this turn.'));
        const all={label:'$(diff-multiple) '+t('Review all changes'),all:true};
        const item=await vscode.window.showQuickPick([...(changes.length>1?[all]:[]),...changes.map(c=>({label:c.relativePath,description:t(c.kind)}))],{placeHolder:t('Project changes during this turn')});
        if(item && 'all' in item) await openAllDiffs(); else if(item) await openDiff(item.label);
    }
    // The numbers behind a slow turn, written to the log when you ask for them.
    function diagnostics() {
        const s = session.state, gb = bytes=>(bytes/2**30).toFixed(1)+' GB';
        return ['', 'Diagnostics · Proxima '+context.extension.packageJSON.version+' · '+new Date().toISOString(),
            'Model: '+(s.model || model)+', '+s.phase+(s.mode ? ', '+s.mode+' mode' : ''),
            running && 'In use: '+Object.entries(running.values).map(([key,value])=>key+'='+(key==='prefill' && running.chunk || value)).join(' '),
            lastUsage && 'Context: '+lastUsage.used+' of '+lastUsage.capacity+' tokens',
            memory && 'Saved state: '+memory.count+' of '+messages.length+' messages',
            lastSummary && 'Last turn: '+turnText(lastSummary),
            system && 'Agent memory '+gb(system.footprint)+', swap since launch '+gb(Math.max(0,system.swap-system.swapStart))+', pressure '+system.pressure+', thermal '+(system.thermal || 'nominal')+
                (system.lowPower ? ', Low Power Mode' : ''),
            ''].filter(line=>typeof line==='string').join('\n');
    }
    function report(show) {
        const s=state();
        if(show!==false) void vscode.window.showInformationMessage([PROFILES[s.model || model]?.label,t(labels[s.phase] || s.phase),s.pid && 'PID '+s.pid,s.cwd,s.says].filter(Boolean).join(' · '),t('Details'))
            .then(choice=>{ if (choice) { log.appendLine(diagnostics()); log.show(true); } });
        return {...s, sidebarReady:viewReady, notice:lastNotice, title:chatTitle(), named:chatNamed(), chatId, recall:promptHistory.length,
            chats:history.map(item=>({id:item.id,title:item.title,messages:(item.messages||[]).length}))};
    }
    function insert(text) { if(viewReady) post({type:'insert',text}); else inserts.push(text); }
    const suggestFiles = referenceIndex(vscode);
    async function suggestReferences(query, request) {
        if(typeof query!=='string' || query.length>256 || !Number.isSafeInteger(request)) return;
        const folder = session.state.cwd
            ? vscode.Uri.file(session.state.cwd)
            : vscode.window.activeTextEditor && vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri)?.uri
                || vscode.workspace.workspaceFolders?.[0]?.uri;
        if (!folder || folder.scheme!=='file' || !vscode.workspace.isTrusted) return;
        post({type:'referenceSuggestions',request,items:await suggestFiles(folder,query)});
    }
    async function openReference(reference, line) {
        if (!Number.isSafeInteger(line)) return;
        const base = session.state.cwd || archivedCwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!base || !vscode.workspace.isTrusted) return;
        const roots = [base,...(vscode.workspace.workspaceFolders || []).filter(f=>f.uri.scheme==='file').map(f=>f.uri.fsPath)];
        const file = await resolveReference(base,roots,reference);
        if (!file) { showNotice(t('File not found in the project: ')+String(reference).slice(0,200)); return; }
        let size = 0;
        try { size = (await vscode.workspace.fs.stat(vscode.Uri.file(file))).size; } catch { /* a file that vanished is simply not opened */ }
        if (size > MAX_REFERENCE_BYTES) { showNotice(t('Large file not opened: ')+String(reference).slice(0,200)+' · '+Math.round(size/1048576)+' MiB'); return; }
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        const position = new vscode.Position(Math.max(0,Math.min(line-1,document.lineCount-1)),0);
        await vscode.window.showTextDocument(document,{selection:new vscode.Range(position,position),preview:true});
    }
    // What the webview hands over: bytes for a file it has no path for, and a
    // list of paths for a drop from the Explorer or an editor. The host checks
    // everything again: the panel is a client, not a guardian.
    async function receiveBytes(message) {
        const id = Number.isSafeInteger(message.id) ? message.id : 0;
        const name = typeof message.name === 'string' ? message.name : '';
        const fail = text => { post({type:'attachmentFailed',id}); showNotice(text); };
        if (!attachmentsDir) return fail(t('Proxima has nowhere to keep this file.'));
        const raw = message.bytes;
        const bytes = raw instanceof ArrayBuffer ? Buffer.from(raw)
            : ArrayBuffer.isView(raw) ? Buffer.from(raw.buffer,raw.byteOffset,raw.byteLength) : null;
        if (!bytes || !bytes.length) return fail(t('The file is empty: ')+(name||'?'));
        if (bytes.length > MAX_BYTES) return fail(t('The file is larger than 25 MB: ')+(name||'?'));
        const result = await writeAttachment({dir:attachmentsDir,batch:batchId(),taken:new Set(),name,bytes,convert:{}})
            .catch(error=>({path:'',kind:null,error:String(error?.message||error)}));
        if (!result.path) return fail(t('The image could not be opened: ')+(result.error||'?'));
        post({type:'attachmentSaved',id,path:result.path,name:path.basename(result.path),
            image:result.kind!==null&&result.kind!==undefined,uri:attachmentUri(result.path),size:bytes.length});
        return result.path;
    }
    /**
     * The first bytes of a file, which is all a file of the user is read for:
     * what kind it is, and how large it is drawn, are both written at the start.
     */
    const HEAD_BYTES = 256 * 1024;
    async function headOf(file) {
        let handle;
        try {
            handle = await fs.open(file);
            const buffer = Buffer.allocUnsafe(HEAD_BYTES);
            const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
            return buffer.subarray(0, bytesRead);
        } catch { return null; } finally { await handle?.close().catch(() => {}); }
    }
    /** The folder of the copies Proxima keeps of one file the user keeps. */
    const sidecarDir = file => attachmentsDir && COPYABLE.test(file) ? path.join(attachmentsDir, sidecar(file)) : '';
    /** The shrunk copy of such a file, named the same way every time. */
    const thumbOf = file => {
        const dir = sidecarDir(file);
        return dir ? path.join(dir, safeName(path.basename(file)).replace(/\.[^.]+$/, '') + '-thumb.png') : '';
    };
    /** Where a file of the user has its copy, the webview can show it; a file of
        ours needs no copy at all. The answer is kept, because a chat asks for
        every message it shows again and again — and it is kept with the file it
        was made of, because a folder of ours can go away with a chat and take
        the picture with it: the address of a file that is not there any more is
        a broken image in the panel, where the icon would have been right. */
    function thumbUri(file) {
        if (!attachmentsDir || file.startsWith(attachmentsDir + path.sep)) return '';
        const target = thumbOf(file);
        if (!target) return '';
        const known = thumbCache.get(file);
        if (known) return known.uri;
        const uri = require('node:fs').existsSync(target) ? attachmentUri(target) : '';
        if (uri) thumbCache.set(file, { thumb: target, uri });
        return uri;
    }
    /**
     * Files the panel was given the paths of: the + button, a drop from the
     * Explorer or from an editor tab. They are read where they lie, and only an
     * image is ever copied. `room` is how many attachments the message still has
     * place for: converting a picture costs a second or so, and a picture the
     * panel will not keep is not worth converting. What the host leaves out for
     * the limit goes with the answer, because only the panel can say it to the
     * user, and it has to say it: a file thrown away in silence is a file he
     * thinks he sent.
     * @returns {Promise<{items:object[], dropped:number}>} what the panel gets
     *   chips for, and how many files the limit took away on the way
     */
    async function receivePaths(paths, room) {
        const items = [];
        // One folder for the converted copies of this one ask, so they go with
        // the message together; a PNG or JPEG has a folder of its own instead.
        const batch = batchId();
        const taken = new Set();
        const { taken: list, dropped } = limitToRoom(paths, room);
        for (const file of list) {
            if (typeof file !== 'string' || !file.startsWith(path.sep)) { showNotice(t('Only files on this Mac can be attached: ')+String(file)); continue; }
            let stat;
            try {
                stat = await fs.stat(file);
                if (!stat.isFile()) throw Error('not a file');
            } catch { showNotice(t('The file is not available: ')+path.basename(file)); continue; }
            const head = await headOf(file);
            if (!head) { showNotice(t('The file is not available: ')+path.basename(file)); continue; }
            const kind = recognise(head);
            if (!kind) {
                // Not an image: the model reads it where it lies, nothing is
                // copied, and its size is no concern of ours. The 25 MB the
                // panel promises are for bytes out of the clipboard, which do
                // have to be written somewhere.
                items.push({ path:file, name:path.basename(file), image:false, uri:'', copy:false, thumb:'', size:stat.size });
                continue;
            }
            // view_image opens PNG and JPEG only, and only within its own limits.
            // A HEIC, a GIF or a picture too large for the tool is written as a
            // copy in the attachments folder; the original is never touched.
            const dims = dimensions(head);
            const over = needsConversion(kind) || resample(dims?.width || 0, dims?.height || 0, IMAGE_LIMITS) > 0 || stat.size > IMAGE_LIMITS.bytes;
            if (over) {
                const bytes = await fs.readFile(file).catch(() => null);
                if (!bytes) { showNotice(t('The file is not available: ')+path.basename(file)); continue; }
                const result = await writeAttachment({dir:attachmentsDir,batch,taken,name:path.basename(file),bytes,convert:{}})
                    .catch(error=>({path:'',kind:null,error:String(error?.message||error)}));
                if (!result.path) { showNotice(t('The image could not be opened: ')+path.basename(file)); continue; }
                items.push({ path:result.path, name:path.basename(result.path), image:true,
                    uri:attachmentUri(result.path), copy:true, thumb:result.path, size:stat.size });
                continue;
            }
            // An image the tool opens as it stands keeps its own path. The chip
            // still needs a file the webview may read, so a shrunk copy of it
            // goes to the attachments folder instead of another local root, and
            // that folder is named for the file: a chat citing the file cites
            // the copy, and the copy goes with the chat.
            const mine = attachmentsDir && file.startsWith(attachmentsDir + path.sep);
            const thumb = mine ? '' : await thumbnail({dir:attachmentsDir,batch:sidecar(file),taken:new Set(),name:path.basename(file),file,
                // Large enough for the viewer, and never larger than the picture is.
                size:Math.min(960, Math.max(dims?.width || 960, dims?.height || 0))});
            items.push({ path:file, name:path.basename(file), image:true,
                uri:mine ? attachmentUri(file) : attachmentUri(thumb), copy:false, thumb, size:stat.size });
        }
        if (items.length || dropped) post({ type:'files', items, dropped });
        return { items, dropped };
    }
    /** A chip can outlive its file: the panel asks which paths are still there. */
    async function checkPaths(paths) {
        const gone = [];
        for (const file of Array.isArray(paths) ? paths : []) {
            if (typeof file !== 'string' || !file.startsWith(path.sep)) continue;
            try { await fs.stat(file); } catch { gone.push(file); }
        }
        if (!gone.length) return;
        post({type:'attachmentsGone',paths:gone});
        showNotice(t('The file is not available: ')+gone.map(file=>path.basename(file)).join(', '));
    }
    async function openAttachment(target) {
        if (typeof target !== 'string' || !target) return;
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(target));
    }
    async function attach(withContent) {
        const editor=vscode.window.activeTextEditor;
        if(!editor || editor.document.uri.scheme!=='file') throw Error(t('Open a project file to attach a selection. You can start chatting with no files open.'));
        const folder=vscode.workspace.getWorkspaceFolder(editor.document.uri);
        if(!folder) throw Error(t('Choose a file in the open project.'));
        const cwd=state().cwd;
        const file=await fs.realpath(editor.document.uri.fsPath);
        if(cwd && !within(cwd,file)) throw Error(t('This file belongs to a different project from the active session.'));
        const p=path.relative(cwd || folder.uri.fsPath,file);
        const sel=editor.selection;
        const range=sel.isEmpty?'': ' (lines '+(sel.start.line+1)+'–'+(sel.end.line+1)+')';
        let text=p+range;
        if(withContent && !sel.isEmpty) {
            const selected=editor.document.getText(sel);
            if(selected.length>65536) throw Error(t('Select up to 65,536 characters.'));
            text+='\n'+selected+'\n';
        }
        await vscode.commands.executeCommand('proximaView.focus');
        insert(text);
    }
    async function storeTuning(key,values) {
        await context.workspaceState.update('tuning.'+key,overrides(key,values));
        if (key==='qwen') void refreshVision();
    }
    async function saveTuning(key,values) {
        await storeTuning(key,values);
        post({type:'tuningSaved',model:key});
        updateState();
    }
    /**
     * The few settings of the model menu, over the ones already saved. `then` is
     * what the user asked with it: the open chat goes on with them, a new chat
     * starts with them, a model starts, or nothing until the next start.
     */
    async function quickTuning(key,values,then) {
        if (!Object.hasOwn(PROFILES,key)) throw Error(t('Unknown model.'));
        await storeTuning(key,{...savedTuning(key),...values});
        updateState();
        const loaded = session.state.phase==='ready' && session.state.model===key && !terminal;
        if (then==='fresh') return freshChat();
        if (then==='start' || (then==='apply' && loaded)) return launch(key,false,loaded,loaded);
    }
    async function pickFiles(room) {
        const files=await vscode.window.showOpenDialog({canSelectMany:true,canSelectFiles:true,canSelectFolders:false,openLabel:t('Attach to chat')});
        if(files?.length) await receivePaths(files.map(f=>f.fsPath), room);
    }
    /** A word with "/" that is not a command of the panel: the model never gets it. */
    function notForModel(text) {
        const slash=commandOf(text);
        if (/^\/(?:history|list|switch|del)$/.test(slash)) { post({type:'sent',text}); openHistory(); }
        else if (slash==='/save') { post({type:'sent',text}); showNotice(t('Proxima saves the chat and its session by itself.')); }
        else if (/^\/(?:connect|local|save|list|quit|exit|new|power|think|steer|hints|loop-escaping|switch|del|strip|history)(?:\s|$)/.test(slash))
            showNotice(t('This command works only in ds4’s terminal. Open one from the … menu, with New native terminal.'));
        // A word mistyped would cost a whole turn of the model.
        else if (/^\/[a-z]+(?:-[a-z]+)*$/.test(slash) && !SLASH_COMMANDS.some(([name])=>name===slash))
            showNotice(t('Unknown command: ')+slash+t('. Type / for the list.'));
        else return false;
        return true;
    }
    // A list of VS Code and not a message, which in the middle of a reply would
    // cut the reply in two.
    async function listCommands() {
        const picked=await vscode.window.showQuickPick(SLASH_COMMANDS.filter(([name])=>name!=='/help').map(([name,about])=>({label:name,description:t(about)})),
            {placeHolder:t('Pick a command to run it')});
        if (picked) await (session.state.phase==='busy' ? followUp(picked.label,false) : handleInput(picked.label));
    }
    async function handleInput(text, queued=false) {
        const slash=commandOf(text);
        const actions={
            '/status':()=>report(), '/diff':()=>showChanges(), '/file':()=>pickFiles(),
            '/model':()=>post({type:'openMenu',menu:'model'}), '/mode':()=>post({type:'openMenu',menu:'mode'}), '/context':()=>post({type:'openMenu',menu:'context'}),
            '/reset':()=>launch(model,false,true), '/clear':clearChat,
            '/compact':compactChat, '/commit':()=>commitTurn(), '/rewind':()=>rewindChat(),
            '/help':listCommands
        };
        if(Object.hasOwn(actions,slash)) { await actions[slash](); if (!queued) post({type:'sent',text}); return; }
        if (notForModel(text)) return;
        // Another turn began meanwhile: this one waits for its place.
        if (session.state.phase==='busy' && !terminal) return followUp(text,false);
        await send(text);
    }
    function guarded(fn) {
        return (...args)=>Promise.resolve().then(()=>fn(...args)).catch(e=>{
            const said=e?.message || String(e), msg=explain(said); log.appendLine(said);
            if(viewReady && view?.visible) post({type:'issue',text:msg});
            else void vscode.window.showErrorMessage('Proxima · '+msg);
            return undefined;
        });
    }
    // No comments between the keys: the contract test reads this table as the
    // command list, and a comment would hide the key that follows it. Stop is
    // outside the queue on purpose: a running turn holds the queue while the
    // model works, and Stop is how you leave that wait.
    const actions={
        configure:()=>vscode.commands.executeCommand('workbench.action.openSettings','@ext:proxima.proxima-code'),
        open:()=>vscode.commands.executeCommand("proximaView.focus"),
        selectModel:key=>queue(()=>launch(key)), qwen:()=>queue(()=>launch('qwen')), deepseek:()=>queue(()=>launch('deepseek')), mistral:()=>queue(()=>launch('mistral')),
        restart:()=>queue(()=>launch(model,Boolean(terminal),true)),
        stop:stopModel,
        interrupt:interruptTurn,
        native:(key=model)=>queue(()=>launch(key,true)), status:show=>report(show),
        changes:which=>showChanges(which), logs:()=>log.show(true),
        sendSelection:()=>attach(true), attachFile:()=>attach(false),
        prompt:async text=>{if(typeof text!=='string') text=await vscode.window.showInputBox({prompt:t('Prompt for Proxima')});if(text) return queue(()=>handleInput(text));},
        transcript:liveTranscript,
        messageQueue:async(act,...facts)=>{ await queueActs.get(act)?.(...facts); return line.view(); },
        checkSetup:()=>setupCheck(),
        walkthrough:()=>vscode.commands.executeCommand('workbench.action.openWalkthrough','proxima.proxima-code#proxima.start',false),
        undoTurn:()=>queue(()=>revertAll()),
        commitTurn:()=>queue(()=>commitTurn()),
        rewind:()=>queue(()=>rewindChat()),
        sessionMode:value=>queue(()=>chooseMode(value)),
        history:id=>queue(()=>historyAction(id)),
        attachBytes:(id,name,bytes)=>receiveBytes({id,name,bytes}),
        attachPaths:(paths,room)=>receivePaths(paths,room),
        renameChat:(id,title)=>queue(()=>renameChat(typeof id==='string' ? id : chatId, typeof title==='string' ? title : undefined)),
        clearRecall:()=>queue(()=>clearRecall()),
        deleteChat:id=>queue(()=>deleteChat(typeof id==='string' ? id : chatId)),
        exportChat:()=>exportChat(),
        browseModel:key=>browseModel(key),
        quickTuning:(key,values,then)=>queue(()=>quickTuning(key,values,then)),
        saveTuning
    };
    // What a command has to say goes to the panel. Whoever chose it from the
    // command palette, with the panel closed, reads it in a notification.
    const heard = fn => async (...args) => {
        const before = notices, result = await fn(...args);
        if (notices!==before && lastNotice && !view?.visible) void vscode.window.showInformationMessage('Proxima · '+lastNotice);
        return result;
    };
    for (const [name,fn] of Object.entries(actions))
        context.subscriptions.push(vscode.commands.registerCommand('proxima.'+name,guarded(heard(fn))));
    function renderView(v) {
        const preference = config().get('language','auto');
        language = resolveLanguage(preference,vscode.env.language);
        viewReady = false;
        v.webview.html = panelHtml(vscode,v.webview,media,language,preference);
    }
    const provider=vscode.window.registerWebviewViewProvider('proximaView',{
        resolveWebviewView(v) {
            view=v;viewReady=false;
            v.webview.options={enableScripts:true,localResourceRoots:[media,attachmentsRoot].filter(Boolean)};
            v.webview.onDidReceiveMessage(guarded(async m=>{
                if(!m || typeof m.type!=='string') return;
                switch(m.type) {
                case 'renderCacheRecover': if(view===v) sync();break;
                case 'renderCacheReset':
                    if(view===v) await renderCache.reset();
                    break;
                case 'renderCacheStore':
                case 'renderCacheRead': {
                    if (view!==v || typeof m.id!=='string' || !/^render-[0-9]+-[0-9]+-[0-9]+$/.test(m.id)) break;
                    const storing = m.type==='renderCacheStore';
                    try {
                        if (storing && typeof m.html!=='string') break;
                        const html = storing ? await renderCache.store(m.id,m.html) : await renderCache.read(m.id);
                        if (view===v) post({type:'renderCacheResult',id:m.id,storing,html});
                    } catch {
                        if (view===v) post({type:'renderCacheResult',id:m.id,storing,failed:true});
                    }
                    break;
                }
                case 'ready': viewReady=true;post({type:'promptHistory',items:promptHistory});sync();for(const text of inserts.splice(0)) insert(text);break;
                case 'searchChat': await searchChat();break;
                case 'history': await queue(()=>historyAction(m.id));break;
                case 'fresh': await queue(freshChat);break;
                case 'language':
                    await queue(async()=>{
                        if (!['auto','en','it'].includes(m.value)) return;
                        if (voice || state().pending || !['stopped','ready','error','terminal'].includes(state().phase)) {
                            showNotice(t('Finish the current activity before changing language.'));
                            return;
                        }
                        const settings = config();
                        const target = settings.inspect('language')?.workspaceValue !== undefined
                            ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
                        await settings.update('language',m.value,target);
                        if (view===v && !disposed) {
                            renderView(v);
                            updateState();
                        }
                    });
                    break;
                case 'voice': await toggleVoice();break;
                case 'referenceSuggestions': await suggestReferences(m.query,m.request);break;
                case 'openFile': await openReference(m.path,m.line);break;
                case 'files': await pickFiles(m.room);break;
                case 'attachBytes': await receiveBytes(m);break;
                case 'attachPaths': await receivePaths(m.paths, m.room);break;
                case 'checkAttachments': await checkPaths(m.paths);break;
                case 'openAttachment': await openAttachment(m.path);break;
                case 'openTuning': {
                    const key=m.model;
                    post({type:'tuning',model:key,fields:fieldsFor(key),values:readSaved(key,context.workspaceState.get('tuning.'+key,{})),
                        running:running?.model===key ? running : undefined});
                    break;
                }
                case 'quickTuning':
                    try { await actions.quickTuning(m.model,m.values,m.then); }
                    finally { post({type:'launchSettled'}); }
                    break;
                case 'command': if(SLASH_COMMANDS.some(([name])=>name===m.name)) await queue(()=>handleInput(m.name));break;
                case 'saveTuning': await actions.saveTuning(m.model,m.values);break;
                case 'sessionMode': await queue(()=>chooseMode(m.value,m.confirmed===true)); updateState();break;
                case 'selectModel':
                    try { await actions.selectModel(m.model); }
                    finally { post({type:'launchSettled'}); }
                    break;
                case 'followUp': await followUp(m.text,m.interrupt===true);break;
                case 'queueEdit': case 'queueRemove': case 'queueNow': case 'queueResume': await actions.messageQueue(m.type,m.id);break;
                case 'send': if(typeof m.text==='string') await actions.prompt(m.text);break;
                case 'native': await actions.native(m.model || model);break;
                case 'status': report();break;
                case 'revertChange': await queue(()=>revertChange(m.path));break;
                case 'revertAll': await queue(()=>revertAll());break;
                case 'keepChanges': await diffTask; clearDiffs(); break;
                case 'commitTurn': await actions.commitTurn();break;
                case 'rewind': await actions.rewind();break;
                case 'renameChat': await actions.renameChat(m.id, m.title);break;
                case 'deleteChat': await actions.deleteChat(m.id);break;
                case 'exportChat': await actions.exportChat();break;
                case 'copyMessage': if(Number.isSafeInteger(m.id)) await copyMessage(m.id);break;
                case 'openToolOutput': if(Number.isSafeInteger(m.id)) await openToolOutput(m.id, m.ordinal, m.kind);break;
                case 'resend': await queue(()=>resendLast());break;
                case 'implementPlan': await implementPlan();break;
                case 'checkSetup': await setupCheck();break;
                case 'browseModel': await actions.browseModel(m.model);break;
                case 'configure': case 'walkthrough': await actions[m.type]();break;
                case 'diff': await showChanges(m.path);break;
                case 'logs': actions.logs();break;
                case 'attach': {const ed=vscode.window.activeTextEditor;await attach(Boolean(ed && !ed.selection.isEmpty));break;}
                case 'interrupt': interruptTurn();break;
                case 'stop': case 'restart': await actions[m.type]();break;
                }
            }));
            v.onDidDispose(()=>{if(view===v) {view=undefined;viewReady=false;void renderCache.reset().catch(()=>{});}});
            renderView(v);
        }
    },{webviewOptions:{retainContextWhenHidden:true}});
    const termClose=vscode.window.onDidCloseTerminal(t=>{if(t===terminal) {terminal=undefined;termState=undefined;settleFull();updateState();}});
    context.subscriptions.push(provider,docProvider,termClose,log,statusBar);
    deactivateAgent=async()=>{
        outbox.dispose();
        disposed=true;
        if(voice) voice.kill();
        stopMonitor?.();
        if(terminal) terminal.dispose();
        const shutdown=session.stop({quick:true});
        try { saveChat(); } finally { await Promise.allSettled([shutdown,diffTask,renderCache.reset()]); saveChat(); }
    };
    void refreshVision();
    updateState();
    if (!isConfigured(config()) && !context.globalState.get('walkthroughShown')) {
        void context.globalState.update('walkthroughShown',true);
        void actions.walkthrough();
    }
}
async function deactivate(){if(deactivateAgent) await deactivateAgent();}
module.exports={activate,deactivate};

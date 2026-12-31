'use strict';

const {modelArgs}=require('./tuning');
const { spawn, execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');

const PROFILES = Object.freeze({
  qwen: { label: 'Qwen3.8 Flash Next', filename: 'agent-qwen', args: ['--fast-code'] },
  deepseek: { label: 'DeepSeek V4 Flash', filename: 'agent-deepseek', args: [] },
  mistral: { label: 'Mistral 5 Nano', filename: 'agent-mistral', args: [] },
});

function resolveLauncher(launcherDir, model) {
  if (!Object.hasOwn(PROFILES, model)) throw new Error('Unknown model.');
  if (!launcherDir) throw Error('Configure the launcher directory.');
  let dir = launcherDir;
  if (dir === '~') dir = os.homedir();
  if (dir.startsWith('~/')) dir = path.join(os.homedir(), dir.slice(2));
  if (!path.isAbsolute(dir)) throw new Error('The launcher directory requires an absolute path.');
  return path.join(dir, PROFILES[model].filename);
}

const WAITING = '+DWARFSTAR_WAITING';
const QUEUED = '+DWARFSTAR_QUEUED';

const CANCEL_SUPPORTED = '+PROXIMA_CANCEL_SUPPORTED';
const CANCEL_ACK = '+PROXIMA_CANCEL_ACK';
const RESTORED = '+PROXIMA_RESTORED';
const RESTORE_FAILED = '+PROXIMA_RESTORE_FAILED';
const SAVE_FAILED = '+PROXIMA_SAVE_FAILED';
const MODE_SUPPORTED = '+PROXIMA_MODE_SUPPORTED';
const QUEUE_SUPPORTED = '+PROXIMA_QUEUE_SUPPORTED';
const EVENTS_SUPPORTED = '+PROXIMA_EVENTS_SUPPORTED';
const SUBMIT_SUPPORTED = '+PROXIMA_SUBMIT_SUPPORTED';
const SAVING = '+PROXIMA_SAVING';
const NEW_SUPPORTED = '+PROXIMA_NEW_SUPPORTED';
const NEW_CHAT = '+PROXIMA_NEW';
const NEW_FAILED = '+PROXIMA_NEW_FAILED';
const ROUNDS_SUPPORTED = '+PROXIMA_ROUNDS_SUPPORTED';
const STEPS_SUPPORTED = '+PROXIMA_STEPS_SUPPORTED';
const STEP = '+PROXIMA_STEP';
const LEGACY_WEB_APPROVAL = '+PROXIMA_WEB_APPROVAL';
const APPROVAL = '+PROXIMA_APPROVAL ';
const APPROVAL_PAYLOAD = /^[a-z][a-z0-9.-]{0,47} (?:[a-f0-9]{2}){1,255}$/;
const APPROVAL_PREFIX = /^[a-z][a-z0-9.-]{0,47}(?: [a-f0-9]{0,510}\r?)?$/;
const INVALID_INPUT = /[\0\x03\x1a\x1c\x1d\x1e\x1f]/;
const SAVED = '+PROXIMA_SAVED ';
const PREFILL = '+PROXIMA_PREFILL ';
const REREAD = '+PROXIMA_REREAD ';
const ROUND = '+PROXIMA_ROUND ';
const CHUNK = '+PROXIMA_CHUNK ';
const COMPACT_FROM = '+PROXIMA_COMPACT_FROM ';
const COMPACTED = '+PROXIMA_COMPACTED ';
// Markers followed by whole numbers, and how many.
const NUMBERS = Object.freeze({ [PREFILL]: 3, [REREAD]: 3, [ROUND]: 6, [CHUNK]: 1, [COMPACT_FROM]: 1, [COMPACTED]: 2 });
const isNumbers = token => Object.entries(NUMBERS).some(([name, count]) => token.startsWith(name) &&
  new RegExp('^\\d{1,9}(?: \\d{1,9}){' + (count - 1) + '}$').test(token.slice(name.length)));
const mayBeNumbers = line => Object.entries(NUMBERS).some(([name, count]) => name.startsWith(line) ||
  (line.startsWith(name) && line.length <= name.length + count * 10 && /^[\d ]*\r?$/.test(line.slice(name.length))));
const markers = [WAITING, QUEUED, CANCEL_SUPPORTED, CANCEL_ACK, RESTORED, RESTORE_FAILED, SAVE_FAILED, SAVING, QUEUE_SUPPORTED, MODE_SUPPORTED, EVENTS_SUPPORTED, SUBMIT_SUPPORTED, NEW_SUPPORTED, NEW_CHAT, NEW_FAILED, ROUNDS_SUPPORTED, STEPS_SUPPORTED, STEP, LEGACY_WEB_APPROVAL];

// Preserve diagnostic chunks, including unterminated progress lines. Only buffer
// a possible control marker at the beginning of a stderr line.
function readProtocol(stream, marker, diagnostic) {
  let prefix = '';
  let inDiagnostic = false;
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    for (const part of chunk.match(/[^\n]*\n|[^\n]+$/g) || []) {
      const line = prefix + part;
      prefix = '';
      if (!inDiagnostic && part.endsWith('\n')) {
        const token = line.replace(/\r?\n$/, '');
        if (markers.includes(token) ||
            (token.startsWith(SAVED) && /^[a-f0-9]{40}$/.test(token.slice(SAVED.length))) ||
            (token.startsWith(APPROVAL) && APPROVAL_PAYLOAD.test(token.slice(APPROVAL.length))) ||
            isNumbers(token)) {
          marker(token);
          continue;
        }
      }
      if (!inDiagnostic && !part.endsWith('\n') &&
          (markers.some(token => (token + '\r\n').startsWith(line)) ||
            APPROVAL.startsWith(line) ||
            (line.startsWith(APPROVAL) && APPROVAL_PREFIX.test(line.slice(APPROVAL.length))) ||
            SAVED.startsWith(line) || (line.startsWith(SAVED) && /^[a-f0-9]{0,40}\r?$/.test(line.slice(SAVED.length))) ||
            mayBeNumbers(line))) {
        prefix = line;
      } else {
        diagnostic(line);
        inDiagnostic = !part.endsWith('\n');
      }
    }
  });
  stream.on('end', () => { if (prefix) diagnostic(prefix); });
}

function delay(ms) {
  let timer;
  return {
    promise: new Promise(resolve => { timer = setTimeout(resolve, ms); }),
    cancel: () => clearTimeout(timer),
  };
}

async function endsWithin(record, ms) {
  const timeout = delay(ms);
  try {
    return await Promise.race([record.ended.then(() => true), timeout.promise.then(() => false)]);
  } finally {
    timeout.cancel();
  }
}

async function closesWithin(record, ms) {
  const timeout = delay(ms);
  try {
    return await Promise.race([record.closed.then(() => true), timeout.promise.then(() => false)]);
  } finally {
    timeout.cancel();
  }
}

// Native bash creates its own process group for every shell tool. Remember
// groups reached through our child's process tree before terminating the host.
// Only signal a surviving group while a previously identified PID belongs to it.
function sessionGroups(record) {
  if (process.platform === 'win32' || !record.child.pid) return Promise.resolve([]);
  return new Promise(resolve => {
    execFile('/bin/ps', ['-axo', 'pid=,ppid=,pgid='],
      { timeout: 1000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        if (error) return resolve([]);
        const rows = stdout.trim().split('\n').map(row => row.trim().split(/\s+/).map(Number));
        const children = new Map();
        for (const [pid, ppid, group] of rows) {
          const list = children.get(ppid) || [];
          list.push([pid, group]);
          children.set(ppid, list);
        }
        const rootPid = record.child.pid;
        const tree = new Set();
        if (!record.exited && rows.some(([pid,, group]) => pid === rootPid && group === pid)) {
          const pending = [rootPid];
          while (pending.length) {
            const pid = pending.pop();
            if (tree.has(pid)) continue;
            tree.add(pid);
            for (const [child] of children.get(pid) || []) pending.push(child);
          }
        }
        const selected = new Set();
        for (const [pid,, group] of rows) {
          if (tree.has(pid) && tree.has(group)) record.groupMembers.set(pid, group);
          if (group > 1 && record.groupMembers.get(pid) === group) selected.add(group);
        }
        resolve([...selected]);
      });
  }).catch(() => []);
}

async function signalSession(record, signal) {
  const child = record.child;
  if (process.platform === 'win32') {
    if (!record.exited) child.kill(signal);
    return;
  }
  const groups = await sessionGroups(record);
  // A failed ps still lets us terminate our own detached process group safely.
  if (!record.exited && child.pid && !groups.includes(child.pid)) groups.push(child.pid);
  for (const group of groups) {
    try { process.kill(-group, signal); }
    // macOS reports EPERM, not ESRCH, for a group whose members are all zombies.
    catch (err) { if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err; }
  }
}

const MODES = Object.freeze(['read', 'plan', 'edit', 'full']);

function realHome() {
  try { return require('node:fs').realpathSync(os.homedir()); } catch { return os.homedir(); }
}

// In Seatbelt a later matching rule takes precedence: each allow re-opens a
// subpath after the blanket deny, and the final protectedRoot deny wins.
// read/plan: no writes outside scratch space. edit: the project too.
// full: unrestricted, except an overlapping engine checkout.
const TASKPOLICY = '/usr/sbin/taskpolicy';

// Files inside the project that make a program outside the sandbox run a
// command: the configuration and the hooks of Git, which this extension and
// VS Code call at every turn, the settings and tasks of the editors, and those
// of other agents. Writing one of them would carry a command out of the limits
// of the mode. `.git` itself is in the list, or it could be moved away and
// made again; what Git keeps inside it for a commit is not.
const OUTSIDE_COMMANDS = [
  '\\.git',
  '\\.git/((modules|worktrees)/.*/)?(config|config\\.worktree|hooks(/.*)?)(\\.lock)?',
  '(\\.vscode|\\.idea|\\.cursor|\\.claude|\\.codex)(/.*)?',
  '\\.mcp\\.json', '[^/]*\\.code-workspace'
];
/** Seatbelt compares the letters as they are, the disk of a Mac does not. */
const anyCase = text => text.replace(/[a-z]/g, letter => '[' + letter.toUpperCase() + letter + ']');
/** The project folder as a pattern: anything unusual in its name matches as any character. */
const folderPattern = dir => dir.replace(/[^A-Za-z0-9/_-]+/g, '[^/]+');
/** @param {string} cwd */
function guardProject(cwd) {
  const inside = '^' + folderPattern(cwd) + '/(.*/)?', folder = '(subpath ' + JSON.stringify(cwd) + ')';
  const rules = OUTSIDE_COMMANDS.map(name => '(require-all ' + folder + ' (regex #"' + inside + anyCase(name) + '$"))');
  // A folder with HEAD, objects and refs is a repository to Git, also without a
  // `.git`, and its config is then a file like any other.
  rules.push('(require-all ' + folder + ' (vnode-type REGULAR-FILE) (regex #"' + inside + anyCase('head') + '$") (require-not (regex #"/' + anyCase('\\.git') + '/")))',
    '(require-all ' + folder + ' (vnode-type SYMLINK) (regex #"' + inside + anyCase('head') + '$") (require-not (regex #"/' + anyCase('\\.git') + '/")))');
  return '(deny file-write* ' + rules.join(' ') + ')';
}

// Where programs keep keys, tokens and cookies. Without the network a task has
// no honest use for them, so only Full access reads them.
const CREDENTIALS = ['.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', '.netrc', '.git-credentials', '.pypirc',
  '.config/gh', '.config/gcloud', '.config/git/credentials', '.codex', '.claude', '.claude.json',
  'Library/Keychains', 'Library/Cookies', 'Library/Safari', 'Library/Application Support/Google/Chrome',
  'Library/Application Support/Chromium', 'Library/Application Support/BraveSoftware', 'Library/Application Support/Microsoft Edge',
  'Library/Application Support/Arc', 'Library/Application Support/Firefox'];

const SECRET_NAME = /(^|_)(TOKENS?|SECRETS?|CREDENTIALS?|PAT)(_|$)|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|SECRET_?KEY/i;
const SECRET_VALUE = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]*:[^/\s@]+@/i;
/**
 * The environment of the agent and of every command it runs. Outside Full
 * access the network is off, so what opens a remote service stays out of it,
 * with the addresses of VS Code's own sockets.
 * @param {NodeJS.ProcessEnv} env @param {boolean} open true in Full access
 * @returns {Record<string,string>}
 */
function agentEnvironment(env, open) {
  return /** @type {Record<string,string>} */ (Object.fromEntries(Object.entries(env).filter(([name, value]) => value !== undefined &&
    (open || !(SECRET_NAME.test(name) || SECRET_VALUE.test(value) || name === 'SSH_AUTH_SOCK' || name.startsWith('VSCODE_'))))));
}

/**
 * System text for the agent (ds4-agent -sys), so the model knows what the
 * sandbox allows. Without it a blocked connection reads as a network outage.
 * @param {string} mode
 * @param {boolean} protectedRoot
 * @param {string} [instructions] project instructions appended after the brief
 * @param {boolean} [hidden] true when the rest of the home folder is hidden from file reads
 * @param {boolean} [vision] true when the selected profile can open images
 * @param {string} [model] active model profile
 */
function sessionBrief(mode, protectedRoot, instructions, hidden, vision, model) {
  const intro = 'You are a helpful coding assistant running inside ds4-agent, driven by the Proxima panel in VS Code.' +
    ' Reply in the language the user writes in.' +
    ' When you finish a task, end with a short summary of what you did, what you verified and what is left.';
  // The agent has to hear this once: a hidden file reads as missing, and a
  // search outside the project would look like an empty result.
  const quiet = hidden ? ' Your file reads are limited to the project and the folders the user chose: files elsewhere in the home folder are not readable, so do not search outside the project.' : '';
  // Mistral's native tool descriptions omit the read and search guidance
  // given to the other profiles, and large batches can exhaust even a 128K
  // chat. The working rules follow Mistral Vibe, the harness of its
  // makers, cut to what these tools and a local model need.
  const inspection = model === 'mistral'
    ? ' Keep progress updates and the final reply in the user’s language.' +
      '\n\nHow to work:\n' +
      '- Keep your reasoning short. Never draft the reply or a file in it: write it once, where it goes.\n' +
      '- Search for relevant symbols first (literal by default, POSIX extended for regex). Read short ranges with start_line and max_lines, and use more for the next chunk. Reserve whole=true for tasks that need the full file. Avoid dumping minified files.\n' +
      '- Send independent reads and searches together in one step. Reuse what you already have, also after compaction: read again only what changed or is missing.\n' +
      '- Read the code before you edit it. Make the smallest change that does the whole job, callers and documentation included, in the style around it. Leave the rest alone.\n' +
      '- Take the expected behaviour from the request, not from the current code or its tests, and check the edge cases it names.\n' +
      '- After a change, run the narrowest check that would fail if it were wrong, and read its output. Say that something works only if you ran it; otherwise say what is not verified.\n' +
      '- When a call fails, find out why before the next one. After two failures of one approach, take a different one or say what blocks you.\n' +
      '- Once the request is met and checked, stop and answer.'
    : '';
  const brief = sessionRules(mode, protectedRoot, intro, vision) + quiet + inspection;
  return instructions ? brief + '\n\n' + instructions : brief;
}

/**
 * @param {string} mode @param {boolean} protectedRoot @param {string} intro
 * @param {boolean} [vision] true when the selected model can open images, which
 *   lets view_image work in the read-only modes as well.
 */
function sessionRules(mode, protectedRoot, intro, vision) {
  const offline = ' The macOS sandbox blocks all outbound network access in this session: connections fail with errors such as "Operation not permitted" or "Could not resolve host", and web tools cannot work. This is the sandbox, not a network outage.';
  if (mode === 'full' && !protectedRoot)
    return intro + ' Session mode: Full access. The user approved network access and writes anywhere their account can.';
  const guarded = ' Files that make other programs run commands are read-only too: the config and hooks of .git, .vscode, .idea, .cursor, .claude, .codex, .mcp.json and *.code-workspace. So git init, git config, git worktree add and "open" fail here, while add, commit, switch and merge work (create a branch with --no-track). Folders with keys and passwords are not readable.';
  if (mode === 'full')
    return intro + ' Session mode: Full access, but this folder is a DwarfStar checkout, which stays read-only.' + offline + ' Do not retry network steps; tell the user they need another project folder.';
  if (mode === 'read' || mode === 'plan') {
    const tools = vision ? 'read, more, list, search and view_image' : 'read, more, list and search';
    return intro + ' Session mode: ' + (mode === 'plan' ? 'Plan' : 'Read') + '. Only ' + tools + ' work; other tools are refused and writes are blocked.' + offline + ' If a task needs more, say so and ask the user to switch Session mode.';
  }
  return intro + ' Session mode: Edit. You can write only inside the project and temporary folders.' + guarded + offline + ' Do not retry network steps or diagnose the network: say what needs the network, those files or files outside the project and ask the user to switch Session mode to Full access.';
}
/**
 * A chat keeps the system text it began with, also when it is opened again in
 * another mode. This tells the model what holds now, once.
 * @param {string} mode @param {boolean} protectedRoot @param {boolean} [vision]
 */
function modeNote(mode, protectedRoot, vision) {
  return '[The session mode changed. This replaces what the start of the conversation says about it.' +
    sessionRules(mode, protectedRoot, '', vision) + ']\n\n';
}
/**
 * @param {string} executable @param {string[]} args
 * @param {{protectedRoot?: string, mode?: string, cwd?: string, home?: string, readable?: string[]}} [options]
 *   `readable` hides the rest of the user's home from file reads: only the
 *   project and these paths keep their contents. Metadata stays allowed, so
 *   listing and stat still work everywhere.
 */
function launchCommand(executable, args, { protectedRoot, mode = 'full', cwd, home = realHome(), readable } = {}) {
  const quote = value => JSON.stringify(value);
  const subpaths = list => list.filter(Boolean).map(dir => ' (subpath ' + quote(dir) + ')').join('');
  let profile = '(version 1)(allow default)';
  if (mode !== 'full') {
    const writable = ['/dev', '/private/tmp', '/private/var/folders', path.join(home, '.ds4')];
    if (mode === 'edit' && cwd) writable.unshift(cwd);
    profile += '(deny file-write*)(allow file-write*' + subpaths(writable) + ')';
  }
  if (protectedRoot) profile += '(deny file-write* (subpath ' + quote(protectedRoot) + '))';
  // An application opened from here would run outside these limits.
  const limited = mode !== 'full' || Boolean(protectedRoot);
  if (limited) profile += (cwd ? guardProject(cwd) : '') + '(deny lsopen)(deny appleevent-send)';
  // A later rule wins, so the allows re-open the blanket deny on the home
  // folder. Only file contents are hidden: stat and existence checks still
  // work, and the home folder itself can still be listed (`literal`), while a
  // folder inside it answers "Operation not permitted" to a listing.
  const hidden = readable?.length ? home : '';
  if (hidden) profile += '(deny file-read-data (subpath ' + quote(hidden) + '))' +
    '(allow file-read-data (literal ' + quote(hidden) + ')' + subpaths([...new Set([cwd, ...readable])]) + ')';
  // After the allows, which would open them again. Of a folder that holds the
  // project only the project is readable.
  if (limited) {
    const secrets = CREDENTIALS.map(name => path.join(home, name));
    profile += '(deny file-read-data' + subpaths(secrets) + ')';
    if (cwd && secrets.some(dir => cwd === dir || cwd.startsWith(dir + '/'))) profile += '(allow file-read-data' + subpaths([cwd]) + ')';
  }
  // taskpolicy execs in place (same PID) with the highest disk I/O tier, so
  // SSD expert streaming is never throttled by a policy inherited from VS Code.
  const prioritized = (program, rest) => require('node:fs').existsSync(TASKPOLICY) && require('node:fs').existsSync(program)
    ? { executable: TASKPOLICY, args: ['-d', 'important', program, ...rest] }
    : { executable: program, args: rest };
  if (mode === 'full' && !protectedRoot && !hidden) return prioritized(executable, args);
  // Full access keeps the network, except when the project overlaps the engine
  // checkout: that case stays read-only and offline in every mode.
  if (limited) profile += '(deny network-outbound)';
  return prioritized('/usr/bin/sandbox-exec', ['-p', profile, executable, ...args]);
}

// The agent keeps the system prompt it has read, one file for each model, mode
// and set of instructions. The ones not used for longest go first.
// It also keeps what the encoder made of each picture, 10 to 40 MB for one, so
// that a chat with pictures opens without encoding them again: up to 1 GiB, and
// for a month after the last use. Only files with our own names are touched.
const SYSTEM_CACHE = /^sysprompt\.proxima-[0-9a-f]{16}\.kv$/;
const VISION_CACHE = /^vision\.proxima-[0-9a-f]{40}\.emb(?:\.tmp\.\w{6})?$/;
const VISION_BYTES = 2 ** 30, VISION_AGE = 30 * 24 * 60 * 60 * 1000;
const nativeDir = () => path.join(os.homedir(), '.ds4', 'kvcache');
async function pruneSystemCaches(dir = nativeDir(), keep = 6, visionBytes = VISION_BYTES) {
  const fs = require('node:fs/promises');
  const prompts = [], pictures = [];
  for (const name of await fs.readdir(dir).catch(() => [])) {
    const list = SYSTEM_CACHE.test(name) ? prompts : VISION_CACHE.test(name) ? pictures : undefined;
    const info = list && await fs.lstat(path.join(dir, name)).catch(() => undefined);
    if (info?.isFile()) list.push({ name, used: info.mtimeMs, size: info.size });
  }
  const newest = (a, b) => b.used - a.used;
  let total = 0;
  const old = pictures.sort(newest).filter(file => (total += file.size) > visionBytes || Date.now() - file.used > VISION_AGE);
  for (const { name } of [...prompts.sort(newest).slice(keep), ...old]) await fs.unlink(path.join(dir, name)).catch(() => {});
}

/**
 * Remove what the agent saved of one chat: its session, and its state when it has pictures.
 * @returns {Promise<string[]>} why a file is still there, one line for each
 */
async function removeNativeSession(sha, dir = nativeDir()) {
  const failed = [];
  if (!/^[a-f0-9]{40}$/.test(sha || '')) return failed;
  for (const suffix of ['.kv', '.proxima-state'])
    await require('node:fs/promises').rm(path.join(dir, sha + suffix), { force: true })
      .catch(error => { failed.push(sha.slice(0, 8) + suffix + ': ' + (error.code || error.message)); });
  return failed;
}

/**
 * Remove the plain text logs DwarfStar kept of the sessions `shas`. Every save
 * leaves `<session>-<digest>.ref` next to the logs, with the name of the log it
 * belongs to: a log goes only when references name it and all of them are of
 * these sessions. One reference that cannot be read, or that does not fit its
 * log, could be about any of them, so then they all stay.
 * @param {string[]} shas @param {string} [dir]
 * @returns {Promise<{removed: number, complete: boolean}>} `complete` is false when a copy may be left
 */
async function removeNativeLogs(shas, dir = path.join(os.homedir(), '.ds4', 'chatlogs')) {
  const fs = require('node:fs/promises');
  const mine = new Set(shas.filter(sha => /^[a-f0-9]{40}$/.test(sha || '')));
  if (!mine.size) return { removed: 0, complete: false };
  const refs = [];
  try {
    const names = await fs.readdir(dir).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!names) return { removed: 0, complete: true };
    for (const name of names) {
      if (!name.endsWith('.ref')) continue;
      const file = path.join(dir, name), info = await fs.lstat(file);
      const sha = /^([a-f0-9]{40})-[a-f0-9]{40}\.ref$/.exec(name)?.[1];
      const [, log, end] = sha && info.isFile() && info.size < 256 && /^(chat-[A-Za-z0-9]{6}) (\d+) \d+\n?$/.exec(await fs.readFile(file, 'utf8')) || [];
      if (!log) return { removed: 0, complete: false };
      const text = await fs.lstat(path.join(dir, log)).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (text && (!text.isFile() || text.size < Number(end))) return { removed: 0, complete: false };
      refs.push({ file, log, sha });
    }
  } catch { return { removed: 0, complete: false }; }
  const ours = refs.filter(ref => mine.has(ref.sha)), others = new Set(refs.filter(ref => !mine.has(ref.sha)).map(ref => ref.log));
  // A session nobody refers to may have a log of its own, with no name to find it by.
  let removed = 0, complete = [...mine].every(sha => ours.some(ref => ref.sha === sha));
  for (const log of new Set(ours.map(ref => ref.log))) {
    try {
      // A log another session needs stays for as long as that one does.
      if (others.has(log)) complete = false;
      else await fs.unlink(path.join(dir, log)).then(() => { removed++; }, error => { if (error.code !== 'ENOENT') throw error; });
      // The references last: with one left, the next attempt finds the log.
      for (const ref of ours) if (ref.log === log) await fs.unlink(ref.file);
    } catch { complete = false; }
  }
  return { removed, complete };
}

class AgentSession extends EventEmitter {
  constructor() {
    super();
    this.state = { phase: 'stopped', model: null, pid: null, cwd: null };
    this.record = null;
    this.lifecycle = Promise.resolve();
  }

  _serialize(operation) {
    const result = this.lifecycle.then(operation);
    this.lifecycle = result.catch(() => {});
    return result;
  }

  _phase(phase, detail) {
    const { model, cwd, mode } = this.state;
    const pid = this.record?.child.pid || null;
    this.state = { model, cwd, mode, pid, phase, canCancel:Boolean(this.record?.canCancel), canQueue:Boolean(this.record?.canQueue), canEvents:Boolean(this.record?.canEvents), canNew:Boolean(this.record?.canNew), canStep:Boolean(this.record?.canStep), compactFrom:this.record?.compactFrom, compacting:Boolean(this.record?.compacting), queued:Boolean(this.record?.queued), ...(this.record?.usage ? {usage:this.record.usage} : {}), ...(detail ? { detail } : {}) };
    this.emit('state', this.state);
  }

  _requestApproval(record, kind, message) {
    if (record.approval || record.cancelRequested) return;
    const controller = new AbortController();
    // The reason tells the panel a request nobody answered from one that ended
    // with its turn.
    const clear = reason => {
      clearTimeout(timer);
      record.approval = undefined;
      controller.abort(reason);
    };
    const answer = (allow, reason) => {
      if (record.approval !== clear || this.record !== record || record.stopping ||
          record.exited || record.cancelRequested) return;
      clear(reason);
      if (record.child.stdin.writable) record.child.stdin.write(allow === true ? '\x1f' : '\x1e');
    };
    const timer = setTimeout(() => answer(false, 'expired'), 30000);
    record.approval = clear;
    if (!record.approvalsAllowed || !this.emit('approval', {kind, message, answer, signal: controller.signal})) answer(false);
  }

  /**
   * @param {{model: string, launcherDir?: string, launcher?: string, baseArgs?: string[], env?: Record<string,string>,
   *   cwd: string, protectedRoot?: string, tuning?: object, nativeSession?: string, snapshotFrequency?: string,
   *   mode?: string, measureContext?: boolean, instructions?: string, readable?: string[], vision?: boolean,
   *   savedUsage?: {used: number, capacity: number}}} options
   */
  start({ model, launcherDir, launcher, baseArgs, env, cwd, protectedRoot, tuning, nativeSession, snapshotFrequency, mode = 'edit', measureContext = false, instructions, readable, savedUsage, vision }) {
    return this._serialize(async () => {
      const executable = launcher || resolveLauncher(launcherDir, model);
      if (!cwd || !path.isAbsolute(cwd)) throw new Error('Open a local folder to start ds4-agent.');
      await this._stop();
      this.state = { phase: 'loading', model, cwd, mode, pid: null };
      if (!MODES.includes(mode)) throw new Error('Unknown session mode.');
      const approvalsAllowed = mode === 'full' && !protectedRoot;
      const nativeMode = mode === 'full' ? 'edit' : mode;
      let child;
      try {
        const args = [...modelArgs(model,baseArgs || PROFILES[model].args,tuning), '--non-interactive'];
        if (measureContext) args.push('--trace', '/dev/fd/3');
        args.push('-sys', sessionBrief(mode, Boolean(protectedRoot), instructions, Boolean(readable?.length), Boolean(vision), model));
        const cmd = launchCommand(executable, args, { protectedRoot, mode, cwd, readable });
        child = spawn(cmd.executable, cmd.args, {
          cwd, stdio: measureContext ? ['pipe','pipe','pipe','pipe'] : ['pipe','pipe','pipe'], detached: process.platform !== 'win32',
          env: { ...agentEnvironment(process.env, approvalsAllowed), ...env, PROXIMA_MODE:nativeMode, PROXIMA_APPROVALS:approvalsAllowed ? '1' : '', PROXIMA_WEB_APPROVAL:approvalsAllowed ? '1' : '', PROXIMA_SESSIONS:'1', PROXIMA_STEPS:'1', PROXIMA_SNAPSHOT_CADENCE:String(({everyTurn:1,everyThreeTurns:3,onStop:0,off:-1})[snapshotFrequency] ?? 1), PROXIMA_RESTORE_SHA:nativeSession || '', TERM: 'dumb', NO_COLOR: '1' },
        });
      } catch (err) {
        this._phase('error', err.message);
        throw err;
      }
      let resolveClosed, resolveEnded;
      const record = {
        child, approvalsAllowed, stopping: false, exited: false, failure: '', stderrTail: '', groupMembers: new Map(),
        closed: new Promise(resolve => { resolveClosed = resolve; }),
        ended: new Promise(resolve => { resolveEnded = resolve; }),
      };
      this.record = record;
      if (measureContext) {
        const observer = require('./context-usage').observeContext(child.stdio[3], usage => {
          if (this.record === record && !record.stopping) {
            record.usage = usage;
            this.state = {...this.state, usage};
            this.emit('usage', usage);
          }
        }, savedUsage, round => {
          // An agent that reports its rounds on stderr has them in order with
          // the end of the turn. The trace is another pipe, which can be late.
          if (this.record === record && !record.canRounds) this.emit('round', round);
        });
        record.beginTurn = observer.beginTurn;
        record.contextRestored = observer.restored;
        record.contextEmptied = observer.emptied;
      }
      this._phase('loading');
      const spawned = new Promise((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', err => {
          record.failure = err.message;
          if (this.record === record && !record.stopping) this._phase('error', err.message);
          reject(err);
        });
      });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', text => this.emit('output', { stream: 'stdout', text }));
      readProtocol(child.stderr, token => {
        if (this.record !== record || record.failure) return;
        if (token.startsWith(SAVED)) { this.emit('nativeSaved',token.slice(SAVED.length)); return; }
        if (token === SAVING) { this.emit('nativeSaving'); return; }
        if (token.startsWith(PREFILL)) {
          const [done, total, rate] = token.slice(PREFILL.length).split(' ').map(Number);
          if (!record.stopping) this.emit('prefill', { done, total, rate });
          return;
        }
        if (token.startsWith(ROUND)) {
          const [round, prompt, cached, prefillMs, generated, generationMs] = token.slice(ROUND.length).split(' ').map(Number);
          this.emit('round', { round, prompt, cached, prefillMs, generated, generationMs });
          return;
        }
        if (record.stopping) return;
        if (token === ROUNDS_SUPPORTED) { record.canRounds = true; return; }
        if (token === NEW_SUPPORTED) { record.canNew = true; return; }
        if (token === STEPS_SUPPORTED) { record.canStep = true; return; }
        if (token === STEP) { this._step(record); return; }
        if (token.startsWith(COMPACT_FROM)) { record.compactFrom = Number(token.slice(COMPACT_FROM.length)); return; }
        if (token.startsWith(COMPACTED)) {
          const [before, after] = token.slice(COMPACTED.length).split(' ').map(Number);
          if (record.compacting) this.emit('compacted', { before, after, stopped:Boolean(record.cancelRequested) });
          return;
        }
        if (token === NEW_CHAT || token === NEW_FAILED) {
          if (token === NEW_CHAT) record.contextEmptied?.();
          if (record.opening) record.opening.opened = token === NEW_CHAT;
          return;
        }
        if (token.startsWith(CHUNK)) { this.emit('chunk', Number(token.slice(CHUNK.length))); return; }
        if (token.startsWith(REREAD)) {
          const [done, pictures, tokens] = token.slice(REREAD.length).split(' ').map(Number);
          this.emit('reread', { done, pictures, tokens });
          return;
        }
        if (token === LEGACY_WEB_APPROVAL) {
          this._requestApproval(record, 'browser.start');
          return;
        }
        if (token.startsWith(APPROVAL)) {
          const [kind, encoded] = token.slice(APPROVAL.length).split(' ');
          const message = Buffer.from(encoded, 'hex').toString('utf8');
          this._requestApproval(record, kind, message);
          return;
        }
        if (token === MODE_SUPPORTED) { record.supportsModes = true; return; }
        if (token === QUEUE_SUPPORTED) { record.canQueue = true; return; }
        if (token === EVENTS_SUPPORTED) { record.canEvents = true; return; }
        if (token === SUBMIT_SUPPORTED) { record.canSubmit = true; return; }
        if (token === RESTORED) { record.contextRestored?.(true); this.emit('nativeRestore',true); return; }
        if (token === RESTORE_FAILED) { record.contextRestored?.(false); this.emit('nativeRestore',false); return; }
        if (token === SAVE_FAILED) {
          // The engine gives its reason on the line before the marker. It is the
          // only one that knows about a picture the agent opened on its own.
          const reason = record.stderrTail.slice(record.stderrTail.lastIndexOf('session save failed:'));
          this.emit('nativeSaveFailed', { images: /^session save failed: sessions containing images/.test(reason) });
          return;
        }
        if (token === CANCEL_SUPPORTED) { record.canCancel = true; return; }
        if (token === CANCEL_ACK) {
          // The agent forgets the prompts it had not taken yet.
          record.awaitingCancelAck = false;
          if (record.awaitingQueue) { record.awaitingQueue = false; this.emit('queueLost'); }
          return;
        }
        if (token === QUEUED && record.awaitingQueue) { record.awaitingQueue = false; this.emit('queueTaken'); }
        if (record.awaitingCancelAck) return;
        if (token===WAITING) {
          if (['read','plan'].includes(mode) && !record.supportsModes) {
            record.failure = 'Read and Plan modes require the updated panel-enabled ds4-agent.';
            this._phase('error',record.failure);
            child.stdin.end();
            return;
          }
          if (record.awaitingQueue) return;
          // Ready again after a new chat: whoever asked for it says so, once
          // the chat on the screen is the new one too.
          if (record.opening) { record.opening.settle(record.opening.opened === true); return; }
          record.approval?.();
          record.cancelRequested = false;
          record.queued = false;
          record.compacting = false;
        }
        this._phase(token === WAITING ? 'ready' : 'busy');
      }, text => {
        record.stderrTail = (record.stderrTail + text).slice(-1500);
        this.emit('output', { stream: 'stderr', text });
      });
      child.stdin.on('error', err => {
        if (record.stopping || record.exited || this.record !== record) return;
        record.failure = err.message;
        record.approval?.();
        this._phase('error', err.message);
      });
      child.once('exit', () => { record.exited = true; record.approval?.(); resolveEnded(); });
      child.once('close', (code, signal) => {
        record.exited = true;
        record.approval?.();
        if (this.record === record) {
          this.record = null;
          if (record.stopping || (code === 0 && !record.failure)) {
            this._phase('stopped');
          } else {
            const reason = record.failure || (signal ? 'Signal ' + signal : 'Exit code ' + code);
            const lastLine = record.stderrTail.trim().split(/[\r\n]/).pop();
            // Metal says why a few lines before the agent's last one.
            const full = /Insufficient Memory|ErrorOutOfMemory/.test(record.stderrTail);
            this._phase('error', [reason, full && 'GPU out of memory', lastLine].filter(Boolean).join(' · '));
          }
        }
        record.opening?.settle(false);
        resolveEnded(); // A failed spawn closes without an exit event.
        resolveClosed();
      });
      await spawned;
    });
  }

  send(text) {
    if (this.state.phase !== 'ready' || !this.record) throw new Error('Wait for ds4-agent to be ready.');
    if (typeof text !== 'string' || !text.trim() || INVALID_INPUT.test(text)) throw new Error('Invalid message.');
    const input = this.record.child.stdin;
    if (!input.writable || input.destroyed) throw new Error('The session is closing.');
    this.record.beginTurn?.();
    this._phase('busy');
    input.write(text + '\n' + (this.record.canSubmit ? '\x1d' : ''), 'utf8');
  }

  enqueue(text) {
    const record = this.record;
    if (this.state.phase!=='busy' || !record?.canQueue || record.queued || record.cancelRequested || record.opening || record.compacting)
      throw Error('The agent cannot accept another queued prompt.');
    if (typeof text !== 'string' || !text.trim() || INVALID_INPUT.test(text)) throw Error('Invalid message.');
    record.queued = true;
    record.awaitingQueue = true;
    record.child.stdin.write(text + '\n' + (record.canSubmit ? '\x1d' : ''), 'utf8');
    this._phase('busy');
  }

  /**
   * The tools of a round are over and the agent asks for the messages written
   * meanwhile. Whoever listens to 'step' gives them at once, or nothing; then
   * 'queueTaken' says that the agent has them, 'queueLost' that a stop came first.
   */
  _step(record) {
    let text = '';
    if (!record.cancelRequested && !record.awaitingQueue) this.emit('step', value => { text = value; });
    if (typeof text !== 'string' || !text.trim() || INVALID_INPUT.test(text)) text = '';
    if (text) record.awaitingQueue = true;
    record.child.stdin.write((text && text + '\n') + '\x1d', 'utf8');
  }

  /**
   * An empty chat in the model that is already loaded. The agent saves the chat
   * it leaves, forgets it and starts again from its system prompt. Resolves to
   * false when it cannot: the caller then starts the model again. Until
   * `ready()` is called the session stays busy, so nothing can be sent to the
   * new chat while the old one is still on the screen.
   * @returns {Promise<false | {ready: () => void}>}
   */
  async newChat() {
    const record = this.record;
    if (this.state.phase !== 'ready' || !record?.canNew || record.opening || !record.child.stdin.writable) return false;
    this._phase('busy');
    const opened = await new Promise(settle => {
      record.opening = { settle };
      record.child.stdin.write('\x1c');
    });
    record.opening = undefined;
    if (this.record !== record || record.stopping || record.exited || record.failure) return false;
    const ready = () => { if (this.record === record && !record.stopping && this.state.phase === 'busy') this._phase('ready'); };
    if (opened) return { ready };
    ready();
    return false;
  }

  /**
   * Makes room in the context: the agent summarizes the older turns, as it does
   * by itself when the context is full. The session is busy meanwhile, and
   * `interrupt()` leaves the chat as it was. 'compacted' comes before 'ready'.
   * @returns {boolean} whether the agent can do it now
   */
  compact() {
    const record = this.record;
    if (this.state.phase !== 'ready' || !record?.compactFrom || record.opening || !record.child.stdin.writable) return false;
    record.compacting = true;
    record.beginTurn?.();
    this._phase('busy');
    record.child.stdin.write('\x1a');
    return true;
  }

  interrupt() {
    const record = this.record;
    if (!record || this.state.phase !== 'busy' || record.cancelRequested || record.opening) return false;
    if (!record.canCancel) throw Error('The selected launcher does not support turn interruption.');
    record.cancelRequested = true;
    record.awaitingCancelAck = true;
    record.approval?.();
    record.child.stdin.write('\x03');
    return true;
  }

  // quick: VS Code allows deactivate() only a few seconds. Skip the long
  // graceful wait for a queue-capable agent and finish within that window.
  stop({ quick = false } = {}) {
    return this._serialize(() => this._stop(quick));
  }

  async _stop(quick = false) {
    const record = this.record;
    if (!record) {
      if (this.state.phase !== 'stopped') this._phase('stopped');
      return;
    }
    const wasReady = this.state.phase === 'ready';
    record.stopping = true;
    record.approval?.();
    this._phase('stopping');
    await sessionGroups(record); // Capture tool groups before EOF can orphan them.
    record.child.stdin.end();
    // At the prompt, EOF releases native sessions, tools and caches normally.
    const closed = wasReady && await closesWithin(record, record.canQueue ? (quick ? 2500 : 8000) : 450);
    if (!closed || record.groupMembers.size > 1) {
      await signalSession(record, 'SIGTERM');
      await closesWithin(record, 500);
    }
    // Tools in their own groups may survive their parent closing its stdio.
    if (record.groupMembers.size || !record.exited) await signalSession(record, 'SIGKILL');
    // A killed engine can take several seconds to release tens of GB of wired
    // memory and its GPU buffers: wait for the process itself, not its pipes.
    if (!await endsWithin(record, quick ? 1000 : 30000)) throw new Error('ds4-agent did not finish shutting down.');
    if (await closesWithin(record, 500)) return;
    // A command the model started in the background, outside the agent's
    // process groups, can keep its output pipes open after the agent is gone.
    for (const stream of record.child.stdio) stream?.destroy();
    if (!await closesWithin(record, 1000)) throw new Error('ds4-agent did not finish shutting down.');
  }
}

module.exports = { pruneSystemCaches, removeNativeSession, removeNativeLogs, modeNote, launchCommand, agentEnvironment, AgentSession, MODES, PROFILES, resolveLauncher, sessionBrief, readProtocol };

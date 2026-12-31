# Security model

Proxima runs a local coding agent that reads files, writes files and runs shell commands for you. This page explains what each session mode allows and where the limits come from.

## Session modes

| Mode | Writes | Network | Tools | Browser |
| --- | --- | --- | --- | --- |
| **Read** | Temporary folders and `~/.ds4` only | Blocked | `read`, `more`, `list`, `search`, and `view_image` with a model that sees images | No |
| **Plan** | Same as Read | Blocked | Same as Read | No |
| **Edit** (default) | Project folder except [the files other programs obey](#files-other-programs-obey), temporary folders and `~/.ds4` | Blocked | All | No |
| **Full access** | Anything your account can write | Allowed | All | Yes, covered by the confirmation of the mode |

The extension applies write and network limits with a macOS Seatbelt profile (`sandbox-exec`). The sandbox covers the agent and every process it starts. The agent is launched through `/usr/sbin/taskpolicy -d important`, which only raises its disk I/O priority and grants no other access. The agent enforces the Read and Plan tool lists itself, which requires the panel-enabled binary.

Full access is confirmed in a dialog of VS Code every time, from the panel as from the command palette. It is given for one folder and lasts as long as the model: a restart Proxima makes by itself keeps it, while a stop, an error, another folder or a reload of the window ends it, and the mode of before comes back. It is never saved. Choosing Edit in the panel, or with Shift+Tab, is its own confirmation; from the command palette it asks.

Edit mode blocks commands that need the network or write outside the project, such as `npm install` with a global cache or `git push`. Use Full access only for tasks that need them, and switch back afterwards.

### Files other programs obey

A sandbox holds the agent and what it starts. It does not hold a program that is already outside and reads its orders from a file of the project: Git runs the commands named in `.git/config` and in the hooks, and VS Code calls Git by itself; an editor runs the tasks of its settings. In Read, Plan and Edit these files are therefore read-only, anywhere in the project and in any mix of capitals:

- `.git` itself, with the `config`, `config.worktree` and `hooks` inside it. Everything else Git writes for a commit, a branch, a merge or a stash works;
- `.vscode`, `.idea`, `.cursor`, `.claude`, `.codex`, `.mcp.json` and `*.code-workspace`;
- a file named `HEAD` outside `.git`, which can make a plain folder look like a repository.

So `git init`, `git config`, `git worktree add` and a new branch that tracks a remote one do not work in Edit: run them yourself, or use Full access. The agent cannot open applications either (`open`, Apple events), because macOS starts them outside the sandbox. The Git commands Proxima runs before and after a turn ignore `core.fsmonitor`, the hooks and repositories without a `.git`.

What you run yourself is still yours to check: a script of `package.json`, a Makefile or a hook kept in the project, such as `.husky`, can be changed by a turn, and shows in its diff. The temporary folders and `~/.ds4` stay writable in every mode, because compilers and the engine need them: do not run a script from there because the agent wrote it.

If the project and the ds4 engine checkout overlap, writes to the checkout and outbound network access stay blocked in every mode, including Full access.

## What the agent can read

In Read, Plan and Edit the agent cannot read the folders where programs keep keys, tokens and cookies: `~/.ssh`, `~/.aws`, `~/.azure`, `~/.gnupg`, `~/.kube`, `~/.docker`, `~/.netrc`, `~/.git-credentials`, `~/.pypirc`, `~/.config/gh`, `~/.config/gcloud`, `~/.codex`, `~/.claude`, the keychains and the data of the browsers. When the project itself lives in one of them, only the project is readable. The environment variables that look like a secret by their name (`…_TOKEN`, `…PASSWORD…`, `…API_KEY…` and similar) or by their value (an address with a password in it) are taken out of the environment of the agent and of its commands, with `SSH_AUTH_SOCK` and the `VSCODE_…` ones. This is a list of the usual places, not a guarantee: a secret in another file, or in a variable with an ordinary name, can be read. Full access reads everything and keeps the whole environment.

Apart from those, the Seatbelt profile limits writes and the network, not reads: by default the agent reads any other file your account can read. Set **proxima.hideHomeFromAgent** to deny `file-read-data` under your home folder, with the project, the runtime and model folders, the vision encoder when one is configured, the folder of the pasted attachments, the temporary folders, `~/.ds4`, `~/.gitconfig` and `~/.gitignore_global` re-opened by later allow rules. Only file *contents* are hidden: `stat` and existence checks still succeed and the home folder itself can still be listed, while reading a hidden file's bytes or listing a folder inside the home answers “Operation not permitted”. The git files stay open on purpose, because without `~/.gitconfig` a commit fails for want of an identity. A toolchain you installed inside the home (`~/.nvm`, `~/.pyenv`, an npm global) is hidden with it, so its commands fail until the setting is off. The setting is off by default because it changes what the model can see, and it hides nothing that lives outside your home folder. When it is on in your own settings, a project cannot turn it off; a project can turn it on. A change applies when the model starts again.

macOS privacy permissions (Apple Menu → *Privacy & Security* → *Files and Folders*, *Removable Volumes*) are granted to VS Code, and the agent inherits them: if VS Code may not open your Desktop, Documents or a mounted volume, neither can the agent, in any mode. `proxima.hideHomeFromAgent` narrows access further; it never widens it.

## Trust model

Everything the agent does runs as your user, with your account's permissions, and the model decides what to run. A file it reads, a page it fetches or a command's own output can contain text that steers it, so treat tool results as untrusted input. The mitigations are the mode sandbox, the confirmation before a mode with more access, the per-turn diff with one-click undo, Chrome starting only in Full access, and the fact that you review and commit the turn yourself. **Commit the turn** adds and commits only the files the turn touched, never the files you had staged. Project instructions (`PROXIMA.md` or `AGENTS.md`) are given to the agent for the whole session and follow the same rule: they are your own file, so keep them yours.

## Other safeguards

- The extension requires a trusted, local workspace. Restricted and virtual workspaces are not supported.
- The confirmation of Full access names Chrome, and the extension answers the native agent's request to start it without asking again. Every other mode refuses it, and so does Full access when the project overlaps the ds4 checkout. Any other kind of request is shown with **Allow** and **Deny**, plus a **… for this session** choice that answers later requests of the same kind without asking again. The memory lasts only for the running model: stopping or restarting it asks again, and **Diagnostics** logs each automatic allowance. A request is denied if you dismiss it, wait 30 seconds or stop the turn.
- The webview uses a strict Content Security Policy. Model output is inserted as text, never as HTML. Blocks restored from the render cache are rebuilt from a list of allowed elements.
- **Restore file** checks the file against the captured result. It refuses unsaved editor changes, symbolic links and the protected engine checkout.
- **Rewind** restores the files of several turns at once, after one confirmation that lists the files. It uses the same checks as **Restore file** for every file, and the turn texts it keeps are held in memory only, up to a fixed budget (12 turns or 32 MiB), so a long chat cannot grow the extension host without limit.
- File links in replies open only regular files inside the open workspace folders.
- A pasted or dropped file is copied into the extension's own storage, outside the project, with a name rewritten from the original so it cannot climb out of that folder; the copy is 0600 inside a 0700 folder, and only files of that folder are ever deleted. A file that arrives as bytes is checked by its first bytes before it is offered to the model, and a picture is converted or resampled only by the extension's own call to `sips`. The webview is allowed `img-src` with its own source and `blob:` and nothing else.
- The extension itself makes no network requests: it talks to the local binary through pipes, and the VSIX ships without runtime dependencies.
- DwarfStar can also send a conversation to a remote model, with `/connect` in its terminal interface. The panel never does: it always starts the agent on the local file and does not pass `/connect` on. In the native terminal the command is there, and Edit mode blocks its network access as it does for every other command.
- Each VSIX published after 1.5.1 has a signed statement of where it was built. Check a download with `gh attestation verify proxima-code-<version>.vsix --repo GiuseppeScottoLavina/proxima-code --signer-workflow GiuseppeScottoLavina/proxima-code/.github/workflows/release.yml`. The companion agent is built on your Mac from the sources you have, and **Check Setup** says whether it is compatible, not where it comes from.
- **Commit the turn** runs `git add` and `git commit` in the project's own root, with `GIT_TERMINAL_PROMPT=0`, so a missing credential fails instead of waiting for a terminal.

## Data on disk

| Data | Location |
| --- | --- |
| Chat transcripts and prompt recall | VS Code workspace storage of the extension. Deleting a chat takes its messages out of the recall, unless another chat has the same one. **Proxima: Clear Recalled Messages** empties the recall |
| Diagnostics | An output channel, which VS Code keeps in its logs: folders, the engine's messages and the first line of the commands the agent ran. Look at it before you share it |
| Render cache for long replies | A private temporary folder, deleted when the view closes |
| Native session snapshots (KV state, with the text of the chat and its pictures) | `~/.ds4/kvcache`, written by DwarfStar. Removed with the chat, and when the chat leaves the thirty of the history. The ones left by versions up to 1.5.1 stay, because nothing says whose they are |
| What the model made of the pictures of a chat, and its state for chats with pictures | `~/.ds4/kvcache`, files `vision.proxima-*.emb` and `*.proxima-state`, readable only by your user. The state goes with its chat; the pictures go after 30 days without use, or beyond 1 GB |
| Native chat logs (plain text) | `~/.ds4/chatlogs`, one file per chat the model starts, readable only by your user. DwarfStar never removes them. Deleting a chat in Proxima removes the logs that DwarfStar's own references tie to that chat and to no other; when one may be left, a notice says so. A chat that only leaves the history keeps its log |
| Diff snapshots in Git projects | In Edit and Full access, blob and tree objects in the repository's object store, through a temporary index. They include the small files Git does not track yet, and not the ignored ones. Your index and refs are never changed; Git removes the objects during garbage collection |
| Project instructions | Read from the project root at each session start. Proxima never writes to the file |
| Exported chat | A Markdown file in the folder you choose, readable only by your user when it is new; nothing is exported automatically. It has the name of the project and of the attachments, without their folders. What you and the model wrote is there as it is |
| Commit message | **Commit the turn** offers the first line of your prompt. What you confirm goes into the history of the repository |
| Pasted and dropped files | An `attachments` folder in the extension's workspace storage, one subfolder per message, files at 0600. Deleted with the chat that cites them, or when that chat leaves the history; a folder no chat cites is removed a week after it was written. A copy is shared when two chats cite the same message, and files attached with **+** are read in place: only the copies Proxima makes of them, for the model or for the chip, are deleted with the chat |

## Reporting a vulnerability

Report security issues privately through GitHub's **Report a vulnerability** form on this repository instead of opening a public issue. Include the extension version, the engine revision and the steps to reproduce. Leave model weights, prompts and private code out of the report.

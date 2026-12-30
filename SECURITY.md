# Security model

Proxima runs a local coding agent that reads files, writes files and runs shell commands for you. This page explains what each session mode allows and where the limits come from.

## Session modes

| Mode | Writes | Network | Tools | Browser |
| --- | --- | --- | --- | --- |
| **Read** | Temporary folders and `~/.ds4` only | Blocked | `read`, `more`, `list`, `search` | No |
| **Plan** | Same as Read | Blocked | Same as Read | No |
| **Edit** (default) | Project folder, temporary folders and `~/.ds4` | Blocked | All | No |
| **Full access** | Anything your account can write | Allowed | All | Yes, covered by the confirmation of the mode |

The extension applies write and network limits with a macOS Seatbelt profile (`sandbox-exec`). The sandbox covers the agent and every process it starts. The agent is launched through `/usr/sbin/taskpolicy -d important`, which only raises its disk I/O priority and grants no other access. The agent enforces the Read and Plan tool lists itself, which requires the panel-enabled binary. Switching to Edit or Full access always asks for confirmation.

Edit mode blocks commands that need the network or write outside the project, such as `npm install` with a global cache or `git push`. Use Full access only for tasks that need them, and switch back afterwards.

If the project and the ds4 engine checkout overlap, writes to the checkout and outbound network access stay blocked in every mode, including Full access.

## What the agent can read

The Seatbelt profile limits writes and the network, not reads: by default the agent reads any file your account can read. Set **proxima.hideHomeFromAgent** to deny `file-read-data` under your home folder, with the project, the runtime and model folders, the vision encoder when one is configured, the folder of the pasted attachments, the temporary folders, `~/.ds4`, `~/.gitconfig` and `~/.gitignore_global` re-opened by later allow rules. Only file *contents* are hidden: `stat` and existence checks still succeed and the home folder itself can still be listed, while reading a hidden file's bytes or listing a folder inside the home answers “Operation not permitted”. The git files stay open on purpose, because without `~/.gitconfig` a commit fails for want of an identity. A toolchain you installed inside the home (`~/.nvm`, `~/.pyenv`, an npm global) is hidden with it, so its commands fail until the setting is off. The setting is off by default because it changes what the model can see, and it hides nothing that lives outside your home folder.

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
- **Commit the turn** runs `git add` and `git commit` in the project's own root, with `GIT_TERMINAL_PROMPT=0`, so a missing credential fails instead of waiting for a terminal.

## Data on disk

| Data | Location |
| --- | --- |
| Chat transcripts and prompt recall | VS Code workspace storage of the extension |
| Render cache for long replies | A private temporary folder, deleted when the view closes |
| Native session snapshots (KV state) | `~/.ds4/kvcache`, managed by DwarfStar |
| What the model made of the pictures of a chat, and its state for chats with pictures | `~/.ds4/kvcache`, files `vision.proxima-*.emb` and `*.proxima-state`, readable only by your user. The state goes with its chat; the pictures go after 30 days without use, or beyond 1 GB |
| Native chat logs (plain text) | `~/.ds4/chatlogs`, one file per chat the model starts, readable only by your user. Written and kept by DwarfStar, which never removes them: deleting a chat in Proxima leaves the log behind |
| Diff snapshots in Git projects | Blob and tree objects in the repository's object store, through a temporary index. Your index and refs are never changed; Git removes the objects during garbage collection |
| Project instructions | Read from the project root at each session start. Proxima never writes to the file |
| Exported chat | A Markdown file in the folder you choose; nothing is exported automatically |
| Pasted and dropped files | An `attachments` folder in the extension's workspace storage, one subfolder per message, files at 0600. Deleted with the chat that cites them, or when that chat leaves the history; a folder no chat cites is removed a week after it was written. A copy is shared when two chats cite the same message, and files attached with **+** are read in place: only the copies Proxima makes of them, for the model or for the chip, are deleted with the chat |

## Reporting a vulnerability

Report security issues privately through GitHub's **Report a vulnerability** form on this repository instead of opening a public issue. Include the extension version, the engine revision and the steps to reproduce. Leave model weights, prompts and private code out of the report.

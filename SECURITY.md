# Security model

Proxima runs a local coding agent that reads files, writes files and runs shell commands for you. This page explains what each session mode allows and where the limits come from.

## Session modes

| Mode | Writes | Network | Tools | Browser |
| --- | --- | --- | --- | --- |
| **Read** | Temporary folders and `~/.ds4` only | Blocked | `read`, `more`, `list`, `search` | No |
| **Plan** | Same as Read | Blocked | Same as Read | No |
| **Edit** (default) | Project folder, temporary folders and `~/.ds4` | Blocked | All | No |
| **Full access** | Anything your account can write | Allowed | All | After you approve each request |

The extension applies write and network limits with a macOS Seatbelt profile (`sandbox-exec`). The sandbox covers the agent and every process it starts. The agent is launched through `/usr/sbin/taskpolicy -d important`, which only raises its disk I/O priority and grants no other access. The agent enforces the Read and Plan tool lists itself, which requires the panel-enabled binary. Switching to Edit or Full access always asks for confirmation.

Edit mode blocks commands that need the network or write outside the project, such as `npm install` with a global cache or `git push`. Use Full access only for tasks that need them, and switch back afterwards.

If the project and the ds4 engine checkout overlap, writes to the checkout and outbound network access stay blocked in every mode, including Full access.

## Other safeguards

- The extension requires a trusted, local workspace. Restricted and virtual workspaces are not supported.
- In Full access, the native agent asks before it starts Chrome. The extension shows the request with **Allow Chrome** (or **Allow** for other requests) and **Deny**. A request is denied if you dismiss it, wait 30 seconds or stop the turn.
- The webview uses a strict Content Security Policy. Model output is inserted as text, never as HTML. Blocks restored from the render cache are rebuilt from a list of allowed elements.
- **Restore file** checks the file against the captured result. It refuses unsaved editor changes, symbolic links and the protected engine checkout.
- File links in replies open only regular files inside the open workspace folders.

## Data on disk

| Data | Location |
| --- | --- |
| Chat transcripts and prompt recall | VS Code workspace storage of the extension |
| Render cache for long replies | A private temporary folder, deleted when the view closes |
| Native session snapshots (KV state) | `~/.ds4/kvcache`, managed by DwarfStar |
| Diff snapshots in Git projects | Blob and tree objects in the repository's object store, through a temporary index. Your index and refs are never changed; Git removes the objects during garbage collection |

## Reporting a vulnerability

Report security issues privately through GitHub's **Report a vulnerability** form on this repository instead of opening a public issue. Include the extension version, the engine revision and the steps to reproduce. Leave model weights, prompts and private code out of the report.

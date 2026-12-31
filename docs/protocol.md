# Panel protocol

This page describes how Proxima talks to `ds4-agent --non-interactive`. It is the contract between the extension and the panel-enabled agent. Read it before you change `src/runtime.js`, `src/activity.js`, `src/context-usage.js` or `scripts/build_interrupt.py`.

The stock agent already provides the first two stderr markers and the stdin framing. Everything marked *panel* comes from the companion patch. This project maintains that patch over upstream DwarfStar; upstream does not ship it. You can read the patch as a unified diff:

```sh
python3 scripts/build_interrupt.py /absolute/path/to/ds4 --patch docs/proxima-protocol.patch
```

The panel protocol lives in `ds4_agent.c`. The same patch repairs and speeds up the image encoder of Mistral 5 Nano in `ds4.c` and `ds4_metal.m`; it also makes `--power` work with that model, and chooses each token without going through the blocks of the vocabulary that min-p leaves out, which gives the same token sooner. The shaders of the encoder come from two pull requests of DwarfStar, [1440](https://github.com/antirez/ds4/pull/1440) and [1464](https://github.com/antirez/ds4/pull/1464); the builder adds them to the source the agent compiles, and the checkout keeps its own. If upstream changes that code, the builder leaves out the edits that no longer fit, and says which. `docs/proxima-protocol.patch` is the whole diff for upstream revision `18495dccf94a1f15c5e3442437dcfc01f1649859`. A weekly CI job applies the patch to the latest upstream revision and compiles it (`build_interrupt.py --check`).

## Channels

| Channel | Direction | Content |
| --- | --- | --- |
| stdin | panel → agent | UTF-8 prompts plus single-byte controls |
| stdout | agent → panel | Assistant and tool text shown as the reply, plus inline activity events (*panel*) |
| stderr | agent → panel | Diagnostics, plus marker lines starting with `+` |
| fd 3 | agent → panel | `--trace /dev/fd/3`, used only for context and speed metrics |

### stdin

A prompt is the UTF-8 text the panel writes in one call, followed by `\n`. The stock agent ends a prompt after 200 ms without new input, so a multi-line prompt arrives as one prompt. The panel-enabled agent also accepts `0x1d` after the prompt to end it at once, saving those 200 ms on every turn. The panel rejects prompts that contain the control bytes below.

| Byte | Meaning | Requires |
| --- | --- | --- |
| `0x03` | Interrupt the current turn and drop queued prompts | `+PROXIMA_CANCEL_SUPPORTED` |
| `0x1a` | Summarize the chat now, as the engine does by itself when the context is full. `0x03` stops it and leaves the chat as it was | `+PROXIMA_COMPACT_FROM`, and the agent idle |
| `0x1c` | Start an empty chat in the loaded model. The agent saves the current one, stops its background commands and goes back to the system prompt | `+PROXIMA_NEW_SUPPORTED`, and the agent idle |
| `0x1d` | End the prompt now instead of after 200 ms of quiet. Alone, after `+PROXIMA_STEP`: nothing to add | `+PROXIMA_SUBMIT_SUPPORTED` |
| `0x1f` | Allow the pending permission request | a pending `+PROXIMA_APPROVAL` |
| `0x1e` | Deny the pending permission request | a pending `+PROXIMA_APPROVAL` |
| EOF | Finish the current turn, save if configured, exit | — |

### stderr markers

A marker is a complete line that matches exactly. The reader passes partial lines and anything else through as diagnostics. The reader buffers a line only while it could still become a marker.

| Marker | Source | Meaning |
| --- | --- | --- |
| `+DWARFSTAR_WAITING` | stock | Idle, ready for a prompt |
| `+DWARFSTAR_QUEUED` | stock | Prompt accepted while busy, or submitted (*panel*) |
| `+PROXIMA_CANCEL_SUPPORTED` | panel | `0x03` is honoured |
| `+PROXIMA_CANCEL_ACK` | panel | Interrupt processed; `WAITING` follows |
| `+PROXIMA_QUEUE_SUPPORTED` | panel | A prompt sent while busy waits in the agent, until the tools of the round are over or the turn is |
| `+PROXIMA_STEPS_SUPPORTED` | panel | The agent asks for the queue of the panel with the marker below. Sent when `PROXIMA_STEPS` is set |
| `+PROXIMA_STEP` | panel | The tools of a round are over and the next one has not begun. The panel answers with a prompt and `0x1d`, or with `0x1d` alone. `QUEUED` says that the model has the prompt; if the answer to an interrupt comes first, it has not. After 2 seconds without an answer the turn goes on, and a late prompt waits for the next round |
| `+PROXIMA_MODE_SUPPORTED` | panel | `PROXIMA_MODE` is enforced for tools |
| `+PROXIMA_EVENTS_SUPPORTED` | panel | stdout carries the activity events below |
| `+PROXIMA_SUBMIT_SUPPORTED` | panel | `0x1d` ends a prompt immediately |
| `+PROXIMA_NEW_SUPPORTED` | panel | `0x1c` opens an empty chat without a new process |
| `+PROXIMA_NEW` | panel | The session is empty again; `WAITING` follows |
| `+PROXIMA_NEW_FAILED` | panel | The session could not be emptied, or the agent was busy; the panel starts a new process |
| `+PROXIMA_COMPACT_FROM <tokens>` | panel | `0x1a` summarizes the chat on request, once it is longer than this. The recent part of a chat stays word for word, so a summary of a shorter one frees nothing. Sent once before the first `WAITING` |
| `+PROXIMA_COMPACTED <before> <after>` | panel | The answer to `0x1a`, before the `WAITING` that follows: tokens in the chat before and after. The same number twice means that nothing changed: the chat is too short, the summary was interrupted or it failed |
| `+PROXIMA_ROUNDS_SUPPORTED` | panel | The agent reports each finished round with the marker below |
| `+PROXIMA_ROUND <round> <prompt> <cached> <prefill ms> <generated> <generation ms>` | panel | One piece of generated text ended: tokens in the prompt, tokens of it the model still had, time to read the others, tokens written and time to write them. A compaction can cut a round in two pieces; an interrupted prefill reports 0 tokens written. It always comes before the `WAITING` of its turn |
| `+PROXIMA_CHUNK <tokens>` | panel | The prefill chunk the session really uses, sent once before the first `WAITING` |
| `+PROXIMA_SAVED <sha1>` | panel | Native snapshot saved under that ID |
| `+PROXIMA_SAVING` | panel | A snapshot save started. It follows `WAITING`: the agent is ready, and a prompt sent now waits for the save |
| `+PROXIMA_PREFILL <done> <total> <tok/s>` | panel | Prompt processing progress: tokens processed, tokens to process and the current rate. Sent at most four times a second and when processing completes |
| `+PROXIMA_REREAD <done> <images> <tokens>` | panel | The session to restore has no saved state, so the agent reads it all again: images looked at so far, images in it and tokens in it. Sent at the start and after each image; `PREFILL` follows for the text |
| `+PROXIMA_SAVE_FAILED` | panel | Snapshot failed; details on the previous stderr line |
| `+PROXIMA_RESTORED` | panel | `PROXIMA_RESTORE_SHA` loaded |
| `+PROXIMA_RESTORE_FAILED` | panel | Restore failed; the panel falls back to a transcript excerpt |
| `+PROXIMA_APPROVAL <kind> <hex>` | panel | Permission request. `kind` matches `[a-z][a-z0-9.-]{0,47}`, the message is up to 255 UTF-8 bytes, hex-encoded |
| `+PROXIMA_WEB_APPROVAL` | panel | Legacy browser request without a message |

A request that gets no answer within 30 seconds is denied. Interrupting or stopping the turn also denies it. The only `kind` in use today is `browser.start`, which the panel allows at once in Full access, because the confirmation of that mode covers it.

### Environment

| Variable | Values | Effect |
| --- | --- | --- |
| `PROXIMA_SESSIONS` | `1` | Enables the panel extensions above |
| `PROXIMA_STEPS` | `1` | The panel answers `+PROXIMA_STEP`. Without it the agent never asks |
| `PROXIMA_MODE` | `read`, `plan`, `edit` | `read` and `plan` allow only the `read`, `more`, `list` and `search` tools |
| `PROXIMA_APPROVALS` | `1` or empty | Structured `+PROXIMA_APPROVAL` requests |
| `PROXIMA_WEB_APPROVAL` | `1` or empty | Allows browser approval in non-interactive mode |
| `PROXIMA_SNAPSHOT_CADENCE` | `1`, `3`, `0`, `-1` | Save every turn, every third turn, on stop only, never |
| `PROXIMA_RESTORE_SHA` | 40 hex or empty | Snapshot to restore before the first prompt |

The panel's **Full access** mode sends `PROXIMA_MODE=edit`. Only Full access enables approvals. Sandboxing is applied outside the agent; see [SECURITY.md](../SECURITY.md).

### Activity events

The panel-enabled agent writes events inline on stdout as `ESC ] 7770 ; <event> BEL`, so they stay in order with the reply text. Terminals ignore unknown OSC sequences. The extension keeps them in saved transcripts, so reopened chats show the same structure. The extension also writes a few events of its own into the reply, for what only it knows; the panel shows them as rows of the flow.

| Event | Meaning |
| --- | --- |
| `think` | Reasoning starts: sent with its first visible character, so a round that writes no reasoning sends neither `think` nor `/think` |
| `/think` | Reasoning ends |
| `think-tool` | The model wrote a tool call inside its reasoning; the agent hides it and does not run it |
| `loop` | The model was repeating a passage in its reasoning: DwarfStar closed the reasoning and the turn goes on |
| `loop-round` | Three rounds in a row had the same reasoning, calls and results: DwarfStar asked the model to change approach |
| `loop-stop` | The fourth round was the same too: the turn ends. The stock agent exits here; with the patch it waits for the next prompt |
| `run <n> <tool>` | The n-th tool call of the round starts executing |
| `done <n> b=<bytes> [measure]` | That tool call finished; its output was printed in between. `b` is the size of the result the model received. The measure is `err` for a tool error, followed by `why=<reason>` (the first line of the error, at most 48 bytes, which may contain spaces), `read=<first>-<last>` plus `part` for a partial read (read, more; a continued read also ends with `file=<name>`, at most 32 bytes, which may contain spaces), `entries=<n>` plus `more` when truncated (list), or `matches=<n>` (search). Older panels read only `done <n>` |
| `events` | Added by the extension at the start of a reply from an event-capable agent |
| `interrupted` | Added by the extension when a turn it interrupted ends, also before any output, and with the stock agent |
| `compacted [<before> <after>]` | Added by the extension when the engine's trace reports a compaction during a turn, once per compaction. The numbers are the tokens before and after a summary the user asked for, which has a reply of its own |
| `allowed <kind> [by=full\|session]` | Added by the extension when it allows a permission request: by Full access, by an earlier **Allow for this session**, or by your answer (`by=session` also when that answer was the session choice) |
| `denied <kind> [why=expired]` | Added by the extension when a permission request is denied, by you or because nobody answered within 30 seconds. A request that an interruption ended adds nothing: `interrupted` follows |

Tool calls are announced on stdout by lines starting with `🛠️ `, followed by their arguments, for example `edit` diffs as `- ` and `+ ` lines. The stock agent prints these lines too: the panel shows them as tool rows, but without events it cannot tell where a tool's output ends.

Mistral 5 Nano announces validated tool batches before execution. The panel also creates tool cards from run events alone, including older saved conversations. Copy, export and resumed excerpts exclude tool output. Image calls emit the same lifecycle events.

The companion accepts `--no-mtp` and `--no-ssd-streaming` to override flags supplied by custom launchers. DSpark uses the native `--dspark --mtp-model FILE` arguments.

### System prompt checkpoints

The stock agent keeps the system prompt it has read in one file, `~/.ds4/kvcache/sysprompt.kv`, and rewrites it whenever the model or the prompt changes. When `PROXIMA_SESSIONS` is set, the companion uses `sysprompt.proxima-<16 hex digits>.kv` instead, one for each model path and prompt text. A hit updates the file's time, and the extension keeps the six used last.

### What the companion keeps for chats with pictures

DwarfStar saves the pictures of a chat with Mistral 5 Nano, but not the state of the model, because the state alone does not say which pictures it holds. The companion keeps two more kinds of file in `~/.ds4/kvcache`:

| File | Content | Checked before use | Removed |
| --- | --- | --- | --- |
| `<sha>.proxima-state` | The state of the model for the chat saved as `<sha>.kv` | Format, size, and a digest of the model and vision files, of every token and of every picture | With the chat, or when the chat is saved again |
| `vision.proxima-<sha1>.emb` | What the encoder makes of one picture. The name covers the encoder's code, the model and vision files and the bytes of the picture | Format, size, checksum and finite values | After 30 days without use, or beyond 1 GB, least recently used first |

A file that is missing, incomplete or does not match is ignored: the chat is read again from its start, as before, and `+PROXIMA_REREAD` says so. Chats saved by earlier versions open the same way. Both files, and the saved text sessions, are written under a temporary name and renamed when complete, so an error or a full disk leaves the previous save as it was.

### Trace lines

With `PROXIMA_SESSIONS` set the companion writes a light trace: the lines named below, without the text of the prompts and with at most ten token lines a second. Totals do not depend on it: they come from `+PROXIMA_ROUND`. An agent without that marker is measured from its trace alone.


`src/context-usage.js` reads only the first 160 characters of each trace line. It matches the timestamp plus these events: `agent worker start ctx=`, `tokens label=initial_system_prompt|compacted_transcript`, `prefill tool_round=`, `prefill sync done`, `token index=`, `generation finished` and `compaction summary prefix=`. The trace is a debug format. If upstream changes it, the context ring and speed display stop updating. Chat is not affected.

## Known limits and direction

- Activity events separate reasoning, tool calls and tool output from the answer, but tool arguments are still the agent's display text, not structured data. Diffs come from workspace snapshots instead of edit events.
- Prompt framing by a quiet period and in-band control bytes work for one client, but neither is a general protocol.
- A structured JSON-RPC stream over stdio would remove both limits. The [Agent Client Protocol](https://agentclientprotocol.com) is the natural candidate. It would also let editors such as Zed and JetBrains IDEs drive `ds4-agent`. Because the patch is maintained outside upstream, every change to `ds4_agent.c` raises the cost of keeping it current. A structured mode is therefore not planned; the markers above stay the supported interface.

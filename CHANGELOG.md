# Changelog

## Unreleased

- Qwen's context window goes up to 256K tokens, its native length (192K and 256K in **Model settings**).
- Stopping a model no longer fails with “ds4-agent did not finish shutting down” when the engine takes a few seconds to free its memory, or when a command the model started in the background keeps running.
- The panel shows when the Mac overheats and macOS lowers CPU and GPU clocks (**Hot**, **Overheating**), and when Low Power Mode slows a turn. Hover **Ready** for the thermal state.
- The agent replies in the language you write in, and ends a finished task with a short summary of what it did, what it verified and what is left.
- Project instructions. A short `PROXIMA.md`, `AGENTS.md` or `CLAUDE.md` in the project root is read when the model starts and given to the agent for the whole session, so the agent keeps your conventions without being told twice; restart the model to pick up your edits. See `proxima.instructions` and `proxima.instructionsBytes`.
- **Commit the turn** in the changes bar runs `git add` and `git commit` for the files of the last turn only, using your prompt as the message and leaving your own staged work alone; a file the turn created that you then deleted is left out with a note. `/commit` does the same from the composer.
- `/compact` works in the composer and in **Session options**: the model restarts with a summary of the chat instead of the whole transcript, freeing context without losing the thread.
- Chat history can rename a chat with a title of its own, shown in the list and in the header, delete it, and **Export chat** saves the open transcript as a Markdown file.
- Keyboard shortcuts for **Open Chat**, **Attach Selection to Chat** and **Compact context**.
- **Session options → Choose model file** picks the GGUF file for the selected profile with the file picker instead of typing its name in **Model settings**.
- Optional `proxima.hideHomeFromAgent` limits the agent's file reads to the project, the runtime and model folders, temporary folders and `~/.ds4`, hiding the rest of your home folder.
- `npm run smoke` now works when run from a VS Code terminal, where `ELECTRON_RUN_AS_NODE` is set.
- **Rewind** in **Session options** (and `/rewind`) lists the turns of this chat and takes the files back to the start of any one of them: one restore per file, files a turn created go to the Trash, and **Restore files and cut the chat** also removes the messages of those turns. The old **Undo the turn** remains for the last turn alone.
- A permission request now offers **Allow for this session** (and **Allow Chrome for this session**): later requests of the same kind are answered for you until the model stops, with each automatic allowance written to **Diagnostics**.
- A file a reply mentions is no longer opened when it is larger than 8 MiB; the notice says so with the size, instead of the editor spending seconds on a log or a generated bundle.
- **Proxima: Set Session Mode** in the command palette switches the session mode without opening the panel's selector.
- `/compact` really restarts the model now: it was asking for the summary and reporting “Context compacted” without a restart, because a launch of the model that is already ready returns at once. The context is freed, and the summary is used up by that restart instead of replacing a later one.
- **Restore files and cut the chat**, **Clear chat** and deleting the current chat start the session again, so the model no longer answers as if the removed turns had happened. A rewind that could not restore a file keeps its turns on the stack, so saving the editor and rewinding again works; **Stop model** answers at once instead of waiting for a summary the model is still writing.
- Renaming a chat now changes the saved chat file too, so the title survives a restart; before it came back as the old one.
- `proxima.hideHomeFromAgent` keeps `~/.gitconfig` and `~/.gitignore_global` readable, so git still knows who is committing, and the home folder itself stays listable. The documents said a folder listing still worked everywhere in the home; it does not.
- **Commit the turn** matches a file name as written, so `[ab].js` no longer takes `a.js` with it; a `pre-commit` hook has minutes instead of fifteen seconds; and when the commit fails, the turn's files are taken back out of the index.

## 1.0.0

First release of Proxima, a local coding agent for DwarfStar in the secondary sidebar of Visual Studio Code.

- Chat with the native `ds4-agent` using Qwen3.8 Flash Next or DeepSeek V4 Flash. Context, prefill and expert-cache settings are kept per project.
- Sandboxed session modes. Read and Plan inspect the project, and **Implement plan** switches a Plan reply to Edit. Edit writes only inside the project and blocks the network. Full access needs your confirmation and approves Chrome per request. See [SECURITY.md](SECURITY.md).
- Turn changes. Git projects get complete, `.gitignore`-aware snapshots through a temporary index; other folders get a bounded scan.
  - A five-block diffstat for the turn and for each file, with exact counts on hover.
  - Review every change in one multi-diff editor.
  - **Keep** the turn, **Undo** it in one step or restore a single file.
- Live status at a glance: one row of icons, numbers and micrographics for the current step, turn time and generation speed with a sparkline, with details on hover. Steps form a timeline that folds into counters after the turn. The status bar shows the same activity.
- Prompt processing shows its progress, speed and estimated time left while the model reads files and long prompts.
- Tool rows say what came back: the lines read, the entries listed, the matches found, or why a call failed, in plain words.
- Turn metrics: duration, time to first output, tools used, tokens, context use, and prefill and generation speed.
- Engine health by exception: memory pressure, swap growth and throttling appear as yellow gauges only when they explain a slowdown. **Diagnostics** logs memory and SSD data for each turn.
- Replies with headings, lists, quotes, syntax-highlighted code blocks, links and file references that open in the editor.
  - Reasoning stays visible in its own block, which you can collapse. Tool calls are compact rows you can expand. A tool call the model wrote inside its reasoning, which the agent ignores, gets its own warning row.
  - **Copy reply** leaves out reasoning and tool output.
  - Dynamic rendering keeps long chats fast.
- Prompt recall, chat search and `@` project references. The chat history shows the date and time of each chat's last message.
- With the companion agent:
  - queued follow-ups;
  - interrupt and send;
  - native session snapshots to resume chats;
  - prompts submitted without the quiet-period delay;
  - **Ready** reported before the snapshot save.
- The agent runs at the highest disk I/O priority, so SSD expert streaming keeps its speed.
- **Get Started** walkthrough and **Proxima: Check Setup**. Check Setup verifies the executable, the companion features, shaders, models and free disk space.
- Notifications when a long turn ends or the agent asks for permission while VS Code is in the background.
- On-device dictation in English and Italian, using SpeechAnalyzer on macOS 26 and later.
- English and Italian interface, including commands and settings, with screen reader announcements.
- The companion agent patch is documented in [docs/protocol.md](docs/protocol.md) and checked weekly against the latest DwarfStar revision.

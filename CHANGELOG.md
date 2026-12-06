# Changelog

## Unreleased

- Qwen's context window goes up to 256K tokens, its native length (192K and 256K in **Model settings**).
- Stopping a model no longer fails with “ds4-agent did not finish shutting down” when the engine takes a few seconds to free its memory, or when a command the model started in the background keeps running.
- The panel shows when the Mac overheats and macOS lowers CPU and GPU clocks (**Hot**, **Overheating**), and when Low Power Mode slows a turn. Hover **Ready** for the thermal state.
- The agent replies in the language you write in, and ends a finished task with a short summary of what it did, what it verified and what is left.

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

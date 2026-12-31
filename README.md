<h1 align="center"><img src="media/icon.png" alt="" width="72"><br>Proxima</h1>

<p align="center"><img src="media/hero.png" alt="Proxima in VS Code: the multi-diff editor shows the three files changed in one turn, and the Proxima panel shows the steps of the turn, the reply, the changed files and the engine status" width="880"></p>

<p align="center"><strong>Run a coding agent entirely on your Mac.</strong><br>
Proxima is a local AI coding agent for VS Code. It runs DeepSeek V4 Flash, Qwen3.8 Flash Next and Mistral 5 Nano offline on Apple silicon through DwarfStar. You get a sandboxed agent, changes you can review and live engine metrics. You need no account and no API key, and the model works on your machine only.</p>

<p align="center">
<a href="https://github.com/GiuseppeScottoLavina/proxima-code/actions/workflows/check.yml"><img alt="Check" src="https://github.com/GiuseppeScottoLavina/proxima-code/actions/workflows/check.yml/badge.svg"></a>
<a href="https://github.com/GiuseppeScottoLavina/proxima-code/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/GiuseppeScottoLavina/proxima-code?label=release&color=ff7a45"></a>
<img alt="Platform: macOS on Apple silicon" src="https://img.shields.io/badge/macOS-Apple%20silicon-111?logo=apple">
<img alt="VS Code 1.147 or newer" src="https://img.shields.io/badge/VS%20Code-1.147%2B-0078d4">
<a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-8e2a6b"></a>
</p>

<p align="center"><a href="#install">Install</a> · <a href="docs/quickstart.md">Quick start</a> · <a href="docs/manual.md">Manual</a> · <a href="SECURITY.md">Security</a> · <a href="CHANGELOG.md">Changelog</a></p>

## Why Proxima

- **Fully local.** The model runs on your Mac with Metal. Neither your prompts nor your code go to a cloud model. The agent itself reaches the network only in **Full access**.
- **Sandboxed by default.** In Edit mode the agent writes only inside your project and has no network access. Wider access is a deliberate choice you confirm.
- **Every change reviewable.** Each turn ends with the files it changed and the lines it added and removed. Review them in one multi-diff editor, then keep them, undo the whole turn or restore a single file.
- **Built for large local models.** DeepSeek V4 Flash streams its experts from the SSD, while Qwen3.8 Flash Next and Mistral 5 Nano write faster with multi-token prediction. Nano also accepts images with its embedded vision encoder. Proxima starts the agent at top disk priority and shows the memory, SSD and speed signals that explain a slowdown.

## Four modes, one sandbox

| Mode | Use it to | What the agent can do |
| --- | --- | --- |
| **Read** | Ask about the code | Read-only tools, no network |
| **Plan** | Get a plan to review first | Same as Read. **Implement plan** then switches to Edit and carries it out |
| **Edit** (default) | Let the agent change the project | All tools. Writes only inside the project, temporary folders and `~/.ds4`, no network |
| **Full access** | Use the network, a browser or files elsewhere | Everything your account can do, Chrome included, after you confirm and until the model stops |

The [security model](SECURITY.md) lists every limit. Read and Plan need the [companion agent](docs/manual.md#enable-cancellation-of-a-single-turn).

## Three model profiles

| Profile | Strength | Default setup |
| --- | --- | --- |
| **DeepSeek V4 Flash** | The larger model, for harder tasks | Streams experts from the SSD with a 32 GiB cache in memory. 64K context |
| **Qwen3.8 Flash Next** | The faster one | Fully in memory, with multi-token prediction. 32K context; image input is a switch |
| **Mistral 5 Nano** | Vision and agentic coding | Embedded vision and multi-token prediction. 128K context; balanced 64 GB GGUF |

Context, prefill, expert cache and the other settings are kept per project in **Model settings**, grouped as **Context**, **Memory** and **Performance**, with a switch for every on/off choice. Closing the dialog with unsaved changes asks before discarding them.

**Multi-token prediction (MTP)** in Model settings enables embedded speculation for Qwen3.8 Flash Next and Mistral 5 Nano. The **DSpark speculative decoding** switch for DeepSeek uses a separate, matching support GGUF configured by `proxima.deepseekDsparkModel` (absolute path or relative to Models Directory). MTP is on by default for both; DSpark is off. They apply at the next launch, including the native terminal. Custom launchers must forward the arguments and use the updated companion for `--no-mtp` and `--no-ssd-streaming`.

For DeepSeek V4 Flash 0731, run `./download_model.sh ds4f-dspark` in the DwarfStar checkout. The default support filename is `DeepSeek-V4-Flash-DSpark-support-0731.gguf`. This model requires fully resident target weights when DSpark is enabled. Turn off **SSD streaming** only on a Mac with enough RAM for both GGUF files and runtime state. DeepSeek V4.1 Flash supports DSpark with SSD streaming and requires its own compatible support GGUF. See [DwarfStar speculative decoding](https://github.com/antirez/ds4/blob/18495dccf94a1f15c5e3442437dcfc01f1649859/docs/SPECULATIVE_DECODING.md).


## Features

**Conversation.** Replies stream with the prompt pinned above them and syntax-highlighted code. File references such as `src/app.js:42` open in the editor. Type `@` to reference project files. Prompt recall, chat search and history are kept per project. Copy a reply without its tool output, or send the last prompt again. Paste a screenshot or drag files in: they ride along with the message. Nano opens the images it is given, and so does Qwen with **Image input** on.

**Live status at a glance.** One row of icons, numbers and word-sized graphics shows what the agent is doing, the time in the step and the turn, and generation speed with a sparkline. Details appear on hover. A star follows the active step along the timeline. Commands and diffs have their own boxes, and a context ring shows how much of the window is in use.

**Engine health, when it matters.** Memory, swap, throttling and heat stay out of sight until they explain a slowdown, then appear as yellow gauges. SSD reads show while DeepSeek streams its experts.

**Workflow.** Queue messages while the agent works: they wait at the end of the chat, and until the model takes them you can edit them, delete them or send them at once. Resume chats from native snapshots without prefilling the context again. When the diff looks right, **Commit the turn** runs `git add` and `git commit` for exactly the files the turn touched. Went wrong further back? **Rewind** takes the files — and optionally the chat — back to the start of any turn. Compaction is automatic: near the limit the agent summarizes the older turns itself, without a restart and keeping your queued prompts. Proxima notifies you when a long turn ends or the agent asks for permission while you work elsewhere; **Allow for this session** stops the same question coming back.

**Project instructions.** Put your conventions in a short `PROXIMA.md` (or `AGENTS.md`) in the project root: Proxima reads it when the model starts and hands it to the agent for the whole session, so you never have to repeat that a file needs a header or that tests run with `npm test`. Restart the model to pick up your edits.

**Everyday comfort.** Long replies stay fast with dynamic rendering. Rename, delete or export a chat to Markdown. Keyboard shortcuts open the chat and attach the selection. On macOS 26 and later dictation runs on the device, in English or Italian, with voice commands. The interface is in English and Italian, and screen readers announce when a reply completes.

## Requirements

- A Mac with Apple silicon and enough unified memory for your model. SSD expert streaming lets DeepSeek V4 Flash run on 64 GB.
- Visual Studio Code desktop 1.147 or newer.
- A Metal build of [DwarfStar](https://github.com/antirez/ds4) (`ds4-agent`) and a compatible GGUF model.

## Install

1. Download `proxima-code-<version>.vsix` from the [latest release](https://github.com/GiuseppeScottoLavina/proxima-code/releases/latest) and install it:

   ```sh
   code --install-extension proxima-code-1.6.0.vsix
   ```

   To build it yourself, install Python 3.9+ and the Xcode Command Line Tools, then run `code --install-extension "$(python3 scripts/package.py)"` in this repository.

2. Open a trusted local folder. The **Get Started** walkthrough opens on first launch. You can also run **Proxima: Configure Paths** and set your paths in **User** settings:

   ```json
   {
     "proxima.agentPath": "~/src/ds4/ds4-agent",
     "proxima.modelsDirectory": "~/Models",
     "proxima.qwenModel": "qwen/my-qwen.gguf",
     "proxima.deepseekModel": "deepseek/my-deepseek.gguf",
     "proxima.mistralModel": "NemoChonk-Nano-95B-A7B-Preview-Q8_0-MXFP4-Q2_K.gguf"
   }
   ```

   Only the profile you start needs a model file. Mistral 5 Nano's default is the balanced 64 GB GGUF. If the executable lives outside the engine checkout, set `proxima.engineDirectory` to the folder containing `metal/`.

3. Run **Proxima: Check Setup**. It verifies the executable, shaders, models and free disk space, and opens the setting to fix.
4. Run **Proxima: Open Chat**, choose the profile under the message and send your first prompt: Proxima starts the model.

The stock `ds4-agent` runs the chat. Build the [companion agent](docs/manual.md#enable-cancellation-of-a-single-turn) for:
- Read and Plan modes;
- interrupting a single turn and queueing follow-ups;
- native session snapshots;
- permission requests.

## Documentation

- [Quick start](docs/quickstart.md): your first chat in four steps
- [User manual](docs/manual.md): configuration, session modes, controls, storage and troubleshooting
- [Security model](SECURITY.md): what each mode allows and how the sandbox enforces it
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md) and the [panel protocol](docs/protocol.md)

## Credits and license

Proxima is an independent project. It runs on DwarfStar, Salvatore Sanfilippo's inference engine, but is not affiliated with or endorsed by the DwarfStar project.

The name and the mark refer to Proxima Centauri, the nearest star to the Sun: a red dwarf with a planet in orbit, like a local agent running close to you.

The extension source and artwork are MIT-licensed. The companion agent patch and binary include DwarfStar code under its MIT license. Model weights have their own licenses. See the [license](LICENSE) and the [DwarfStar license notice](licenses/ds4-MIT.txt).

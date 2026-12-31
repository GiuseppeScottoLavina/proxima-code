# Proxima user manual

## Configure the runtime

On first launch the **Get Started** walkthrough guides you through the setup; reopen it with **Proxima: Get Started**. Run **Proxima: Check Setup** at any time: it checks the Mac, the sandbox, the executable and its companion features, the Metal shaders, each model file and free disk space, and opens the setting to fix for each problem. The results also go to **Diagnostics**.

Open the Command Palette and run **Proxima: Configure Paths**. Set runtime paths in **User** settings. Panel preferences can also be set per workspace. Paths may contain spaces. Enter paths without shell quotes. A leading `~/` expands to your home directory.

| Setting under `proxima` | What to enter |
| --- | --- |
| `agentPath` | Absolute path to the executable, usually `ds4-agent`. The panel-enabled binary also works here. |
| `engineDirectory` | Directory containing `metal/*.metal`. Defaults to the executable’s directory. |
| `modelsDirectory` | Base directory for relative model filenames. Required only when a selected profile uses a relative GGUF path. |
| `qwenModel`, `deepseekModel`, `mistralModel` | Exact GGUF file for each profile. Nested directories and absolute paths are supported. Mistral defaults to `NemoChonk-Nano-95B-A7B-Preview-Q8_0-MXFP4-Q2_K.gguf`. |
| `deepseekDsparkModel` | Optional matching DSpark support GGUF. Defaults to `DeepSeek-V4-Flash-DSpark-support-0731.gguf` and is resolved only when DSpark is enabled. |
| `qwenVisionModel` | Optional GGUF file with the vision encoder that lets Qwen open an image, used when **Image input** is on in Model settings. Left empty, Proxima looks for `mmproj-Qwen3.8-Flash-Next-Q8_0.gguf` in the models folder and beside the model file, and starts without vision when it finds nothing. Mistral 5 Nano includes its vision encoder in the model GGUF; DeepSeek V4 Flash has no vision. |
| `launcherDirectory` | Advanced alternative when `agentPath` is empty. Supply executable scripts named `agent-qwen`, `agent-deepseek` and `agent-mistral`. Scripts own model paths, shaders and baseline flags. |
| `language` | Panel language. **Auto** follows the VS Code display language for English and Italian and falls back to English. Use **Session options (…) → Language** to change the panel immediately between turns. Reload the window after editing the setting directly. |
| `dynamicRendering` | On by default. Unloads completed reply blocks away from the viewport and restores them from a temporary disk cache when you scroll. |
| `maxResponseCharacters` | Maximum characters shown per assistant response. Defaults to `0` (unlimited). Changes apply to the open chat and to saved chats when viewed. |
| `diffMode` | `full` (default) compares text files around each turn. `off` skips the comparison. |
| `nativeSnapshotFrequency` | Save every turn (default), every three turns, on graceful stop, or never. Applied at the next model launch. Requires the panel-enabled binary. |
| `autoOpenDiff` | Open the diff automatically when the turn changes exactly one text file. |
| `notifyWhenDone` | On by default. Notify when a turn longer than 15 seconds ends, or the agent asks for permission, while VS Code is in the background. |

Both the chat and the native terminal use the selected project as their working directory. In a multi-root workspace, the extension uses the active editor’s folder when there is one and otherwise asks you to choose. The Qwen custom launcher receives `--fast-code`; all custom launchers must forward appended arguments. Direct mode passes arguments to the executable without shell interpolation.

## Model profiles and memory

| Profile | Configured executable defaults |
| --- | --- |
| Qwen3.8 Flash Next | Metal, 32,768 tokens, prefill 512, temperature 0, MTP enabled, image input disabled, SSD streaming disabled |
| DeepSeek V4 Flash | Metal, 65,536 tokens, prefill 2,048, SSD streaming, 32 GiB expert cache |
| Mistral 5 Nano | Metal, 131,072 tokens, automatic prefill (2,048 in memory), embedded vision, MTP enabled, SSD streaming disabled |

The model name under the message opens the choices made most often: the profile, how much it reasons, MTP and, for Qwen, images. See [The composer](#the-composer). All the others are in **Model settings**, where **Profile to configure** is the profile you want to edit. To apply what you save there in the open chat, stop the profile and start it again. **Restart** starts a fresh chat. **Restore defaults** brings back the profile’s initial values; save to keep them. The settings are grouped as **Context** (the context window), **Memory** (SSD streaming, the expert cache and, for Qwen, image input) and **Performance** (the reasoning effort, MTP or DSpark, the prefill chunk and GPU power); every on/off choice is a switch. **Save** is available only when something changed, and closing the dialog with unsaved changes asks before discarding them.


**Multi-token prediction (MTP)** in Model settings enables embedded speculation for Qwen3.8 Flash Next and Mistral 5 Nano. The **DSpark speculative decoding** switch for DeepSeek uses a separate, matching support GGUF configured by `proxima.deepseekDsparkModel` (absolute path or relative to Models Directory). MTP is on by default for both, where it writes faster with the model in memory. With SSD streaming turn it off for Qwen: it gains little there and reads prompts slower. DSpark is off. They apply at the next launch, including the native terminal. Custom launchers must forward the arguments and use the updated companion for `--no-mtp` and `--no-ssd-streaming`.

For DeepSeek V4 Flash 0731, run `./download_model.sh ds4f-dspark` in the DwarfStar checkout. The default support filename is `DeepSeek-V4-Flash-DSpark-support-0731.gguf`. This model requires fully resident target weights when DSpark is enabled. Turn off **SSD streaming** only on a Mac with enough RAM for both GGUF files and runtime state. DeepSeek V4.1 Flash supports DSpark with SSD streaming and requires its own compatible support GGUF. See [DwarfStar speculative decoding](https://github.com/antirez/ds4/blob/18495dccf94a1f15c5e3442437dcfc01f1649859/docs/SPECULATIVE_DECODING.md).

**Reasoning effort**, for Qwen and Mistral, says how long the model may reason before it acts. **Low** answers sooner and is the default for Mistral 5 Nano, which passed as many checks with it as with High on our coding tasks, in less time. **High** is the default for Qwen. **Max**, for Mistral only, reasons longer on hard tasks. It applies at the next launch; a chat resumed from its native session keeps the effort it started with.

Qwen and Mistral support optional SSD streaming: turn on **SSD streaming**, then choose **Expert cache in RAM**, automatic or an explicit budget. Streaming reads expert weights from disk and keeps an expert cache in RAM. The active context still needs unified memory. Available RAM, quantization, model support and other running apps decide which context sizes fit. When the whole model fits, leave streaming off: on a 64 GB M1 Max, the balanced Mistral 5 Nano file with a 131,072-token context and MTP wrote 29 tokens per second fully in memory and 21 with a 32 GB expert cache, and read prompts about twice as fast. Turn it on when you need that memory for other apps.

## Session modes

Choose the mode under the message, press **Shift+Tab** in the message to go through Read, Plan and Edit, or run **Proxima: Set Session Mode** from the command palette, which lists the four modes. Each mode runs the agent in a macOS sandbox. VS Code always asks before **Full access**; from the command palette it asks for Edit too. Changing mode restarts a running model, tries to restore its native snapshot and never submits a prompt for you.

| Mode | Use it to | What the agent can do |
| --- | --- | --- |
| **Read** | Ask questions about the code | Read-only tools. No writes outside temporary folders and `~/.ds4`, no network |
| **Plan** | Get an implementation plan to review | Same limits as Read; the prompt asks for a plan and waits for approval |
| **Edit** (default) | Let the agent change the project | All tools. Writes only inside the project, temporary folders and `~/.ds4`, no network |
| **Full access** | Tasks that need the network, the browser or files outside the project | Everything your account can do, Chrome included, once you confirm the mode and until the model stops |

Full access lasts as long as the model you gave it to, through the restarts Proxima makes by itself. When you stop the model, when it fails or when you reload the window, the mode of before comes back. Chosen with the model off, it is for the next start.

After a reply in Plan mode, **Implement plan** switches to Edit (with the usual confirmation), restores the session and asks the agent to carry out the plan.

Read and Plan require the panel-enabled binary. In Edit, commands that need the network or write elsewhere fail with “Operation not permitted”. In Edit the agent does not touch the files other programs take orders from: the config and hooks of `.git`, `.vscode`, `.idea`, `.cursor`, `.claude`, `.codex`, `.mcp.json` and `*.code-workspace`. So `git init` and `git config` fail there, while commits, branches and merges work, and the agent cannot open applications. Switch to Full access for those steps. Proxima tells the agent which mode it runs in and what the sandbox blocks, so the model reports a blocked connection as the sandbox, not as a network outage, and asks you to switch mode instead of retrying. The [security model](../SECURITY.md) lists every limit.

By default the agent may read any file your account can open, except the usual places of keys, tokens and browser data, which only Full access reads. The [security model](../SECURITY.md#what-the-agent-can-read) lists them. **proxima.hideHomeFromAgent** narrows that: file reads are then limited to the project, the runtime and model folders, temporary folders, `~/.ds4` and the git files `~/.gitconfig` and `~/.gitignore_global`, while the rest of your home folder stays invisible to the agent. Names and metadata still work and the home folder itself can still be listed, so the agent sees a missing file rather than a permission error; a folder deeper in the home answers “Operation not permitted” when listed. In Full access the network and the other freedoms are unchanged; only file contents are hidden.

Tools you installed inside your home folder are hidden with the rest of it: a Node from `~/.nvm`, a Python from `~/.pyenv` or an npm global under `~/.npm-global` will not be found, and the command fails as if the tool were not installed. Keep the setting off, or put those folders somewhere else, when the project's toolchain lives in your home folder.

### Permission requests

Confirming Full access also lets the agent start its Chrome research browser, so a web search does not stop to ask, even while you are away; **Diagnostics** logs each start it allowed. Chrome is the only thing the agent asks about today. Any other request type shows the native question with **Allow** or **Deny**. Choose the **… for this session** option and the same kind of request is answered for you until the model stops — the log shows what was allowed automatically, and a new model run asks again. Dismissing the request, waiting 30 seconds or stopping the turn denies it; when the 30 seconds run out, a message says that the request was denied and that the agent went on without it. The agent keeps Chrome open after the session ends; close its window when you are done. With a stock agent, use **New native terminal** for interactive approval.

### Project instructions

Proxima reads a short instruction file from the project root and sends it with every new session, so the agent follows your project's conventions without being told twice. In **auto** (the default) it uses `PROXIMA.md` or, if there is none, `AGENTS.md`. Set **proxima.instructions** to `off` to ignore them, or to one relative path to always use that file, for example `CLAUDE.md` or `AGENT.md`; a named file that does not exist is reported when the model starts. **proxima.instructionsBytes** caps how much is sent (default 8,192 bytes, cut on a line boundary and marked as truncated in the prompt). **Diagnostics** logs the file it picked and how many bytes went in. Nothing is written to the project, and restarting the model picks up your edits. The native terminal has its own prompt, so instructions apply to the panel chat.

## Conversation controls

| Key or action | Effect |
| --- | --- |
| Enter | Send. While a turn runs, put the message in the [queue](#messages-written-during-a-turn) |
| Shift+Enter | New line |
| ↑ on the first line, ↓ on the last line | Recall submitted prompts. Moving past the newest restores your draft |
| `Cmd+Alt+O` | Open Proxima and focus the composer |
| `Cmd+Alt+A` | Attach the editor selection to the chat |
| `@` followed by part of a path | Suggest project files and folders. ↑/↓ choose, Enter or Tab insert |
| Paste, or `Ctrl+V` | Attach the files on the clipboard. A paste of only text stays a paste of text |
| Drop | Attach files from the Finder. From the Explorer or an editor tab, hold Shift while you drop |
| **+** | Attach local file references |
| **Queue message**, or Enter during a turn | Put the message in the [queue](#messages-written-during-a-turn): the model gets it after the tool it is using, or when the turn ends |
| **Interrupt and send**, or `Cmd+Enter` during a turn | Interrupt the current turn, then submit the message, before the others in the queue |
| Shift+Tab | Go through Read, Plan and Edit. The model restarts once, after the last press |
| Stop (■, while a turn runs) | Cancel the turn at the next native polling point, keeping the model loaded. **Proxima: Interrupt Turn** in the palette runs the same action |
| **▶** and **⏻** beside the model | Start the selected model, or stop the loaded one and free its memory. While a turn runs, ⏻ stops the turn first, so the session is saved with what was done, and then the model. It waits up to 15 seconds for the turn; **… → Stop model**, pressed meanwhile, does not wait |
| **… → Rewind** | Take the files back to the start of any turn in this chat |
| **… → Export chat** | Save the open transcript as a Markdown file |
| **… → Choose model file** | Pick the profile's GGUF file with a file picker; start the model again to use it |
| Dot before the model name | Grey stopped, blue loading, green ready, yellow under memory pressure, throttled or hot |

The **…** menu (**Session options**) shows the model's state as its title; hover it for the project folder. Its actions go from what a session uses most to what it needs once: **Chat** (search, attach, rewind, export), **Model** (stop and restart while one is loaded, choose the file, new native terminal), **Preferences** (language) and **Diagnostics** (status, the diagnostics log, check setup). In a panel of usual height it fits without scrolling.

The editor command **Attach Selection to Chat** inserts the active selection. A `@` reference is included in the prompt for the agent to read on demand. The search respects VS Code file exclusions and uses a bounded project index.

### The composer

Everything about a message is in one box: the text, and a row under it. On the left of the row are the files to attach, the commands, the session mode and the model with its reasoning effort, with the button that starts it (**▶**) or stops it (**⏻**). On the right are the context gauge, dictation and Send. The mode, the model and the gauge open a menu over the box, so the text you are writing stays in view. In a narrow panel the row shortens the names first, and then leaves out what the menus and `/` also reach.

- **Mode** lists the four modes with what each allows.
- **Model** lists the profiles with their context and the speed measured on your Mac over the last five replies long enough to tell. A change says what it costs before you apply it. With the model stopped, a choice is saved at once. With the model running, **From the next chat** only saves it. **Apply now** restarts the model and keeps the chat. A chat keeps the reasoning effort it began with, so a new effort offers **New chat now**. Another profile starts in a new chat, and the open one stays in the history. On a Mac with 64 GB or less, **Images** for Qwen also turns on SSD streaming and turns off MTP, since the encoder does not fit beside the weights.
- **Context** shows the tokens in use. The agent summarizes the older turns by itself when the context is full. **Summarize now** does it earlier, for example before a new task in the same chat. It takes a minute or more, since the model writes the summary and then reads it, and the button is on once the chat is long enough to gain from it: about 32,000 tokens with Mistral 5 Nano and its default context. The messages stay in the panel, the model keeps their summary. **Stop** leaves the chat as it was, but the model has to read it again with your next message. A message written meanwhile is sent when the summary ends.

Send works with the model stopped too: it starts the model and sends the message when it is ready. Press the button again, or go on writing, to keep the message in the composer.

### Messages written during a turn

While the model works, Enter puts the message in the queue. It is already at the end of the chat, with a dashed edge and the word **Queued** beside it: it is still yours, and the model has not seen it. Put the pointer on it, or reach it with Tab, and the word gives its place to the buttons.

- **Edit** takes a message back to the box, with its attachments. When you queue it again it returns to its place. With an empty box, ↑ takes back the last one.
- **Remove from the queue** deletes it. If that was a mistake, ↑ finds it among the prompts you sent.
- The arrow, beside the last message, interrupts the turn and sends everything that waits. To send one message before the others, write it and press `Cmd+Enter`.

If you scroll up while the model works, **Back to activity** says how many messages are queued.

The queue leaves together at the first useful moment: after the tools the model is using, before it goes on, or when the turn ends. A message then loses its dashed edge and stays in the chat at the point where the model got it. A command such as `/clear` waits for the end of the turn and runs alone, so what you queue after it is for the new chat.

**■** stops the queue with the turn. So do stopping the model, an error, opening another chat and closing VS Code. The messages stay in the chat, **Paused**, until you press **Resume** under them, which also starts the model if it is off. A message you write after the stop is not paused.

With an agent built before this version, the queue leaves when a tool starts instead, once for each turn, and an interruption just after that can lose it. With the stock agent it leaves when the turn ends.

### Commands in the composer

Type `/`, or press the **/** button. The list searches the names and what the commands do. Enter runs the marked command, Tab only completes its name. The button also works over a message you are writing, and leaves it as it is.

| Command | Effect |
| --- | --- |
| `/status` | Show model, phase, PID and project. **Details** writes the settings in use, the last turn and the memory to the diagnostics log |
| `/diff` | Choose a changed file from the last turn, or review all changes |
| `/file` | Attach files from your Mac |
| `/model`, `/mode`, `/context` | Open that menu. `/think` and `/power` open the one of the model |
| `/history` | Open the chat history |
| `/compact` | Summarize the older turns now, to free the context |
| `/commit` | Commit the files from the last turn, using the prompt as the message |
| `/rewind` | Take the files back to the start of any turn in this chat |
| `/clear`, `/new` | Start an empty chat; the model forgets the one before and stays loaded |
| `/reset` | Restart the model with a fresh chat |
| `/help` | List these commands, and run the one you pick. During a reply too: the list is not part of the chat |

The commands are the same with the three models. A word that starts with `/` and is not a command gets a notice, and the model does not receive it. `/save` is not needed, because Proxima saves the chat and its session by itself. `/steer`, `/strip` and the other native commands need the terminal interface: choose **New native terminal**. There, `/connect` sends the conversation to a remote model: Edit mode blocks it, and the panel never uses it.

**/clear**, like **New chat**, ends with an empty chat, and the model forgets the one before. With the companion agent the model stays loaded; it starts again when its settings, the session mode or the project instructions have changed since it was started, and with an older agent. **/reset** always starts it again. **/clear** asks before it stops a turn that is still running, and changes nothing when you refuse.

### Live status

A single row above the composer shows what the agent is doing, with icons and numbers instead of sentences. The first item names the current step and its time. The clock shows the whole turn, the bolt the speed of the last two seconds with a sparkline of the last thirty, one point for each second of writing. Hover an item, or focus the row, for the full details: context, prompt and cached tokens, prefill speed, generated tokens and tool round. The steps are:

| Status | Meaning |
| --- | --- |
| Starting … | The model is loading: the current stage, the elapsed time and what was read from the SSD. In an empty chat a star lights as each stage ends. Hover for the engine's latest message |
| Reading your request | Prefill of your prompt. With the companion agent, a progress bar shows the share processed, the rate in tokens per second and the time left; hover for the token counts |
| Thinking | The model is reasoning. The reasoning appears in a **Reasoning** block that stays open after the turn; click its header to collapse it |
| Preparing, Running, Editing, Reading, Searching, Consulting | A tool call is being written, then executed. The row names the file, command or page, for example **Running** `npm test` |
| Reading the results | The model processes the output of the tools it ran, with the same progress bar, rate and time left |
| Writing the reply | The answer is streaming, with generation speed |
| Making room in the context | The agent is summarizing older context on its own, to free space |
| Checking the changed files | The turn ended and the panel compares the project. Shown when it takes more than half a second |
| Stopping the turn | You interrupted it and the agent is closing the step it was on |
| Opening a new chat | The model goes back to an empty session without loading again |
| Saving session | The native snapshot is being written. Shown when it takes more than half a second. The agent is already ready; a prompt sent now starts after the save |

Proxima starts the agent at the highest disk I/O priority, and sends each prompt with an explicit end so the agent starts at once. If macOS still runs the agent at background priority, for example in Low Power Mode, the status shows **Agent throttled by macOS** and **Diagnostics** reports the share of CPU time affected.

Memory appears only when it explains a slowdown. With memory pressure, a yellow gauge shows the agent's memory against the Mac's RAM; large swap growth and throttling get their own yellow items. During a turn, **Warming up** says that the Mac is slightly warm: the GPU clock can already be falling, and the writing speed with it. When the thermal state becomes serious or critical, a yellow **Hot** or **Overheating** item takes its place, and Low Power Mode gets one during a turn: both slow generation. Lowering **GPU power** in **Model settings** keeps the Mac cooler, but reading and writing get slower, also on a Mac that is already hot. Generation slows down until memory is freed: close other apps, or lower the context or the expert cache in **Model settings**. While the agent reads weights from the SSD, the row shows the read rate. In normal conditions, hover **Ready** to see memory use and the thermal state. While a model loads, the progress shows how much it has read from the SSD.

Scroll up during a turn to pause automatic scrolling. **Back to activity** returns to the latest output and resumes following it. Completed steps dim slightly while the agent writes. Hover a row or focus it with the keyboard to read it at full contrast. The recap under the reply shows elapsed time and the file comparison for the turn when available. It marks partial comparisons and interrupted turns. These recaps are local to the live session. In a turn of two seconds or more, a small bar shows where the time went: reading, writing and tools. Hover it, or reach it with Tab, for the times, the writing speed and the share of the chat the model still had in memory.

When a turn with four or more tool calls ends, its steps fold into one row that counts reads, edits, commands and errors. Select the row to open or close them. The steps stay open if you scrolled up, opened one of them or selected text in it, if you interrupted the turn, and if it ended without an answer. A search result inside folded steps opens them.

Edit counts describe the displayed patch. The review list and recap use the workspace comparison, so repeated edits to a file can give different totals. Proxima highlights changed words in adjacent removed and added lines and keeps the full line tint for large comparisons. Code blocks use the language and file name supplied in the Markdown fence. Use the numbered list button to toggle line numbers for that block. Copying the block leaves the numbers out. A check mark confirms the copy.

In light and dark themes, a star follows the active step. A successful tool briefly lights up green and an error leaves a red diamond on the timeline. The composer glows during a turn. Its brightness increases with the latest measured generation speed, up to 40 tok/s. The sparkline and number continue to show the measured speed above that point. Reduce Motion keeps the star still. High-contrast themes keep their own colours and dots.

Each step appears in the reply as a timeline row: an icon for its kind (blue eye for reads, yellow pencil for edits, terminal for commands, purple globe for web searches and pages), the file or command, its duration and ✓ when done. Hover a row for the full tool call. Reads, lists and searches show their result only to the model, so their rows, like a round without reasoning, do not expand. With the companion agent they show what the model received instead: the lines read (and whether the read was partial; a continued read shows **Continue reading**, the file and the line range), the entries listed or the matches found, or an error with its reason, such as a Chrome start you did not allow in time. Hover a row for the size of the result sent to the model. A command shows in a box, highlighted as shell, with the first two lines of its output under it; expand the row to see the output in a box of limited height. When there is more, **Show more** opens the whole output in place and **Open in editor** puts it in an editor tab, where you can search and copy it. Reasoning appears in a card; when it runs long, the finished card shows its first lines and **Show more** opens the rest. An `edit` row opens on its diff, the lines it removed and added tinted red and green. Every step keeps its row on the line of the turn, with a marker that shows its state: running, waiting, done, done with errors, interrupted, ignored, or grey when the agent does not say. If the model writes a tool call inside its reasoning, the agent ignores it and a yellow row says so, with the time it cost. After the turn, the row shows **Ready**, the duration, time to first output, tools used and tokens generated. The context ring turns yellow at 70% and red at 90%. The status bar shows the same activity. **Diagnostics** logs the duration of each tool, each session save and each turn.

Reasoning blocks, separate tool output and the save status need the panel-enabled agent. With the stock agent the panel still shows tool rows, loading progress, timings and speed.

### Replies

A prompt stays pinned while you read its reply. Replies render headings, lists, quotes, syntax-highlighted code blocks with a copy button, bold, italics, links and table rows. Select a file reference such as `src/app.js:42` to open it at that line. Links open only regular files inside the open workspace folders.

Below each reply with an answer, **Copy reply** copies it without reasoning and tool output; a reply made only of tool calls has nothing to copy, so it shows only **Send the last prompt again**. On the latest reply, **Send the last prompt again** resubmits your prompt, for example after an interruption. Screen readers announce when a reply completes.

The context ring shows the last native token count. A chat you reopen shows the count its saved native session was left with, before the model runs again; the hover says it is the saved value, and the engine's own measurements take over with the first prefill. Decode speed appears when the trace has enough samples. **Ready** means the model can take another prompt.

Compaction is automatic: when the context gets close to the window, the agent summarizes the older turns itself, without a restart and keeping the prompts you had queued. The row shows **Compacting context** while it does. There is no command for it in the panel; the engine decides when it is needed.

### Images and files

A screenshot in the clipboard and a file you drag into the panel become attachments of the message you are writing. A paste that carries files attaches all of them; a paste of only text is pasted as text, so `Cmd+Z` still undoes what you typed. Cells copied out of Excel or a paragraph out of Word arrive as text *and* as a picture of that text, and the text is what you asked for, so Proxima pastes it and drops the picture, unless the copied markup holds an image of its own. On the Mac `Ctrl+V` is not the paste key, so the panel binds it to the editor's paste command and takes the files from the `paste` event that follows. Pasting works with the model stopped and while a turn is running.

A drop lands on the whole panel. One that comes from the Explorer or from an editor carries the paths it already has, so the file is read where it lies and nothing is copied; one that comes from the Finder carries bytes, which are written into a folder of the extension's own storage. An image the model could not open as it stands — a HEIC, a GIF, a WebP or a TIFF, or a picture larger than `view_image` can open — becomes a converted copy in that folder instead, whether it arrived as a path or as bytes, and the original is never touched. A file that is not an image is never copied, and a copy of an image, at most 960 pixels on its long side, is kept for the panel, because the webview may only read the extension's own folders. A file dragged from a Finder window straight onto the panel needs no key, and the composer says *Drop to attach*. VS Code keeps a drag for itself when it starts in its Explorer or in an editor tab, or when it crosses another part of the VS Code window on its way: hold Shift, at any moment before you let go, and the panel takes it.

Attachments stand in one row above the composer: a square for an image, and for any other file a card with its type, its name, its size and its folder. Images come first. What does not fit is a scroll away, with the wheel as well. From three files on, a line above the row counts them and offers **Remove all**, which can be undone for a few seconds. Selecting an image opens it in a viewer inside the panel, where the arrow keys go through the images of the same message and `Esc` closes it; selecting any other file opens it in the editor. A chip says when the file is still being written, and Send waits for that; a message made only of attachments is still a message. A file with no bytes out of the clipboard or the Finder is refused with its name in the notice, because there is nothing to write down; a file read where it lies may be empty and is attached like any other. Ten attachments is the most for one message, and the panel says so when a longer list is cut: a file left out for the limit is not in the message. The 25 MB limit is for the bytes that come from the clipboard or from the Finder, which have to be written somewhere before the model can read them; a file you chose with **+** or dropped from the Explorer is read where it lies and may be any size. Only an image has a limit there, and it is the limit of `view_image`: a picture that is not already PNG or JPEG is converted with `sips`, and one larger than the tool can open is resampled, both as a copy in the extension's own folder. A file that will not open is refused with its name.

The prompt gets the paths, with the images apart from the files to read from disk, because the model opens an image with `view_image` and reads a file with its own tools; a copy is marked as a copy, since the original is elsewhere. The message you sent shows its files above the text instead of the paths, all of them in sight; an image on its own is shown large. The paths stay out of the chat title and out of the exported Markdown.

**Mistral 5 Nano** includes its vision encoder in the model GGUF. Qwen can see images with a separate vision encoder: turn on **Image input** in **Model settings** and start the model again. It is off at first because the encoder keeps 0.6 GB of GPU memory, and on a 64 GB Mac Qwen with a 32K context no longer fits with it. There, use it with **SSD streaming**, or with a 16K context. See `proxima.qwenVisionModel` and **Proxima: Check Setup** for the file: the check warns while it is missing and prints the command that fetches it. DeepSeek V4 Flash has no vision. A model that cannot see images still takes the attachment, and the composer says that the model cannot see it; switching models says it again. The native session of a chat that uses images, whether you attached them or the agent opened one with `view_image`, is saved with the original pictures: restoring it looks at them and reads the chat again, so it takes longer than for a chat without images. An agent built before DwarfStar `f2593ef8` cannot save such a session: the chat then starts again from the recent text, and the panel says so once.

### Dictation

Select the microphone to dictate in the panel language, Italian or English (US), and select it again to finish. A session lasts up to five minutes. Start to speak when the panel says so: the first time in each language macOS downloads its speech model, which takes about 20 seconds. The words are recognized on your Mac. macOS asks once for the microphone, on behalf of VS Code.

Dictation needs macOS 26 or later. Earlier versions ask for speech recognition too, and macOS refuses that to a program started by VS Code, which does not declare it.

| English | Italian | Effect |
| --- | --- | --- |
| “agent history” | “agente cronologia” | Open chat history |
| “agent status” | “agente stato” | Show status |
| “agent stop” | “agente stop” | Stop the model |

## Changes and file restore

After each turn, the panel compares the project before and after the turn:

- **In a Git work tree**, the snapshot covers every file that is not ignored, through a temporary index. Your index, staging area and branches do not change. Untracked files larger than 1 MiB and binary files are skipped, and the comparison is labelled partial.
- **Elsewhere**, a bounded scan reads up to 768 text files of at most 256 KiB each, for up to 2.5 seconds. Larger trees are labelled partial.

The header shows how many files changed and a five-block diffstat of added (green) and removed (red) lines; hover it, or a file's diffstat, for the exact counts. Select a file to open its diff. The eye (**Review**) opens every file in one multi-diff editor. **Keep** accepts the changes and hides the list. The undo arrow (**Undo the turn**) restores every file of the turn after one confirmation; files changed again since the turn are left alone and reported. The restore button on a row restores that file only. **Commit the turn** runs `git add` and `git commit` for the files of the last turn only, using your prompt as the message, or one you type when the prompt was a question; work you had already staged stays out of the commit, and a file the turn created that you then deleted is left out with a note. Concurrent edits in the editor during a turn also appear in the diff.

Restoring asks for confirmation. It checks the file against the captured result and refuses to overwrite unsaved changes, symbolic links or protected paths. Modified files are restored in place. Created files go to the Trash. Deleted files are recreated only when their folder still exists and the path is free.

**Rewind** goes further back than **Undo the turn**. It lists the turns of this chat, newest first, with the prompt, the number of files and the line counts; choose one and the files go back to the state they had at the start of that turn — one restore per file, so a file several turns touched is restored once, from before the whole window. Files a turn created go to the Trash. The warning also offers **Restore files and cut the chat**, which removes the messages of those turns as well, so the conversation ends where the files do. The rewind window is in memory, like the render cache: reloading the window starts it fresh, while the transcript itself is saved.

## Enable cancellation of a single turn

A stock engine can run the chat. For in-process cancellation, queued follow-ups, session modes, snapshots and permission requests, build the companion binary locally. The Mistral-compatible patch targets DwarfStar revision `18495dccf94a1f15c5e3442437dcfc01f1649859`. Start with a fully built Metal checkout of that revision and its object files. From the extension sources run:

```sh
python3 scripts/build_interrupt.py /absolute/path/to/ds4
```

Set `agentPath` to the resulting `native/proxima-agent` and `engineDirectory` to the DwarfStar checkout. The builder reads the upstream sources and links the local engine objects without modifying the checkout. It also compiles its own copy of the image encoder of Mistral, repaired for large pictures. A different upstream revision may need an updated patch. The agent reports its capabilities at launch and the panel enables the matching controls. The [panel protocol](protocol.md) describes the exchange. When you update the agent, delete `~/.ds4/kvcache/sysprompt.kv` and the `sysprompt.proxima-*.kv` files beside it: the engine looks these checkpoints up by the text of the system prompt, so a new agent that renders the same text with different tokens would still report the old ones. Each file rebuilds itself on the next start.

## History and storage

The extension keeps up to 30 conversations in VS Code workspace storage and checkpoints partial answers while they stream. Reopening a chat restores the saved transcript. **Chat history** lists them by last message, newest first, with the age of that message in the short form of a session list: `now`, `5m`, `2h`, `3d`, `4mo`, `1y`, translated with the panel and with the full date in the tooltip of the row. The chat you are in is marked, and the list is a listbox: the arrows in the search field move the highlight, Enter opens the highlighted row and Escape closes the list. Opening a chat does not move it up the list. Each row also offers **Rename chat** and **Delete chat**: renaming edits the title in the row itself, Enter confirms and Escape puts the old one back, the **Rename chat** command still asks in its own input, a renamed chat keeps a short title of its own, shown in the list and in the header instead of the last message, and deleting removes the transcript, its attachments, its saved state and the DwarfStar logs that belong to it after one confirmation while the list stays open and drops the row; deleting the open chat, like **/clear**, leaves the model running on an empty one, and a model that is already closing stays stopped instead of starting again. **Export chat** writes the open transcript to a Markdown file anywhere you can write, prompts and answers in order, without reasoning or tool output. The document has the name of the project and of the attachments, not where they are; the text of the messages is as you and the model wrote it, so read it before you share it. Each message is stored in its own file, with an index kept in memory. **Search chat** searches the whole open transcript, including unloaded blocks, and shows up to 100 matches. Normal selection and Find work on loaded content. DwarfStar may limit generation and tool output before the extension receives any text.

With the panel-enabled binary, DwarfStar saves native snapshots at the selected frequency. A graceful stop saves outstanding state unless snapshots are off. Starting the same profile in the original project from a reopened chat tries to restore that snapshot. The engine checks snapshot compatibility. Snapshots can hold KV state and use disk space in DwarfStar’s session cache: with Mistral 5 Nano about 20 KB for each token of the chat, and as much again for a chat with pictures. They go when you delete the chat, or when it leaves the thirty of the history. Without a usable snapshot, the next prompt includes up to 6,000 UTF-8 bytes from the end of the chat.

DwarfStar also writes a plain-text record of the conversation under `~/.ds4/chatlogs`, one file for each chat the model starts, with your prompts and the agent's answers in the clear; reasoning and tool output are left out, and the file is readable only by your user. The engine never removes these files. Deleting a chat in Proxima removes the ones that belong to it, which the engine's saved sessions name, and leaves any other alone: a notice says when a copy may be left there, for example for a chat that was never saved. A chat that only leaves the history keeps its record.

Pasted and dropped files are copied into an `attachments` folder beside the transcripts, one folder per message, and are deleted with the chat that cites them or when that chat leaves the history; a folder no chat cites any more is removed a week after it was written. A file attached with **+** is read where it lies and is never deleted; what goes with the chat is the copy Proxima made of it for the model or for the chip.

Prompt recall keeps up to 100 submissions within a per-workspace character budget. Deleting a chat takes its messages out of it, unless another chat has the same one, and **Proxima: Clear Recalled Messages** in the command palette empties it. History can contain prompts, code excerpts, file paths and model output. Updating Proxima in place keeps the same extension ID and storage.

## Troubleshooting

| Symptom | Where to look |
| --- | --- |
| Cannot start a profile | Check execute permission on the binary, the model filename and the engine’s `metal` directory. Open **Diagnostics** for native stderr. |
| Another ds4 process holds the lock | Finish or stop that session in its terminal or editor, then retry. |
| “Operation not permitted” in a tool | Edit mode blocks writes outside the project and the network. Switch to Full access for that step. |
| The agent rejects a prompt as too large | Shorten the prompt or selections, or increase the context within model and memory limits and restart. A resumed-chat excerpt counts toward the prompt. |
| Interrupt control unavailable | Select the panel-enabled binary, then restart the model. **… → Stop model** always works. |
| “GPU memory is full” | macOS gives the GPU only part of the memory: 52 GiB on our 64 GB M1 Max. Lower the context, turn on **SSD streaming** or, for Qwen, turn off **Image input**; closing the apps that use the GPU also helps. Then start the model again. |
| Generation slows down, yellow memory item in the status | macOS is short of memory. Close other apps, or lower the context or the expert cache in **Model settings**, then restart the model. **Diagnostics** logs SSD reads and peak memory per turn. |
| Context fills too quickly | Check the ring. Increase the context within model and memory limits, then restart. |
| Diff labelled partial | The project exceeds the scan limits or contains large untracked files. In a Git repository, add generated files to `.gitignore`. |
| No speech input | Check that VS Code may use the microphone in macOS Privacy & Security. Dictation needs macOS 26 or later. |
| View is hidden | Run **Proxima: Open Chat** with a trusted local project open. |

The **Diagnostics** channel reports prompt preparation, time to first output, time from last output to ready, launch or restore time and diff finalization. These are elapsed times around the agent and the editor, measured separately from decode speed.

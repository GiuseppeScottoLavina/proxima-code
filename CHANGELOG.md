# Changelog

## Unreleased

- Qwen's context window goes up to 256K tokens, its native length (192K and 256K in **Model settings**).
- Stopping a model no longer fails with “ds4-agent did not finish shutting down” when the engine takes a few seconds to free its memory, or when a command the model started in the background keeps running.
- The panel shows when the Mac overheats and macOS lowers CPU and GPU clocks (**Hot**, **Overheating**), and when Low Power Mode slows a turn. Hover **Ready** for the thermal state.
- The agent replies in the language you write in, and ends a finished task with a short summary of what it did, what it verified and what is left.
- Project instructions. A short `PROXIMA.md` or `AGENTS.md` in the project root is read when the model starts and given to the agent for the whole session, so the agent keeps your conventions without being told twice; restart the model to pick up your edits. See `proxima.instructions` and `proxima.instructionsBytes`.
- **Commit the turn** in the changes bar runs `git add` and `git commit` for the files of the last turn only, using your prompt as the message and leaving your own staged work alone; a file the turn created that you then deleted is left out with a note. A file name is matched as written, so `[ab].js` does not take `a.js` with it; a `pre-commit` hook gets minutes instead of fifteen seconds; and when the commit is refused, your staging is exactly what it was before, including a version of the same file you had staged yourself. `/commit` does the same from the composer.
- Compaction is automatic: when the context gets close to the window the agent summarizes the older turns on its own, without a restart and keeping the prompts you had queued, and the row shows **Compacting context** while it does. The panel has no compaction command of its own: restarting with a summary of the chat would load the model again and keep only that summary, and `/compact` in the composer is the terminal's own command, which the panel says when you type it.
- Chat history can rename a chat with a title of its own — in the list, in the header and in the saved chat, so it survives a restart — delete it, and **Export chat** saves the open transcript as a Markdown file. **Clear chat** and deleting the current chat start the session again with an empty chat, so the model stops answering as if the removed turns had happened; deleting the chat of a running turn asks once, and a model that is already closing stays stopped instead of starting again behind your back.
- Reopening a chat now shows the context its saved native session was left with, instead of only the system prompt: the ring keeps that number while the model starts, uses the window size the engine reports, and gives way to the engine's own measurements with the first prefill. The number is saved with the chat beside the session it was measured with, so a chat that has none, or one whose session did not come back, shows the engine's measurement. A new chat, `/clear` and **Restore files and cut the chat** leave it behind.
- Keyboard shortcuts for **Open Chat** and **Attach Selection to Chat**.
- **Session options → Choose model file** picks the GGUF file for the selected profile with the file picker instead of typing its name in **Model settings**.
- Optional `proxima.hideHomeFromAgent` limits the agent's file reads to the project, the runtime and model folders, the temporary folders, `~/.ds4` and the git files `~/.gitconfig` and `~/.gitignore_global`, hiding the rest of your home folder while leaving the folder itself listable. Tools you installed inside the home are hidden with it.
- `npm run smoke` now works when run from a VS Code terminal, where `ELECTRON_RUN_AS_NODE` is set.
- **Rewind** in **Session options** (and `/rewind`) lists the turns of this chat and takes the files back to the start of any one of them: one restore per file, files a turn created go to the Trash, and **Restore files and cut the chat** also removes the messages of those turns and starts the model again, so it stops answering as if they had happened. A file that will not go back keeps those turns on the stack, so saving the editor and rewinding the same window again finishes the job. The old **Undo the turn** remains for the last turn alone.
- A permission request offers **Allow for this session** (and **Allow Chrome for this session**): later requests of the same kind are answered for you until the model stops, with each automatic allowance written to **Diagnostics**.
- A file a reply mentions is no longer opened when it is larger than 8 MiB; the notice says so with the size, instead of the editor spending seconds on a log or a generated bundle.
- **Proxima: Set Session Mode** in the command palette switches the session mode without opening the panel's selector.
- **Stop model** answers at once, whether the model is writing a summary or closing, and a restart that is stopped on the way stays stopped instead of starting a new agent behind your back.
- **Proxima: Interrupt Turn** in the palette cancels the running turn, the same action as the panel's Stop button.
- A screenshot in the clipboard and a file dragged out of the Finder now have somewhere to go: the composer takes them as attachments of the message you are writing. A paste of only text stays a paste of text, so undo still undoes what you typed. Cells copied out of Excel or a paragraph copied out of Word arrive as text *and* as a picture of that text, and the text wins, because that is what you copied. A drop lands on the whole panel, and one that comes from the Explorer or from an editor carries the paths it already has, so the file is read where it lies with nothing copied; VS Code keeps the drop for itself unless you hold Shift, and the panel says so while a file hovers. Each attachment is a chip with a thumbnail, a name that is cut rather than hidden, and a × that removes it; clicking the thumbnail opens the file, and a screenshot from the clipboard is named *Pasted image* or *Immagine incollata*, numbered when there are several. An empty file is refused with its name, ten is the most in one message, and Send waits while a file is still being written. The 25 MB limit is for the bytes that come from the clipboard or from the Finder, which have to be written somewhere before the model can read them; a file you chose with **+** or dropped from the Explorer is read where it lies and may be any size, and only an image has a limit there, the limit of **view_image**. What you paste or drop from outside is copied into the extension's own storage, never into the project, and the copy goes with the chat that cites it — or stays, when another chat cites the same message. An image the model could not open as it stands (a HEIC, GIF, WebP or TIFF, or a picture larger than **view_image** can open) becomes a converted copy, whether it arrived as bytes or as a path. The chip of a picture outside the extension's folders gets a shrunk copy of its own, in a folder named for the file, so it goes with the chat that cites it while the file itself stays where it lies. The message you sent shows thumbnails instead of the paths, the size of the chips above: the row of them keeps its place inside the message, and the attachments the bubble cannot hold are one scroll away. The paths stay out of the chat title and out of the exported Markdown. On the Mac `Ctrl+V` is not the paste key, so the panel binds it to the editor's paste command.
- Qwen can see the images you send when its vision encoder is there: `proxima.qwenVisionModel` names the file, and left empty Proxima looks for `mmproj-Qwen3.8-Flash-Next-Q8_0.gguf` in the models folder and beside the model, starting without vision when it finds nothing. **Proxima: Check Setup** warns while the encoder is missing and prints the command that fetches it, because a model that cannot see images is still a working model, and Read and Plan offer `view_image` to the model only when the encoder is really there. DeepSeek V4 Flash has no vision and is never started with `--vision`. A model that cannot see an attachment says so on the chip, following the model your next message would go to and how a running one was really started, and a chat that uses images starts again from the recent text, because the engine cannot save the session of one yet — which is only said of a model that was given the encoder.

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

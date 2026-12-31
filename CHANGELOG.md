# Changelog

## Unreleased

**This version closes two ways out of the sandbox of Edit mode.** The agent could write a command in the Git configuration of the project, and Proxima or VS Code would run it outside the sandbox; and it could open an application, which macOS starts outside the sandbox. Update as soon as you can.

- In Read, Plan and Edit the agent cannot change the files other programs take orders from: the config and hooks of `.git`, `.vscode`, `.idea`, `.cursor`, `.claude`, `.codex`, `.mcp.json` and `*.code-workspace`. It cannot open applications. Commits, branches, merges and builds work as before; `git init`, `git config` and `git worktree add` need Full access.
- **Full access** lasts as long as the model you gave it to. It used to stay on after a stop and a reload of the window. Now the mode of before comes back, and VS Code asks again each time.
- Outside Full access the agent cannot read the usual places of keys, tokens and browser data, and the variables that hold a secret are not passed to its commands. When you hide the home folder in your own settings, a project cannot show it again.
- Deleting a chat also removes its messages from the recall with the up arrow and the logs DwarfStar kept of it, and says when a copy may be left. Its title no longer goes to **Diagnostics**. **Proxima: Clear Recalled Messages** empties the recall.
- A chat that leaves the thirty of the history takes with it the state the model saved, which could take gigabytes.
- **Export chat** writes the names of the project and of the attachments, without their folders, in a file only you can read.
- Read and Plan start a turn sooner in a Git project: they no longer take the snapshot for the changes, since the agent cannot write there.
- **⏻** pressed right after a restart, or while the model starts again, always leaves it off. A change of mode restarts the model in its own project, also when the editor shows a file of another one.
- The companion agent has not changed since 1.5.0.

## 1.5.1

- In the narrowest panel the title of **Model settings**, the state of the model in the **…** menu and the language list show all their words. They were cut.
- The companion agent has not changed since 1.5.0. Coming from an earlier version, rebuild it as the manual describes.

## 1.5.0

**When you update, rebuild the companion agent** as the manual describes. With an older one a queued message leaves when a tool starts, and an interruption in the seconds that follow can still lose it.

- Messages written while the model works wait at the end of the chat, as many as you want, with a dashed edge until the model takes them. Until then you can edit or delete each one, or interrupt the turn and send them all at once. The up arrow in an empty box takes back the last one.
- The model gets them after the tool it is using, or when the turn ends. A message stays in the chat where the model got it, not where you wrote it.
- Sending a message takes you to the end of the chat, and **Back to activity** counts the messages in the queue.
- ■ no longer loses a queued message: the queue stops with the turn, and **Resume** sends it. It is there after a stop, an error or a restart of VS Code too.
- `/clear`, `/compact` and the other commands that change the chat can wait in the queue as well.
- **⏻** stays beside the model while it works. It stops the turn, saves the session and then stops the model: until now stopping a model in the middle of a turn left the session of that turn unsaved.
- In Italian the whole panel is in Italian: errors, setup check, step names, session messages, dictation, the permission question for Chrome and the pages of **Get Started** still had sentences in English. The diagnostics log stays in English.
- `/help` lists the commands in VS Code and runs the one you pick. It used to write in the chat, which cut a running reply in two.
- `/history` opens the chat history, and so does saying "agent history": before, the list stayed closed. `/new` does what `/clear` does. A mistyped command gets a notice and costs no turn of the model.
- **Proxima: Set Session Mode** in the command palette lists the modes, where it did nothing. **Stop the Model** and **Interrupt Turn** are in the palette only when there is something to stop, and what a command has to say appears as a notification when the panel is closed.
- With Qwen, **Model settings** and the diagnostics show the prefill chunk the model really uses. They showed the size of its context.

## 1.4.0

**When you update, rebuild the companion agent** as the manual describes: **Summarize now** needs it.

- The box where you write keeps its place and its look, and has a button for the commands and the reasoning effort beside the model's name.
- The mode, the model and the context gauge open a menu over the box, which says what each choice allows or costs. Reasoning effort, MTP and Qwen's images are there, with the writing speed of each model measured on your Mac.
- The button beside the model starts it and, once it is loaded, stops it and frees its memory. While a turn runs it gives way to ■, which interrupts the turn, so only one of the two is in the row.
- Each action has one place on the screen. An empty chat says that a message starts the model, in place of a second start button. **Clear chat** left the **…** menu: it did what **New chat** does, and `/clear` still works. **Restart** is there while a model is loaded, and the state of the model has one light, beside its name.
- In a narrow panel the row under the text gives up one thing at a time, and never cuts a name in half.
- Send starts a stopped model and sends the message when it is ready.
- Shift+Tab goes through Read, Plan and Edit. During a turn Enter queues the message and Cmd+Enter interrupts the turn.
- **Summarize now** in the context menu, or `/compact`, makes room in the context without waiting until it is full. It needs the companion agent of this version. A message written meanwhile is sent when the summary ends.
- Commands run with one Enter and are found by what they do. `/model`, `/mode` and `/context` open the menus; `/file` attaches files from your Mac, as its description said.
- **Choose model file** in the setup sets the file of the profile you picked, not of the one that ran last.
- Dictation works again on macOS 26 and later, where it stopped at once: it asked for a permission that macOS refuses to programs started by VS Code, and that the newer recognition does not need. The first time in a language macOS downloads its speech model, and the panel says when to speak.

## 1.3.1

**When you update, rebuild the companion agent** as the manual describes, together with DwarfStar: all of what follows is in the agent.

- The companion follows DwarfStar `18495dcc`, which resizes pictures for Mistral as its makers do, and no longer squeezes them into one row or column too few.
- Mistral 5 Nano sees pictures more exactly. Its image encoder rounded its numbers to half precision on the way: on a small screenshot the result was 2.8% off the exact one, and now 0.005%. This also replaces the earlier repair for large screenshots. The change is [pull request 1440](https://github.com/antirez/ds4/pull/1440) of DwarfStar, by a-ratz.
- The encoder needs up to a quarter fewer GPU cycles, with [pull request 1464](https://github.com/antirez/ds4/pull/1464) by mvid. On an M1 Max with 64 GB a 1000 × 800 picture takes 7.8 seconds instead of 8.6. A 1040 × 1720 one takes 20, as before: there the heat of the Mac sets the pace.
- Chats with pictures saved until now still open. DwarfStar now makes a few more tokens of most pictures and refuses a chat saved with the old number; the companion takes the new one. The first opening looks at the pictures and reads the chat again, the next ones are fast.
- When DwarfStar changes one part of the image encoder, the builder leaves out only the edits to that part. It used to leave out all of them, the repair for large screenshots included.

## 1.3.0

**When you update, rebuild the companion agent** as the manual describes: most of what follows needs it. An older agent keeps working as before.

- **New chat** and **/clear** keep the model loaded. With Mistral 5 Nano on a 64 GB M1 Max a new chat opens in 0.01 seconds instead of 2.2. The model starts again only when its settings, the session mode or the project instructions have changed, or when the agent cannot empty its session.
- A chat with pictures opens again without looking at them and reading everything from the start. On the same Mac, one with three large screenshots took 158 seconds and now takes 2. Chats saved by earlier versions open as before, and are fast from their next save.
- A picture the model has already seen is not encoded again, in any chat.
- Saving a chat writes it once instead of twice, and replaces the previous save only when the new one is complete. An error or a full disk leaves the previous save as it was. A chat of 14,000 tokens is saved in 0.15 seconds instead of 0.3.
- A save that ends after your next message no longer passes for a save of that message. After a stop, the model gets the messages its saved session does not have.
- A chat that comes back in another mode, for example after **Implement plan**, tells the model which mode holds now. Until now it kept the rules of the mode it was saved in.
- The model writes a little faster. The choice of each token kept the GPU waiting for 6% of the time with Mistral 5 Nano, and now for 0.1%: on a cool M1 Max it wrote 40 tokens per second instead of 37. The tokens are the same.
- **GPU power** works with Mistral 5 Nano. It had no effect. A lower value keeps the Mac cooler and does not make it faster: at 50%, on the same Mac already warm, the model read about a third slower and wrote a quarter slower. A stop does not wait for the pauses.
- Tokens and speeds count every round of a turn. Fast rounds could go missing from the totals.
- The recap of a turn shows where the time went: reading, writing and tools. Its tooltip gives the writing speed and how much of the chat the model still had in memory. The speed above the composer is the one of the last two seconds, with one point of the sparkline for each second.
- Opening a long chat no longer blocks the panel. A chat of 40 turns with 480 steps took about 7 seconds in a test and now takes 0.2; the time used to grow with the square of the length.
- **Model settings** say what the running model uses when it differs from what is saved. The prefill chunk of Mistral 5 Nano is **Automatic** at first: the engine chooses it, and the settings show the value.
- **/status** has a **Details** button that writes the settings in use, the last turn and the memory to the diagnostics log.
- Comparing the files of a turn takes a fixed number of Git processes instead of two for each file, and reading or searching no longer starts a comparison.
- Deleting a chat also removes what the agent saved for it.
- `scripts/benchmark.js` measures the companion agent, and compares two builds of it.

## 1.2.0

**When you update, rebuild the companion agent** as the manual describes: the Mistral fix, the faster launches and the tool events come with it.

- The companion follows DwarfStar `c9f4f1ed`, which reads prompts faster with Mistral 5 Nano on Apple silicon. On an M1 Max with 64 GB, the balanced file and a 131,072-token context, the first 2,048 tokens went from 187 to 456 tokens per second and the stretch up to 32K from 181 to 299. Update the DwarfStar checkout and rebuild the companion together: they share the Metal shaders.
- Mistral 5 Nano opens large screenshots again. One value in the last layer of its image encoder could exceed half precision, and `view_image` failed with “non-finite value”. The rebuilt companion repairs this and encodes faster: 16 seconds instead of 40 for a 1040 × 1720 picture on an M1 Max.
- With Mistral, the agent follows shorter working rules modelled on Mistral Vibe, the harness of its makers. On six small coding tasks run twice, old and new rules both solved all of them; the new ones took 17% less time and read a third fewer tokens.
- A chat with images keeps its native session after a stop: DwarfStar now saves the pictures with it. Restoring looks at them and reads the whole chat again, which takes minutes when it is long. The panel now says so while it happens, with the image or the share of the text it is at and the time left, and offers a new chat instead. With an older agent the panel says once that it has to be rebuilt.
- When the model repeats the same passage in its reasoning, DwarfStar closes the reasoning and lets the turn go on, and the panel shows **Repeated reasoning stopped** where it happened.
- A model that goes in circles is stopped. After three rounds with the same reasoning, calls and results, DwarfStar asks it to try something else; after a fourth it ends the turn. The panel shows both, and the model stays loaded for your next message.
- Long chats are steadier. DwarfStar no longer repeats the system prompt in the middle of a conversation, a summary of the chat leaves out the old reasoning, and Mistral decides for each reply whether it needs to think first.
- New projects start with better settings, the fastest measured on a 64 GB M1 Max. What you saved in a project stays; what you had left at its default follows the new one.
  - **Mistral 5 Nano** opens with a 131,072-token context and MTP on. It used to start at 8,192 tokens.
  - **Qwen** opens with a 32,768-token context, MTP on and image input off. In short tests it wrote 22 to 28 tokens per second with MTP and 13 to 16 without.
  - **DeepSeek** opens with a 65,536-token context, a 32 GiB expert cache and prefill chunks of 2,048 tokens. It read a 4,800-token prompt at 60 tokens per second instead of 30, and wrote at 7.9 instead of 7.0.
- **Image input** is a new switch for Qwen in **Model settings**. The vision encoder used to load whenever its file was there. On a 64 GB Mac, its 0.6 GB and a 32K context no longer fit together, and Qwen closed on the first prompt. An image attached while the switch is off says so and opens the settings.
- When the model runs out of GPU memory, the panel says that and what to change. It used to say only that the session was interrupted.
- The panel leaves the GPU to the model. While the model reads, thinks or writes, nothing in the panel moves on its own: words arrive in small groups, eight times a second, and the star of the current step beats with them. The lights come back while a tool runs, when the GPU is free. On an M1 Max, Mistral 5 Nano writes as fast with the panel in sight as with the panel hidden; the lights used to take 3%.
- **Warming up** shows during a turn as soon as the Mac is slightly warm. The GPU clock already falls there: on an M1 Max it went from 980 to 750 MHz in a few minutes, and Mistral 5 Nano from 28 to 23 tokens per second. The notice used to wait for a serious thermal state.
- **Model settings** has a **Reasoning effort** for Qwen and Mistral: Low, High and, for Mistral, Max. Mistral 5 Nano now starts at Low. On eight coding tasks with 70 hidden checks, the same agent passed 70 at Low and 68 at High, in 19% less time and with a third fewer tokens; a second round at Low passed 68, sooner still. Qwen stays at High. A chat resumed from its native session keeps the effort it started with.
- Mistral no longer drops a word of another alphabet, such as an Arabic or Chinese one, into a sentence. The agent takes one only when it is the model's first choice or the text is already in that alphabet. Needs the rebuilt agent.
- The agent helps the model out of its own mistakes. An edit whose text is not found shows the closest lines of the file, and one that matches several places lists them. A Python, JavaScript, JSON or shell file that no longer parses after an edit is reported with that edit. The same call that gives the same result again is marked as such, so the model changes approach. A path that does not exist is answered with the closest names in that folder, such as `pagina.png` for `page.png`, or with the part of the path that is missing. Needs the rebuilt agent.
- Tables in a reply are drawn as tables, with aligned columns and a head. They used to show their bars. One wider than the panel scrolls in its own box. A list item, a heading or a quote has its shape from its first letters, while it is being written.
- The star of the current step and its trail are one mark: they travel together and the star beats without leaving the trail. It used to turn, and its point came off.
- Small things now agree with each other. The composer has one ring of focus instead of two, the icons of the header and of the changed files have one size, the boxes of the steps have one gap and one margin, the commands after `/` stand in two columns, the notes in **Model settings** use the whole row, and a code block says **JavaScript** instead of repeating `js`. The blur behind the picture viewer and the drop area is gone, so neither asks the GPU for it.
- A file dragged from the Finder straight onto the panel is attached without holding Shift. VS Code still asks for Shift when the drag starts in its Explorer or crosses the rest of its window; the **+** button says so.
- Attachments are redesigned. In the composer they keep one row of equal height: pictures first, then a card for each file with its type, size and folder. From three files on, a line counts them and removes them all, with an undo. In the chat every file of a message is in sight above its bubble, and a picture on its own is shown large.
- A picture opens in a viewer inside the panel, with the arrows for the others of the same message. Any other file opens in the editor, from the chat as well. A pasted picture shows at once, while it is being saved.
- In an empty chat the Proxima mark draws itself and its planet goes round four times, then rests; while a model loads it goes faster and does not stop. It holds still while there is text in the composer, and with reduced motion.
- Switching model, session mode or project no longer makes the next launch read the system prompt again. The agent kept it in one file that each switch rewrote; it now keeps one for each, and Proxima leaves the six used last. Needs the rebuilt agent.
- The output of a tool glides into view instead of jumping, and the wheel always wins. When the steps of a turn fold or open, the answer travels from where it was. Everything that arrives follows one curve, and a single light passes over the current step, then rests.
- A finished turn with four or more tool calls folds its steps into one row that counts them, such as **6 steps, 2 reads · 2 edits · 2 commands, 1 error**, so the answer is the first thing you see. Select the row to open the steps again. They stay open while you are reading one of them, after an interruption, and when the turn ends without an answer.
- The line above the composer says what the agent is doing in words, with the file or command: **Running npm test**, **Editing export.js**, **Reading your request**. It used to say only **Terminal** for a command. A new step slides in, and the verb catches the light while a tool runs.
- Each thing is said once. An interruption was a notice, a row and a recap: now the line above the composer says the turn is stopping, and the recap says it stopped and when. The time of a finished turn is only in its recap. **Saving session** and **Checking the changed files** show only when they last more than half a second.
- At the end of a turn the check of the recap draws itself, the composer sends out one ring of light, and the changed files come in one after the other. None of it moves with reduced motion or in a chat reopened from the history.
- Stopping the model says whether the session was saved. A stop in the middle of a reply, a save that failed and saves turned off each say that the next start continues from the recent text of the chat.
- Mistral with MTP no longer rereads the whole chat after a reply or a tool call. When the end of the turn arrived as the second token of a pair, the agent dropped a state that was already right; the next prompt, step or session save then paid for reading everything again. Needs the rebuilt agent.
- The first run is a list of three steps: the agent, the model file and the start. Each is checked off when its file is on the disk, and only the step to do now has buttons. When everything is in place, the empty chat offers to start the selected model.
- While a model starts, an empty chat shows the stage the engine is at, the elapsed time and what was read from the SSD, and the stars of the constellation light as the stages end. From the second launch of a model it also says how long a launch usually takes, the median of the last five. There is no percentage, because the engine gives none. Screen readers hear the start and the end instead of every second.
- The main button of a view is made like the composer, a dark surface with an edge of ember, instead of the blue of VS Code; high-contrast themes keep theirs. A button whose label is in full view no longer repeats it in a tooltip.
- Steps scroll under a band as wide as the panel, which fades out under the pinned prompt. They used to show beside its bubble, cut in half.
- Finished steps stay above the 4.5:1 contrast while the agent writes, and small buttons are at least 24 px or have room around them.
- Text sizes, corner radii and durations come from one scale each, and the text follows the font size of VS Code.

- **Session options** lists what a session uses most first: Chat (search, attach, rewind, export, clear), Model (stop, restart, choose the file, native terminal), Preferences (session mode and language on one row each) and Diagnostics. The model's state is the title of the menu, and hovering it shows the project folder. The whole menu fits a panel of usual height without scrolling. **Model settings** puts MTP and DSpark first under Performance, with the prefill chunk and GPU power after them, and fits without scrolling too.

- The line of a turn fades in above its first step and fades out under its end instead of stopping on a cut; while the turn runs, it trails off longer. High-contrast themes keep it solid.

- Every row that opens shows its chevron, also while closed: commands and reasoning used to show it only under the pointer. It points right while closed and turns down as the row opens, like the list of changes; the chevron of a long prompt now turns as well instead of jumping. Rows that do not open keep the chevron's room, so the check marks line up.

- The whole output of a command can be read: an open row whose output is longer than its box offers **Show more**, which opens the box in place, and **Open in editor**, which puts the full output in an editor tab to search and copy.
- One 12 px gutter for the whole panel: the header, the conversation, the changes, the statistics and the composer now line up. The composer row sits closer to the text.

- Reasoning is a soft card on the same column as the tool labels, instead of text behind a thin bar. While the model reasons, its edge takes the colour of the running step. Finished reasoning that runs long shows its first lines and fades, like the output of a tool; **Show more** opens the rest. The answer starts a little apart from the steps above it.

- The composer row has two groups: attachments, session mode and model on the left, the context gauge, dictation and Send on the right. Session mode and model are the same pill, with an icon, the name and a chevron, the height of the buttons around them and the same hover. In a narrower panel the mode shows only its icon, so the model keeps its full name.

- **Model settings** and **Session options** share one look: a title with a close button, settings grouped in sections, and a switch for every on/off choice (MTP, DSpark, SSD streaming). SSD streaming is now a switch with the expert-cache budget under it. **Save** is available only when something changed, **Cancel** and Escape ask before discarding unsaved changes.

- Scroll up while Proxima works and use **Back to activity** to follow the reply again. Finished steps dim slightly while the agent writes. The reply ends with its duration and, when available, file and line counts for that turn. Interrupted turns are labelled separately.
- Edit rows show added and removed line counts and highlight changed words in matching lines. Code blocks show the language and any supplied file name, with optional line numbers that stay out of copies. A check mark confirms a successful copy.

- **Nova** marks the current step with a warm star that moves down the timeline. Successful tools flash green once, and failures leave a red diamond. The composer glows during a turn and brightens with generation speed. Reduce Motion keeps the indicators still, and high-contrast themes keep their own colours and marks.

- DeepSeek Model settings now offer optional DSpark speculation and resident execution. Configure the matching support GGUF with `proxima.deepseekDsparkModel`. DSpark is disabled by default, and Proxima checks resident memory requirements before launch. The 0731 checkpoint requires resident weights, while V4.1 can use SSD streaming with its own support file.

- Update the companion for DwarfStar `dd23541a` and its revised reasoning renderer. Model settings now offer an embedded MTP switch for Qwen and Mistral, applied to both launch paths.

- Mistral tool calls now produce collapsible cards with their results and errors. Existing conversations are rendered correctly from run/done events, and copying, exporting and resuming exclude tool output. Initial reads use 120 lines by default, with explicit ranges and whole-file reads still available. Compaction preserves verified findings with their file references.

- Proxima now offers **Mistral 5 Nano** alongside Qwen3.8 and DeepSeek V4 Flash. It recognizes the model's embedded vision encoder and defaults to the balanced 64 GB GGUF.
- **Full access** now includes Chrome, as its confirmation already said. The agent used to ask again at the first web search, and with nobody at the Mac every search and page was denied after 30 seconds. **Diagnostics** logs each start it allowed.
- The notification that the agent is waiting for your permission closes when the request ends. It used to stay on screen after the request had timed out, asking for an answer nothing was waiting for. When the 30 seconds run out, a message now says that the request was denied and that the agent went on without it.
- When the agent itself opened an image, the panel said after every turn that the native session could not be saved, without the reason. It now says once that the engine cannot save a chat with images yet, as it already did for the images you attach.
- A turn now reads as a flow. A thin line runs down the reply, and every step on it (reasoning, a tool, a call the agent ignored) has a dot that says how it went: running, waiting, done, done with errors, interrupted, ignored, or grey when the agent does not say. The dot sits beside the tool's icon, which stays, and it remains visible in light and high-contrast themes; screen readers read the state with the step. An agent that sends no tool events has its tool lines on the line too, each with a grey dot.
- Tool rows show the whole path where they used to show only the file name: the folder in a quieter colour, the file name in bold, the line range in monospace. In a narrow panel the path wraps after a slash, beside its icon. A closed row shows the first two lines of what the tool printed, fading out when there is more, and opening it shows all of it.
- Every step on the line keeps its dot when the turn ends. The dots sit on one vertical line, each beside the first line of its row, also when a long path wraps.
- A tool row is one line. In a narrow panel the folder of a path gives way first, cut from its left, then the result on the right, then the arguments; the file name is shortened only when it does not fit on its own, and the whole path stays in the tooltip. A command's row is titled with the programs it runs (`git status · git log`, `npm run typecheck`), leaving out `cd`, `echo` and the filters at the end of a pipe.
- A command is shown in a box of its own, highlighted as shell, with the first two lines of its output under it; the box stays on screen with the row closed. An edit opens on its diff, in a box where removed and added lines are tinted red and green, with the sign in a column of its own and the text highlighted in the language of the file. A command that failed has a red box and an interrupted command has a yellow one. The output of a command is no longer coloured as a diff when a line of it starts with `- ` or `+ `. A tool's output, opened, is a box of code as well.
- With Mistral, which writes a command or the file of an edit on the line after the tool's name, the row now shows the command and the file instead of `$` and `path=`.
- From a step of the transcript, the arrow keys go to the previous or next step on screen, Home and End to the first and the last.
- Typing `/` at the start of a prompt lists the panel's commands with what each one does. The arrows and Enter pick one; a command typed in full is sent with Enter as before.
- The composer shows the session mode (**Read**, **Plan**, **Edit**, **Full access**) as a pill beside the attach button, where it used to be only in **Session options**. Choosing another mode there switches it as the menu does, with the same confirmation for Full access. In a narrower panel the pill keeps only its icon, and in the narrowest it leaves the mode to the menu.
- Reasoning is no longer in italics. A reasoning with nothing in it is a plain row: it does not open, and Tab skips it.
- The flow also says what happened around the steps: **Turn interrupted** where you stopped a turn (also before the model wrote anything), **Context compacted** where the agent summarized the older turns, and the answer to each permission request (allowed by Full access, for this session or by you; denied, or not answered within 30 seconds). These rows are saved with the chat, so a chat reopened from the history shows them in the same place.

## 1.1.0

- Qwen calls its tools reliably: the companion agent now gives it the markers of a tool call as the single tokens it was trained on, where they used to arrive in pieces and many calls were refused. A marker that Qwen only quotes, while it reasons or in the middle of a sentence, is text and no longer cuts the turn short. When Qwen ends its message while it is still reasoning, the agent closes the reasoning and lets it go on, instead of ending the turn with nothing done.
- The companion patch follows DwarfStar `f9d70f7b` and also applies to `e87db232`. Rebuild the agent whenever you update DwarfStar, then delete `~/.ds4/kvcache/sysprompt.kv`: it rebuilds itself on the next start.
- The manual and the security notes now say that DwarfStar keeps a plain-text log of each conversation in `~/.ds4/chatlogs`, and that deleting a chat in Proxima does not remove it.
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
- A screenshot in the clipboard and a file dragged out of the Finder now have somewhere to go: the composer takes them as attachments of the message you are writing. A paste of only text stays a paste of text, so undo still undoes what you typed. Cells copied out of Excel or a paragraph copied out of Word arrive as text *and* as a picture of that text, and the text wins, because that is what you copied. A drop lands on the whole panel, and one that comes from the Explorer or from an editor carries the paths it already has, so the file is read where it lies with nothing copied; VS Code keeps the drop for itself unless you hold Shift, and the panel says so while a file hovers. Each attachment is a chip with a thumbnail, a name that is cut rather than hidden, and a × that removes it; clicking the thumbnail opens the file, and a screenshot from the clipboard is named *Pasted image* or *Immagine incollata*, numbered when there are several. A file with no bytes out of the clipboard or the Finder is refused with its name, while one read where it lies may be empty; ten is the most in one message, and the panel says when a longer list was cut instead of losing files in silence; Send waits while a file is still being written. The 25 MB limit is for the bytes that come from the clipboard or from the Finder, which have to be written somewhere before the model can read them; a file you chose with **+** or dropped from the Explorer is read where it lies and may be any size, and only an image has a limit there, the limit of **view_image**. What you paste or drop from outside is copied into the extension's own storage, never into the project, and the copy goes with the chat that cites it — or stays, when another chat cites the same message. An image the model could not open as it stands (a HEIC, GIF, WebP or TIFF, or a picture larger than **view_image** can open) becomes a converted copy, whether it arrived as bytes or as a path. The chip of a picture outside the extension's folders gets a shrunk copy of its own, in a folder named for the file, so it goes with the chat that cites it while the file itself stays where it lies. The message you sent shows thumbnails instead of the paths, the size of the chips above: the row of them keeps its place inside the message, and the attachments the bubble cannot hold are one scroll away. The row never draws a scrollbar of its own, because a Mac draws one as soon as a mouse is connected and it would squash the chips inside the row; a wheel over the row scrolls along it until the last thumbnail is in sight, and from there the same wheel scrolls the chat again. The paths stay out of the chat title and out of the exported Markdown. On the Mac `Ctrl+V` is not the paste key, so the panel binds it to the editor's paste command.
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

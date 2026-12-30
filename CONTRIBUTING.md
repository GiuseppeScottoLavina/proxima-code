# Developing Proxima

Use a local Apple silicon Mac with Node.js 22 or 24, Python 3.9+, Xcode Command Line Tools and Visual Studio Code desktop 1.147+. Install the `code` command in your PATH to install a built VSIX. The extension uses the VS Code API and built-in Node modules.

```sh
npm ci
npm run typecheck
npm test
npm run smoke
python3 scripts/package.py
```

To try a branch beside the installed extension, build its agent and open a development window: `code --extensionDevelopmentPath="$PWD" /path/to/a/project`. That window runs the extension of this folder and `native/proxima-agent` if you built it. The other windows keep the installed ones.

`npm ci` installs development tools only. The extension has no runtime dependencies. `typecheck` runs TypeScript over the JavaScript sources with `checkJs`. The unit tests cover the runtime lifecycle, cancellation, sandbox policies, profile arguments, path resolution, native trace parsing, transcript storage, render caching, Git and scan snapshots, file references and restores. `smoke` downloads VS Code with `@vscode/test-electron` and opens an isolated Extension Development Host with two fixture launchers and a disposable workspace. The fixture agent answers one task per prompt, records every prompt it receives to a file the test reads, and can interrupt a turn, answer slowly or close slowly on request. The run exercises the sidebar handshake, model switching, prompt submission, diffs, rewind (files, a rewind retried after a failed restore, and the chat cut back to the first turn), a session permission request, compaction and an interrupted compaction, renaming, exporting and deleting a chat while a turn runs, a Stop that wins over a restart, and shutdown without model weights. CI runs all of these steps. The packager builds the dictation and monitor helpers from Swift sources for macOS arm64, embeds the dictation helper's privacy usage descriptions and rewrites relative README and changelog links to the repository. Generated helpers, model binaries and VSIX files are excluded from Git.

## Code map

| Area | Files |
| --- | --- |
| VS Code commands, trusted workspace selection and lifecycle | `src/extension.js`, `src/runtime.js` |
| Sandbox policies and native protocol | `src/runtime.js`, `src/activity.js`, [docs/protocol.md](docs/protocol.md), `scripts/build_interrupt.py` |
| Paths, native launch arguments and tuning | `src/installation.js`, `src/tuning.js` |
| Webview and interaction | `src/panel.js`, `media/panel.js`, `media/panel.css` |
| What the companion keeps for pictures and image chats | `scripts/panel_state.c` |
| Trace, checkpoints and changes | `src/context-usage.js`, `src/history.js`, `src/diffs.js`, `src/git-snapshot.js` |
| Prompt recall and file references | `src/prompt-history.js`, `src/references.js` |
| Interface and manifest strings | `src/localization.js`, `package.nls.json`, `package.nls.it.json` |
| On-device speech | `voice/main.swift`, `voice/Info.plist` |

Use a throwaway project for live model testing. Record the engine revision, profile, hardware and whether verification used real weights or fixtures. Keep prompts, traces, local settings and downloaded models out of patches and bug reports. For UI changes check narrow panels, keyboard navigation and restored history.

## Measuring

`scripts/benchmark.js` measures the companion agent with a real model and compares two builds of it:

```sh
node scripts/benchmark.js --scenario chat --agent old=/path/to/old/proxima-agent --agent new=native/proxima-agent \
    --ds4 ../ds4 --model ../ds4/gguf/model.gguf --samples 3 --out results.json
```

The scenarios are `start`, `chat`, `new`, `images` and `power`; the head of the file says what each one does. The agents take turns, so heat slows them alike, and the report keeps the revisions, the arguments, the load, the thermal limit and the swap beside every measure, with the median and the spread. The agent works in a temporary home, and the report says whether your real `~/.ds4` stayed as it was. Keep the Mac otherwise idle, and run one benchmark at a time: each loads the model.

What the panel costs is measured apart, in headless Chrome: `test/nova.test.js` counts the layouts of a chat that opens.

## Keeping up with DwarfStar

The companion agent is a patch over upstream `ds4_agent.c` that this project maintains. `scripts/build_interrupt.py` applies it as exact text replacements and stops if an anchor is missing or ambiguous. The **DwarfStar compatibility** workflow runs every Monday and on demand: it applies the patch to the latest upstream revision and compiles the patched file without linking. When it fails:

1. Reproduce locally with `python3 scripts/build_interrupt.py /path/to/ds4 --check`.
2. Update the failing replacement in `build_interrupt.py`, keeping its behaviour.
3. Regenerate `docs/proxima-protocol.patch` with `--patch`, update the tested revision in `docs/manual.md` and `docs/protocol.md`, and rebuild the agent for a live test.

Keep the patch small: each extra anchor is more maintenance on every upstream change.

## Preparing a release

1. Update the version in `package.json` and add a matching `## <version>` section to `CHANGELOG.md`.
2. If the interface changed, regenerate the README image with `node scripts/hero.js` (needs Google Chrome). `node scripts/screenshot.js` renders the panel alone.
3. Run the checks above and try the VSIX with a real model in a clean VS Code profile.
4. Push a tag such as `v1.0.1`. The **Release** workflow checks that the tag matches the manifest, builds the VSIX on macOS and publishes a GitHub release with the changelog section as notes.

To publish on the Visual Studio Marketplace or Open VSX, register the `proxima` publisher and upload the same VSIX with `npx @vscode/vsce publish --packagePath dist/proxima-code-<version>.vsix` or `npx ovsx publish dist/proxima-code-<version>.vsix`.

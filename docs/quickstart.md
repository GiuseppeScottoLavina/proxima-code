# Start your first chat on Mac

1. Build the latest DwarfStar with Metal support. Choose a GGUF file compatible with your engine and one of the three profiles: Qwen3.8 Flash Next, DeepSeek V4 Flash or Mistral 5 Nano. For Nano on a 64 GB Mac, use the balanced GGUF; its 128K context and MTP are already set.
2. Download `proxima-code-<version>.vsix` from the [latest release](https://github.com/GiuseppeScottoLavina/proxima-code/releases/latest), or follow the [build requirements](../README.md#install) and run `python3 scripts/package.py` from the Proxima source directory. In Visual Studio Code, choose **Extensions → … → Install from VSIX** and select the file in `dist/`.
3. Open a trusted local project. The **Get Started** walkthrough opens on first launch. Otherwise press **⌘⇧P**, run **Proxima: Configure Paths** and open **User** settings. Set **Agent Path** to your `ds4-agent` executable. Set **Models Directory** to your weights directory and enter the filename under **Qwen Model**, **Deepseek Model** or **Mistral Model**. You can also enter an absolute GGUF path. If the executable lives outside the engine checkout, set **Engine Directory** to the folder containing `metal/`.
4. Run **Proxima: Check Setup** and fix anything it marks. Then run **Proxima: Open Chat**, choose your model under the message, type a prompt and press **Enter**: Proxima starts the model and sends it.

The chat starts in **Edit** mode: the agent can change files in the project, but cannot write elsewhere or use the network. Choose the mode under the message to switch to Read, Plan or Full access.

Your prompt stays pinned while you read the reply. The context ring shows how much of the window is in use. During generation, the sidebar shows tokens per second when native timing data is available. After the turn you can inspect captured text file changes.

**⏻** beside the model stops it and frees its memory; the dot before the model name shows whether it is loaded. To interrupt individual turns and keep the model loaded, follow the [native cancellation instructions](manual.md#enable-cancellation-of-a-single-turn). The [user manual](manual.md) also covers tuning, prompt recall, workspace history and troubleshooting.

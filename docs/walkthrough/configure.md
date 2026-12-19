# Point Proxima to the agent

Open **User** settings and set these values. Paths may start with `~/`.

```json
{
  "proxima.agentPath": "~/src/ds4/ds4-agent",
  "proxima.modelsDirectory": "~/Models",
  "proxima.qwenModel": "qwen/my-qwen.gguf",
  "proxima.deepseekModel": "deepseek/my-deepseek.gguf",
  "proxima.mistralModel": "NemoChonk-Nano-95B-A7B-Preview-Q8_0-MXFP4-Q2_K.gguf"
}
```

Only the profile you start needs a model file. If the executable lives outside the DwarfStar checkout, also set `proxima.engineDirectory` to the folder containing `metal/`.

Then run **Check Setup**: it verifies the executable, the shaders, each model and the free disk space, and opens the setting to fix for each problem.

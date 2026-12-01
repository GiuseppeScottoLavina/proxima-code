# Build the companion agent

The stock `ds4-agent` runs the chat. The companion agent adds what a panel needs:

- interrupt a single turn and keep the model loaded
- queue a follow-up while the agent works
- Read and Plan modes
- native session snapshots, so reopened chats continue without prefilling again
- live reasoning and tool activity

Build it from the Proxima sources against a fully built DwarfStar checkout:

```sh
python3 scripts/build_interrupt.py /absolute/path/to/ds4
```

Set `proxima.agentPath` to the resulting `native/proxima-agent` and `proxima.engineDirectory` to the DwarfStar checkout, then run **Check Setup** again.

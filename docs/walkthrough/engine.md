# Build DwarfStar

Proxima runs [DwarfStar](https://github.com/antirez/ds4), a local inference engine with Metal support for Apple silicon.

```sh
git clone https://github.com/antirez/ds4
cd ds4
make
```

The build produces `ds4-agent`, the agent Proxima drives, next to the `metal/` shader directory.

## Choose a model

Download a GGUF file for one of the two profiles:

| Profile | Fits best on |
| --- | --- |
| Qwen3.8 Flash Next | Any Apple silicon Mac with enough memory for the weights |
| DeepSeek V4 Flash | Macs with 64 GB or more; experts stream from the SSD |

Keep the weights on the internal SSD: DeepSeek reads experts from disk while it generates.

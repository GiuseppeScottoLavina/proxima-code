# Build DwarfStar

Proxima runs [DwarfStar](https://github.com/antirez/ds4), a local inference engine with Metal support for Apple silicon.

```sh
git clone https://github.com/antirez/ds4
cd ds4
make
```

The build produces `ds4-agent`, the agent Proxima drives, next to the `metal/` shader directory.

## Choose a model

Download a GGUF file for one of the three profiles:

| Profile | Fits best on |
| --- | --- |
| Qwen3.8 Flash Next | Any Apple silicon Mac with enough memory for the weights |
| DeepSeek V4 Flash | Macs with 64 GB or more; experts stream from the SSD |
| Mistral 5 Nano | Macs with 64 GB or more; use the balanced GGUF and start at 8K context |

Keep the weights on the internal SSD: DeepSeek reads experts from disk while it generates.

For Mistral 5 Nano, download the official checkpoint and convert it into DwarfStar's GGUF format. The balanced 64 GB recipe keeps the expert up projections in MXFP4 and uses Q2_K for the down projections:

```sh
name=NemoChonk-Nano-95B-A7B-Preview
hf download "mistralai/$name" --local-dir "$name"
make -C gguf-tools quants-shared
python3 gguf-tools/mistral5_convert.py --src "$name" --quant q8_0 \
  --expert-quant mxfp4-q2_k --embed-vision \
  --out "gguf/$name-Q8_0-MXFP4-Q2_K.gguf"
```

The conversion includes Nano's vision encoder and MTP head. The GGUF is 45.66 GiB; allow about 105 GiB free while the roughly 59 GiB source checkpoint and output coexist. See the [Mistral 5 Nano model card and license](https://huggingface.co/mistralai/NemoChonk-Nano-95B-A7B-Preview) before use.

# Compila DwarfStar

Proxima usa [DwarfStar](https://github.com/antirez/ds4), un motore di inferenza locale con supporto Metal per Apple silicon.

```sh
git clone https://github.com/antirez/ds4
cd ds4
make
```

La compilazione produce `ds4-agent`, l’agente che Proxima guida, accanto alla cartella degli shader `metal/`.

## Scegli un modello

Scarica un file GGUF per uno dei tre profili:

| Profilo | Dove gira meglio |
| --- | --- |
| Qwen3.8 Flash Next | Qualsiasi Mac con Apple silicon e memoria sufficiente per i pesi |
| DeepSeek V4 Flash | Mac con almeno 64 GB; gli esperti si leggono dall’SSD |
| Mistral 5 Nano | Mac con almeno 64 GB; usa il GGUF bilanciato |

Tieni i pesi sull’SSD interno: DeepSeek legge gli esperti dal disco mentre genera.

Per Mistral 5 Nano, scarica il checkpoint ufficiale e convertilo nel formato GGUF di DwarfStar. La ricetta bilanciata per 64 GB tiene le proiezioni up degli esperti in MXFP4 e usa Q2_K per quelle down:

```sh
name=NemoChonk-Nano-95B-A7B-Preview
hf download "mistralai/$name" --local-dir "$name"
make -C gguf-tools quants-shared
python3 gguf-tools/mistral5_convert.py --src "$name" --quant q8_0 \
  --expert-quant mxfp4-q2_k --embed-vision \
  --out "gguf/$name-Q8_0-MXFP4-Q2_K.gguf"
```

La conversione include l’encoder di visione di Nano e la testa MTP. Il GGUF pesa 45,66 GiB; servono circa 105 GiB liberi finché convivono il checkpoint originale, di circa 59 GiB, e il risultato. Prima di usarlo leggi la [scheda e la licenza di Mistral 5 Nano](https://huggingface.co/mistralai/NemoChonk-Nano-95B-A7B-Preview).

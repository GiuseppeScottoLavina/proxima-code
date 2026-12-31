# Indica l’agente a Proxima

Apri le impostazioni **Utente** e imposta questi valori. I percorsi possono iniziare con `~/`.

```json
{
  "proxima.agentPath": "~/src/ds4/ds4-agent",
  "proxima.modelsDirectory": "~/Models",
  "proxima.qwenModel": "qwen/my-qwen.gguf",
  "proxima.deepseekModel": "deepseek/my-deepseek.gguf",
  "proxima.mistralModel": "NemoChonk-Nano-95B-A7B-Preview-Q8_0-MXFP4-Q2_K.gguf"
}
```

Serve il file del modello solo per il profilo che avvii. Se l’eseguibile sta fuori dalla cartella di DwarfStar, imposta anche `proxima.engineDirectory` con la cartella che contiene `metal/`.

Poi esegui **Verifica installazione**: controlla l’eseguibile, gli shader, ogni modello e lo spazio libero su disco, e per ogni problema apre l’impostazione da correggere.

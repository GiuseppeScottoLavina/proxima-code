# Compila l’agente companion

Con `ds4-agent` standard la chat funziona. L’agente companion aggiunge quello che serve a un pannello:

- interrompere un singolo turno e tenere caricato il modello
- mettere in coda un messaggio mentre l’agente lavora
- le modalità Lettura e Piano
- gli snapshot nativi della sessione, così una chat riaperta continua senza essere riletta
- ragionamento e strumenti in tempo reale

Compilalo dai sorgenti di Proxima, contro una copia di DwarfStar già compilata:

```sh
python3 scripts/build_interrupt.py /percorso/assoluto/di/ds4
```

Imposta `proxima.agentPath` con il `native/proxima-agent` che ottieni e `proxima.engineDirectory` con la cartella di DwarfStar, poi esegui di nuovo **Verifica installazione**.

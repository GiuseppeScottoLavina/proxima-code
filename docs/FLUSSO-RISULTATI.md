# Il transcript come flusso: risultati

Branch `panel-flow`, partito da `main` (`bad80ed`). Niente merge, niente rebase e
nessun commit su `main`. Il brief è in `docs/PROMPT-flusso.md`, che non è committato.

Verifiche sull'ultimo commit: `npm test` 140 su 140, `npm run typecheck` pulito,
`npm run smoke` passato (34 s). Chrome è presente, quindi i test geometrici di
`test/panel-ui.test.js` girano davvero sul DOM e sul foglio di stile reali, e non
vengono saltati.

## Commit, nell'ordine

| Commit | Lotto | Cosa |
|---|---|---|
| `ca6e009` | 0 | Token `--px-*` in `body`, attributo `data-look="flow"` su `<body>` |
| `be7126d` | 1 | Rail e pallini di stato, `data-state` dal JS, temi chiaro e alto contrasto |
| `794c97b` | 2 | Righe dei tool: percorso intero, anteprima dell'uscita su due righe con dissolvenza |
| `bd355ad` | 1 (correzione) | La cache del rendering dinamico torna a coprire il ragionamento e le righe `tool-call` |
| `461c07c` | 3 | Ragionamento senza corsivo, variante statica per un ragionamento vuoto |
| `9511f7b` | 4 | Collasso durante il turno, frecce tra i passi, popup `/`, pill (poi della modalità) |
| `153a940` | 2 (correzione) | Il percorso resta accanto alla sua icona e va a capo dopo una `/` |
| `b150b1c` | — | Pill limitata in larghezza, CHANGELOG, questo report |
| `c474cf9` | 3 (aggiunta) | Righe meta scritte dall'estensione: interruzione, compattazione, permessi |

I lotti 0, 1 e il primo commit del lotto 2 erano già fatti, il 2 non ancora
committato, quando ho ripreso il lavoro. Le due correzioni stanno dopo i lotti
invece che dentro, per non riscrivere la storia del branch: l'ordine dei lotti
resta, con due commit in più.

## Lotto 0, fondazione

`media/panel.css`: undici token `--px-rail`, `--px-mark-run|pending|ok|warn|err|rest`,
`--px-meta`, `--px-secondary`, `--px-hairline`, `--px-motion`. Ognuno rilegge una
variabile o un valore che c'era già. `src/panel.js`: `data-look="flow"` su `<body>`.
Nessun pixel cambia.

## Lotto 1, il flusso

- `media/panel.js`: `makeStepMark`, `setStepState` e `STEP_STATE_TEXT`. Gli stati
  sono running, pending, done, error, interrupted, ignored e neutral. Li emettono
  `startTool`, `panelEvent`, `showResult`, `groupSteps` e `closeThinking`. Il testo
  dello stato passa da `t()`, finisce in `aria-label` e nel `data-label` che il CSS
  mostra in modo visivamente nascosto.
- `media/panel.css`: il rail è il `::before` di `.chat-turn.flow .message[data-role=assistant]`.
  Il pallino è assoluto a sinistra della riga. Ci sono regole dedicate per
  `vscode-high-contrast`, `vscode-high-contrast-light` e `forced-colors`.
- Harness: i temi ad alto contrasto, il fixture `flow` e il controllo del rail a
  240, 280 e 320 px su quattro temi, anche dopo lo scorrimento con blocchi in cache.

**Correzione (`bd355ad`).** Il commit del lotto 1 impediva di sigillare qualunque
blocco dentro un `<details>`, e qualunque blocco che contenesse un pallino. Così
il testo del ragionamento e le righe `tool-call` degli agenti senza eventi non
andavano più in cache. Il rendering dinamico è tra le cose da proteggere, e con
Qwen il ragionamento è la parte più lunga di un turno. Ora non si sigilla un
blocco che sta dentro un tool **in corso**, come chiede il brief, né un blocco che
contiene un passo intero. Il testo dentro un passo torna in cache come su `main`.
`restoreBlock` ricostruisce il pallino di una riga `tool-call` dal suo solo stato,
che deve essere uno di quelli noti, e ridà alla riga `data-state` e `aria-label`.
Il test `reasoning and tool-call rows are cached…` fallisce sul codice di prima e
passa ora.

## Lotto 2, righe dei tool

- `toolInfo` legge i percorsi da destra: prima toglie il suffisso noto (`1:200`,
  `(whole file)`), poi taglia sull'ultima `/`. Un percorso con spazi resta intero.
  `setToolLabel` scrive la cartella in tenue, il nome in grassetto e l'argomento in
  mono, e mette il percorso completo nel `title`.
- La riga chiusa mostra l'anteprima dell'uscita su due righe, con la dissolvenza a
  maschera (la stessa tecnica del prompt sticky) quando il testo è più lungo.
  Aperta, mostra l'uscita completa.
- **Correzione delle prestazioni, prima del commit.** Ogni riga di uscita
  ricopiava tutta l'uscita nell'anteprima e nel tooltip. Un comando con migliaia
  di righe costava quindi in modo quadratico. Ora l'anteprima tiene i primi 2000
  caratteri, che bastano per due righe, e si aggiorna al massimo una volta per frame.
- **Correzione (`153a940`).** L'etichetta aveva base flex `auto`: un percorso
  lungo passava sulla riga successiva e lasciava l'icona da sola sulla prima. In
  più `overflow-wrap:anywhere` spezzava il nome a metà (`export.j` / `s`). Ora
  l'etichetta resta accanto all'icona e va a capo dopo le `/` (`<wbr>`); un nome
  si spezza solo se da solo non entra nella riga. Il test lo misura e fallisce sul
  CSS di prima.
- Il test sull'uscita completa della riga aperta è passato da `run()` a `withPage`.
  Con `--virtual-time-budget` Chrome non consegna l'IntersectionObserver quando
  una riga si apre dopo che il suo blocco è stato scaricato, mentre nel pannello
  vero l'uscita torna in meno di 60 ms.

## Lotto 3, meta e ragionamento

- Il corsivo è tolto (`media/panel.css`, `details.thinking .render-block`).
- Markdown: il ragionamento usa già lo stesso renderer della risposta. Ho
  verificato titoli, liste, citazioni, blocchi di codice, tabelle e link ai file.
  Non mancava niente da aggiungere.
- Variante statica: un ragionamento (o un tool) senza contenuto aveva già
  `.empty`, senza chevron e con cursore normale, ma restava nell'ordine del Tab.
  Ora `markEmpty` gli dà `tabindex="-1"`. Il Tab lo salta, le frecce del lotto 4
  lo raggiungono.

**Aggiunto dopo (`c474cf9`): le righe meta.** Mancava una fonte strutturata,
ma l'estensione ne ha una: sa quando interrompe un turno, quando il motore
compatta il contesto (lo dice la traccia) e come risponde a un permesso. Ora
scrive questi fatti nella risposta come eventi `7770`, accanto a quelli
dell'agente (`interrupted`, `compacted`, `allowed <kind> [by=…]`,
`denied <kind> [why=expired]`, documentati in `docs/protocol.md`). Il pannello li
disegna come righe `.meta-row` sul rail, con il loro pallino. Non entrano nei
gruppi e le frecce le raggiungono. Visto che stanno nel testo salvato, una chat
riaperta dalla cronologia le mostra nello stesso punto. Funziona anche con
l'agente stock, e non serve nessuna patch all'agente. Lo smoke in VS Code
verifica i tre casi (permessi, richiesta scaduta, interruzione prima di qualsiasi
output); `test/panel-ui.test.js` controlla rail, stati, testi italiani e tastiera.

Restano fuori, come **righe diagnostiche**, gli avvisi che oggi vanno nella barra
delle notifiche (sessione nativa non salvata, ripristino fallito). Riguardano la
sessione, non il turno: messi nel flusso finirebbero in un turno a caso.

Prima di questa aggiunta, il brief le dava come saltate:

- **meta, diagnostic**: nel transcript non c'è nessuna fonte strutturata.
- **interruzione del turno**: l'estensione la conosce (`turn.cancelRequested`), ma
  la mostra solo come avviso (`Turn interrupted. Model ready.`). Nel messaggio
  salvato non resta, quindi un turno riaperto dalla cronologia non potrebbe
  mostrarla. Il brief chiede che il transcript si possa ricostruire dalla
  cronologia, per questo non l'ho inventata. Un **tool** interrotto
  (`done … why=interrupted`) invece è già sul rail, con il pallino arancione, e il
  gruppo che lo contiene prende lo stesso stato. Per avere la riga del turno serve
  un dato salvato con il messaggio, o un evento dell'agente: va deciso.

## Lotto 4, interazione

- **Collasso durante il turno.** `groupSteps(record, live)` è idempotente: un
  gruppo che c'è già prende i passi che lo seguono, il sommario si riscrive sul
  posto (se ha il focus lo tiene), e un secondo gruppo nella stessa sequenza cede
  i passi al primo. Viene chiamata alla fine di ogni tool, alla chiusura del
  ragionamento e, come prima, alla fine del turno. Durante il turno restano fuori
  dai gruppi i passi in corso o in attesa, la riga ignorata di cui si sta ancora
  contando il tempo e il passo che ha il focus, cioè quello appena aperto per
  leggerlo. Il test verifica il gruppo durante il turno, il passo in corso fuori,
  il gruppo che cresce, e lo stesso `outerHTML` dopo la fine del turno e dopo una
  seconda chiamata.
- **Tastiera.** Da una riga del flusso (sommario di tool, ragionamento o gruppo,
  riga ignorata, `p.tool-call`), Su e Giù vanno alla riga precedente o successiva
  visibile; le righe dentro un gruppo chiuso non contano (`checkVisibility`).
  Home ed End vanno alla prima e all'ultima. Le altre combinazioni non le tocco.
- **Popup `/`.** Riusa `#reference-suggestions`. *Decisione presa da me, da
  confermare:* la lista viene da `src/slash-commands.js`, cioè i comandi che il
  pannello esegue da sé, e arriva con l'HTML della pagina. Non serve nessun
  messaggio nuovo tra estensione e webview. Ho lasciato fuori i comandi del
  terminale nativo (`/save`, `/switch`…), perché il pannello risponderebbe solo
  che servono il terminale. `test/slash-commands.test.js` controlla che la lista
  coincida con le azioni di `handleInput` in `src/extension.js`. Il popup si apre
  solo per una `/` a inizio prompt; un nome scritto per intero lo chiude, così
  Invio invia come prima.
- **Pill della modalità** (decisa con te il 21/12). La pill mostra la modalità
  della sessione, che prima stava solo nel menu Opzioni. Non mostra più lo stato
  del modello, che ripeteva il chip **Pronto** della riga statistiche. È un
  `<select>` nativo con un'icona per modalità; un cambio passa all'host come dal
  menu (conferma per l'Accesso completo, riavvio del modello) e la pill resta
  sulla modalità in vigore finché l'host non l'ha cambiata. Ha tre stadi, con una
  container query sulla barra del composer: icona e nome, poi solo l'icona sotto
  i 330 px, nascosta sotto i 240 px. Il selettore del modello conserva almeno
  40 px a ogni larghezza misurata.

**Saltato, per tua scelta (21/12).** La **task list**. I tool del turno danno etichetta ed esito, e sono
già nei contatori del gruppo, ma non danno un elenco di compiti. In modalità
`plan` non esiste un piano strutturato. Il brief vieta di ricavarlo dal testo, e
servirebbe un evento nuovo dall'agente (`native/`, patch), che non tocco. Per
costruirla serve un evento, per esempio `todo` con id, testo e stato.

## Rischi che restano

- Il collasso durante il turno sposta nodi mentre il testo scorre. La protezione
  per chi sta leggendo si basa solo sul focus: chi apre una riga con il mouse e poi
  sposta il focus altrove (nel composer) la vede finire nel gruppo al passo dopo.
- L'anteprima mostra l'inizio dell'uscita (2000 caratteri), non la coda. Per un
  comando lungo la coda potrebbe essere più utile, ma è una scelta di prodotto.
- `toolInfo` prende tutto ciò che segue `edit|write|…` come percorso. Un agente che
  aggiunge altro dopo il percorso (`edit a.js (3 lines)`) lo vedrebbe nel nome.
- Le righe `tool-call` degli agenti senza eventi hanno sempre il pallino grigio:
  il dato dell'esito non c'è.
- Il troncamento del selettore del modello a 280 px ("DeepSeek V4 F…") c'era già
  su `main`.

## Cosa provare a mano prima del merge, in ordine di rischio

Aprire il branch: `git switch panel-flow`, poi
`code --extensionDevelopmentPath="$PWD"` dalla cartella del repo (il repo non ha
un `launch.json`), oppure `npm run package` e installare il `.vsix` da `dist/`.

1. **Cache e scorrimento.** Apri una chat lunga dalla cronologia, con molti tool e
   ragionamenti lunghi (`proxima.dynamicRendering` è attivo di default). Scorri
   in fondo e torna in cima velocemente, più volte. Guarda tre cose: il rail
   continuo, senza buchi dove i blocchi tornano dalla cache; i pallini con lo
   stesso colore di prima; una riga di tool aperta molto in alto che mostra la sua
   uscita completa.
2. **Un turno vero con più tool.** I passi devono raggrupparsi man mano che
   finiscono, con il tool in corso fuori dal gruppo. Apri una riga mentre il turno
   gira: deve restare aperta e visibile.
3. **Interrompi un turno durante un tool** (pulsante stop). Il tool prende il
   pallino arancione, e anche il gruppo che lo contiene.
4. **Pannello stretto (240 px)**, temi chiaro e alto contrasto: percorsi lunghi,
   pallini visibili, composer senza sovrapposizioni.
5. **`/` nel composer.** Frecce e Invio; `/status` scritto per intero e Invio
   esegue il comando.
6. **Tastiera.** Tab fino a una riga del flusso, poi le frecce, Home ed End.

## Revisione dopo la prova (21/12)

Dopo la prova sul pannello vero sono emersi tre problemi.

- **Pallini che si spostavano.** Ogni pallino era posizionato rispetto alla propria
  riga. Dentro un gruppo aperto le righe sono rientrate di 4 px, e il pallino si
  spostava con loro. In verticale, alcune righe lo centravano sulla riga intera, che
  può andare a capo, e altre lo mettevano a 11 px dall'alto. Ora il flusso è piatto e
  ogni pallino sta a 6,5 px dall'alto della sua riga, cioè sulla prima riga di testo
  (22 px). L'harness misura che tutti i pallini abbiano la stessa x (8,5 px dal
  messaggio) e stiano sulla prima riga, anche dopo lo scorrimento con blocchi in cache.
- **Riquadri sempre chiusi.** I gruppi di contatori sono stati tolti, per scelta
  dell'utente: ogni passo resta una riga del flusso, durante il turno e dopo.
  `groupSteps` non esiste più. Il ragionamento resta aperto, come prima.
- **Niente riquadri di codice.** Il comando di un tool `$` ha un riquadro suo,
  evidenziato come shell con `highlight.js`, e sotto le prime due righe dell'uscita.
  Il riquadro resta visibile a riga chiusa. Un `edit` si apre sul suo diff, con le
  righe tolte e aggiunte su fondo rosso e verde. L'uscita di una riga aperta è a sua
  volta un riquadro di codice.

In più:

- **Argomenti di Mistral.** Mistral scrive `$` e `edit path=` e mette gli argomenti
  sulle righe successive. Il pannello ora li legge come comando e come file della
  riga, invece di mostrare `$` e `path=`.
- **Righe dei tool in un pannello stretto.** Risultato, tempo e stato stanno in un
  blocco a destra largo al massimo il 40% della riga, e il risultato si accorcia con
  i puntini. Così un'etichetta corta non va più a capo su quattro righe a 240 px.
- **Rail più visibile.** Il rail usa il colore del testo al 22%. Il bordo del
  pannello, usato prima, nel tema scuro quasi non si vedeva.
- **Righe dei tool su una riga sola.** Icona, cartella, nome, argomenti e, a
  destra, risultato, tempo e stato stanno in una testa che non va a capo. Quando
  manca spazio cede per prima la cartella, tagliata da sinistra (`…cs/`), poi il
  risultato, poi gli argomenti; il nome si accorcia solo se da solo non entra. Le
  priorità sono fattori di `flex-shrink` in scala (nome 1, argomenti 10⁴, risultato
  10⁵, cartella 10⁷). Con fattori minori di 1 la specifica flex applica solo una
  parte dello spazio mancante, e la riga sbordava. Sotto i 220 px il risultato esce
  dalla riga e resta nel nome accessibile.
- **Titolo dei comandi.** Una riga di comando non dice più solo "Terminale": dice
  i programmi che il comando lancia (`git status · git log`, `npm run typecheck`,
  `bash · shellcheck`). Il comando è diviso dove la shell lancerebbe un altro
  programma, mai dentro virgolette, `$( )` o un heredoc. Restano fuori `cd`,
  `echo`, `printf` e i filtri in coda a una pipe (`head`, `tail`, `wc`…). Provato
  sui comandi delle chat salvate.
- **Rifiniture.**
  - Le righe di un diff hanno il segno in una colonna sua e il testo evidenziato
    nel linguaggio del file (dall'estensione, con `highlight.js`). Il colore da diff
    vale solo per gli edit: prima anche un comando che stampava `- elenco` aveva le
    righe rosse.
  - Un comando fallito ha il riquadro rosso, uno interrotto giallo.
  - Il pallino del passo in corso "respira" con un alone, che sparisce con "Riduci
    movimento" e con i colori forzati.
  - Il test del popup `/` falliva circa 4 volte su 6 già sul commit `1598133`:
    scriveva nel composer prima del primo sync dell'host. Ora aspetta la chat e
    passa 6 volte su 6.

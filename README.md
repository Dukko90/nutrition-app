# Nutrition Panel

Web app installabile (PWA) per tenere il diario alimentare dal telefono, usando come database il foglio Google **Nutrition Panel 2.0**.

- Il foglio resta la fonte di verità: alimenti, ricette, diario e obiettivi vivono lì.
- L'app legge e scrive tramite un piccolo backend Apps Script legato al foglio.
- Funziona anche offline: le aggiunte vanno in coda e partono appena torna la rete.

## Come è fatto

```
Telefono (PWA su GitHub Pages)  ──fetch──▶  Apps Script (web app)  ──▶  Google Sheet
index.html, app.js, sw.js                    apps-script/Code.gs          Nutrition Panel 2.0
```

| Scheda del foglio | Contenuto |
|---|---|
| Dashboard | Riepilogo del giorno (C2 = data del diario: fino alle 5 del mattino è ancora ieri), ripartizione per pasto, ultimi 14 giorni con grafico; colonna **Stima** (≈ sui giorni stimati) e, sotto la media, la **media senza giorni stimati** |
| Diario | Una riga per alimento mangiato: data, ora, pasto, alimento, quantità, macro (valori fissati al momento dell'inserimento), ID, ordine nel pasto |
| Alimenti | Database degli alimenti: valori riferiti a "Q.tà rif." nell'unità indicata. Colonna K **Passo** (facoltativa): di quanto cambiano i pulsanti − / + dell'app per quell'alimento |
| Ricette | Una riga per ricetta: porzioni e valori **per porzione**, calcolati dalle formule. Colonna J **Passo** (facoltativa), in porzioni |
| Ingredienti | Righe ricetta → ingrediente → quantità (della ricetta intera). Gli ingredienti non presenti in Alimenti sono evidenziati in rosso |
| Mesi | Una riga per ogni mese condensato: giorni registrati, giorni stimati, media al giorno, media al giorno senza i giorni stimati, creatina al giorno e totali di kcal, macro e creatina (si crea da sola alla prima condensazione) |
| Archivio | Le righe del Diario dei mesi condensati, con le stesse colonne (si crea da sola) |
| Giorni | Una riga per giorno del diario: kcal, proteine, carboidrati, lipidi, *Stimato* (sì / vuoto), creatina e numero di voci. La scrive lo script, la legge Turboanalisi (vedi sotto). Non va modificata a mano |
| Obiettivi | Un obiettivo per ogni giorno della settimana (righe 5–11, da lunedì a domenica; C:J = minimo e massimo di kcal, proteine, carboidrati, lipidi; celle gialle: solo minimo = quota da superare, solo massimo = tetto, entrambi = intervallo, vuote = nessun obiettivo). Il giorno della settimana è quello del diario, che cambia alle 5 del mattino. Dall'app: Impostazioni > Obiettivi per giorno |
| Impostazioni | Elenco pasti, alimenti abituali per pasto, template di inizio giorno (colonne J:L: pasto, alimento, quantità abituale), giorni stimati segnati a mano (colonne N:O: data, sì/no) |

Per aggiungere una ricetta: dall'app (**Ricettario → + Ricetta**), oppure a mano scrivendo gli ingredienti in **Ingredienti** (con il nome della ricetta nella colonna A) e una riga con nome e porzioni in **Ricette**. I valori si calcolano da soli; una ricetta scritta a mano l'app la vede al prossimo "Aggiorna catalogo".

## Installazione (una volta sola)

### 1. Backend Apps Script

1. Apri il foglio **Nutrition Panel 2.0** → menu **Estensioni → Apps Script**.
2. Sostituisci il contenuto di `Codice.gs` con quello di [`apps-script/Code.gs`](apps-script/Code.gs) e aggiungi un secondo file `Comune.gs` con il contenuto di [`apps-script/Comune.gs`](apps-script/Comune.gs) (il codice comune alle tre app).
3. Nelle **Impostazioni progetto** (icona ingranaggio) imposta il fuso orario *Europe/Rome* (oppure spunta "Mostra file manifest appsscript.json" e incolla [`apps-script/appsscript.json`](apps-script/appsscript.json)).
4. Torna all'editor, scegli la funzione **`setup`** in alto e premi **Esegui**. Autorizza l'accesso al foglio. Nel log compare `TOKEN: ...`: copialo.
5. (Facoltativo) Esegui **`test`**: il log deve mostrare il numero di alimenti e ricette.
6. Scegli la funzione **`inizializza`** e premi **Esegui** (va fatto una volta sola): crea la scheda **Giorni** e installa il trigger che ogni mattina condensa i mesi chiusi e ricostruisce Giorni (vedi *Storico*) e quello del backup della domenica (vedi *Backup*). Se la esegui di nuovo non crea doppioni.
7. **Esegui il deployment → Nuovo deployment** → tipo **Applicazione web**:
   - Esegui come: **Me**
   - Chi ha accesso: **Chiunque**
8. Copia l'**URL dell'applicazione web** (finisce con `/exec`).

"Chiunque" serve perché il telefono possa chiamare lo script senza login Google; senza il token però lo script risponde solo con un errore.

### 2. Pubblicazione dell'app

Repo → **Settings → Pages** → *Source*: **Deploy from a branch**, branch `main`, cartella `/ (root)` → Save. Dopo un minuto l'app è su `https://dukko90.github.io/nutrition-app/`.

### 3. Sul telefono

1. Apri l'indirizzo con Firefox o Chrome.
2. Nella schermata **Impostazioni** incolla URL dello script e token → **Salva e prova**. Da lì in poi il riquadro resta nascosto: per cambiarli, **✎ Modifica collegamento** in fondo alle Impostazioni.
3. Menu del browser → **Aggiungi alla schermata principale** (Firefox) o **Aggiungi a schermata Home** / "Installa app" (Chrome).

## Uso

- **Il giorno del diario cambia alle 5 del mattino**, non a mezzanotte: ciò che segni tra mezzanotte e le 5 finisce nel giorno prima (con l'ora vera). Vale per l'app, per lo script (storico e condensazione) e per la Dashboard (C2). Le voci già registrate prima di questa regola restano dove sono.
- **+** apre la ricerca: scegli il pasto, cerca (accenti e maiuscole non contano), tocca un risultato, imposta la quantità.
- Gli **abituali** del pasto (da Impostazioni nel foglio) compaiono come scorciatoie, insieme agli alimenti recenti.
- Ogni giorno il diario parte con le voci del **template di inizio giorno**, a quantità 0 e su sfondo rigato. Il primo **+** registra la quantità abituale (o un passo, se il template non ne ha una), poi **− / +** vanno a passi come sulle altre voci; toccando il nome scegli la quantità ("abituale" ripropone quella del template). Nel foglio finisce soltanto ciò che registri.
- Il template si modifica in **Impostazioni → Template di inizio giorno**: **+ Aggiungi** cerca un alimento, − / + cambiano la quantità abituale, × toglie una voce (con Annulla), **Copia da oggi** lo sostituisce con il diario del giorno mostrato. Si salva nel foglio (Impostazioni, colonne J:L), dove puoi anche modificarlo a mano.
- Anche i **pasti** si gestiscono da lì: pulsante **✎ Gestisci i pasti** sotto il template. Nel pannello scrivi nel campo per rinominarlo, **↑ ↓** cambiano l'ordine (quello del diario), **×** lo elimina e **+ Aggiungi** ne crea uno nuovo in fondo (al massimo 12). Rinominando un pasto il nome cambia anche nelle voci già registrate (Diario e Archivio), negli abituali e nel template; eliminandolo scegli in quale pasto passano le sue voci, che finiscono in fondo a quel pasto. Lo script aggiorna anche l'elenco in Impostazioni (colonna B dalla riga 9, con le note sotto), i menu a tendina degli abituali e del template e la tabella *Per pasto* della Dashboard (una riga per pasto). Serve la connessione: prima partono le modifiche in coda.
- **↻ ieri** su un pasto copia in un colpo le voci dello stesso pasto del giorno prima, con le stesse quantità (il giorno prima viene riletto dal foglio al momento; senza rete usa la copia sul telefono).
- **Tieni premuta una voce** e trascinala per cambiarne la posizione nel pasto, oppure lasciala in un altro pasto. L'ordine viene salvato nella colonna Ordine del Diario. Anche le voci vuote del template si trascinano, anche in un altro pasto: la loro posizione resta sul telefono per la giornata (nel foglio non c'è nessuna riga) e il + le registra in quel punto.
- I pulsanti **− / +** su ogni voce cambiano la quantità senza aprirla (10 g/ml alla volta, 1 per le unità, oppure il **passo** dell'alimento). Il passo si imposta nella colonna **Passo** di Alimenti o Ricette, oppure dall'app: tocca il nome di una voce e cambia il campo **Passo − / +** in fondo al foglio quantità (vuoto = predefinito). Dallo stesso foglio quantità, **✎ Modifica alimento** apre la scheda dell'alimento (nome, quantità di riferimento, unità, valori, categoria, passo). Se cambi il nome, lo script lo aggiorna anche in Ingredienti, preferiti, template, Diario e Archivio. Le voci già registrate tengono i loro valori finché non ne cambi la quantità (se nel frattempo l'alimento ha cambiato unità, la voce si ricalcola in proporzione ai suoi valori); per le ricette il pulsante è **✎ Modifica ricetta**. Una voce che arriva a 0 (con − o scrivendo 0 nel dettaglio) esce dal diario e dal foglio: se l'alimento è nel template di quel pasto torna voce vuota nello stesso punto, altrimenti sparisce (con Annulla). Si può eliminare anche dal dettaglio con **Elimina**.
- La sezione **Ricettario** elenca alimenti e ricette, con ricerca e filtro per categoria (o solo le ricette). Tocca una voce per vederne valori, ingredienti e dove è usata; da lì **Modifica** ed **Elimina**. **+ Alimento** e **+ Ricetta** ne creano di nuovi; nel modulo alimento (nuovo o in modifica) **▥ Codice a barre** compila i valori da Open Food Facts, lasciando il nome scritto, e **↺ Valori di prima** li annulla (anche dalla ricerca dell'aggiunta: "+ Nuova ricetta").
- Una ricetta si modifica dall'app scegliendo nome, porzioni, passo e ingredienti (quantità della ricetta intera): lo script scrive solo Ricette A, B, J e Ingredienti A:C, e i valori per porzione restano calcolati dalle formule del foglio. Rinominando una ricetta il nome cambia anche in Diario, Archivio, abituali e template.
- Eliminando un alimento sparisce da Alimenti, dagli abituali e dal template; nelle ricette che lo usano resta come ingrediente "mancante" (vale 0). Eliminando una ricetta spariscono la sua riga in Ricette e i suoi ingredienti. Le voci già nel diario restano sempre.
- Tocca una voce per cambiarne quantità o pasto, o per eliminarla (c'è "Annulla"). Con la matita **✎ cambia** accanto al nome lo sostituisci con un altro, mantenendo giorno, pasto e ora.
- **Ricettario → + Alimento** aggiunge un alimento al foglio senza metterlo nel diario; dalla ricerca di Aggiungi puoi scegliere tra "Salva e basta" e "Salva e aggiungi".
- **▥** nella ricerca apre il lettore di codici a barre: i valori arrivano da Open Food Facts e vanno controllati con l'etichetta prima di salvare. La lettura con la fotocamera funziona solo su Chrome (Firefox non ha l'API BarcodeDetector): su Firefox si scrive il codice EAN a mano.
- Il pallino in alto a destra: verde = sincronizzato, giallo = modifiche in coda, rosso = offline. Se lo script risponde con un errore passeggero (token non valido, foglio occupato, pagina d'errore di Google) le modifiche restano in coda e ripartono da sole; si scartano solo quelle che lo script rifiuta davvero (per esempio una voce che non esiste più).

## Pasti liberi e giorni stimati

Per cene, cenoni e feste in cui non riesci a segnare tutto:

- Nel pannello **Aggiungi** di ogni pasto, in cima, c'è la riga **Pasto libero, a occhio** con le stime rapide: **Cena abbondante** (1200 kcal), **Cenone** (2000), **Festa** (3000). Un tocco aggiunge la voce al pasto; poi la correggi con **− / +** (100 kcal alla volta) o toccandola.
- Sono normali alimenti della categoria **Stime** nella scheda Alimenti, con unità **kcal**: la quantità è la stima stessa (es. "Cenone 2.000 kcal"). Le modifichi, o ne aggiungi altre, dal **Ricettario** (categoria Stime, unità kcal): la riga mostra tutti gli alimenti di quella categoria.
- Macro stimati con proporzioni tipiche di un pasto fuori casa: 15% proteine, 45% carboidrati, 40% grassi (circa un terzo saturi). Non sono precisi, ma tengono la media molto più vicina al vero di un giorno lasciato a metà.
- Un giorno con una stima (quantità > 0) diventa **stimato** da solo. Sotto il riepilogo del diario c'è la bandierina **≈ Giorno stimato**: toccandola togli o rimetti il segno a mano (per esempio se hai segnato tutto voce per voce ma sai che è approssimato). Il segno a mano vince su quello automatico e si salva in Impostazioni, colonne N:O; riportandolo uguale all'automatico la riga sparisce.
- Nello **Storico** i giorni stimati hanno la barra ambra e l'etichetta "≈ stimato". Sopra le medie scegli **Con i giorni stimati** o **Senza**: la scelta vale anche per le medie dei mesi, che riportano quanti giorni stimati contengono.

## Storico

- Lo **Storico** mostra il grafico degli ultimi 7/14/30 giorni **fino a ieri** (oggi è incompleto e non entra né nel grafico né nelle medie: lo vedi nel diario), poi i **giorni** non ancora condensati e sotto i **mesi** condensati (media al giorno sui giorni registrati).
- Dal **15 di ogni mese** il mese precedente viene condensato: i suoi totali diventano una riga della scheda **Mesi** e le sue righe si spostano dal **Diario** all'**Archivio**. Prima del 15 vedi quindi i giorni del mese scorso e di quello corrente, dopo il 15 solo quelli del mese corrente.
- Lo fa il trigger del mattino (`installaTrigger`, una volta sola): gira ogni giorno tra le 5 e le 6, appena cambiato il giorno del diario, e lavora solo quando c'è un mese da chiudere, quindi se un 15 salta recupera il giorno dopo. (Un trigger installato prima, alle 3, funziona lo stesso: condensa solo un giorno più tardi.) Se il trigger manca, la condensazione parte comunque alla prima apertura dello Storico dopo il 15.
- Perché: lo script legge tutto il Diario a ogni richiesta, quindi tenerlo corto (al massimo un mese e mezzo) mantiene l'app veloce. L'Archivio si legge solo in casi rari (un giorno vecchio aperto dall'app, una voce archiviata modificata, il grafico a 30 giorni subito dopo il 15) e solo per la parte che serve.
- I giorni archiviati restano consultabili e modificabili dall'app; se modifichi o elimini una voce archiviata, o cambi a mano il segno "stimato" di un suo giorno, la riga del mese in **Mesi** si ricalcola.
- **Fonti proteiche**: un cerchio, sia nel diario (il giorno aperto) sia nello Storico (il periodo scelto, con o senza i giorni stimati), mostra da dove arrivano le proteine, in percentuale dei grammi. I gruppi sono le categorie degli alimenti (Latticini, Carne e salumi, Pesce, Uova, Legumi, Cereali e pane; il resto è *Altro*); *Integratori e barrette* conta tra i Latticini, perché di solito sono proteine del latte, ma è la parte a barre bianche dello spicchio, con la sua percentuale; le ricette si dividono tra i loro ingredienti.
- **Creatina**: è l'alimento *Creatina* (0 kcal, in grammi, passo 1 g), con 6 g nel template (Stabili). Conta ogni alimento il cui nome inizia con "Creatina". Lo Storico mostra la media di grammi al giorno nel periodo scelto (7/14/30) e nei mesi: sui giorni registrati, con 0 nei giorni senza creatina, a partire dal primo giorno in cui l'hai segnata (come tutto lo Storico, fino a ieri). In **Mesi** ci sono le colonne *Creatina g/giorno* e *Creatina totale g*; nella **Dashboard** la colonna *Creatina* (oggi rispetto ai grammi del template, ultimi 14 giorni e media).
- Dall'editor: **`anteprimaCondensazione`** mostra nel log cosa verrebbe condensato senza toccare il foglio; **`condensaMesi`** la esegue subito.

## Backup

- Ogni **domenica tra le 4 e le 5** il trigger `backupFoglio` fa una copia completa del foglio (tutte le schede, formule e grafici) nella cartella **Backup Nutrition Panel**, creata dallo script accanto al foglio in *[2.2] Dieta*. Il nome è `Nutrition Panel 2.0 - backup aaaa-mm-gg`.
- Restano le ultime **8 copie** (circa due mesi): le più vecchie vanno nel cestino di Drive, da cui si recuperano per 30 giorni. Per tenere una copia per sempre rinominala (es. aggiungi "tienila" in fondo): lo script tocca solo i nomi esatti.
- La cartella si può spostare o rinominare: lo script la ritrova dall'id salvato nelle proprietà (`BACKUP_CARTELLA_ID`). Se la cancelli, al backup dopo ne crea una nuova accanto al foglio.
- Dall'editor: **`backupFoglio`** fa subito un backup (una seconda copia nello stesso giorno sostituisce la prima). Il trigger richiede l'accesso a Google Drive, che l'editor chiede di autorizzare la prima volta.
- Per ripristinare: apri la copia, controlla che sia quella giusta e usala al posto dell'originale (oppure copia le schede che ti servono). Le copie contengono anche una copia dello script, ma senza trigger né deployment: non fanno nulla da sole.

## Aggiornare il backend

Lo pubblica Claude con `clasp` (carica `Code.gs` e `Comune.gs` e aggiorna il deployment esistente: l'URL resta lo stesso). A mano: incolla i due file, poi **Esegui il deployment → Gestisci deployment → modifica (matita) → Versione: Nuova versione → Esegui il deployment**.

## File comuni alle tre app

Nutrition Panel, Gym Tracker e Turboanalisi condividono alcuni file, **identici nei tre repository** (che stanno uno accanto all'altro, in `~/Projects`):

| File | Cosa contiene |
|---|---|
| `comune.js` | Interfaccia: avvisi (toast), rotella dei pulsanti, pannello dal basso trascinabile, tastiera, date, salvataggio locale |
| `apps-script/Comune.gs` | Backend: token, richieste POST, lock, lettura dei valori, backup settimanale, scheda Giorni |
| `tests/fake-sheets.js`, `tests/e2e-base.cjs` | Fogli Google simulati e base delle prove nel browser |
| `strumenti/comune.sh`, `strumenti/togli-funzioni.py` | Controllo delle copie e strumento di pulizia |

Si cambiano in un repository e si ricopiano negli altri con `strumenti/comune.sh copia`; `strumenti/comune.sh` da solo controlla che siano uguali. Le funzioni che dipendono dall'app restano nel suo `app.js` / `Code.gs`.

## Scheda Giorni (il collegamento con Turboanalisi)

- Lo script tiene aggiornata la scheda **Giorni**: a ogni voce aggiunta, modificata o eliminata dall'app ricalcola solo quel giorno; ogni mattina, con la condensazione, la ricostruisce per intero (così prende anche le modifiche fatte a mano nel Diario). Se cambi la categoria di un alimento da o verso *Stime*, la ricostruisce subito.
- Le regole del diario (giorni stimati, creatina, giorno che cambia alle 5) restano qui: Turboanalisi legge solo Giorni, cercando le colonne per nome. Si possono aggiungere colonne in fondo, ma i nomi delle colonne esistenti non vanno cambiati.

## Sicurezza

- Il token sta solo nelle proprietà dello script e nel telefono, mai nel repo. Per cambiarlo esegui `resetToken()` e aggiorna il token nell'app (nel frattempo le modifiche restano in coda sul telefono).
- L'app manda tutte le richieste in POST, letture comprese: il token viaggia nel corpo della richiesta e non compare mai in un indirizzo.
- Lo script scrive i testi (nomi, pasti, unità) in modo che il foglio non li scambi mai per formule, anche se arrivano da Open Food Facts; un nome non può cominciare con `=`, `+` o `@`.
- Il repo è pubblico ma contiene solo codice: nessun dato del foglio.

## Sviluppo

Nessuna build: sono file statici. Per provarla in locale `python3 -m http.server` nella cartella del repo.

Test (Playwright è installato una volta sola in `~/.local/lib/node_modules`, `NODE_PATH` in `~/.bashrc`; il browser è Brave se c'è, oppure quello in `CHROME`):

- `node tests/backend.test.js`: lo script su fogli simulati (diario, scheda Giorni, giorni stimati, condensazione).
- `node tests/e2e.cjs [cartella-screenshot]`: l'app in Chromium collegata al vero Code.gs su fogli simulati, con la coda offline; con la cartella salva gli screenshot in tema chiaro e scuro.
- La prova dell'integrazione con palestra e Turboanalisi sta nel repository health-app (`tests/integrazione.test.js`).

Ad ogni rilascio incrementa `APP_VERSION` in `app.js` e `VERSION` in `sw.js`.

# Changelog

## 0.5.0

### Nuove funzioni
- **Regolazioni immagine** (facoltative, valgono per anteprima e PDF): scala di grigi, bianchi e neri automatici (lo sfondo chiaro diventa bianco, il testo si scurisce), slider di contrasto (−50/+100) e luminosità (±50).
- **Pulsante "Modalità fotocopia"**: attiva in un clic grigi + bianchi/neri automatici + contrasto. Ripremendolo si torna alle regolazioni precedenti; "Colori originali" azzera tutto.
- **Più documenti nello stesso PDF**: "Aggiungi e passa al prossimo" salva il documento corrente (con formato, impaginazione e regolazioni del momento) nell'elenco e svuota fronte/retro. Ogni documento occupa la propria pagina; l'elenco si può riordinare o svuotare. Alla generazione si aggiunge anche il documento in lavorazione, se completo.
- **Intestazione pagina** facoltativa (es. "Mario Rossi – venditore"), stampata in alto a sinistra con le lettere accentate.
- **Angoli arrotondati** per le tessere ID-1 (raggio 3,18 mm come CIE, tessera sanitaria e patente): attivi di default per il formato ID-1, disattivati per la carta d'identità cartacea, sempre modificabili.

### Altre modifiche
- Con un solo lato e impaginazione "affiancati" il documento è in alto nella pagina (prima era centrato).
- L'elenco resta solo in memoria: chiudendo o ricaricando la pagina viene cancellato, nessun dato salvato.

## 0.4.0

### Correzioni
- **Zoom non centrato sul mouse**: la formula del pan usava la scala base invece di quella ingrandita, quindi il punto sotto il cursore scivolava via a ogni scatto. Ora il punto della foto sotto il puntatore resta fermo.
- **Foto che spariva**: il pan non aveva limiti. Ora il centro della vista resta sempre sopra la foto.
- **Trascinamento durante l'inserimento dei 4 punti**: ogni pressione inseriva subito un punto. Ora un punto viene inserito solo con un clic senza movimento (tolleranza 6 px); se trascini, la foto si sposta.
- Pinch a due dita su touch (prima era indicato nella guida ma non implementato); pinch del trackpad più fluido.
- Chiudendo l'editor con una selezione manuale incompleta restavano 1–3 punti e l'export falliva: ora si ripristinano gli angoli precedenti.
- "Rileva documenti" rilevava un solo lato: ora rileva fronte e retro.
- L'URL della miniatura veniva revocato prima del caricamento (miniatura vuota in alcuni browser).
- Nell'anteprima piccola la rotellina non blocca più lo scorrimento della pagina; il touch scorre la pagina e un tocco apre l'editor.
- Il layout "affiancato" con la carta cartacea aperta (160 mm) riduceva il documento senza avvisare: ora fronte e retro vengono sovrapposti per mantenere le dimensioni reali, con un avviso.
- Pixel trasparenti (PNG) che diventavano neri nel JPEG del PDF.
- CSP: rimosso `'unsafe-eval'` (non necessario, verificato con il rilevamento OpenCV).

### Miglioramenti
- PDF a 300 dpi: ogni documento è un'immagine separata alla sua risoluzione, non più una pagina intera rasterizzata a 150 dpi. File più nitidi e più leggeri.
- Supersampling nella correzione prospettica: testi piccoli meno seghettati.
- Immagine di lavoro fino a 2800 px (prima 1800).
- Gli angoli inseriti a mano possono essere cliccati in qualsiasi ordine: vengono ordinati automaticamente.
- Orientamento automatico se il documento è fotografato in verticale; pulsante "Ruota 90°".
- Lente d'ingrandimento durante il trascinamento degli angoli e l'inserimento manuale.
- Maniglie trasparenti con un punto centrale: si vede l'angolo reale sotto la maniglia.
- Tastiera nell'editor: frecce per spostare il punto selezionato (Maiusc = ×10), 1–4 per selezionarlo, +/−/0 per lo zoom, Ctrl+Z per annullare l'ultimo punto, Esc per chiudere.
- Incolla una foto dagli appunti con Ctrl+V.
- Metadati PDF (titolo, producer, data).

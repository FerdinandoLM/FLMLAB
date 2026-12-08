# Scansioni PDF 0.1.0

Crea un PDF multipagina da foto di documenti (A4, A3, verticali o orizzontali), raddrizzando ogni foglio. Tutto avviene nel browser: nessun upload.

## Uso
1. Carica le foto (selezione multipla, trascinamento o Ctrl+V). I bordi di ogni foglio vengono rilevati automaticamente.
2. Controlla le pagine nella griglia: riordinale trascinandole (o con ← →), ruotale con ↻, scegli il formato di ciascuna (A4, A3, proporzioni della foto) se diverso da quello predefinito.
3. Clicca una pagina per aprire l'editor: trascina gli angoli (con lente), zoom con rotellina/pinch, "Foto intera", "Rileva bordi", "Ridisegna angoli". Con ‹ › (o PagSu/PagGiù) passi alla pagina successiva senza chiudere.
4. Facoltativo: "Modalità fotocopia" (uniforma illuminazione + grigi + bianchi/neri automatici) o regolazioni singole.
5. "Genera PDF": ogni pagina è un'immagine JPEG a piena pagina nel formato scelto, a 150/200/300 dpi.

## Note tecniche
- L'orientamento (verticale/orizzontale) di ogni pagina segue la forma del foglio nella foto; ↻ ruota di 90°.
- A4 e A3 hanno le stesse proporzioni: dalla foto non si distinguono, per questo il formato si sceglie (predefinito + per pagina).
- In memoria restano solo i file originali, gli angoli e piccole miniature: si possono caricare decine di pagine. Le foto vengono rielaborate una alla volta durante la generazione.
- Va servita da un server web (anche locale), non aperta come file://, perché usa un Web Worker.
- `assets/vendor/opencv.js` è lo stesso di cimaker e viene caricato solo per il rilevamento automatico.

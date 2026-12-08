# P7M Preview v0.6

Estensione Chrome/Chromium non pacchettizzata per aprire allegati `.p7m` direttamente nel browser.

## Novità v0.6

La v0.5 riusciva ad avviare correttamente il download dal portale PEC, ma alcuni gestionali restituiscono il P7M come **download nativo del browser** (anche tramite POST). In quel caso i byte non passano da `fetch`, XHR o Blob della pagina e non possono essere letti dal content script.

La v0.6 aggiunge una cattura temporanea tramite `chrome.debugger` + Chrome DevTools Protocol:

1. click destro sul P7M;
2. l'estensione collega temporaneamente il debugger alla sola scheda corrente;
3. richiama il normale metodo Angular `downloadAttachment` del portale;
4. intercetta la risposta HTTP a livello browser;
5. legge il P7M e sostituisce il download con una risposta vuota, così il file non deve essere salvato su disco;
6. apre il P7M nel viewer dell'estensione;
7. il debugger viene scollegato subito dopo la cattura, oppure automaticamente dopo 25 secondi.

Sono gestiti anche iframe e iframe fuori processo (OOPIF) tramite flat debugger sessions.

## Nota sul permesso Debugger

Chrome mostra un avviso/indicatore quando un'estensione usa il debugger. In P7M Preview il debugger viene attivato **solo dopo il comando esplicito dal menu contestuale**, esclusivamente sulla scheda corrente e per il tempo necessario ad acquisire il P7M.

Se gli Strumenti per sviluppatori sono aperti sulla stessa scheda, Chrome potrebbe impedire all'estensione di collegare il debugger: chiudili e riprova.

## Aggiornamento

1. Estrai la cartella.
2. Apri `chrome://extensions/`.
3. Rimuovi/disattiva la versione precedente oppure seleziona la nuova cartella.
4. Premi **Ricarica** sull'estensione.
5. Ricarica completamente la pagina PEC con **Ctrl+R**.
6. Click destro direttamente sul nome `.p7m` → **Apri allegato P7M con P7M Preview**.

## Privacy

L'elaborazione del P7M resta locale nel browser. Il contenuto non viene inviato a server esterni dall'estensione.

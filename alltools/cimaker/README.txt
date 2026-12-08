DOCUMENTI PDF — versione 0.2.1
================================

INSTALLAZIONE
1. Inserire una build compatibile OpenCV.js in assets/vendor/opencv.js (istruzioni in assets/vendor/README.txt).
   L'app ora attende esplicitamente l'inizializzazione WebAssembly e mostra un errore leggibile se il file manca o non viene caricato.
2. Caricare via FTP l'intera cartella "documenti-pdf" sul proprio hosting.
3. Aprire https://tuodominio/documenti-pdf/.
4. Non servono PHP, database, Node.js o build sul server.

REQUISITI
- Hosting statico con HTTPS consigliato.
- Browser moderno con JavaScript e WebAssembly abilitati.
- File assets/vendor/opencv.js già incluso.

PRIVACY E RETE
Le fotografie vengono lette e processate esclusivamente nel browser. Non vengono inviate al server. Il server distribuisce soltanto file statici. Tutte le dipendenze devono essere ospitate localmente; non sono usate CDN, API, telemetria, cookie o storage persistente.

MOTORE DI ELABORAZIONE
- OpenCV.js, distribuzione browser ufficiale, caricata da assets/vendor/opencv.js.
- Rilevamento: conversione in scala di grigi, Gaussian blur, Canny, dilatazione, findContours, approxPolyDP e verifica geometrica dei quadrilateri.
- Correzione prospettica: getPerspectiveTransform e warpPerspective.
- Tutti gli algoritmi sono deterministici e non basati su AI/ML/DNN.
- L'interfaccia, il trascinamento dei vertici e l'impaginazione PDF sono gestiti da JavaScript.
- Il PDF viene generato localmente dal codice incluso nel progetto.

FUNZIONAMENTO
- Caricare fronte e/o retro.
- Il rilevamento propone i quattro angoli del quadrilatero più plausibile.
- Verificare e, se necessario, correggere i vertici trascinandoli.
- Se il rilevamento non riesce, viene proposta una selezione manuale iniziale.
- Scegliere formato e impaginazione, quindi generare il PDF A4.

LIMITAZIONI
Il rilevamento geometrico può sbagliare con riflessi, ombre, sfondi complessi, bordi poco contrastati, documenti coperti o forme rettangolari concorrenti nell'immagine. Verificare sempre i quattro vertici prima dell'esportazione. Il profilo carta cartacea è indicativo e modificabile tramite formato personalizzato.

PROFILI
- ID-1: 85,60 × 53,98 mm.
- Carta cartacea aperta: 160 × 115 mm.
- Carta cartacea chiusa: 80 × 115 mm.
- Personalizzato.

SICUREZZA
La Content Security Policy limita le connessioni a 'self'. Per documenti reali, usare HTTPS, proteggere l'accesso al sito e verificare che il server non inserisca script di terze parti. Per isolamento completo, ospitare l'app in LAN senza accesso Internet.

# Estrattore P7M

Webapp PHP per estrarre il contenuto di file `.p7m` (CMS/CAdES) su hosting condiviso.

## Requisiti

- PHP 8.0 o superiore
- estensione OpenSSL con `openssl_cms_verify()`
- `ZipArchive` opzionale: se manca, viene usato il generatore ZIP integrato
- cartella `storage/jobs` scrivibile da PHP

## Funzioni principali

- **1 file `.p7m`**: estrae e scarica subito il documento
- **2 o più file `.p7m`**: scelta tra download multiplo o ZIP
- dettagli per ogni file estratto: nome, dimensione, MIME, hash SHA-256
- dati principali del certificato del firmatario, se disponibili
- supporto automatico ai **P7M annidati** fino a `MAX_NESTED_DEPTH`
- drag & drop, rimozione singoli file, svuota elenco, overlay di caricamento
- eliminazione automatica dei temporanei dopo 30 minuti

## Installazione rapida su Serverplan

1. Carica la cartella `p7m-extractor` sul tuo spazio web, ad esempio in `/public_html/p7m/`.
2. Verifica che `storage/jobs` sia scrivibile da PHP.
3. Apri `https://tuodominio.it/p7m/diagnostics.php`.
4. Se tutto è OK, usa `index.php` oppure direttamente la cartella `/p7m/`.
5. Dopo i test puoi eliminare `diagnostics.php` e `server-check.php`.

## Note importanti

- Il servizio estrae il contenuto della busta P7M e ne controlla la validità crittografica.
- **Non** effettua verifiche OCSP/CRL, non controlla la revoca del certificato e non sostituisce una verifica legale qualificata della firma digitale.
- I file caricati vengono conservati solo temporaneamente per il tempo necessario al download.

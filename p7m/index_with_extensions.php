<?php
declare(strict_types=1);

require_once __DIR__ . '/functions.php';

securityHeaders();

$storageError = null;
try {
    cleanupExpiredJobs();
} catch (Throwable $e) {
    $storageError = $e->getMessage();
}

$phpOk = PHP_VERSION_ID >= 80000;
$opensslOk = extension_loaded('openssl') && function_exists('openssl_cms_verify');
$ready = $phpOk && $opensslOk && $storageError === null;

$uploadMax = ini_get('upload_max_filesize') ?: '?';
$postMax = ini_get('post_max_size') ?: '?';
?>
<!doctype html>
<html lang="it">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title><?= escape(APP_NAME) ?></title>
    <link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
    <link rel="icon" type="image/png" href="assets/favicon.png">
    <link rel="apple-touch-icon" href="assets/favicon.png">
    <link rel="stylesheet" href="assets/style.css">
</head>
<body>
<main class="page-shell">
    <div class="container narrow">
        <section class="hero-card">
            <div class="hero-head">
                <div>
                    <p class="eyebrow">P7M Extractor - Di <a href="https://github.com/FerdinandoLM/" target="_blank" rel="noopener noreferrer">FerdinandoLM</a> per FLMLab</p>
                    <h1>Estrai file P7M</h1>
                    <p class="subtitle">Carica una o più buste <strong>.p7m</strong>, estrai il documento contenuto e scaricalo in chiaro.</p>
                </div>
                <span class="status-pill <?= $ready ? 'ok' : 'bad' ?>"><?= $ready ? 'Sistema pronto' : 'Configurazione da verificare' ?></span>
            </div>

            <?php if (!$ready): ?>
                <div class="notice error">
                    <strong>La webapp non è ancora pronta.</strong>
                    <ul>
                        <?php if (!$phpOk): ?><li>Serve PHP 8.0 o superiore.</li><?php endif; ?>
                        <?php if (!$opensslOk): ?><li>Serve l’estensione OpenSSL con <code>openssl_cms_verify()</code>.</li><?php endif; ?>
                        <?php if ($storageError !== null): ?><li><?= escape($storageError) ?></li><?php endif; ?>
                    </ul>
                    <p>Apri <a href="diagnostics.php">diagnostics.php</a> per i dettagli.</p>
                </div>
            <?php endif; ?>

            <div class="support-callout">Non riesci ad estrarre un documento? Vuoi segnalare una anomalia o suggerire una nuova funzionalità? <a href="mailto:ferdinandolamattina@gmail.com">Scrivimi via email</a>.</div>

            <form action="process.php" method="post" enctype="multipart/form-data" id="uploadForm" class="upload-stack">
                <label class="dropzone" id="dropzone" for="p7mFiles">
                    <span class="folder-icon" aria-hidden="true">📁</span>
                    <span class="drop-title">Trascina qui i file <code>.p7m</code></span>
                    <span class="drop-subtitle">anche più file contemporaneamente</span>
                    <span class="choose-button">Scegli file</span>
                    <input
                        id="p7mFiles"
                        name="p7m_files[]"
                        type="file"
                        accept=".p7m,application/pkcs7-mime,application/x-pkcs7-mime"
                        multiple
                        required
                        <?= $ready ? '' : 'disabled' ?>
                    >
                </label>

                <div class="selection-panel hidden" id="selectionPanel" aria-live="polite">
                    <div class="selection-head">
                        <div>
                            <strong id="selectionTitle">Nessun file selezionato</strong>
                            <p id="selectionMeta">Aggiungi uno o più file .p7m</p>
                        </div>
                        <button type="button" class="text-action hidden" id="clearSelection">Svuota elenco</button>
                    </div>
                    <div class="file-preview-list" id="selectionList"></div>
                </div>

                <fieldset id="downloadChoice" class="choice-panel hidden">
                    <legend>Per più file, scegli il tipo di download</legend>
                    <label class="choice-card">
                        <input type="radio" name="mode" value="separate" checked>
                        <span>
                            <strong>Download multiplo</strong>
                            <small>Pagina con i singoli documenti, dettagli e pulsante “Scarica tutti”.</small>
                        </span>
                    </label>
                    <label class="choice-card">
                        <input type="radio" name="mode" value="zip">
                        <span>
                            <strong>Archivio ZIP</strong>
                            <small>Un solo archivio con tutti i documenti estratti.</small>
                        </span>
                    </label>
                </fieldset>

                <div class="cta-row">
                    <button class="primary-button" type="submit" id="submitButton" disabled>Estrai</button>
                    <span class="server-limits compact-limits">Limiti PHP: upload_max_filesize <?= escape($uploadMax) ?> · post_max_size <?= escape($postMax) ?></span>
                </div>
            </form>
        </section>

        <section class="extension-section">
            <div class="extension-card-content">
                <div class="extension-header">
                    <span class="extension-badge">🧩 Estensioni Browser (Chrome &amp; Firefox)</span>
                    <h2>Estensioni Browser P7M Preview</h2>
                    <p class="lead-copy">
                        Apri ed ispeziona i file firmati <strong>.p7m</strong> direttamente durante la navigazione nei tuoi browser preferiti (Chrome, Firefox, Edge, Brave, Opera) senza dover scaricare i file sul PC o caricarli manualmente.
                    </p>
                </div>
                
                <div class="extension-features">
                    <div class="ext-feature-item">
                        <span class="ext-icon">⚡</span>
                        <div>
                            <strong>Estrazione ed anteprima immediata</strong>
                            <p>Visualizza i documenti P7M con un semplice click destro direttamente sui portali web o webmail PEC.</p>
                        </div>
                    </div>
                    <div class="ext-feature-item">
                        <span class="ext-icon">🔒</span>
                        <div>
                            <strong>Privacy e sicurezza locale</strong>
                            <p>L'elaborazione avviene interamente nel tuo browser senza inviare dati a server esterni.</p>
                        </div>
                    </div>
                </div>

                <div class="browser-cards-grid">
                    <div class="browser-card">
                        <div class="browser-card-head">
                            <span class="browser-icon">🌐</span>
                            <div>
                                <h3>Google Chrome &amp; Chromium</h3>
                                <small>Chrome, Edge, Brave, Opera</small>
                            </div>
                        </div>
                        <div class="browser-card-actions">
                            <a class="primary-button extension-download-btn" href="assets/p7m-extension-v0.6.zip" download="p7m-extension-v0.6.zip">
                                <span class="btn-icon">📦</span> Scarica per Chrome (.zip)
                            </a>
                        </div>
                        <p class="browser-card-note">Da scompattare e caricare in <code>chrome://extensions/</code> in <strong>Modalità sviluppatore</strong>.</p>
                    </div>

                    <div class="browser-card">
                        <div class="browser-card-head">
                            <span class="browser-icon">🦊</span>
                            <div>
                                <h3>Mozilla Firefox</h3>
                                <small>Estensione nativa firmata (.xpi)</small>
                            </div>
                        </div>
                        <div class="browser-card-actions">
                            <a class="primary-button extension-download-btn firefox-btn" href="assets/p7m-extension-firefox.xpi" download="p7m-extension-firefox.xpi">
                                <span class="btn-icon">🦊</span> Scarica per Firefox (.xpi)
                            </a>
                        </div>
                        <p class="browser-card-note">Installa direttamente in Firefox o trascina il file <code>.xpi</code> in <code>about:addons</code>.</p>
                    </div>
                </div>

                <div class="extension-actions-footer">
                    <button type="button" class="secondary-button" id="toggleGuideBtn">Come installare su Chrome e Firefox</button>
                </div>

                <div class="extension-guide hidden" id="extensionGuide">
                    <h3>Guida all’installazione delle estensioni</h3>
                    
                    <div class="guide-box">
                        <h4>Google Chrome / Edge / Brave / Opera</h4>
                        <p class="guide-note">
                            <em>Spiegazione sull'errore CRX_HEADER_INVALID:</em> Chrome blocca l'installazione diretta da trascinamento dei file <code>.crx</code> prodotti fuori dal Web Store. Google richiede ufficialmente l'installazione del pacchetto <code>.zip</code> scompattato tramite <strong>Modalità sviluppatore</strong>.
                        </p>
                        <ol class="guide-steps">
                            <li>Scarica il file <strong>.zip</strong> per Chrome ed estrai la cartella sul tuo computer.</li>
                            <li>Apri Chrome e naviga a: <code>chrome://extensions/</code></li>
                            <li>Attiva in alto a destra l'interruttore <strong>"Modalità sviluppatore"</strong>.</li>
                            <li>Clicca su <strong>"Carica estensione non pacchettizzata"</strong> e seleziona la cartella estratta.</li>
                        </ol>
                    </div>

                    <div class="guide-box margin-top">
                        <h4>Mozilla Firefox</h4>
                        <ol class="guide-steps">
                            <li>Scarica il file <strong>.xpi</strong> per Firefox.</li>
                            <li>Apri Firefox e naviga a: <code>about:addons</code> (oppure premi Ctrl+Shift+A).</li>
                            <li>Clicca sull'icona dell'ingranaggio ⚙️ e seleziona <strong>"Installa estensione da file..."</strong> oppure trascina il file <code>.xpi</code> direttamente nella finestra delle estensioni.</li>
                        </ol>
                    </div>
                </div>
            </div>
        </section>

        <section class="info-section">
            <div class="section-heading">
                <p class="eyebrow">Informazioni sul servizio</p>
                <h2>Funzionamento, privacy e verifiche</h2>
            </div>

            <p class="lead-copy">
                Con questa applicazione puoi estrarre il contenuto di uno o più file firmati in formato <strong>CAdES (.p7m)</strong>
                dalla relativa busta crittografica, così da leggere e utilizzare il documento contenuto senza dover installare
                software dedicati. Puoi trascinare più file contemporaneamente e scegliere se scaricarli singolarmente oppure in ZIP.
            </p>

            <div class="feature-grid">
                <article class="feature-card">
                    <span class="feature-emoji">🗂️</span>
                    <div>
                        <h3>Estrazione massiva</h3>
                        <p>Puoi caricare più buste .p7m in una sola volta. Il sistema rileva anche eventuali P7M annidati e, quando possibile, li estrae automaticamente fino al documento finale.</p>
                    </div>
                </article>
                <article class="feature-card">
                    <span class="feature-emoji">🛡️</span>
                    <div>
                        <h3>Riservatezza</h3>
                        <p>I file vengono trattati solo per il tempo strettamente necessario all’estrazione. Il P7M originale viene eliminato subito; i documenti temporanei usati per i download multipli scadono automaticamente dopo circa 30 minuti.</p>
                    </div>
                </article>
                <article class="feature-card">
                    <span class="feature-emoji">🔏</span>
                    <div>
                        <h3>Controlli crittografici</h3>
                        <p>Durante l’estrazione OpenSSL controlla la struttura CMS/CAdES e la validità crittografica della firma. Nei risultati vengono mostrati hash SHA-256, tipo file, dimensione e dati principali del certificato del firmatario.</p>
                    </div>
                </article>
                <article class="feature-card">
                    <span class="feature-emoji">🌐</span>
                    <div>
                        <h3>Revoca e validità legale</h3>
                        <p>La webapp non esegue verifiche OCSP/CRL né una validazione completa della catena di fiducia. Per controllare revoca, marca temporale o validità giuridica della firma serve un verificatore qualificato.</p>
                    </div>
                </article>
            </div>

            <div class="faq-box">
                <h3>FAQ rapide</h3>
                <div class="faq-item">
                    <strong>Che cos’è un file P7M?</strong>
                    <p>È una busta crittografica CAdES che contiene un documento firmato digitalmente.</p>
                </div>
                <div class="faq-item">
                    <strong>Che tipi di documenti possono essere contenuti?</strong>
                    <p>PDF, XML, DOCX, RTF e in generale qualsiasi file incapsulato nella busta .p7m.</p>
                </div>
                <div class="faq-item">
                    <strong>La firma viene verificata?</strong>
                    <p>Viene controllata la validità crittografica della busta e l’integrità del contenuto, ma non la revoca del certificato o la validità legale complessiva.</p>
                </div>
                <div class="faq-item">
                    <strong>I documenti vengono conservati?</strong>
                    <p>No in modo permanente: il P7M originale viene rimosso subito e i file temporanei dei download multipli vengono eliminati automaticamente.</p>
                </div>
            </div>
        </section>
    </div>
</main>

<footer class="site-footer">Servizio offerto da <a href="https://github.com/FerdinandoLM/" target="_blank" rel="noopener noreferrer">FerdinandoLM</a></footer>

<div class="loading-overlay hidden" id="loadingOverlay" aria-hidden="true">
    <div class="loading-card">
        <div class="spinner" aria-hidden="true"></div>
        <strong>Elaborazione in corso…</strong>
        <p>Attendi qualche secondo mentre i file vengono estratti.</p>
    </div>
</div>

<script src="assets/app.js"></script>
</body>
</html>

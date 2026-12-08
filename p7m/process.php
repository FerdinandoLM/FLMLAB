<?php
declare(strict_types=1);

require_once __DIR__ . '/functions.php';

securityHeaders();

function renderErrorPage(string $title, string $message, array $details = [])
{
    http_response_code(400);
    ?>
    <!doctype html>
    <html lang="it">
    <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title><?= escape($title) ?> · <?= escape(APP_NAME) ?></title>
        <link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
        <link rel="icon" type="image/png" href="assets/favicon.png">
        <link rel="apple-touch-icon" href="assets/favicon.png">
        <link rel="stylesheet" href="assets/style.css">
    </head>
    <body>
    <main class="page-shell">
        <div class="container narrow">
            <section class="hero-card">
                <p class="eyebrow">Errore</p>
                <h1><?= escape($title) ?></h1>
                <div class="notice error">
                    <p><?= escape($message) ?></p>
                    <?php if ($details !== []): ?>
                        <ul>
                            <?php foreach ($details as $detail): ?>
                                <li><?= escape($detail) ?></li>
                            <?php endforeach; ?>
                        </ul>
                    <?php endif; ?>
                </div>
                <a class="secondary-button" href="index.php">Torna all’estrattore</a>
            </section>
        </div>
    </main>
    <footer class="site-footer">Servizio offerto da <a href="https://github.com/FerdinandoLM/" target="_blank" rel="noopener noreferrer">FerdinandoLM</a></footer>
    </body>
    </html>
    <?php
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    header('Location: index.php', true, 303);
    exit;
}

if (PHP_VERSION_ID < 80000 || !function_exists('openssl_cms_verify')) {
    renderErrorPage('Configurazione PHP non compatibile', 'Serve PHP 8 con l’estensione OpenSSL abilitata.');
}

try {
    cleanupExpiredJobs();
} catch (Throwable $e) {
    renderErrorPage('Cartella temporanea non disponibile', $e->getMessage());
}

if (!isset($_FILES['p7m_files'])) {
    renderErrorPage('Nessun file ricevuto', 'Il server non ha ricevuto i file. Verifica post_max_size e upload_max_filesize.');
}

$uploads = normalizeUploads($_FILES['p7m_files']);
if ($uploads === []) {
    renderErrorPage('Nessun file selezionato', 'Seleziona almeno un file .p7m.');
}
if (count($uploads) > MAX_FILES) {
    renderErrorPage('Troppi file', 'Puoi caricare al massimo ' . MAX_FILES . ' file alla volta.');
}

$totalSize = 0;
foreach ($uploads as $upload) {
    $totalSize += (int) ($upload['size'] ?? 0);
}
if ($totalSize > MAX_TOTAL_SIZE) {
    renderErrorPage('Caricamento troppo grande', 'La dimensione complessiva supera ' . formatBytes(MAX_TOTAL_SIZE) . '.');
}

$mode = (string) ($_POST['mode'] ?? 'separate');
if (!in_array($mode, ['separate', 'zip'], true)) {
    $mode = 'separate';
}

$isSingle = count($uploads) === 1;

try {
    [$jobId, $jobDir] = createJob();
} catch (Throwable $e) {
    renderErrorPage('Errore del server', $e->getMessage());
}

$files = [];
$errors = [];
$usedNames = [];

try {
    foreach ($uploads as $index => $upload) {
        $originalName = sanitizeFilename((string) ($upload['name'] ?? ('file_' . ($index + 1) . '.p7m')));
        $validationError = validateUpload($upload);

        if ($validationError !== null) {
            $errors[] = ['name' => $originalName, 'error' => $validationError];
            continue;
        }

        $inputPath = $jobDir . '/input_' . $index . '_' . bin2hex(random_bytes(5)) . '.p7m';
        if (!move_uploaded_file((string) $upload['tmp_name'], $inputPath)) {
            $errors[] = ['name' => $originalName, 'error' => 'Impossibile spostare il file caricato nella cartella temporanea.'];
            continue;
        }
        @chmod($inputPath, 0600);

        $result = extractP7mDocument($inputPath, $originalName, $jobDir, $index . '_' . bin2hex(random_bytes(6)));
        @unlink($inputPath);

        if (!($result['ok'] ?? false)) {
            $errors[] = ['name' => $originalName, 'error' => (string) ($result['error'] ?? 'Errore sconosciuto')];
            continue;
        }

        $result['name'] = uniqueFilename((string) $result['name'], $usedNames);
        $files[] = $result;
    }

    if ($files === []) {
        $detailLines = [];
        foreach ($errors as $error) {
            $detailLines[] = $error['name'] . ': ' . $error['error'];
        }
        recursiveDelete($jobDir);
        renderErrorPage('Nessun P7M estratto', 'Non è stato possibile estrarre alcun file.', $detailLines);
    }

    if ($isSingle) {
        if ($errors !== []) {
            $detailLines = array_map(fn(array $e): string => $e['name'] . ': ' . $e['error'], $errors);
            recursiveDelete($jobDir);
            renderErrorPage('Estrazione non riuscita', 'Il file P7M non è stato estratto.', $detailLines);
        }

        $file = $files[0];
        $path = $jobDir . DIRECTORY_SEPARATOR . $file['stored'];
        register_shutdown_function(static function () use ($jobDir): void {
            recursiveDelete($jobDir);
        });
        streamFile($path, $file['name'], $file['mime'] ?? null);
    }

    if ($mode === 'zip') {
        $zipPath = createZipFile($jobDir, $files, $errors);
        register_shutdown_function(static function () use ($jobDir): void {
            recursiveDelete($jobDir);
        });
        streamFile($zipPath, zipDownloadName(), 'application/zip');
    }

    $summary = summarizeResults($files, $errors);
    $manifest = [
        'created' => time(),
        'expires' => time() + JOB_TTL,
        'files' => $files,
        'errors' => $errors,
        'summary' => $summary,
    ];
    saveManifest($jobDir, $manifest);
} catch (Throwable $e) {
    recursiveDelete($jobDir);
    renderErrorPage('Errore durante l’elaborazione', $e->getMessage());
}

$summary = summarizeResults($files, $errors);
?>
<!doctype html>
<html lang="it">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>File estratti · <?= escape(APP_NAME) ?></title>
    <link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
    <link rel="icon" type="image/png" href="assets/favicon.png">
    <link rel="apple-touch-icon" href="assets/favicon.png">
    <link rel="stylesheet" href="assets/style.css">
</head>
<body>
<main class="page-shell">
    <div class="container narrow">
        <section class="hero-card result-hero">
            <div class="hero-head">
                <div>
                    <p class="eyebrow">Estrazione completata</p>
                    <h1><?= (int) $summary['success_count'] ?> file estratti</h1>
                    <p class="subtitle">Totale risultati: <?= (int) $summary['success_count'] ?> · Dimensione complessiva: <?= escape(formatBytes((int) $summary['total_size'])) ?></p>
                </div>
                <span class="status-pill ok">Operazione completata</span>
            </div>

            <div class="summary-bar">
                <div class="summary-chip"><strong><?= (int) $summary['success_count'] ?></strong><span>estratti</span></div>
                <div class="summary-chip"><strong><?= (int) $summary['error_count'] ?></strong><span>errori</span></div>
                <div class="summary-chip"><strong><?= escape(formatBytes((int) $summary['total_size'])) ?></strong><span>dimensione totale</span></div>
            </div>

            <div class="result-actions">
                <button class="primary-button" id="downloadAll" type="button">Scarica tutti singolarmente</button>
                <a class="secondary-button" href="zip.php?job=<?= rawurlencode($jobId) ?>">Scarica come ZIP</a>
            </div>

            <div class="notice info compact">
                I file resteranno disponibili per circa 30 minuti. Alcuni browser possono chiederti di autorizzare i download multipli.
            </div>
        </section>

        <?php if ($errors !== []): ?>
            <section class="notice warning result-block">
                <strong><?= count($errors) ?> file non <?= count($errors) === 1 ? 'è stato estratto' : 'sono stati estratti' ?>.</strong>
                <ul>
                    <?php foreach ($errors as $error): ?>
                        <li><strong><?= escape($error['name']) ?>:</strong> <?= escape($error['error']) ?></li>
                    <?php endforeach; ?>
                </ul>
            </section>
        <?php endif; ?>

        <section class="results-stack">
            <?php foreach ($files as $index => $file): ?>
                <?php $cert = is_array($file['certificate'] ?? null) ? $file['certificate'] : null; ?>
                <article class="result-card">
                    <div class="result-top">
                        <div class="result-main-meta">
                            <span class="file-badge"><?= escape((string) ($file['extension_label'] ?? 'FILE')) ?></span>
                            <div>
                                <div class="result-title-row">
                                    <h2><?= escape($file['name']) ?></h2>
                                    <span class="type-pill"><?= escape($file['mime'] ?? 'application/octet-stream') ?></span>
                                </div>
                                <p class="result-submeta"><?= escape(formatBytes((int) ($file['size'] ?? 0))) ?> — SHA-256: <span class="hash-string"><?= escape((string) ($file['sha256'] ?? '')) ?></span></p>
                                <?php if ((int) ($file['nested_count'] ?? 0) > 0): ?>
                                    <p class="nested-note">Busta P7M annidata estratta automaticamente: <?= (int) $file['nested_count'] + 1 ?> livelli complessivi.</p>
                                <?php endif; ?>
                            </div>
                        </div>
                        <a class="download-button download-link" href="download.php?job=<?= rawurlencode($jobId) ?>&amp;file=<?= $index ?>">⬇ Scarica</a>
                    </div>

                    <?php if ($cert !== null): ?>
                        <div class="certificate-panel">
                            <div class="certificate-icon" aria-hidden="true">🔐</div>
                            <div class="certificate-content">
                                <h3><?= escape((string) ($cert['display_name'] ?? 'Firmatario')) ?></h3>
                                <?php if (!empty($cert['organization'])): ?><p class="certificate-line"><?= escape((string) $cert['organization']) ?></p><?php endif; ?>
                                <?php if (!empty($cert['issuer'])): ?><p class="certificate-line subtle">Emesso da <?= escape((string) $cert['issuer']) ?></p><?php endif; ?>
                                <?php if (!empty($cert['serial'])): ?><p class="certificate-line subtle">Seriale: <?= escape((string) $cert['serial']) ?></p><?php endif; ?>
                                <?php if (!empty($cert['valid_from']) || !empty($cert['valid_to'])): ?>
                                    <p class="certificate-line subtle">
                                        Validità: <?= escape((string) ($cert['valid_from'] ?? '—')) ?> → <?= escape((string) ($cert['valid_to'] ?? '—')) ?>
                                        <span class="cert-status <?= (($cert['validity_status'] ?? '') === 'Scaduto') ? 'expired' : 'valid' ?>">[<?= escape((string) ($cert['validity_status'] ?? '')) ?>]</span>
                                    </p>
                                <?php endif; ?>
                            </div>
                        </div>
                    <?php endif; ?>

                    <ul class="checks-list">
                        <li>✓ Hash documento verificato — contenuto integro</li>
                        <li>✓ Firma crittografica valida</li>
                        <li>ℹ La revoca del certificato e la validità legale della firma non sono verificate da questo servizio</li>
                    </ul>
                </article>
            <?php endforeach; ?>
        </section>

        <section class="result-footer-actions">
            <form action="cleanup.php" method="post" class="cleanup-form">
                <input type="hidden" name="job" value="<?= escape($jobId) ?>">
                <button class="text-action" type="submit">Elimina subito i file temporanei</button>
            </form>
            <a class="back-link" href="index.php">← Nuova estrazione</a>
        </section>
    </div>
</main>

<footer class="site-footer">Servizio offerto da <a href="https://github.com/FerdinandoLM/" target="_blank" rel="noopener noreferrer">FerdinandoLM</a></footer>
<script src="assets/results.js"></script>
</body>
</html>

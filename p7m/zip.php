<?php
declare(strict_types=1);

require_once __DIR__ . '/functions.php';

securityHeaders();

try {
    cleanupExpiredJobs();

    $jobId = (string) ($_GET['job'] ?? '');
    if (!isValidJobId($jobId)) {
        throw new RuntimeException('Richiesta ZIP non valida.');
    }

    $manifest = loadManifest($jobId);
    $files = $manifest['files'] ?? [];
    $errors = $manifest['errors'] ?? [];

    if (!is_array($files) || $files === []) {
        throw new RuntimeException('Nessun file disponibile.');
    }

    $dir = jobDir($jobId);
    $zipPath = createZipFile($dir, $files, is_array($errors) ? $errors : []);

    streamFile($zipPath, zipDownloadName(), 'application/zip');

} catch (Throwable $e) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=UTF-8');
    echo $e->getMessage();
    exit;
}

<?php
declare(strict_types=1);

require_once __DIR__ . '/functions.php';

securityHeaders();

try {
    cleanupExpiredJobs();

    $jobId = (string) ($_GET['job'] ?? '');
    $indexRaw = $_GET['file'] ?? null;

    if (!isValidJobId($jobId) || $indexRaw === null || !ctype_digit((string) $indexRaw)) {
        throw new RuntimeException('Richiesta di download non valida.');
    }

    $index = (int) $indexRaw;
    $manifest = loadManifest($jobId);
    $files = $manifest['files'] ?? [];

    if (!is_array($files) || !isset($files[$index]) || !is_array($files[$index])) {
        throw new RuntimeException('File non trovato.');
    }

    $file = $files[$index];
    $stored = (string) ($file['stored'] ?? '');

    if (!preg_match('/^output_[a-zA-Z0-9_]+\.bin$/', $stored)) {
        throw new RuntimeException('Riferimento file non valido.');
    }

    $path = jobDir($jobId) . DIRECTORY_SEPARATOR . $stored;
    $name = (string) ($file['name'] ?? 'documento');
    $mime = (string) ($file['mime'] ?? 'application/octet-stream');

    streamFile($path, $name, $mime);

} catch (Throwable $e) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=UTF-8');
    echo $e->getMessage();
    exit;
}

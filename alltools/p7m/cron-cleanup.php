<?php
declare(strict_types=1);

/**
 * Script CLI / Cron per la pulizia automatica dei file temporanei scaduti.
 * Può essere pianificato sul server (es. Cron Job ogni 15-30 minuti):
 * php /percorso/del/sito/cron-cleanup.php
 */

if (php_sapi_name() !== 'cli' && !defined('ALLOW_HTTP_CRON')) {
    // Protezione per evitare che venga richiamato via web senza autorizzazione
    $key = $_GET['key'] ?? '';
    $expectedKey = getenv('CRON_SECRET_KEY') ?: '';
    
    if ($expectedKey === '' || !hash_equals($expectedKey, $key)) {
        http_response_code(403);
        echo "Accesso non autorizzato. Questo script va eseguito da riga di comando o con una chiave valida.\n";
        exit;
    }
}

require_once __DIR__ . '/functions.php';

try {
    cleanupExpiredJobs();
    $msg = "[" . date('Y-m-d H:i:s') . "] Pulizia file temporanei scaduti completata con successo.\n";
    if (php_sapi_name() === 'cli') {
        echo $msg;
    } else {
        header('Content-Type: text/plain; charset=UTF-8');
        echo $msg;
    }
} catch (Throwable $e) {
    $err = "[" . date('Y-m-d H:i:s') . "] Errore durante la pulizia: " . $e->getMessage() . "\n";
    if (php_sapi_name() === 'cli') {
        fwrite(STDERR, $err);
    } else {
        http_response_code(500);
        header('Content-Type: text/plain; charset=UTF-8');
        echo $err;
    }
    exit(1);
}

<?php
// Pagina volutamente compatibile anche con versioni PHP precedenti a 8,
// così può mostrare la configurazione invece di generare un errore di parsing.

header('Content-Type: text/html; charset=UTF-8');

function h($value) {
    return htmlspecialchars((string) $value, ENT_QUOTES, 'UTF-8');
}

$phpOk = version_compare(PHP_VERSION, '8.0.0', '>=');
$opensslLoaded = extension_loaded('openssl');
$cmsAvailable = function_exists('openssl_cms_verify');
$zipAvailable = class_exists('ZipArchive');

$storage = __DIR__ . '/storage/jobs';
$storageExists = is_dir($storage);
$storageWritable = $storageExists && is_writable($storage);

if (!$storageExists) {
    @mkdir($storage, 0755, true);
    $storageExists = is_dir($storage);
    $storageWritable = $storageExists && is_writable($storage);
}

$allOk = $phpOk && $opensslLoaded && $cmsAvailable && $storageWritable;
?>
<!doctype html>
<html lang="it">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Diagnostica P7M</title>
    <link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
    <link rel="icon" type="image/png" href="assets/favicon.png">
    <link rel="apple-touch-icon" href="assets/favicon.png">
    <style>
        body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f4f6f8;color:#17202a;margin:0}
        main{max-width:760px;margin:40px auto;padding:0 16px}
        section{background:#fff;border:1px solid #ddd;border-radius:14px;padding:26px}
        h1{margin-top:0}
        .row{display:grid;grid-template-columns:180px 90px 1fr;gap:12px;padding:12px 0;border-top:1px solid #eee;align-items:center}
        .row:first-of-type{border-top:0}
        .ok{color:#17643a;font-weight:700}.bad{color:#a12626;font-weight:700}
        code{background:#f1f3f5;padding:2px 5px;border-radius:4px}
        .box{margin-top:20px;padding:14px;border-radius:10px;background:#eef5fb}
        .error{background:#fff0f0}
        a{color:#174f78}
        @media(max-width:600px){.row{grid-template-columns:1fr}.row strong{margin-top:5px}}
    </style>
</head>
<body>
<main>
<section>
    <h1>Diagnostica P7M</h1>

    <div class="row">
        <strong>Versione PHP</strong>
        <span class="<?php echo $phpOk ? 'ok' : 'bad'; ?>"><?php echo $phpOk ? 'OK' : 'ERRORE'; ?></span>
        <span><?php echo h(PHP_VERSION); ?> — serve PHP 8.0 o superiore</span>
    </div>

    <div class="row">
        <strong>OpenSSL</strong>
        <span class="<?php echo $opensslLoaded ? 'ok' : 'bad'; ?>"><?php echo $opensslLoaded ? 'OK' : 'ERRORE'; ?></span>
        <span><?php echo $opensslLoaded ? h(defined('OPENSSL_VERSION_TEXT') ? OPENSSL_VERSION_TEXT : 'caricato') : 'estensione non caricata'; ?></span>
    </div>

    <div class="row">
        <strong>CMS / P7M</strong>
        <span class="<?php echo $cmsAvailable ? 'ok' : 'bad'; ?>"><?php echo $cmsAvailable ? 'OK' : 'ERRORE'; ?></span>
        <span><code>openssl_cms_verify()</code> <?php echo $cmsAvailable ? 'disponibile' : 'non disponibile'; ?></span>
    </div>

    <div class="row">
        <strong>Cartella temporanea</strong>
        <span class="<?php echo $storageWritable ? 'ok' : 'bad'; ?>"><?php echo $storageWritable ? 'OK' : 'ERRORE'; ?></span>
        <span><?php echo $storageWritable ? 'storage/jobs è scrivibile' : 'storage/jobs non è scrivibile'; ?></span>
    </div>

    <div class="row">
        <strong>ZIP</strong>
        <span class="ok">OK</span>
        <span><?php echo $zipAvailable ? 'ZipArchive disponibile' : 'verrà usato il generatore ZIP PHP integrato'; ?></span>
    </div>

    <div class="box">
        <strong>Limiti PHP</strong><br>
        upload_max_filesize: <?php echo h(ini_get('upload_max_filesize')); ?><br>
        post_max_size: <?php echo h(ini_get('post_max_size')); ?><br>
        max_file_uploads: <?php echo h(ini_get('max_file_uploads')); ?><br>
        max_execution_time: <?php echo h(ini_get('max_execution_time')); ?> s
    </div>

    <?php if ($allOk): ?>
        <div class="box"><strong>Configurazione compatibile.</strong> Puoi aprire <a href="index.php">l’estrattore P7M</a>.</div>
    <?php else: ?>
        <div class="box error"><strong>Configurazione non ancora compatibile.</strong> Copiami ciò che compare in questa pagina e individuiamo la voce da correggere.</div>
    <?php endif; ?>
</section>
</main>
</body>
</html>

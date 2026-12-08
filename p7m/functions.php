<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

function ensureStorage(): void
{
    foreach ([STORAGE_DIR, JOBS_DIR] as $dir) {
        if (!is_dir($dir) && !mkdir($dir, 0700, true) && !is_dir($dir)) {
            throw new RuntimeException('Impossibile creare la cartella temporanea: ' . $dir);
        }
    }

    if (!is_writable(JOBS_DIR)) {
        throw new RuntimeException('La cartella storage/jobs non è scrivibile da PHP.');
    }
}

function recursiveDelete(string $path): void
{
    if (!file_exists($path) && !is_link($path)) {
        return;
    }

    if (is_file($path) || is_link($path)) {
        @unlink($path);
        return;
    }

    $items = scandir($path);
    if ($items === false) {
        return;
    }

    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        recursiveDelete($path . DIRECTORY_SEPARATOR . $item);
    }

    @rmdir($path);
}

function cleanupExpiredJobs(): void
{
    ensureStorage();

    $now = time();
    $items = @scandir(JOBS_DIR);
    if ($items === false) {
        return;
    }

    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }

        $dir = JOBS_DIR . DIRECTORY_SEPARATOR . $item;
        if (!is_dir($dir) || is_link($dir)) {
            continue;
        }

        $mtime = @filemtime($dir);
        if ($mtime !== false && ($now - $mtime) > JOB_TTL) {
            recursiveDelete($dir);
        }
    }
}

function createJob(): array
{
    ensureStorage();

    for ($i = 0; $i < 5; $i++) {
        $id = bin2hex(random_bytes(24));
        $dir = JOBS_DIR . DIRECTORY_SEPARATOR . $id;

        if (@mkdir($dir, 0700)) {
            return [$id, $dir];
        }
    }

    throw new RuntimeException('Impossibile creare una sessione temporanea.');
}

function isValidJobId(string $jobId): bool
{
    return (bool) preg_match('/^[a-f0-9]{48}$/', $jobId);
}

function jobDir(string $jobId): string
{
    if (!isValidJobId($jobId)) {
        throw new RuntimeException('Identificativo download non valido.');
    }

    return JOBS_DIR . DIRECTORY_SEPARATOR . $jobId;
}

function sanitizeFilename(string $name): string
{
    $name = str_replace(["\0", "/", "\\", "<", ">", ":", '"', "|", "?", "*"], '_', $name);
    $name = preg_replace('/[\x00-\x1F\x7F]/u', '', $name) ?? $name;
    $name = trim($name, " .\t\n\r\0\x0B");

    if ($name === '' || $name === '.' || $name === '..') {
        $name = 'documento';
    }

    if (function_exists('mb_strcut')) {
        $name = mb_strcut($name, 0, 180, 'UTF-8');
    } else {
        $name = substr($name, 0, 180);
    }

    return $name;
}

function stripP7mExtension(string $name): string
{
    $name = sanitizeFilename($name);

    if (preg_match('/\.p7m$/i', $name)) {
        $name = preg_replace('/\.p7m$/i', '', $name) ?? $name;
    }

    $name = trim($name);

    // Se il nome risultante è del tipo "documento.pdf (3)", sposta (3) prima dell'estensione => "documento (3).pdf"
    if (preg_match('/^(.+)\.([a-z0-9]{1,10})\s*\(([\d]+)\)$/i', $name, $matches)) {
        $name = $matches[1] . ' (' . $matches[3] . ').' . $matches[2];
    }

    return $name !== '' ? $name : 'documento';
}

function uniqueFilename(string $desired, array &$used): string
{
    $desired = sanitizeFilename($desired);
    $key = function_exists('mb_strtolower')
        ? mb_strtolower($desired, 'UTF-8')
        : strtolower($desired);

    if (!isset($used[$key])) {
        $used[$key] = true;
        return $desired;
    }

    $dot = strrpos($desired, '.');
    if ($dot !== false && $dot > 0) {
        $base = substr($desired, 0, $dot);
        $ext = substr($desired, $dot);
    } else {
        $base = $desired;
        $ext = '';
    }

    for ($i = 2; $i < 10000; $i++) {
        $candidate = $base . ' (' . $i . ')' . $ext;
        $candidateKey = function_exists('mb_strtolower')
            ? mb_strtolower($candidate, 'UTF-8')
            : strtolower($candidate);
        if (!isset($used[$candidateKey])) {
            $used[$candidateKey] = true;
            return $candidate;
        }
    }

    throw new RuntimeException('Troppi file con lo stesso nome.');
}

function normalizeUploads(array $files): array
{
    if (!isset($files['name'])) {
        return [];
    }

    if (!is_array($files['name'])) {
        return [$files];
    }

    $normalized = [];
    $count = count($files['name']);

    for ($i = 0; $i < $count; $i++) {
        $normalized[] = [
            'name' => $files['name'][$i] ?? '',
            'full_path' => $files['full_path'][$i] ?? ($files['name'][$i] ?? ''),
            'type' => $files['type'][$i] ?? '',
            'tmp_name' => $files['tmp_name'][$i] ?? '',
            'error' => $files['error'][$i] ?? UPLOAD_ERR_NO_FILE,
            'size' => $files['size'][$i] ?? 0,
        ];
    }

    return $normalized;
}

function uploadErrorMessage(int $error): string
{
    return match ($error) {
        UPLOAD_ERR_OK => '',
        UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE => 'Il file supera il limite di upload consentito dal server.',
        UPLOAD_ERR_PARTIAL => 'Il caricamento del file è stato interrotto.',
        UPLOAD_ERR_NO_FILE => 'Nessun file ricevuto.',
        UPLOAD_ERR_NO_TMP_DIR => 'Cartella temporanea PHP non disponibile.',
        UPLOAD_ERR_CANT_WRITE => 'Il server non riesce a scrivere il file temporaneo.',
        UPLOAD_ERR_EXTENSION => 'Il caricamento è stato bloccato da un’estensione PHP.',
        default => 'Errore di upload sconosciuto.',
    };
}

function validateUpload(array $file): ?string
{
    $error = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
    if ($error !== UPLOAD_ERR_OK) {
        return uploadErrorMessage($error);
    }

    $name = (string) ($file['name'] ?? '');
    $size = (int) ($file['size'] ?? 0);
    $tmp = (string) ($file['tmp_name'] ?? '');

    if (!preg_match('/\.p7m$/i', $name)) {
        return 'Sono accettati solo file con estensione .p7m.';
    }

    if ($size <= 0) {
        return 'Il file è vuoto.';
    }

    if ($size > MAX_FILE_SIZE) {
        return 'Il file supera il limite applicativo di ' . formatBytes(MAX_FILE_SIZE) . '.';
    }

    if ($tmp === '' || !is_uploaded_file($tmp)) {
        return 'Il file caricato non è valido.';
    }

    return null;
}

function clearOpenSslErrors(): void
{
    while (openssl_error_string() !== false) {
        // Svuota la coda errori di OpenSSL.
    }
}

function lastOpenSslErrors(): string
{
    $errors = [];
    while (($error = openssl_error_string()) !== false) {
        $errors[] = $error;
    }

    $errors = array_values(array_unique($errors));
    return implode(' | ', $errors);
}

function extractP7m(string $input, string $output, ?string $signersOutput = null): array
{
    if (!function_exists('openssl_cms_verify')) {
        return [false, 'La funzione openssl_cms_verify() non è disponibile. Serve PHP 8 con estensione OpenSSL.'];
    }

    $flags = 0;
    if (defined('OPENSSL_CMS_BINARY')) {
        $flags |= OPENSSL_CMS_BINARY;
    }
    if (defined('OPENSSL_CMS_NOVERIFY')) {
        $flags |= OPENSSL_CMS_NOVERIFY;
    }

    $encodings = [];
    if (defined('OPENSSL_ENCODING_DER')) {
        $encodings[] = OPENSSL_ENCODING_DER;
    }
    if (defined('OPENSSL_ENCODING_PEM')) {
        $encodings[] = OPENSSL_ENCODING_PEM;
    }
    if (defined('OPENSSL_ENCODING_SMIME')) {
        $encodings[] = OPENSSL_ENCODING_SMIME;
    }

    if ($encodings === []) {
        return [false, 'Le costanti di codifica OpenSSL CMS non sono disponibili.'];
    }

    $lastError = '';

    foreach (array_unique($encodings) as $encoding) {
        @unlink($output);
        if ($signersOutput !== null) {
            @unlink($signersOutput);
        }

        clearOpenSslErrors();

        $ok = @openssl_cms_verify(
            $input,
            $flags,
            $signersOutput,
            [],
            null,
            $output,
            null,
            null,
            $encoding
        );

        if ($ok && is_file($output)) {
            return [true, ''];
        }

        $lastError = lastOpenSslErrors();
    }

    @unlink($output);
    if ($signersOutput !== null) {
        @unlink($signersOutput);
    }

    $message = 'Impossibile estrarre il contenuto CMS/CAdES.';
    if ($lastError !== '') {
        $message .= ' Dettaglio OpenSSL: ' . $lastError;
    }

    return [false, $message];
}

function detectMime(string $path): string
{
    if (class_exists('finfo')) {
        $finfo = new finfo(FILEINFO_MIME_TYPE);
        $mime = $finfo->file($path);
        if (is_string($mime) && $mime !== '') {
            return $mime;
        }
    }

    return 'application/octet-stream';
}

function extensionLabelFromFilename(string $filename): string
{
    $ext = pathinfo($filename, PATHINFO_EXTENSION);
    if ($ext === '') {
        return 'FILE';
    }

    $label = strtoupper((string) $ext);
    return function_exists('mb_strcut') ? mb_strcut($label, 0, 8, 'UTF-8') : substr($label, 0, 8);
}

function contentDisposition(string $filename): string
{
    $filename = sanitizeFilename($filename);
    $ascii = preg_replace('/[^\x20-\x7E]/', '_', $filename) ?? 'download';
    $ascii = str_replace(['"', '\\'], '_', $ascii);

    return 'attachment; filename="' . $ascii . '"; filename*=UTF-8\'\'' . rawurlencode($filename);
}

function streamFile(string $path, string $downloadName, ?string $mime = null)
{
    if (!is_file($path) || !is_readable($path)) {
        http_response_code(404);
        exit('File non disponibile o già scaduto.');
    }

    $mime = $mime ?: detectMime($path);
    $size = filesize($path);

    while (ob_get_level() > 0) {
        ob_end_clean();
    }

    header('Content-Type: ' . $mime);
    header('Content-Disposition: ' . contentDisposition($downloadName));
    header('Set-Cookie: downloadStarted=1; Path=/; SameSite=Lax');
    header('X-Content-Type-Options: nosniff');
    header('Cache-Control: no-store, private');
    header('Pragma: no-cache');
    if ($size !== false) {
        header('Content-Length: ' . (string) $size);
    }

    $handle = fopen($path, 'rb');
    if ($handle === false) {
        http_response_code(500);
        exit('Impossibile leggere il file.');
    }

    fpassthru($handle);
    fclose($handle);
    exit;
}

function formatBytes(int $bytes): string
{
    $units = ['B', 'KB', 'MB', 'GB'];
    $value = (float) $bytes;
    $unit = 0;

    while ($value >= 1024 && $unit < count($units) - 1) {
        $value /= 1024;
        $unit++;
    }

    return ($unit === 0 ? (string) (int) $value : number_format($value, 1, ',', '.')) . ' ' . $units[$unit];
}

function phpIniBytes(string $value): int
{
    $value = trim($value);
    if ($value === '') {
        return 0;
    }

    $last = strtolower(substr($value, -1));
    $number = (float) $value;

    return match ($last) {
        'g' => (int) ($number * 1024 * 1024 * 1024),
        'm' => (int) ($number * 1024 * 1024),
        'k' => (int) ($number * 1024),
        default => (int) $number,
    };
}

function saveManifest(string $jobDir, array $manifest): void
{
    $json = json_encode($manifest, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR);
    if (file_put_contents($jobDir . '/manifest.json', $json, LOCK_EX) === false) {
        throw new RuntimeException('Impossibile salvare i dati temporanei del download.');
    }
    @chmod($jobDir . '/manifest.json', 0600);
    @touch($jobDir);
}

function loadManifest(string $jobId): array
{
    $dir = jobDir($jobId);
    $manifestPath = $dir . '/manifest.json';

    if (!is_file($manifestPath)) {
        throw new RuntimeException('Download non disponibile o scaduto.');
    }

    $raw = file_get_contents($manifestPath);
    if ($raw === false) {
        throw new RuntimeException('Impossibile leggere i dati del download.');
    }

    $manifest = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);

    if (!is_array($manifest)) {
        throw new RuntimeException('Dati del download non validi.');
    }

    if ((int) ($manifest['expires'] ?? 0) < time()) {
        recursiveDelete($dir);
        throw new RuntimeException('I file sono scaduti. Caricali nuovamente.');
    }

    @touch($dir);
    return $manifest;
}

function dosDateTime(?int $timestamp = null): array
{
    $timestamp ??= time();
    $parts = getdate($timestamp);

    $year = max(1980, min(2107, (int) $parts['year']));
    $month = max(1, min(12, (int) $parts['mon']));
    $day = max(1, min(31, (int) $parts['mday']));
    $hour = max(0, min(23, (int) $parts['hours']));
    $minute = max(0, min(59, (int) $parts['minutes']));
    $second = max(0, min(59, (int) $parts['seconds']));

    $dosTime = ($hour << 11) | ($minute << 5) | intdiv($second, 2);
    $dosDate = (($year - 1980) << 9) | ($month << 5) | $day;

    return [$dosTime, $dosDate];
}

function writeAll($handle, string $data): void
{
    $length = strlen($data);
    $offset = 0;

    while ($offset < $length) {
        $written = fwrite($handle, substr($data, $offset));
        if ($written === false || $written === 0) {
            throw new RuntimeException('Errore durante la scrittura dello ZIP.');
        }
        $offset += $written;
    }
}

function createStoredZip(string $zipPath, array $entries): void
{
    $out = fopen($zipPath, 'wb');
    if ($out === false) {
        throw new RuntimeException('Impossibile creare il file ZIP.');
    }

    $central = '';
    $entryCount = 0;

    try {
        foreach ($entries as $entry) {
            $name = sanitizeFilename((string) $entry['name']);
            $nameBytes = $name;
            $flags = 0x0800;

            if (isset($entry['path'])) {
                $sourcePath = (string) $entry['path'];
                if (!is_file($sourcePath) || !is_readable($sourcePath)) {
                    throw new RuntimeException('Un file da inserire nello ZIP non è leggibile.');
                }

                $sizeRaw = filesize($sourcePath);
                if ($sizeRaw === false || $sizeRaw > 0xFFFFFFFF) {
                    throw new RuntimeException('File troppo grande per il generatore ZIP integrato.');
                }
                $size = (int) $sizeRaw;

                $crcHex = hash_file('crc32b', $sourcePath);
                if ($crcHex === false) {
                    throw new RuntimeException('Impossibile calcolare il checksum ZIP.');
                }
                $crc = (int) hexdec($crcHex);
                $mtime = filemtime($sourcePath) ?: time();
                $stringData = null;
            } else {
                $stringData = (string) ($entry['data'] ?? '');
                $size = strlen($stringData);
                $crc = (int) hexdec(hash('crc32b', $stringData));
                $mtime = time();
            }

            [$dosTime, $dosDate] = dosDateTime($mtime);
            $offset = ftell($out);
            if ($offset === false || $offset > 0xFFFFFFFF) {
                throw new RuntimeException('Archivio troppo grande per il generatore ZIP integrato.');
            }

            $localHeader = pack(
                'VvvvvvVVVvv',
                0x04034b50,
                20,
                $flags,
                0,
                $dosTime,
                $dosDate,
                $crc,
                $size,
                $size,
                strlen($nameBytes),
                0
            );

            writeAll($out, $localHeader);
            writeAll($out, $nameBytes);

            if ($stringData !== null) {
                writeAll($out, $stringData);
            } else {
                $in = fopen($sourcePath, 'rb');
                if ($in === false) {
                    throw new RuntimeException('Impossibile leggere un file da inserire nello ZIP.');
                }
                $copied = stream_copy_to_stream($in, $out);
                fclose($in);
                if ($copied === false || $copied !== $size) {
                    throw new RuntimeException('Errore durante la copia di un file nello ZIP.');
                }
            }

            $central .= pack(
                'VvvvvvvVVVvvvvvVV',
                0x02014b50,
                20,
                20,
                $flags,
                0,
                $dosTime,
                $dosDate,
                $crc,
                $size,
                $size,
                strlen($nameBytes),
                0,
                0,
                0,
                0,
                0,
                (int) $offset
            ) . $nameBytes;

            $entryCount++;
        }

        $centralOffset = ftell($out);
        if ($centralOffset === false) {
            throw new RuntimeException('Errore durante la creazione dello ZIP.');
        }

        writeAll($out, $central);
        $centralSize = strlen($central);
        $end = pack('VvvvvVVv', 0x06054b50, 0, 0, $entryCount, $entryCount, $centralSize, (int) $centralOffset, 0);
        writeAll($out, $end);
        fclose($out);
    } catch (Throwable $e) {
        fclose($out);
        @unlink($zipPath);
        throw $e;
    }
}

function zipDownloadName(): string
{
    return 'p7m_estratti_' . date('Y-m-d_His') . '.zip';
}

function createZipFile(string $jobDir, array $files, array $errors = []): string
{
    $zipPath = $jobDir . '/documenti_estratti.zip';
    @unlink($zipPath);

    if (class_exists('ZipArchive')) {
        $zip = new ZipArchive();
        $opened = $zip->open($zipPath, ZipArchive::CREATE | ZipArchive::OVERWRITE);
        if ($opened !== true) {
            throw new RuntimeException('Impossibile creare il file ZIP.');
        }

        foreach ($files as $file) {
            $path = $jobDir . DIRECTORY_SEPARATOR . $file['stored'];
            if (!is_file($path) || !$zip->addFile($path, $file['name'])) {
                $zip->close();
                @unlink($zipPath);
                throw new RuntimeException('Impossibile aggiungere un file allo ZIP.');
            }
        }

        if ($errors !== []) {
            $lines = ['Alcuni file P7M non sono stati estratti.', ''];
            foreach ($errors as $error) {
                $lines[] = ($error['name'] ?? 'File') . ': ' . ($error['error'] ?? 'Errore sconosciuto');
            }
            $zip->addFromString('errori_estrazione.txt', implode(PHP_EOL, $lines) . PHP_EOL);
        }

        if (!$zip->close() || !is_file($zipPath)) {
            @unlink($zipPath);
            throw new RuntimeException('Errore durante la finalizzazione dello ZIP.');
        }

        return $zipPath;
    }

    $entries = [];
    foreach ($files as $file) {
        $entries[] = ['name' => $file['name'], 'path' => $jobDir . DIRECTORY_SEPARATOR . $file['stored']];
    }
    if ($errors !== []) {
        $lines = ['Alcuni file P7M non sono stati estratti.', ''];
        foreach ($errors as $error) {
            $lines[] = ($error['name'] ?? 'File') . ': ' . ($error['error'] ?? 'Errore sconosciuto');
        }
        $entries[] = ['name' => 'errori_estrazione.txt', 'data' => implode(PHP_EOL, $lines) . PHP_EOL];
    }

    createStoredZip($zipPath, $entries);
    return $zipPath;
}

function extractPemCertificates(string $pemContent): array
{
    if ($pemContent === '') {
        return [];
    }

    $matches = [];
    preg_match_all('/-----BEGIN CERTIFICATE-----(?:.|\R)+?-----END CERTIFICATE-----/U', $pemContent, $matches);
    return $matches[0] ?? [];
}

function formatDateFromTimestamp(?int $timestamp): ?string
{
    if ($timestamp === null || $timestamp <= 0) {
        return null;
    }
    return date('d/m/Y', $timestamp);
}

function buildDisplayNameFromSubject(array $subject): ?string
{
    $cn = trim((string) ($subject['CN'] ?? $subject['commonName'] ?? ''));
    if ($cn !== '') {
        return $cn;
    }

    $gn = trim((string) ($subject['GN'] ?? $subject['givenName'] ?? ''));
    $sn = trim((string) ($subject['SN'] ?? $subject['surname'] ?? ''));
    $full = trim($gn . ' ' . $sn);
    return $full !== '' ? $full : null;
}

function buildOrganizationLabel(array $subject): ?string
{
    foreach (['O', 'OU', 'organizationName', 'organizationalUnitName', 'organizationIdentifier'] as $key) {
        $value = trim((string) ($subject[$key] ?? ''));
        if ($value !== '') {
            return $value;
        }
    }
    return null;
}

function buildIssuerLabel(array $issuer): ?string
{
    foreach (['O', 'organizationName', 'CN', 'commonName', 'OU'] as $key) {
        $value = trim((string) ($issuer[$key] ?? ''));
        if ($value !== '') {
            return $value;
        }
    }
    return null;
}

function parseCertificateInfoFromFile(string $pemPath): ?array
{
    if (!is_file($pemPath)) {
        return null;
    }

    $raw = file_get_contents($pemPath);
    if ($raw === false || $raw === '') {
        return null;
    }

    $certs = extractPemCertificates($raw);
    if ($certs === []) {
        return null;
    }

    $first = $certs[0];
    $parsed = @openssl_x509_parse($first, false);
    if (!is_array($parsed)) {
        return null;
    }

    $subject = is_array($parsed['subject'] ?? null) ? $parsed['subject'] : [];
    $issuer = is_array($parsed['issuer'] ?? null) ? $parsed['issuer'] : [];
    $validFrom = isset($parsed['validFrom_time_t']) ? (int) $parsed['validFrom_time_t'] : null;
    $validTo = isset($parsed['validTo_time_t']) ? (int) $parsed['validTo_time_t'] : null;
    $now = time();

    $status = 'Periodo di validità non disponibile';
    if ($validFrom !== null && $now < $validFrom) {
        $status = 'Non ancora valido';
    } elseif ($validTo !== null && $now > $validTo) {
        $status = 'Scaduto';
    } elseif ($validFrom !== null || $validTo !== null) {
        $status = 'Nel periodo di validità';
    }

    return [
        'display_name' => buildDisplayNameFromSubject($subject),
        'organization' => buildOrganizationLabel($subject),
        'issuer' => buildIssuerLabel($issuer),
        'serial' => strtoupper((string) ($parsed['serialNumberHex'] ?? $parsed['serialNumber'] ?? '')),
        'valid_from' => formatDateFromTimestamp($validFrom),
        'valid_to' => formatDateFromTimestamp($validTo),
        'validity_status' => $status,
        'cert_count' => count($certs),
    ];
}

function extractP7mDocument(string $inputPath, string $originalName, string $jobDir, string $token): array
{
    $currentInput = $inputPath;
    $displayName = stripP7mExtension($originalName);
    $certificate = null;
    $nestedCount = 0;
    $tempOutputs = [];
    $tempSigners = [];

    for ($depth = 1; $depth <= MAX_NESTED_DEPTH; $depth++) {
        $tempOutput = $jobDir . '/tmp_' . $token . '_' . $depth . '.bin';
        $signersPath = $jobDir . '/signers_' . $token . '_' . $depth . '.pem';

        [$ok, $error] = extractP7m($currentInput, $tempOutput, $signersPath);
        if (!$ok) {
            foreach ($tempOutputs as $temp) {
                @unlink($temp);
            }
            foreach ($tempSigners as $temp) {
                @unlink($temp);
            }
            @unlink($tempOutput);
            @unlink($signersPath);
            return ['ok' => false, 'error' => $error];
        }

        $tempOutputs[] = $tempOutput;
        $tempSigners[] = $signersPath;

        if ($certificate === null) {
            $certificate = parseCertificateInfoFromFile($signersPath);
        }

        $nextDisplayName = stripP7mExtension($displayName);
        $isNestedByName = (bool) preg_match('/\.p7m$/i', $displayName);
        $isNestedByContent = false;

        if (!$isNestedByName && $depth < MAX_NESTED_DEPTH) {
            $checkOutput = $jobDir . '/check_' . $token . '_' . $depth . '.bin';
            [$checkOk] = extractP7m($tempOutput, $checkOutput, null);
            @unlink($checkOutput);
            if ($checkOk) {
                $isNestedByContent = true;
            }
        }

        if (($isNestedByName || $isNestedByContent) && $depth < MAX_NESTED_DEPTH) {
            $nestedCount++;
            if ($currentInput !== $inputPath) {
                @unlink($currentInput);
            }
            $currentInput = $tempOutput;
            $displayName = $nextDisplayName;
            continue;
        }

        $finalStored = 'output_' . $token . '.bin';
        $finalPath = $jobDir . DIRECTORY_SEPARATOR . $finalStored;

        if (!@rename($tempOutput, $finalPath)) {
            if (!@copy($tempOutput, $finalPath)) {
                foreach ($tempOutputs as $temp) {
                    @unlink($temp);
                }
                foreach ($tempSigners as $temp) {
                    @unlink($temp);
                }
                return ['ok' => false, 'error' => 'Impossibile finalizzare il file estratto.'];
            }
            @unlink($tempOutput);
        }

        foreach ($tempOutputs as $temp) {
            if ($temp !== $finalPath) {
                @unlink($temp);
            }
        }
        foreach ($tempSigners as $temp) {
            @unlink($temp);
        }
        if ($currentInput !== $inputPath) {
            @unlink($currentInput);
        }

        $size = (int) (filesize($finalPath) ?: 0);
        return [
            'ok' => true,
            'name' => $displayName,
            'stored' => $finalStored,
            'size' => $size,
            'mime' => detectMime($finalPath),
            'sha256' => hash_file('sha256', $finalPath) ?: '',
            'extension_label' => extensionLabelFromFilename($displayName),
            'certificate' => $certificate,
            'nested_count' => $nestedCount,
            'crypto_valid' => true,
        ];
    }

    return ['ok' => false, 'error' => 'Raggiunta la profondità massima di buste P7M annidate.'];
}

function summarizeResults(array $files, array $errors): array
{
    $totalSize = 0;
    foreach ($files as $file) {
        $totalSize += (int) ($file['size'] ?? 0);
    }

    return [
        'success_count' => count($files),
        'error_count' => count($errors),
        'total_size' => $totalSize,
    ];
}

function escape(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function securityHeaders(): void
{
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: no-referrer');
    header('X-Frame-Options: DENY');
    header("Permissions-Policy: camera=(), microphone=(), geolocation=()");
    header("Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none';");
}

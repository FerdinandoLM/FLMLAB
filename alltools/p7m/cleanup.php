<?php
declare(strict_types=1);

require_once __DIR__ . '/functions.php';

securityHeaders();

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    header('Location: index.php', true, 303);
    exit;
}

$jobId = (string) ($_POST['job'] ?? '');

if (isValidJobId($jobId)) {
    recursiveDelete(jobDir($jobId));
}

header('Location: index.php?cleaned=1', true, 303);
exit;

<?php
header('Content-Type: text/plain; charset=UTF-8');
echo "PHP_VERSION=" . PHP_VERSION . "\n";
echo "OPENSSL_EXTENSION=" . (extension_loaded('openssl') ? "YES" : "NO") . "\n";
echo "OPENSSL_CMS_VERIFY=" . (function_exists('openssl_cms_verify') ? "YES" : "NO") . "\n";
echo "ZIPARCHIVE=" . (class_exists('ZipArchive') ? "YES" : "NO") . "\n";
echo "STORAGE_WRITABLE=" . (is_writable(__DIR__ . '/storage/jobs') ? "YES" : "NO") . "\n";
echo "UPLOAD_MAX_FILESIZE=" . ini_get('upload_max_filesize') . "\n";
echo "POST_MAX_SIZE=" . ini_get('post_max_size') . "\n";

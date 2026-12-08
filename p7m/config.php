<?php
declare(strict_types=1);

const APP_NAME = 'P7M Extractor - Di FerdinandoLM per FLMLab';

// Limiti applicativi. I limiti PHP del provider possono essere più restrittivi.
const MAX_FILES = 50;
const MAX_FILE_SIZE = 64 * 1024 * 1024;   // 64 MB per file
const MAX_TOTAL_SIZE = 256 * 1024 * 1024; // 256 MB complessivi

// I file estratti per il download multiplo vengono eliminati automaticamente.
const JOB_TTL = 1800; // 30 minuti

// Estrae automaticamente eventuali P7M annidati, fino a questo numero di livelli.
const MAX_NESTED_DEPTH = 5;

const STORAGE_DIR = __DIR__ . '/storage';
const JOBS_DIR = STORAGE_DIR . '/jobs';

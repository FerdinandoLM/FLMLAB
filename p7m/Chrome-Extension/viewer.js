import {
  extractNestedP7m,
  filenameFromResponse,
  detectMime,
  sha256,
  formatBytes
} from './lib/p7m.js';

const params = new URLSearchParams(location.search);
const sourceUrl = params.get('src');
const captureToken = params.get('capture');

const title = document.getElementById('title');
const subtitle = document.getElementById('subtitle');
const statusbar = document.getElementById('statusbar');
const typeInfo = document.getElementById('typeInfo');
const hashInfo = document.getElementById('hashInfo');
const layerInfo = document.getElementById('layerInfo');
const downloadButton = document.getElementById('downloadButton');
const printButton = document.getElementById('printButton');
const openLocalButton = document.getElementById('openLocalButton');
const chooseButton = document.getElementById('chooseButton');
const fileInput = document.getElementById('fileInput');
const dropzone = document.getElementById('dropzone');
const welcome = document.getElementById('welcome');
const loading = document.getElementById('loading');
const loadingText = document.getElementById('loadingText');
const errorBox = document.getElementById('errorBox');
const errorText = document.getElementById('errorText');
const retryButton = document.getElementById('retryButton');
const errorLocalButton = document.getElementById('errorLocalButton');
const preview = document.getElementById('preview');

let objectUrl = null;
let currentBytes = null;
let currentMime = null;
let currentFilename = null;
let currentSource = sourceUrl;

function hideAll() {
  welcome.classList.add('hidden');
  loading.classList.add('hidden');
  errorBox.classList.add('hidden');
  preview.classList.add('hidden');
}

function showLoading(message = 'Elaborazione del documento in corso.') {
  hideAll();
  loadingText.textContent = message;
  loading.classList.remove('hidden');
  statusbar.classList.add('hidden');
  downloadButton.classList.add('hidden');
  printButton.classList.add('hidden');
}

function showError(message) {
  hideAll();
  errorText.textContent = message;
  errorBox.classList.remove('hidden');
  title.textContent = 'P7M Preview';
  subtitle.textContent = 'Impossibile aprire il documento';
  statusbar.classList.add('hidden');
  downloadButton.classList.add('hidden');
  printButton.classList.add('hidden');
}

function safeFilename(name) {
  const cleaned = String(name || 'documento').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return cleaned || 'documento';
}

function setObjectUrl(bytes, mime) {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
  return objectUrl;
}

async function processP7m(bytes, filename) {
  showLoading('Estrazione locale della busta CAdES…');
  await new Promise(requestAnimationFrame);

  const extracted = extractNestedP7m(bytes, safeFilename(filename), 5);
  const mime = detectMime(extracted.content, extracted.filename);
  const hash = await sha256(extracted.content);

  currentBytes = extracted.content;
  currentMime = mime;
  currentFilename = safeFilename(extracted.filename);

  title.textContent = currentFilename;
  subtitle.textContent = 'Documento estratto localmente dal P7M';
  typeInfo.textContent = `${mime} · ${formatBytes(extracted.content.length)}`;
  hashInfo.textContent = `SHA-256 ${hash}`;
  layerInfo.textContent = extracted.layers.length > 1
    ? `${extracted.layers.length} buste P7M annidate`
    : '1 busta P7M';
  statusbar.classList.remove('hidden');

  const url = setObjectUrl(extracted.content, mime);
  downloadButton.href = url;
  downloadButton.download = currentFilename;
  downloadButton.classList.remove('hidden');

  renderPreview(url, mime, extracted.content);
}

function renderPreview(url, mime, bytes) {
  hideAll();
  preview.replaceChildren();
  preview.classList.remove('hidden');

  if (mime === 'application/pdf') {
    const frame = document.createElement('iframe');
    frame.className = 'pdf-frame';
    frame.src = url;
    frame.title = currentFilename || 'PDF';
    preview.appendChild(frame);
    // Il visualizzatore PDF integrato di Chrome espone già Salva e Stampa nella propria toolbar.
    printButton.classList.add('hidden');
    return;
  }

  if (mime.startsWith('image/')) {
    const wrap = document.createElement('div');
    wrap.className = 'image-preview';
    const img = document.createElement('img');
    img.src = url;
    img.alt = currentFilename || 'Immagine estratta';
    wrap.appendChild(img);
    preview.appendChild(wrap);
    printButton.classList.remove('hidden');
    return;
  }

  if (mime.startsWith('text/') || mime === 'application/xml' || mime === 'application/json') {
    const wrap = document.createElement('div');
    wrap.className = 'text-preview';
    const pre = document.createElement('pre');
    pre.textContent = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    wrap.appendChild(pre);
    preview.appendChild(wrap);
    printButton.classList.remove('hidden');
    return;
  }

  const unsupported = document.createElement('div');
  unsupported.className = 'unsupported';
  const card = document.createElement('div');
  card.className = 'unsupported-card';
  const h = document.createElement('h1');
  h.textContent = 'Documento estratto';
  const p = document.createElement('p');
  p.textContent = `Il contenuto è stato estratto correttamente (${mime}), ma Chrome non dispone di un'anteprima nativa adatta per questo formato. Puoi scaricarlo con il pulsante in alto.`;
  card.append(h, p);
  unsupported.appendChild(card);
  preview.appendChild(unsupported);
  printButton.classList.add('hidden');
}


function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function loadCapturedP7m(token) {
  const key = `p7m_capture_${token}`;
  try {
    showLoading('Acquisizione del P7M dal portale PEC…');
    const stored = await chrome.storage.local.get(key);
    const item = stored[key];
    if (!item?.base64) {
      throw new Error('Il P7M acquisito non è più disponibile. Ripeti l’operazione dalla PEC.');
    }

    const bytes = base64ToUint8Array(item.base64);
    await chrome.storage.local.remove(key);
    currentSource = null;
    await processP7m(bytes, item.filename || 'documento.p7m');
  } catch (error) {
    try { await chrome.storage.local.remove(key); } catch (_) {}
    showError(error?.message || String(error));
  }
}

async function loadRemote(url) {
  try {
    showLoading('Recupero del P7M dal sito originale…');
    const response = await fetch(url, {
      credentials: 'include',
      cache: 'no-store',
      redirect: 'follow'
    });

    if (!response.ok) {
      throw new Error(`Il server ha risposto con HTTP ${response.status} ${response.statusText}.`);
    }

    const filename = filenameFromResponse(response, response.url || url);
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const bytes = new Uint8Array(await response.arrayBuffer());

    if (contentType.includes('text/html') && !/\.p7m$/i.test(filename)) {
      const sample = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 500))).toLowerCase();
      if (sample.includes('<html') || sample.includes('<!doctype')) {
        throw new Error('Il sito ha restituito una pagina HTML invece del P7M. Potrebbe essere necessario accedere al portale oppure il download potrebbe richiedere una richiesta POST non ripetibile dall’estensione.');
      }
    }

    await processP7m(bytes, filename);
  } catch (error) {
    const fileHint = url.startsWith('file:')
      ? ' Per gli URL file:// abilita “Consenti l’accesso agli URL dei file” nella pagina dei dettagli dell’estensione.'
      : '';
    showError(`${error?.message || error}.${fileHint}`);
  }
}

async function loadLocalFile(file) {
  if (!file) return;
  try {
    currentSource = null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    await processP7m(bytes, file.name || 'documento.p7m');
  } catch (error) {
    showError(error?.message || String(error));
  }
}

function chooseLocal() {
  fileInput.value = '';
  fileInput.click();
}

chooseButton.addEventListener('click', chooseLocal);
openLocalButton.addEventListener('click', chooseLocal);
errorLocalButton.addEventListener('click', chooseLocal);
fileInput.addEventListener('change', () => loadLocalFile(fileInput.files?.[0]));
retryButton.addEventListener('click', () => {
  if (currentSource) loadRemote(currentSource);
  else chooseLocal();
});

printButton.addEventListener('click', () => window.print());

dropzone.addEventListener('dragover', event => {
  event.preventDefault();
  dropzone.classList.add('dragging');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragging'));
dropzone.addEventListener('drop', event => {
  event.preventDefault();
  dropzone.classList.remove('dragging');
  const file = event.dataTransfer?.files?.[0];
  if (file) loadLocalFile(file);
});

window.addEventListener('beforeunload', () => {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
});

if (captureToken) loadCapturedP7m(captureToken);
else if (sourceUrl) loadRemote(sourceUrl);
else welcome.classList.remove('hidden');

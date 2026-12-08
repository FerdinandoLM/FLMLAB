'use strict';

/* ==========================================================================
   Scansioni PDF — v0.1.0
   Da foto di pagine a un PDF multipagina raddrizzato. Tutto sul dispositivo.
   ========================================================================== */

const APP_VERSION = '0.1.0';
const WC = self.WarpCore;
const WORK_MAX_SIDE = 1000;      // immagine ridotta per rilevamento e miniature
const EXPORT_MAX_SOURCE = 4200;  // lato massimo della foto usata per l'export
const THUMB_LONG = 360;          // lato lungo delle miniature raddrizzate
const MIN_ZOOM = 1, MAX_ZOOM = 8, TAP_TOLERANCE = 6;
const PT_PER_MM = 72 / 25.4;
const FORMATS = { a4: { name: 'A4', mm: [210, 297] }, a3: { name: 'A3', mm: [297, 420] }, orig: { name: 'Proporzioni foto', mm: null } };
const CORNER_LABELS = ['alto-sinistra', 'alto-destra', 'basso-destra', 'basso-sinistra'];

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const copyPoints = p => (p ? p.map(q => ({ x: q.x, y: q.y })) : null);
const FULL = () => [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

/* ---------- Stato ---------- */
// Ogni pagina conserva solo il file originale, i 4 angoli (normalizzati 0..1) e una miniatura.
const pages = [];
let pageSeq = 0, processing = Promise.resolve(), pendingCount = 0, doneCount = 0, exporting = false;

/* ---------- Interfaccia generica ---------- */
let toastTimer;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), clamp(2500 + msg.length * 35, 3000, 9000));
}
function setProgress(text, fraction) {
  const wrap = $('progressWrap');
  if (text == null) { wrap.classList.add('hidden'); return; }
  wrap.classList.remove('hidden');
  $('progressText').textContent = text;
  $('progressBar').style.width = Math.round(clamp(fraction, 0, 1) * 100) + '%';
}

/* ---------- Immagini ---------- */
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Impossibile leggere “${file.name}”. Se è in formato HEIC, convertila in JPG.`)); };
    img.src = url;
  });
}
function downscale(img, maxSide) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const s = Math.min(1, maxSide / Math.max(iw, ih));
  const c = document.createElement('canvas');
  c.width = Math.max(2, Math.round(iw * s)); c.height = Math.max(2, Math.round(ih * s));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}
function canvasPixels(c) {
  return c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
}
// Correzione prospettica sul thread principale (solo per anteprime piccole).
function warpCanvas(src, normPoints, outW, outH, cache) {
  const data = cache && cache.data ? cache.data : canvasPixels(src);
  if (cache) cache.data = data;
  const pts = normPoints.map(p => ({ x: p.x * (src.width - 1), y: p.y * (src.height - 1) }));
  const out = WC.warpPixels(data.data, src.width, src.height, pts, outW, outH, WC.suggestedSupersampling(pts, outW, outH));
  const c = document.createElement('canvas'); c.width = outW; c.height = outH;
  c.getContext('2d').putImageData(new ImageData(out, outW, outH), 0, 0);
  return c;
}

/* ---------- Formato delle pagine ---------- */
function resolvedFormat(page) { return page.format === 'default' ? $('defaultFormat').value : page.format; }
// Dimensioni in mm della pagina raddrizzata; l'orientamento segue la forma del foglio nella foto.
function pageDims(page) {
  const pts = page.points.map(p => ({ x: p.x * page.w, y: p.y * page.h }));
  const { w, h } = WC.quadSize(pts), landscape = w > h;
  const fmt = resolvedFormat(page);
  let long, short;
  if (fmt === 'orig') { long = 297; short = 297 * Math.min(w, h) / Math.max(1, Math.max(w, h)); }
  else [short, long] = FORMATS[fmt].mm;
  return landscape ? [long, short] : [short, long];
}
function describeFormat(page) {
  const [mw, mh] = pageDims(page), fmt = resolvedFormat(page);
  const orient = mw > mh ? 'orizzontale' : 'verticale';
  return fmt === 'orig' ? `${Math.round(mw)} × ${Math.round(mh)} mm` : `${FORMATS[fmt].name} ${orient}`;
}
function thumbSize(page) {
  const [mw, mh] = pageDims(page), s = THUMB_LONG / Math.max(mw, mh);
  return [Math.max(8, Math.round(mw * s)), Math.max(8, Math.round(mh * s))];
}

/* ---------- Regolazioni: fotocopia, illuminazione, grigi, contrasto ---------- */
const ADJ_DEFAULT = { flat: false, gray: false, auto: false, contrast: 0, brightness: 0 };
const ADJ_PHOTOCOPY = { flat: true, gray: true, auto: true, contrast: 20, brightness: 5 };
let adjBefore = null, adjFrame = 0;
function readAdjust() {
  return {
    flat: $('adjFlat').checked, gray: $('adjGray').checked, auto: $('adjAuto').checked,
    contrast: Number($('adjContrast').value) || 0, brightness: Number($('adjBrightness').value) || 0
  };
}
function writeAdjust(a) {
  $('adjFlat').checked = a.flat; $('adjGray').checked = a.gray; $('adjAuto').checked = a.auto;
  $('adjContrast').value = a.contrast; $('adjBrightness').value = a.brightness;
}
const sameAdjust = (a, b) => ['flat', 'gray', 'auto', 'contrast', 'brightness'].every(k => a[k] === b[k]);
const signed = n => (n > 0 ? '+' : '') + n;
function onAdjustChange() {
  const a = readAdjust();
  $('adjContrastVal').textContent = signed(a.contrast);
  $('adjBrightnessVal').textContent = signed(a.brightness);
  $('photocopyMode').setAttribute('aria-pressed', String(sameAdjust(a, ADJ_PHOTOCOPY)));
  cancelAnimationFrame(adjFrame);
  adjFrame = requestAnimationFrame(() => { pages.forEach(p => paintThumb(p)); if (ed.page) updateEditorPreview(); });
}
function togglePhotocopy() {
  const a = readAdjust();
  if (sameAdjust(a, ADJ_PHOTOCOPY)) { writeAdjust(adjBefore || ADJ_DEFAULT); adjBefore = null; }
  else { adjBefore = a; writeAdjust(ADJ_PHOTOCOPY); }
  onAdjustChange();
}
// Uniforma l'illuminazione: stima lo sfondo (carta) a bassa risoluzione e lo porta a bianco.
// Elimina ombre, sfumature e pieghe tipiche delle foto fatte con il telefono.
function flattenIllumination(d, w, h) {
  // ~120 celle sul lato corto (circa 1,8 mm su un A4): seguono le pieghe del foglio,
  // mentre il massimo locale su 3×3 celle "salta" il testo.
  const cell = Math.max(1, Math.min(w, h) / 120), sw = Math.max(8, Math.round(w / cell)), sh = Math.max(8, Math.round(h / cell));
  const lum = new Float32Array(sw * sh), cnt = new Float32Array(sw * sh);
  const step = cell >= 6 ? 2 : 1;
  for (let y = 0; y < h; y += step) {
    const by = Math.min(sh - 1, (y * sh / h) | 0);
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4, bi = by * sw + Math.min(sw - 1, (x * sw / w) | 0);
      lum[bi] += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; cnt[bi]++;
    }
  }
  for (let i = 0; i < lum.length; i++) lum[i] = cnt[i] ? lum[i] / cnt[i] : 255;
  // massimo locale (per "saltare" il testo) e poi due sfocature a box
  const pass = (src, fn, rad) => {
    const out = new Float32Array(src.length);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      let acc = fn === 'max' ? 0 : 0, n = 0;
      for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
        const xx = clamp(x + dx, 0, sw - 1), yy = clamp(y + dy, 0, sh - 1), v = src[yy * sw + xx];
        if (fn === 'max') acc = Math.max(acc, v); else { acc += v; n++; }
      }
      out[y * sw + x] = fn === 'max' ? acc : acc / n;
    }
    return out;
  };
  const bg = pass(pass(lum, 'max', 1), 'blur', 1);
  for (let y = 0; y < h; y++) {
    const fy = clamp((y + 0.5) * sh / h - 0.5, 0, sh - 1), y0 = fy | 0, y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = clamp((x + 0.5) * sw / w - 0.5, 0, sw - 1), x0 = fx | 0, x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const b = (bg[y0 * sw + x0] * (1 - tx) + bg[y0 * sw + x1] * tx) * (1 - ty) + (bg[y1 * sw + x0] * (1 - tx) + bg[y1 * sw + x1] * tx) * ty;
      const f = 248 / Math.max(30, b), i = (y * w + x) * 4;
      d[i] = d[i] * f; d[i + 1] = d[i + 1] * f; d[i + 2] = d[i + 2] * f;
    }
  }
}
function buildLut(a, d, gray) {
  let lo = 0, hi = 255;
  if (a.auto) {
    const hist = new Uint32Array(256); let n = 0;
    for (let i = 0; i < d.length; i += 16) { hist[gray ? d[i] : Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++; n++; }
    let acc = 0; for (lo = 0; lo < 255 && (acc += hist[lo]) < n * 0.01; lo++);
    acc = 0; for (hi = 255; hi > 0 && (acc += hist[hi]) < n * 0.03; hi--);
    if (hi - lo < 40) { lo = 0; hi = 255; }
  }
  const C = a.contrast * 2.55, f = (259 * (C + 255)) / (255 * (259 - C)), b = a.brightness * 2.55;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = f * ((v - lo) * 255 / (hi - lo) + b - 128) + 128;
  return lut;
}
function processPage(src, a = readAdjust()) {
  if (!a.flat && !a.gray && !a.auto && !a.contrast && !a.brightness) return src;
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;
  if (a.flat) flattenIllumination(d, c.width, c.height);
  if (a.gray) for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  if (a.auto || a.contrast || a.brightness) {
    const lut = buildLut(a, d, a.gray);
    for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/* ---------- Worker di visione ---------- */
let visionWorker = null, visionReady = null, visionId = 0;
const visionPending = new Map();
function ensureVisionWorker() {
  if (visionReady) return visionReady;
  visionReady = new Promise((resolve, reject) => {
    try {
      visionWorker = new Worker('assets/js/scan-worker.js');
      const timeout = setTimeout(() => reject(new Error('Avvio del motore di visione scaduto.')), 60000);
      visionWorker.onmessage = e => {
        const m = e.data || {};
        if (m.type === 'ready') { clearTimeout(timeout); resolve(); return; }
        if (m.id && visionPending.has(m.id)) {
          const p = visionPending.get(m.id); visionPending.delete(m.id);
          m.type === 'result' ? p.resolve(m.result) : p.reject(new Error(m.error || 'Errore nel motore di visione.'));
        }
      };
      visionWorker.onerror = e => {
        clearTimeout(timeout);
        const err = new Error('Il motore di visione si è interrotto: ' + (e.message || 'errore sconosciuto'));
        reject(err); for (const p of visionPending.values()) p.reject(err); visionPending.clear();
      };
    } catch (err) { reject(err); }
  }).catch(err => { visionReady = null; if (visionWorker) { visionWorker.terminate(); visionWorker = null; } throw err; });
  return visionReady;
}
async function visionRequest(type, payload, transfer = [], timeoutMs = 90000) {
  await ensureVisionWorker();
  const id = ++visionId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { visionPending.delete(id); reject(new Error('Il motore di visione non ha risposto in tempo.')); }, timeoutMs);
    visionPending.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
    visionWorker.postMessage({ type, id, ...payload }, transfer);
  });
}
// Rileva il foglio su una tela ridotta; restituisce angoli normalizzati o null.
async function detectOn(work) {
  const px = canvasPixels(work);
  const res = await visionRequest('detect', { width: work.width, height: work.height, buffer: px.data.buffer }, [px.data.buffer]);
  if (!res.points) return { points: null, kind: null };
  // Rientro dello 0,4% verso il centro: elimina il filo scuro del bordo del foglio (~1 mm su A4).
  const cx = res.points.reduce((a, p) => a + p.x, 0) / 4, cy = res.points.reduce((a, p) => a + p.y, 0) / 4, k = 0.008;
  return {
    points: res.points.map(p => ({ x: clamp((p.x + (cx - p.x) * k) / (work.width - 1), 0, 1), y: clamp((p.y + (cy - p.y) * k) / (work.height - 1), 0, 1) })),
    kind: res.kind
  };
}

/* ---------- Caricamento e analisi delle pagine ---------- */
const STATUS = {
  loading: ['Analisi…', ''], quad: ['Bordi rilevati', 'good'], rect: ['Bordi approssimati', 'warn'],
  full: ['Foto intera', 'warn'], manual: ['Modificata', 'good'], error: ['Errore', 'bad']
};
function addFiles(fileList) {
  const files = [...fileList].filter(f => /^image\//.test(f.type));
  const skipped = fileList.length - files.length;
  if (skipped) toast(`${skipped} file ignorati perché non sono immagini.`);
  if (!files.length) return;
  for (const file of files) {
    const page = { id: ++pageSeq, file, name: file.name, w: 0, h: 0, points: FULL(), status: 'loading', format: 'default', thumbRaw: null, cache: {} };
    pages.push(page);
    pendingCount++;
    processing = processing.then(() => analysePage(page)).catch(err => console.error(err));
  }
  renderGrid();
  processing.then(() => { if (!pendingCount) { setProgress(null); updateExportInfo(); } });
}
async function analysePage(page) {
  try {
    if (!pages.includes(page)) return;
    setProgress(`Analisi pagina ${doneCount + 1} di ${doneCount + pendingCount}…`, doneCount / (doneCount + pendingCount));
    const { img, url } = await loadImage(page.file);
    page.w = img.naturalWidth; page.h = img.naturalHeight;
    const work = downscale(img, WORK_MAX_SIDE);
    URL.revokeObjectURL(url);
    page.status = 'full';
    if ($('autoDetect').checked) {
      try {
        const r = await detectOn(work);
        if (r.points) { page.points = r.points; page.status = r.kind === 'rect' ? 'rect' : 'quad'; }
      } catch (err) {
        console.error(err);
        if (!analysePage.warned) { analysePage.warned = true; toast('Rilevamento automatico non disponibile: uso la foto intera. Puoi regolare gli angoli a mano.'); }
      }
    }
    page.thumbRaw = warpCanvas(work, page.points, ...thumbSize(page));
  } catch (err) {
    page.status = 'error'; page.error = err.message; toast(err.message); console.error(err);
  } finally {
    pendingCount--; doneCount++;
    if (!pendingCount) { doneCount = 0; setProgress(null); }
    renderCard(page); updateExportInfo();
  }
}
async function redetectAll() {
  if (pendingCount) { toast('Attendi la fine dell’analisi in corso.'); return; }
  for (const page of pages) {
    if (page.status === 'error') continue;
    page.status = 'loading'; renderCard(page); pendingCount++;
    processing = processing.then(async () => {
      const prevAuto = $('autoDetect').checked; $('autoDetect').checked = true;
      page.points = FULL();
      await analysePage(page);
      $('autoDetect').checked = prevAuto;
    });
  }
}

/* ---------- Griglia delle pagine ---------- */
function renderGrid() {
  const grid = $('pageGrid');
  const existing = new Map([...grid.children].map(li => [Number(li.dataset.id), li]));
  pages.forEach((p, i) => {
    let li = existing.get(p.id);
    if (!li) li = buildCard(p);
    existing.delete(p.id);
    grid.appendChild(li); // riordina
    li.querySelector('.page-num').textContent = i + 1;
    li.querySelector('[data-act="left"]').disabled = i === 0;
    li.querySelector('[data-act="right"]').disabled = i === pages.length - 1;
  });
  for (const li of existing.values()) li.remove();
  $('pagesToolbar').classList.toggle('hidden', !pages.length);
  $('emptyHint').classList.toggle('hidden', !!pages.length);
  updateExportInfo();
}
function buildCard(p) {
  const li = document.createElement('li');
  li.className = 'page-card'; li.dataset.id = p.id; li.draggable = true;
  li.innerHTML = `
    <button type="button" class="page-thumb" data-act="edit" aria-label="Modifica pagina"><canvas></canvas><span class="page-num"></span><span class="status-pill page-status"></span></button>
    <div class="page-meta"><small class="page-name"></small>
      <select class="page-format" aria-label="Formato della pagina">
        <option value="default">Formato predefinito</option><option value="a4">A4</option><option value="a3">A3</option><option value="orig">Proporzioni foto</option>
      </select><small class="page-dims"></small></div>
    <div class="page-actions">
      <button type="button" class="zoom-button" data-act="left" title="Sposta prima" aria-label="Sposta prima">←</button>
      <button type="button" class="zoom-button" data-act="right" title="Sposta dopo" aria-label="Sposta dopo">→</button>
      <button type="button" class="zoom-button" data-act="rotate" title="Ruota di 90°" aria-label="Ruota di 90°">↻</button>
      <button type="button" class="zoom-button" data-act="edit" title="Regola angoli" aria-label="Regola angoli">✎</button>
      <button type="button" class="zoom-button danger" data-act="remove" title="Elimina pagina" aria-label="Elimina pagina">✕</button>
    </div>`;
  li.querySelector('.page-name').textContent = p.name;
  li.querySelector('.page-name').title = p.name;
  renderCard(p, li);
  return li;
}
function cardOf(p) { return $('pageGrid').querySelector(`.page-card[data-id="${p.id}"]`); }
function renderCard(p, li = cardOf(p)) {
  if (!li) return;
  const [label, cls] = STATUS[p.status] || STATUS.full;
  const pill = li.querySelector('.page-status');
  pill.textContent = p.status === 'error' ? 'Errore' : label;
  pill.className = 'status-pill page-status' + (cls ? ' ' + cls : '');
  li.classList.toggle('is-loading', p.status === 'loading');
  li.querySelector('.page-format').value = p.format;
  li.querySelector('.page-format').disabled = p.status === 'loading' || p.status === 'error';
  li.querySelector('.page-dims').textContent = p.w && p.status !== 'error' ? describeFormat(p) : (p.error || '');
  paintThumb(p, li);
}
function paintThumb(p, li = cardOf(p)) {
  if (!li) return;
  const c = li.querySelector('canvas'), ctx = c.getContext('2d');
  if (!p.thumbRaw) { c.width = 210; c.height = 297; ctx.fillStyle = '#eef2f5'; ctx.fillRect(0, 0, c.width, c.height); return; }
  const out = processPage(p.thumbRaw);
  c.width = out.width; c.height = out.height; ctx.drawImage(out, 0, 0);
}
function refreshThumb(p, sourceCanvas) {
  p.thumbRaw = warpCanvas(sourceCanvas, p.points, ...thumbSize(p), sourceCanvas === ed.work ? ed.cache : null);
  renderCard(p);
}
// Ricalcola la miniatura (es. cambio formato) ricaricando la foto se necessario.
async function rebuildThumb(p) {
  if (!p.w) return;
  if (ed.page === p && ed.work) { refreshThumb(p, ed.work); return; }
  const { img, url } = await loadImage(p.file);
  const work = downscale(img, WORK_MAX_SIDE); URL.revokeObjectURL(url);
  refreshThumb(p, work);
}
function movePage(p, delta) {
  const i = pages.indexOf(p), j = i + delta;
  if (i < 0 || j < 0 || j >= pages.length) return;
  [pages[i], pages[j]] = [pages[j], pages[i]];
  renderGrid();
}
const rotatePoints = pts => [pts[3], pts[0], pts[1], pts[2]];
function rotatePage(p) {
  if (!p.w) return;
  p.points = rotatePoints(p.points);
  if (p.status !== 'manual' && p.status !== 'full') p.status = 'manual';
  rebuildThumb(p);
}
function removePage(p) {
  const i = pages.indexOf(p);
  if (i < 0) return;
  pages.splice(i, 1);
  renderGrid();
}
function onGridClick(e) {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const li = b.closest('.page-card'), p = pages.find(x => x.id === Number(li.dataset.id));
  if (!p) return;
  const act = b.dataset.act;
  if (act === 'edit') { if (p.status !== 'loading' && p.status !== 'error') openEditor(pages.indexOf(p)); }
  else if (act === 'left') movePage(p, -1);
  else if (act === 'right') movePage(p, 1);
  else if (act === 'rotate') rotatePage(p);
  else if (act === 'remove') removePage(p);
}
function onGridChange(e) {
  if (!e.target.classList.contains('page-format')) return;
  const p = pages.find(x => x.id === Number(e.target.closest('.page-card').dataset.id));
  if (p) { p.format = e.target.value; rebuildThumb(p); updateExportInfo(); }
}
// Riordino con trascinamento (mouse). Su touch si usano le frecce.
let dragId = null;
function onDragStart(e) {
  const li = e.target.closest('.page-card'); if (!li) return;
  dragId = Number(li.dataset.id); li.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragId));
}
function onDragOver(e) {
  if (dragId == null) return;
  const li = e.target.closest('.page-card'); if (!li) return;
  e.preventDefault();
  const r = li.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
  document.querySelectorAll('.drop-before,.drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after'));
  li.classList.add(after ? 'drop-after' : 'drop-before');
}
function onDrop(e) {
  if (dragId == null) return;
  const li = e.target.closest('.page-card'); if (!li) return;
  e.preventDefault(); e.stopPropagation();
  const from = pages.findIndex(p => p.id === dragId), target = pages.find(p => p.id === Number(li.dataset.id));
  const after = li.classList.contains('drop-after');
  if (from >= 0 && target && target.id !== dragId) {
    const [moved] = pages.splice(from, 1);
    let to = pages.indexOf(target) + (after ? 1 : 0);
    pages.splice(to, 0, moved);
    renderGrid();
  }
  onDragEnd();
}
function onDragEnd() {
  dragId = null;
  document.querySelectorAll('.dragging,.drop-before,.drop-after').forEach(x => x.classList.remove('dragging', 'drop-before', 'drop-after'));
}

/* ---------- Editor ingrandito ---------- */
const ed = {
  page: null, index: -1, img: null, url: null, work: null, cache: {}, points: null, backup: null,
  view: null, zoom: 1, panX: 0, panY: 0, manual: false, selected: -1, dragging: -1, dragOffset: null, dirty: false,
  pointers: new Map(), gesture: null, pinch: null, hover: null, loupe: null, previewTimer: 0, loadToken: 0
};
const edCanvas = () => $('editorCanvas');
function canvasPixelPoint(e) {
  const c = edCanvas(), r = c.getBoundingClientRect();
  return { x: (e.clientX - r.left) * c.width / r.width, y: (e.clientY - r.top) * c.height / r.height };
}
function cssToCanvas() { const c = edCanvas(), r = c.getBoundingClientRect(); return r.width > 0 ? c.width / r.width : 1; }
const imageToCanvas = (v, p) => ({ x: v.x + p.x * v.scale, y: v.y + p.y * v.scale });
const canvasToImage = (v, p) => ({ x: (p.x - v.x) / v.scale, y: (p.y - v.y) / v.scale });

function fitView() {
  const c = edCanvas(), iw = ed.img.naturalWidth, ih = ed.img.naturalHeight;
  const pad = 24 * cssToCanvas();
  const baseScale = Math.min((c.width - pad) / iw, (c.height - pad) / ih);
  const scale = baseScale * ed.zoom, w = iw * scale, h = ih * scale, cx = (c.width - w) / 2, cy = (c.height - h) / 2;
  if (ed.zoom <= MIN_ZOOM) { ed.panX = 0; ed.panY = 0; }
  else {
    ed.panX = clamp(ed.panX, c.width / 2 - w - cx, c.width / 2 - cx);
    ed.panY = clamp(ed.panY, c.height / 2 - h - cy, c.height / 2 - cy);
  }
  ed.view = { scale, baseScale, x: cx + ed.panX, y: cy + ed.panY, w, h };
  return ed.view;
}
function placeImagePoint(zoom, imgPt, canvasPt) {
  const c = edCanvas(), v = fitView();
  let z = clamp(zoom, MIN_ZOOM, MAX_ZOOM); if (Math.abs(z - 1) < 0.02) z = 1;
  ed.zoom = z;
  const scale = v.baseScale * z;
  ed.panX = canvasPt.x - imgPt.x * scale - (c.width - ed.img.naturalWidth * scale) / 2;
  ed.panY = canvasPt.y - imgPt.y * scale - (c.height - ed.img.naturalHeight * scale) / 2;
}
function zoomAt(zoom, anchor) { if (!ed.img) return; placeImagePoint(zoom, canvasToImage(fitView(), anchor), anchor); updateZoomLabel(); drawEditor(); }
function zoomBy(f) { const c = edCanvas(); zoomAt(ed.zoom * f, { x: c.width / 2, y: c.height / 2 }); }
function fitZoom() { ed.zoom = 1; ed.panX = ed.panY = 0; updateZoomLabel(); drawEditor(); }
function updateZoomLabel() { $('zoomValue').textContent = Math.round(ed.zoom * 100) + '%'; }

function drawEditor() {
  if (!ed.img) return;
  const c = edCanvas(), ctx = c.getContext('2d'), k = cssToCanvas();
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height);
  const v = fitView();
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(ed.img, v.x, v.y, v.w, v.h);
  if (ed.points && ed.points.length) drawQuad(ctx, v, k);
  if (ed.loupe) drawLoupe(ctx, v, k, c);
}
function drawQuad(ctx, v, k) {
  const p = ed.points.map(q => imageToCanvas(v, q));
  if (p.length === 4) { // oscura l'esterno del foglio
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, ctx.canvas.width, ctx.canvas.height);
    p.slice().reverse().forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath();
    ctx.fillStyle = 'rgba(9,18,27,.45)'; ctx.fill('evenodd'); ctx.restore();
  }
  ctx.beginPath(); p.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
  if (p.length === 4) ctx.closePath();
  ctx.strokeStyle = '#1b8ac4'; ctx.lineWidth = 2 * k; ctx.stroke();
  if (ed.manual && ed.hover && p.length > 0 && p.length < 4 && ed.dragging < 0) {
    ctx.save(); ctx.setLineDash([6 * k, 5 * k]); ctx.beginPath();
    ctx.moveTo(p[p.length - 1].x, p[p.length - 1].y); ctx.lineTo(ed.hover.x, ed.hover.y);
    if (p.length === 3) ctx.lineTo(p[0].x, p[0].y);
    ctx.strokeStyle = 'rgba(27,138,196,.85)'; ctx.lineWidth = 1.5 * k; ctx.stroke(); ctx.restore();
  }
  const center = p.reduce((a, q) => ({ x: a.x + q.x / p.length, y: a.y + q.y / p.length }), { x: 0, y: 0 }), r = 10 * k;
  p.forEach((q, i) => {
    const active = i === ed.selected || i === ed.dragging;
    ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
    ctx.lineWidth = 4.5 * k; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.stroke();
    ctx.lineWidth = 2.5 * k; ctx.strokeStyle = active ? '#e08a00' : '#126b9e'; ctx.stroke();
    ctx.beginPath(); ctx.arc(q.x, q.y, 1.8 * k, 0, Math.PI * 2); ctx.fillStyle = active ? '#e08a00' : '#126b9e'; ctx.fill();
    let dx = q.x - center.x, dy = q.y - center.y; const len = Math.hypot(dx, dy) || 1;
    if (p.length < 2) { dx = -1; dy = -1; }
    const lx = q.x + dx / len * (r + 10 * k), ly = q.y + dy / len * (r + 10 * k);
    ctx.beginPath(); ctx.arc(lx, ly, 8 * k, 0, Math.PI * 2); ctx.fillStyle = active ? '#e08a00' : '#164e70'; ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.round(10 * k)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), lx, ly + 0.5 * k);
  });
}
function drawLoupe(ctx, v, k, c) {
  const R = Math.min(70 * k, c.width / 5, c.height / 4), mag = 3, margin = 12 * k;
  const ip = canvasToImage(v, ed.loupe), ls = v.scale * mag;
  let lx = margin + R, ly = margin + R;
  if (ed.loupe.x < lx + R + 30 * k && ed.loupe.y < ly + R + 30 * k) lx = c.width - margin - R;
  ctx.save(); ctx.beginPath(); ctx.arc(lx, ly, R, 0, Math.PI * 2); ctx.fillStyle = '#111b24'; ctx.fill(); ctx.clip();
  ctx.imageSmoothingEnabled = ls < 4;
  ctx.drawImage(ed.img, lx - ip.x * ls, ly - ip.y * ls, ed.img.naturalWidth * ls, ed.img.naturalHeight * ls);
  if (ed.points && ed.points.length > 1) {
    ctx.beginPath();
    ed.points.forEach((q, i) => { const x = lx + (q.x - ip.x) * ls, y = ly + (q.y - ip.y) * ls; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    if (ed.points.length === 4) ctx.closePath();
    ctx.strokeStyle = 'rgba(27,138,196,.9)'; ctx.lineWidth = 1.5 * k; ctx.stroke();
  }
  const g = 5 * k, L = 16 * k;
  ctx.beginPath();
  ctx.moveTo(lx - L, ly); ctx.lineTo(lx - g, ly); ctx.moveTo(lx + g, ly); ctx.lineTo(lx + L, ly);
  ctx.moveTo(lx, ly - L); ctx.lineTo(lx, ly - g); ctx.moveTo(lx, ly + g); ctx.lineTo(lx, ly + L);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * k; ctx.stroke(); ctx.strokeStyle = '#e0421b'; ctx.lineWidth = 1.5 * k; ctx.stroke();
  ctx.restore();
  ctx.beginPath(); ctx.arc(lx, ly, R, 0, Math.PI * 2); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * k; ctx.stroke();
}

// Angoli normalizzati della pagina <-> pixel della foto aperta nell'editor
const toImagePts = norm => norm.map(p => ({ x: p.x * (ed.img.naturalWidth - 1), y: p.y * (ed.img.naturalHeight - 1) }));
const toNormPts = pts => pts.map(p => ({ x: clamp(p.x / (ed.img.naturalWidth - 1), 0, 1), y: clamp(p.y / (ed.img.naturalHeight - 1), 0, 1) }));

function updateEditorPreview() {
  const c = $('editorPreview'), ctx = c.getContext('2d');
  if (!ed.page || !ed.work || !ed.points || ed.points.length !== 4) { ctx.clearRect(0, 0, c.width, c.height); $('editorFormat').textContent = ''; return; }
  const tmp = { ...ed.page, points: toNormPts(ed.points) };
  const [mw, mh] = pageDims(tmp), s = 480 / Math.max(mw, mh);
  const ow = Math.round(mw * s), oh = Math.round(mh * s);
  const out = processPage(warpCanvas(ed.work, tmp.points, ow, oh, ed.cache));
  c.width = ow; c.height = oh; ctx.drawImage(out, 0, 0);
  $('editorFormat').textContent = describeFormat(tmp);
}
function schedulePreview() { clearTimeout(ed.previewTimer); ed.previewTimer = setTimeout(updateEditorPreview, 120); }
function setHelp(t) { $('editorHelp').textContent = t; }
const DEFAULT_HELP = 'Trascina i punti per allinearli agli angoli del foglio (con la lente). Rotellina o pinch per lo zoom sul puntatore, trascina la foto per spostarti; frecce per rifinire il punto selezionato.';

async function openEditor(index) {
  const page = pages[index];
  if (!page || !page.w) return;
  if (ed.page) commitEditor();
  const token = ++ed.loadToken;
  const modal = $('editorModal');
  if (!modal.classList.contains('open')) {
    modal.classList.add('open'); modal.setAttribute('aria-hidden', 'false'); document.body.classList.add('modal-open');
    requestAnimationFrame(sizeEditorCanvas);
  }
  $('editorTitle').textContent = `Pagina ${index + 1} di ${pages.length}`;
  $('editorPrev').disabled = index === 0; $('editorNext').disabled = index === pages.length - 1;
  setHelp('Caricamento della foto…');
  let loaded;
  try { loaded = await loadImage(page.file); }
  catch (err) { toast(err.message); closeEditor(); return; }
  if (token !== ed.loadToken) { URL.revokeObjectURL(loaded.url); return; }
  if (ed.url) URL.revokeObjectURL(ed.url);
  Object.assign(ed, {
    page, index, img: loaded.img, url: loaded.url, work: downscale(loaded.img, WORK_MAX_SIDE), cache: {},
    points: null, backup: null, zoom: 1, panX: 0, panY: 0, manual: false, selected: -1, dragging: -1, dragOffset: null, dirty: false,
    gesture: null, pinch: null, hover: null, loupe: null
  });
  ed.pointers.clear();
  ed.points = toImagePts(page.points);
  updateManualControls(); updateZoomLabel(); setHelp(DEFAULT_HELP);
  sizeEditorCanvas(); drawEditor(); updateEditorPreview(); updateCursor(null, 'mouse');
  $('editorDone').focus();
}
// Salva nell'elenco le modifiche fatte nell'editor.
function commitEditor() {
  const p = ed.page;
  if (!p || !ed.points || ed.points.length !== 4) return;
  if (ed.dirty) { p.points = toNormPts(ed.points); p.status = 'manual'; ed.dirty = false; refreshThumb(p, ed.work); }
}
function closeEditor() {
  if (ed.manual) cancelManual(true);
  commitEditor();
  ed.loadToken++;
  if (ed.url) URL.revokeObjectURL(ed.url);
  Object.assign(ed, { page: null, index: -1, img: null, url: null, work: null, cache: {}, points: null, manual: false });
  const modal = $('editorModal');
  modal.classList.remove('open'); modal.setAttribute('aria-hidden', 'true'); document.body.classList.remove('modal-open');
}
function navigate(delta) {
  if (ed.manual) cancelManual(true);
  const i = ed.index + delta;
  if (i >= 0 && i < pages.length) openEditor(i);
}
function sizeEditorCanvas() {
  const c = edCanvas(), stage = $('editorStage'), r = stage.getBoundingClientRect(), dpr = Math.max(1, window.devicePixelRatio || 1);
  if (r.width < 2 || r.height < 2) return;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (c.width === w && c.height === h) return;
  ed.panX *= w / c.width; ed.panY *= h / c.height;
  c.width = w; c.height = h; drawEditor();
}
function markDirty() { ed.dirty = true; schedulePreview(); }

// Azioni dell'editor
function edRotate() { if (ed.points && ed.points.length === 4 && !ed.manual) { ed.points = rotatePoints(ed.points); markDirty(); drawEditor(); } }
function edFull() { if (!ed.img || ed.manual) return; ed.points = toImagePts(FULL()); ed.selected = -1; markDirty(); drawEditor(); }
async function edDetect() {
  if (!ed.work || ed.manual) return;
  const page = ed.page, btn = $('edDetect'); btn.disabled = true; setHelp('Rilevamento dei bordi…');
  try {
    const r = await detectOn(ed.work);
    if (ed.page !== page) return;
    if (r.points) { ed.points = toImagePts(r.points); ed.selected = -1; markDirty(); drawEditor(); setHelp(DEFAULT_HELP); }
    else { setHelp('Nessun foglio riconosciuto: regola gli angoli a mano oppure usa “Ridisegna angoli”.'); }
  } catch (err) { setHelp('Rilevamento non disponibile: ' + (err.message || 'errore')); }
  finally { btn.disabled = false; }
}
function updateManualControls() {
  $('manualUndo').classList.toggle('hidden', !ed.manual);
  $('manualUndo').disabled = !ed.manual || !ed.points || !ed.points.length;
  for (const id of ['edRotate', 'edFull', 'edDetect']) $(id).disabled = ed.manual;
  $('edManual').textContent = ed.manual ? 'Annulla selezione' : 'Ridisegna angoli';
}
function startManual() {
  if (!ed.img) return;
  if (ed.manual) { cancelManual(false); return; }
  ed.backup = copyPoints(ed.points); ed.points = []; ed.manual = true; ed.selected = -1;
  updateManualControls(); setHelp('Clicca i quattro angoli del foglio, in qualsiasi ordine. Trascinare sposta la foto, non inserisce punti.');
  edCanvas().style.cursor = 'crosshair'; drawEditor(); updateEditorPreview();
}
function cancelManual(silent) {
  ed.points = ed.backup; ed.backup = null; ed.manual = false; ed.hover = null; ed.loupe = null;
  updateManualControls(); setHelp(DEFAULT_HELP); drawEditor(); updateEditorPreview();
  if (!silent) toast('Selezione annullata: angoli precedenti ripristinati.');
}
function addManualPoint(raw) {
  const v = ed.view, ip = canvasToImage(v, raw), W = ed.img.naturalWidth, H = ed.img.naturalHeight, tol = 0.03 * Math.max(W, H);
  if (ip.x < -tol || ip.y < -tol || ip.x > W + tol || ip.y > H + tol) { toast('Clicca sopra la foto per inserire l’angolo.'); return; }
  ed.points.push({ x: clamp(ip.x, 0, W - 1), y: clamp(ip.y, 0, H - 1) }); ed.selected = ed.points.length - 1;
  updateManualControls();
  if (ed.points.length < 4) { setHelp(`Punto ${ed.points.length}/4. Ora un altro angolo (suggerito: ${CORNER_LABELS[ed.points.length]}).`); drawEditor(); return; }
  ed.manual = false; ed.backup = null; ed.hover = null; ed.loupe = null; ed.selected = -1;
  ed.points = WC.sortCorners(ed.points);
  updateManualControls(); setHelp('Angoli acquisiti e ordinati. Puoi rifinirli trascinandoli.'); markDirty(); drawEditor();
}
function undoManualPoint() {
  if (!ed.manual || !ed.points.length) return;
  ed.points.pop(); ed.selected = ed.points.length - 1; updateManualControls(); drawEditor();
}

// Puntatore
function hitHandle(raw, type) {
  if (!ed.points || !ed.view) return -1;
  const radius = (type === 'touch' ? 28 : 16) * cssToCanvas();
  let idx = -1, best = radius;
  ed.points.forEach((q, i) => { const d = dist(imageToCanvas(ed.view, q), raw); if (d < best) { best = d; idx = i; } });
  return idx;
}
function updateCursor(raw, type) {
  const c = edCanvas();
  if (raw && hitHandle(raw, type) >= 0) c.style.cursor = 'move';
  else if (ed.manual) c.style.cursor = 'crosshair';
  else c.style.cursor = ed.zoom > MIN_ZOOM ? 'grab' : 'default';
}
function onPointerDown(e) {
  if (!ed.img || !ed.view) return;
  const c = edCanvas(), raw = canvasPixelPoint(e);
  e.preventDefault();
  ed.pointers.set(e.pointerId, raw);
  try { c.setPointerCapture(e.pointerId); } catch (_) { /* ignorato */ }
  if (ed.pointers.size === 2) {
    const [a, b] = [...ed.pointers.values()], mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    ed.dragging = -1; ed.gesture = null; ed.loupe = null; ed.hover = null;
    ed.pinch = { startDist: Math.max(1, dist(a, b)), startZoom: ed.zoom, imgPt: canvasToImage(fitView(), mid) };
    return;
  }
  if (ed.pointers.size > 1) return;
  if (e.button === 0) {
    const idx = hitHandle(raw, e.pointerType);
    if (idx >= 0) {
      const ip = canvasToImage(ed.view, raw);
      ed.dragging = idx; ed.selected = idx;
      ed.dragOffset = { x: ed.points[idx].x - ip.x, y: ed.points[idx].y - ip.y };
      ed.loupe = imageToCanvas(ed.view, ed.points[idx]); c.style.cursor = 'move'; drawEditor();
      return;
    }
  }
  ed.gesture = { id: e.pointerId, start: raw, panX: ed.panX, panY: ed.panY, moved: false, button: e.button };
}
function onPointerMove(e) {
  if (!ed.img || !ed.view) return;
  const c = edCanvas(), raw = canvasPixelPoint(e), k = cssToCanvas();
  if (ed.pointers.has(e.pointerId)) ed.pointers.set(e.pointerId, raw);
  if (ed.pinch) {
    if (ed.pointers.size >= 2) {
      const [a, b] = [...ed.pointers.values()], mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      placeImagePoint(ed.pinch.startZoom * dist(a, b) / ed.pinch.startDist, ed.pinch.imgPt, mid); updateZoomLabel(); drawEditor();
    }
    return;
  }
  if (ed.dragging >= 0) {
    const ip = canvasToImage(ed.view, raw);
    ed.points[ed.dragging] = { x: clamp(ip.x + ed.dragOffset.x, 0, ed.img.naturalWidth - 1), y: clamp(ip.y + ed.dragOffset.y, 0, ed.img.naturalHeight - 1) };
    ed.dirty = true; ed.loupe = imageToCanvas(ed.view, ed.points[ed.dragging]); drawEditor();
    return;
  }
  const g = ed.gesture;
  if (g && g.id === e.pointerId) {
    if (!g.moved && dist(raw, g.start) > TAP_TOLERANCE * k) g.moved = true;
    if (g.moved && ed.zoom > MIN_ZOOM) {
      ed.panX = g.panX + raw.x - g.start.x; ed.panY = g.panY + raw.y - g.start.y;
      ed.loupe = null; ed.hover = null; c.style.cursor = 'grabbing'; drawEditor();
    } else if (ed.manual && !g.moved) { ed.hover = raw; ed.loupe = raw; drawEditor(); }
    return;
  }
  if (e.pointerType !== 'touch') {
    if (ed.manual) { ed.hover = raw; ed.loupe = raw; drawEditor(); }
    updateCursor(raw, e.pointerType);
  }
}
function onPointerUp(e, cancelled) {
  if (!ed.img) return;
  const raw = canvasPixelPoint(e);
  ed.pointers.delete(e.pointerId);
  if (ed.pinch) {
    if (ed.pointers.size < 2) {
      ed.pinch = null;
      const rest = [...ed.pointers.entries()][0];
      ed.gesture = rest ? { id: rest[0], start: rest[1], panX: ed.panX, panY: ed.panY, moved: true, button: 0 } : null;
    }
    return;
  }
  if (ed.dragging >= 0) {
    ed.dragging = -1; ed.dragOffset = null;
    ed.loupe = ed.manual && e.pointerType === 'mouse' ? raw : null;
    if (ed.dirty && ed.points.length === 4) schedulePreview();
    updateCursor(raw, e.pointerType); drawEditor();
    return;
  }
  const g = ed.gesture; ed.gesture = null;
  if (g && g.id === e.pointerId && !g.moved && !cancelled && g.button === 0) {
    if (ed.manual) addManualPoint(raw); else ed.selected = -1;
  }
  if (e.pointerType === 'touch') { ed.loupe = null; ed.hover = null; }
  updateCursor(e.pointerType === 'touch' ? null : raw, e.pointerType); drawEditor();
}
function onPointerLeave(e) {
  if (!ed.img || e.pointerType === 'touch' || ed.dragging >= 0 || ed.pinch) return;
  if (ed.hover || ed.loupe) { ed.hover = null; ed.loupe = null; drawEditor(); }
}
function onWheel(e) {
  if (!ed.img) return;
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? edCanvas().height : 1;
  const dy = clamp(e.deltaY * unit, -300, 300);
  zoomAt(ed.zoom * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.002)), canvasPixelPoint(e));
}
function nudge(dx, dy) {
  if (!ed.points || ed.selected < 0 || ed.selected >= ed.points.length || !ed.view) return false;
  const step = cssToCanvas() / ed.view.scale, p = ed.points[ed.selected];
  ed.points[ed.selected] = { x: clamp(p.x + dx * step, 0, ed.img.naturalWidth - 1), y: clamp(p.y + dy * step, 0, ed.img.naturalHeight - 1) };
  if (ed.points.length === 4) markDirty();
  drawEditor();
  return true;
}
function onEditorKey(e) {
  if (!$('editorModal').classList.contains('open')) return;
  if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (e.key === 'Escape') { e.preventDefault(); if (ed.manual) cancelManual(false); else closeEditor(); }
  else if (arrows[e.key]) { const m = e.shiftKey ? 10 : 1; if (nudge(arrows[e.key][0] * m, arrows[e.key][1] * m)) e.preventDefault(); }
  else if (e.key === 'PageDown') { e.preventDefault(); navigate(1); }
  else if (e.key === 'PageUp') { e.preventDefault(); navigate(-1); }
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1.25); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(1 / 1.25); }
  else if (e.key === '0') { e.preventDefault(); fitZoom(); }
  else if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); edRotate(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && ed.manual) { e.preventDefault(); undoManualPoint(); }
  else if (/^[1-4]$/.test(e.key) && ed.points && ed.points.length === 4 && !ed.manual) { ed.selected = Number(e.key) - 1; drawEditor(); }
}

/* ---------- PDF ---------- */
function pdfText(str) {
  let hex = 'FEFF';
  for (const ch of String(str)) {
    const cp = ch.codePointAt(0);
    if (cp > 0xffff) { const v = cp - 0x10000; hex += (0xd800 + (v >> 10)).toString(16).padStart(4, '0') + (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0'); }
    else hex += cp.toString(16).padStart(4, '0');
  }
  return '<' + hex.toUpperCase() + '>';
}
function pdfDate(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
// pdfPages = [{ wPt, hPt, jpeg, pw, ph }] — ogni pagina è un'immagine a piena pagina.
function makePdf(pdfPages, title) {
  const enc = new TextEncoder(), objects = [], f = n => n.toFixed(3);
  const add = o => { objects.push(o); return objects.length; };
  const catalogId = add(null), pagesId = add(null);
  const infoId = add(`<< /Producer ${pdfText('Scansioni PDF ' + APP_VERSION)} /Title ${pdfText(title)} /CreationDate (${pdfDate()}) >>`);
  const kids = [];
  for (const pg of pdfPages) {
    const imgId = add({ dict: `<< /Type /XObject /Subtype /Image /Width ${pg.pw} /Height ${pg.ph} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>`, bytes: pg.jpeg });
    const cb = enc.encode(`q ${f(pg.wPt)} 0 0 ${f(pg.hPt)} 0 0 cm /Im0 Do Q`);
    const contentId = add({ dict: `<< /Length ${cb.length} >>`, bytes: cb });
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${f(pg.wPt)} ${f(pg.hPt)}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`));
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map(id => id + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
  const chunks = [], offsets = []; let pos = 0;
  const push = b => { chunks.push(b); pos += b.length; };
  push(enc.encode('%PDF-1.4\n')); push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  objects.forEach((o, i) => {
    offsets.push(pos); push(enc.encode(`${i + 1} 0 obj\n`));
    if (typeof o === 'string') push(enc.encode(o));
    else { push(enc.encode(o.dict + '\nstream\n')); push(o.bytes); push(enc.encode('\nendstream')); }
    push(enc.encode('\nendobj\n'));
  });
  const xref = pos;
  push(enc.encode(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')));
  push(enc.encode(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF`));
  return new Blob(chunks, { type: 'application/pdf' });
}
function canvasToJpeg(canvas, quality) {
  const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(canvas, 0, 0);
  return new Promise((resolve, reject) => c.toBlob(b => (b ? b.arrayBuffer().then(buf => resolve(new Uint8Array(buf)), reject) : reject(new Error('Codifica JPEG non riuscita.'))), 'image/jpeg', quality));
}
function getPdfFilename() {
  let name = ($('pdfFilename').value || 'documento-scansionato').trim();
  name = name.replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-').replace(/[. ]+$/g, '').trim();
  return (name || 'documento-scansionato') + '.pdf';
}
function updateExportInfo() {
  const ready = pages.filter(p => p.w && p.status !== 'error' && p.status !== 'loading');
  const counts = {};
  ready.forEach(p => { const k = describeFormat(p).replace(/ (verticale|orizzontale)$/, ''); counts[k] = (counts[k] || 0) + 1; });
  const summary = Object.entries(counts).map(([k, n]) => `${n} × ${k}`).join(' · ');
  $('pagesCount').textContent = `${pages.length} ${pages.length === 1 ? 'pagina' : 'pagine'}`;
  $('exportInfo').textContent = ready.length ? `${ready.length} ${ready.length === 1 ? 'pagina' : 'pagine'} · ${summary} · ${$('quality').value} dpi` : 'Nessuna pagina pronta';
  $('exportPdf').disabled = exporting || !ready.length || pendingCount > 0;
}
async function exportPdf() {
  if (exporting) return;
  const list = pages.filter(p => p.w && p.status !== 'error' && p.status !== 'loading');
  if (!list.length) { toast('Carica almeno una pagina.'); return; }
  if (ed.page) commitEditor();
  exporting = true; updateExportInfo();
  const dpi = Number($('quality').value), quality = dpi >= 300 ? 0.86 : 0.82, adj = readAdjust();
  const out = [];
  try {
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      setProgress(`Creazione PDF: pagina ${i + 1} di ${list.length}…`, i / list.length);
      const [mw, mh] = pageDims(p);
      const pw = Math.round(mw / 25.4 * dpi), ph = Math.round(mh / 25.4 * dpi);
      const { img, url } = await loadImage(p.file);
      // risoluzione sorgente sufficiente: circa 1,3 volte quella necessaria in uscita
      const quadLong = Math.max(...Object.values(WC.quadSize(p.points.map(q => ({ x: q.x * img.naturalWidth, y: q.y * img.naturalHeight })))));
      const need = Math.max(pw, ph) * 1.3 / Math.max(1, quadLong);
      const src = downscale(img, clamp(Math.max(img.naturalWidth, img.naturalHeight) * Math.min(1, need), 800, EXPORT_MAX_SOURCE));
      URL.revokeObjectURL(url);
      const px = canvasPixels(src);
      const pts = p.points.map(q => ({ x: q.x * (src.width - 1), y: q.y * (src.height - 1) }));
      src.width = src.height = 1; // libera memoria
      const res = await visionRequest('warp', { width: px.width, height: px.height, buffer: px.data.buffer, points: pts, outW: pw, outH: ph, ss: WC.suggestedSupersampling(pts, pw, ph) }, [px.data.buffer], 180000);
      const c = document.createElement('canvas'); c.width = pw; c.height = ph;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(res.buffer), pw, ph), 0, 0);
      out.push({ wPt: mw * PT_PER_MM, hPt: mh * PT_PER_MM, jpeg: await canvasToJpeg(processPage(c, adj), quality), pw, ph });
    }
    setProgress('Scrittura del file…', 1);
    const filename = getPdfFilename();
    const blob = makePdf(out, filename.replace(/\.pdf$/i, ''));
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    toast(`PDF generato: ${out.length} ${out.length === 1 ? 'pagina' : 'pagine'}, ${(blob.size / 1048576).toFixed(1)} MB.`);
  } catch (err) {
    toast(err.message || 'Errore durante la creazione del PDF.'); console.error(err);
  } finally {
    exporting = false; setProgress(null); updateExportInfo();
  }
}

/* ---------- Collegamento eventi ---------- */
$('fileInput').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
const dz = $('dropzone');
dz.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); dz.classList.add('dragover'); } });
dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
dz.addEventListener('drop', e => { e.preventDefault(); dz.classList.remove('dragover'); addFiles(e.dataTransfer.files); });
// File trascinati in qualsiasi punto della pagina
document.addEventListener('dragover', e => { if (dragId == null && [...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
document.addEventListener('drop', e => { if (dragId == null && e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
document.addEventListener('paste', e => {
  if ($('editorModal').classList.contains('open') || e.target instanceof HTMLInputElement) return;
  const files = [...(e.clipboardData?.items || [])].filter(i => i.kind === 'file' && i.type.startsWith('image/')).map(i => i.getAsFile());
  if (files.length) { e.preventDefault(); addFiles(files); }
});
const grid = $('pageGrid');
grid.addEventListener('click', onGridClick);
grid.addEventListener('change', onGridChange);
grid.addEventListener('dragstart', onDragStart);
grid.addEventListener('dragover', onDragOver);
grid.addEventListener('drop', onDrop);
grid.addEventListener('dragend', onDragEnd);
$('defaultFormat').addEventListener('change', () => { pages.filter(p => p.format === 'default' && p.w).forEach(rebuildThumb); updateExportInfo(); });
$('quality').addEventListener('change', updateExportInfo);
$('sortByName').addEventListener('click', () => { pages.sort((a, b) => a.name.localeCompare(b.name, 'it', { numeric: true })); renderGrid(); });
$('reverseOrder').addEventListener('click', () => { pages.reverse(); renderGrid(); });
$('redetectAll').addEventListener('click', redetectAll);
$('removeAll').addEventListener('click', () => {
  if (!pages.length) return;
  if (!confirm(`Rimuovere tutte le ${pages.length} pagine?`)) return;
  pages.length = 0; renderGrid();
});
for (const id of ['adjFlat', 'adjGray', 'adjAuto', 'adjContrast', 'adjBrightness']) $(id).addEventListener('input', onAdjustChange);
$('photocopyMode').addEventListener('click', togglePhotocopy);
$('resetAdjust').addEventListener('click', () => { writeAdjust(ADJ_DEFAULT); adjBefore = null; onAdjustChange(); });
$('exportPdf').addEventListener('click', exportPdf);
const c = edCanvas();
c.addEventListener('pointerdown', onPointerDown);
c.addEventListener('pointermove', onPointerMove);
c.addEventListener('pointerup', e => onPointerUp(e, false));
c.addEventListener('pointercancel', e => onPointerUp(e, true));
c.addEventListener('pointerleave', onPointerLeave);
c.addEventListener('wheel', onWheel, { passive: false });
c.addEventListener('contextmenu', e => e.preventDefault());
new ResizeObserver(sizeEditorCanvas).observe($('editorStage'));
$('editorPrev').addEventListener('click', () => navigate(-1));
$('editorNext').addEventListener('click', () => navigate(1));
$('editorClose').addEventListener('click', closeEditor);
$('editorDone').addEventListener('click', closeEditor);
$('edRotate').addEventListener('click', edRotate);
$('edFull').addEventListener('click', edFull);
$('edDetect').addEventListener('click', edDetect);
$('edManual').addEventListener('click', startManual);
$('manualUndo').addEventListener('click', undoManualPoint);
$('zoomIn').addEventListener('click', () => zoomBy(1.25));
$('zoomOut').addEventListener('click', () => zoomBy(1 / 1.25));
$('zoomFit').addEventListener('click', fitZoom);
document.addEventListener('keydown', onEditorKey);
window.addEventListener('beforeunload', e => { if (pages.length && !exporting) { e.preventDefault(); e.returnValue = ''; } });
onAdjustChange();
renderGrid();

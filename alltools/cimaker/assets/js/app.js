'use strict';

/* ==========================================================================
   Documenti PDF — v0.5.0
   Tutta l'elaborazione avviene sul dispositivo.
   ========================================================================== */

const APP_VERSION = '0.5.0';
const WORKER_MAX_SIDE = 2800;      // lato massimo dell'immagine inviata al worker
const EXPORT_DPI = 300;            // risoluzione delle immagini nel PDF
const JPEG_QUALITY = 0.92;
const MIN_ZOOM = 1, MAX_ZOOM = 8;
const TAP_TOLERANCE = 6;           // px CSS oltre i quali un clic diventa trascinamento
const PT_PER_MM = 72 / 25.4;
const A4 = { w: 595.276, h: 841.89 };
const PDF_MARGIN = 10 * PT_PER_MM, PDF_GAP = 12;
const SIDES = ['front', 'back'];
const SIDE_NAME = { front: 'fronte', back: 'retro' };
const CORNER_LABELS = ['alto-sinistra', 'alto-destra', 'basso-destra', 'basso-sinistra'];
const profiles = { id1: [85.60, 53.98], 'book-open': [160, 115], 'book-closed': [80, 115] };

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const copyPoints = pts => (pts ? pts.map(p => ({ x: p.x, y: p.y })) : null);
const mainCanvas = side => $(side + 'Canvas');
const previewCanvas = side => $(side + 'Preview');

function createSideState() {
  return {
    image: null, url: null, name: '', imageId: 0,
    points: null, originalPoints: null, backupPoints: null, backupOriginal: null,
    preview: null, previewRaw: null, previewRequest: 0, previewTimer: null,
    workerLoaded: false, workerLoading: null, workerScaleX: 1, workerScaleY: 1,
    view: null, zoom: 1, panX: 0, panY: 0,
    manualSelecting: false, selected: -1, dragging: -1, dragOffset: null, pointsDirty: false,
    pointers: new Map(), gesture: null, pinch: null, hover: null, loupe: null
  };
}
const state = { front: createSideState(), back: createSideState() };

/* ---------- Utilità interfaccia ---------- */
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), clamp(2500 + msg.length * 35, 3000, 9000));
}
function setStatus(msg) { $('globalStatus').textContent = msg; }
function setConfidence(side, text, cls = '') {
  const el = $(side + 'Confidence');
  el.textContent = text; el.className = 'status-pill' + (cls ? ' ' + cls : '');
}
function setSideButtons(side, enabled) {
  document.querySelectorAll(
    `[data-open-editor="${side}"],[data-manual-side="${side}"],[data-redetect="${side}"],[data-reset="${side}"],[data-rotate="${side}"]`
  ).forEach(b => { b.disabled = !enabled; });
}
function dimensions() {
  const p = $('profile').value;
  if (p !== 'custom') return profiles[p];
  const w = clamp(Number($('customWidth').value) || 85.6, 20, 300);
  const h = clamp(Number($('customHeight').value) || 53.98, 20, 300);
  return [w, h];
}
function showCustom() {
  document.querySelectorAll('.custom-size').forEach(x => x.classList.toggle('hidden', $('profile').value !== 'custom'));
  updateExportInfo();
}
function updateExportInfo() {
  const [w, h] = dimensions();
  $('exportInfo').textContent = `${w.toFixed(2)} × ${h.toFixed(2)} mm · ${EXPORT_DPI} dpi · margini 10 mm · sfondo bianco`;
}

/* ---------- Geometria ---------- */
function sortCorners(points) {
  const center = points.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), { x: 0, y: 0 });
  const ordered = points.slice().sort((a, b) => Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x));
  let idx = 0;
  for (let i = 1; i < 4; i++) if (ordered[i].x + ordered[i].y < ordered[idx].x + ordered[idx].y) idx = i;
  const r = ordered.slice(idx).concat(ordered.slice(0, idx));
  if ((r[1].x - r[0].x) * (r[2].y - r[1].y) - (r[1].y - r[0].y) * (r[2].x - r[1].x) < 0) return [r[0], r[3], r[2], r[1]];
  return r;
}
function quadSize(q) {
  return {
    w: (dist(q[0], q[1]) + dist(q[3], q[2])) / 2,
    h: (dist(q[0], q[3]) + dist(q[1], q[2])) / 2
  };
}
function quadArea(q) {
  let a = 0;
  for (let i = 0; i < q.length; i++) { const p = q[i], n = q[(i + 1) % q.length]; a += p.x * n.y - n.x * p.y; }
  return Math.abs(a) / 2;
}
// Se il documento è fotografato in verticale ma il formato è orizzontale (o viceversa),
// ruota l'ordine dei vertici per evitare un'immagine schiacciata.
function orientPoints(q) {
  const [mw, mh] = dimensions(), { w, h } = quadSize(q);
  const docLandscape = mw >= mh, quadLandscape = w >= h;
  if (docLandscape !== quadLandscape && Math.max(w, h) / Math.max(1, Math.min(w, h)) > 1.12) return [q[3], q[0], q[1], q[2]];
  return q;
}

/* ---------- Caricamento immagini ---------- */
function loadFile(side, file) {
  if (!file) return;
  if (!/^image\//.test(file.type)) { toast('Il file selezionato non è un’immagine.'); return; }
  const url = URL.createObjectURL(file), img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    const s = state[side];
    if (s.url) URL.revokeObjectURL(s.url);
    clearTimeout(s.previewTimer);
    Object.assign(s, createSideState(), {
      image: img, url, name: file.name, imageId: s.imageId + 1, previewRequest: s.previewRequest + 1
    });
    if (visionWorker) visionWorker.postMessage({ type: 'clear', side });
    $(side + 'Thumb').src = url;
    $(side + 'ThumbWrap').classList.remove('hidden');
    document.querySelector(`.dropzone[for="${side}File"]`).classList.add('hidden');
    $(side + 'Status').textContent = file.name;
    $(side + 'Empty').classList.add('hidden');
    setSideButtons(side, true);
    setConfidence(side, 'Foto caricata');
    drawEditor(side);
    setStatus('Foto caricata. Avvia il rilevamento o imposta gli angoli manualmente.');
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    toast('Impossibile leggere questa immagine. Se è in formato HEIC, convertila prima in JPG.');
  };
  img.src = url;
}
function clearSide(side) {
  const s = state[side];
  if (s.url) URL.revokeObjectURL(s.url);
  clearTimeout(s.previewTimer);
  Object.assign(s, createSideState(), { imageId: s.imageId + 1, previewRequest: s.previewRequest + 1 });
  if (visionWorker) visionWorker.postMessage({ type: 'clear', side });
  $(side + 'File').value = '';
  $(side + 'Thumb').removeAttribute('src');
  $(side + 'ThumbWrap').classList.add('hidden');
  document.querySelector(`.dropzone[for="${side}File"]`).classList.remove('hidden');
  $(side + 'Status').textContent = 'Nessuna immagine';
  $(side + 'Empty').classList.remove('hidden');
  setSideButtons(side, false);
  setConfidence(side, 'In attesa');
  for (const c of [mainCanvas(side), previewCanvas(side)]) c.getContext('2d').clearRect(0, 0, c.width, c.height);
}

/* ---------- Vista: zoom e spostamento ---------- */
function canvasPixelPoint(c, e) {
  const r = c.getBoundingClientRect();
  return { x: (e.clientX - r.left) * c.width / r.width, y: (e.clientY - r.top) * c.height / r.height };
}
// Quanti pixel del canvas corrispondono a 1 pixel CSS (DPR o canvas ridimensionato via CSS).
function cssToCanvas(c) {
  const r = c.getBoundingClientRect();
  return r.width > 0 ? c.width / r.width : 1;
}
const imageToCanvas = (v, p) => ({ x: v.x + p.x * v.scale, y: v.y + p.y * v.scale });
const canvasToImage = (v, p) => ({ x: (p.x - v.x) / v.scale, y: (p.y - v.y) / v.scale });

function fitView(side) {
  const s = state[side], c = mainCanvas(side), iw = s.image.width, ih = s.image.height;
  const baseScale = Math.min(c.width / iw, c.height / ih);
  const scale = baseScale * s.zoom, w = iw * scale, h = ih * scale;
  const cx = (c.width - w) / 2, cy = (c.height - h) / 2;
  if (s.zoom <= MIN_ZOOM) { s.panX = 0; s.panY = 0; }
  else {
    // Il centro del riquadro resta sempre sopra la foto: l'immagine non può "sparire".
    s.panX = clamp(s.panX, c.width / 2 - w - cx, c.width / 2 - cx);
    s.panY = clamp(s.panY, c.height / 2 - h - cy, c.height / 2 - cy);
  }
  s.view = { scale, baseScale, x: cx + s.panX, y: cy + s.panY, w, h };
  return s.view;
}
// Imposta zoom e spostamento in modo che il punto imgPt della foto cada esattamente su canvasPt.
function placeImagePoint(side, zoom, imgPt, canvasPt) {
  const s = state[side], c = mainCanvas(side), v = fitView(side);
  let z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  if (Math.abs(z - 1) < 0.02) z = 1;
  s.zoom = z;
  const scale = v.baseScale * z;
  s.panX = canvasPt.x - imgPt.x * scale - (c.width - s.image.width * scale) / 2;
  s.panY = canvasPt.y - imgPt.y * scale - (c.height - s.image.height * scale) / 2;
}
function zoomAt(side, zoom, anchor) {
  const s = state[side];
  if (!s.image) return;
  placeImagePoint(side, zoom, canvasToImage(fitView(side), anchor), anchor);
  updateModalZoom();
  drawEditor(side, true);
}
function zoomBy(side, factor) {
  const c = mainCanvas(side);
  zoomAt(side, state[side].zoom * factor, { x: c.width / 2, y: c.height / 2 });
}
function fitZoom(side) {
  const s = state[side];
  s.zoom = 1; s.panX = 0; s.panY = 0;
  updateModalZoom(); drawEditor(side, true);
}

/* ---------- Disegno ---------- */
function drawEditor(side, skipPreview = false) {
  const s = state[side];
  if (!s.image) return;
  const c = mainCanvas(side), ctx = c.getContext('2d'), k = cssToCanvas(c);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  const v = fitView(side);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(s.image, v.x, v.y, v.w, v.h);
  if (s.points && s.points.length) drawQuad(ctx, s, v, k);
  if (s.loupe) drawLoupe(ctx, s, v, k, c);
  if (!skipPreview) renderPreview(side);
}
function drawQuad(ctx, s, v, k) {
  const p = s.points.map(q => imageToCanvas(v, q));
  ctx.beginPath();
  p.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
  if (p.length === 4) { ctx.closePath(); ctx.fillStyle = 'rgba(28,124,184,.12)'; ctx.fill(); }
  ctx.strokeStyle = '#1b8ac4'; ctx.lineWidth = 2 * k; ctx.stroke();
  // Linea guida verso il puntatore durante l'inserimento manuale
  if (s.manualSelecting && s.hover && p.length > 0 && p.length < 4 && s.dragging < 0) {
    ctx.save(); ctx.setLineDash([6 * k, 5 * k]);
    ctx.beginPath(); ctx.moveTo(p[p.length - 1].x, p[p.length - 1].y); ctx.lineTo(s.hover.x, s.hover.y);
    if (p.length === 3) ctx.lineTo(p[0].x, p[0].y);
    ctx.strokeStyle = 'rgba(27,138,196,.85)'; ctx.lineWidth = 1.5 * k; ctx.stroke(); ctx.restore();
  }
  const center = p.reduce((a, q) => ({ x: a.x + q.x / p.length, y: a.y + q.y / p.length }), { x: 0, y: 0 });
  const r = 10 * k;
  p.forEach((q, i) => {
    const active = i === s.selected || i === s.dragging;
    // Anello trasparente + punto centrale: l'angolo reale resta visibile sotto la maniglia.
    ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
    ctx.lineWidth = 4.5 * k; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.stroke();
    ctx.lineWidth = 2.5 * k; ctx.strokeStyle = active ? '#e08a00' : '#126b9e'; ctx.stroke();
    ctx.beginPath(); ctx.arc(q.x, q.y, 1.8 * k, 0, Math.PI * 2); ctx.fillStyle = active ? '#e08a00' : '#126b9e'; ctx.fill();
    // Etichetta numerata spostata verso l'esterno del quadrilatero
    let dx = q.x - center.x, dy = q.y - center.y; const len = Math.hypot(dx, dy) || 1;
    if (p.length < 2) { dx = -1; dy = -1; }
    const lx = q.x + (dx / len) * (r + 10 * k), ly = q.y + (dy / len) * (r + 10 * k);
    ctx.beginPath(); ctx.arc(lx, ly, 8 * k, 0, Math.PI * 2);
    ctx.fillStyle = active ? '#e08a00' : '#164e70'; ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.round(10 * k)}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(i + 1), lx, ly + 0.5 * k);
  });
}
// Lente d'ingrandimento: mostra il dettaglio sotto il puntatore/dito durante la regolazione.
function drawLoupe(ctx, s, v, k, c) {
  const R = Math.min(70 * k, c.width / 5, c.height / 4), mag = 3, margin = 12 * k;
  const target = s.loupe, ip = canvasToImage(v, target), ls = v.scale * mag;
  let lx = margin + R, ly = margin + R;
  if (target.x < lx + R + 30 * k && target.y < ly + R + 30 * k) lx = c.width - margin - R;
  ctx.save();
  ctx.beginPath(); ctx.arc(lx, ly, R, 0, Math.PI * 2); ctx.fillStyle = '#111b24'; ctx.fill(); ctx.clip();
  ctx.imageSmoothingEnabled = ls < 4;
  ctx.drawImage(s.image, lx - ip.x * ls, ly - ip.y * ls, s.image.width * ls, s.image.height * ls);
  if (s.points && s.points.length > 1) {
    ctx.beginPath();
    s.points.forEach((q, i) => { const x = lx + (q.x - ip.x) * ls, y = ly + (q.y - ip.y) * ls; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    if (s.points.length === 4) ctx.closePath();
    ctx.strokeStyle = 'rgba(27,138,196,.9)'; ctx.lineWidth = 1.5 * k; ctx.stroke();
  }
  const g = 5 * k, L = 16 * k;
  ctx.beginPath();
  ctx.moveTo(lx - L, ly); ctx.lineTo(lx - g, ly); ctx.moveTo(lx + g, ly); ctx.lineTo(lx + L, ly);
  ctx.moveTo(lx, ly - L); ctx.lineTo(lx, ly - g); ctx.moveTo(lx, ly + g); ctx.lineTo(lx, ly + L);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * k; ctx.stroke();
  ctx.strokeStyle = '#e0421b'; ctx.lineWidth = 1.5 * k; ctx.stroke();
  ctx.restore();
  ctx.beginPath(); ctx.arc(lx, ly, R, 0, Math.PI * 2);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * k; ctx.stroke();
}

/* ---------- Motore di visione (Web Worker) ---------- */
let visionWorker = null, visionReadyPromise = null, visionRequestId = 0;
const visionPending = new Map();
function ensureVisionWorker() {
  if (visionReadyPromise) return visionReadyPromise;
  visionReadyPromise = new Promise((resolve, reject) => {
    try {
      visionWorker = new Worker('assets/js/opencv-worker.js');
      const timeout = setTimeout(() => reject(new Error('Inizializzazione del motore di visione scaduta.')), 60000);
      visionWorker.onmessage = e => {
        const m = e.data || {};
        if (m.type === 'ready') { clearTimeout(timeout); resolve(); return; }
        if (m.type === 'initError') { clearTimeout(timeout); reject(new Error(m.error || 'Errore inizializzazione OpenCV nel worker.')); return; }
        if (m.id && visionPending.has(m.id)) {
          const p = visionPending.get(m.id); visionPending.delete(m.id);
          if (m.type === 'result') p.resolve(m.result); else p.reject(new Error(m.error || 'Errore nel worker di visione.'));
        }
      };
      visionWorker.onerror = e => {
        clearTimeout(timeout);
        const err = new Error('Il motore di visione si è interrotto: ' + (e.message || 'errore sconosciuto'));
        reject(err);
        for (const p of visionPending.values()) p.reject(err);
        visionPending.clear();
      };
    } catch (err) { reject(err); }
  }).catch(err => {
    visionReadyPromise = null;
    if (visionWorker) { visionWorker.terminate(); visionWorker = null; }
    for (const s of Object.values(state)) { s.workerLoaded = false; s.workerLoading = null; }
    throw err;
  });
  return visionReadyPromise;
}
async function visionRequest(type, payload, transfer = [], timeoutMs = 60000) {
  await ensureVisionWorker();
  const id = ++visionRequestId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { visionPending.delete(id); reject(new Error('Il motore di visione non ha risposto in tempo.')); }, timeoutMs);
    visionPending.set(id, {
      resolve: value => { clearTimeout(timer); resolve(value); },
      reject: err => { clearTimeout(timer); reject(err); }
    });
    visionWorker.postMessage({ type, id, ...payload }, transfer);
  });
}
function imagePixels(img, maxSide = WORKER_MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const width = Math.max(2, Math.round(img.width * scale)), height = Math.max(2, Math.round(img.height * scale));
  const c = document.createElement('canvas'); c.width = width; c.height = height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  return { buffer: pixels.data.buffer, width, height, scaleX: width / img.width, scaleY: height / img.height };
}
// Garantisce che il worker abbia in memoria la foto corrente (una sola volta per immagine).
function ensureWorkerImage(side) {
  const s = state[side];
  if (s.workerLoaded) return Promise.resolve();
  if (s.workerLoading) return s.workerLoading;
  const id = s.imageId;
  const job = (async () => {
    const p = imagePixels(s.image);
    await visionRequest('load', { side, width: p.width, height: p.height, buffer: p.buffer }, [p.buffer]);
    if (state[side].imageId !== id) throw new Error('La fotografia è stata sostituita.');
    s.workerScaleX = p.scaleX; s.workerScaleY = p.scaleY; s.workerLoaded = true;
  })();
  s.workerLoading = job;
  job.then(() => { if (s.workerLoading === job) s.workerLoading = null; }, () => { if (s.workerLoading === job) s.workerLoading = null; });
  return job;
}
async function warpSide(side, outW, outH) {
  const s = state[side];
  await ensureWorkerImage(side);
  const pts = s.points.map(p => ({ x: p.x * s.workerScaleX, y: p.y * s.workerScaleY }));
  const q = quadSize(pts);
  const ss = clamp(Math.round(Math.max(q.w / outW, q.h / outH)), 1, 3); // supersampling se si riduce molto
  const result = await visionRequest('warp', { side, points: pts, outW, outH, ss }, [], 120000);
  const canvas = document.createElement('canvas'); canvas.width = outW; canvas.height = outH;
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(result.buffer), outW, outH), 0, 0);
  return canvas;
}
async function renderPreview(side) {
  const s = state[side], c = previewCanvas(side), ctx = c.getContext('2d');
  clearTimeout(s.previewTimer);
  if (!s.image || !s.points || s.points.length !== 4) { ctx.clearRect(0, 0, c.width, c.height); s.preview = null; s.previewRaw = null; return null; }
  const token = ++s.previewRequest;
  const [mmW, mmH] = dimensions(), ratio = mmW / mmH, maxW = c.width, maxH = c.height;
  let ow, oh;
  if (ratio > maxW / maxH) { ow = maxW; oh = Math.round(maxW / ratio); } else { oh = maxH; ow = Math.round(maxH * ratio); }
  try {
    const out = await warpSide(side, ow, oh);
    if (token !== s.previewRequest) return null;
    s.previewRaw = out;
    paintPreview(side);
    return out;
  } catch (err) {
    if (token === s.previewRequest) { s.preview = null; s.previewRaw = null; console.error(err); toast('Anteprima non disponibile: ' + (err.message || 'errore')); }
    return null;
  }
}

/* ---------- Regolazioni immagine: fotocopia, contrasto, grigi, angoli arrotondati ---------- */
const ADJ_DEFAULT = { gray: false, auto: false, contrast: 0, brightness: 0 };
const ADJ_PHOTOCOPY = { gray: true, auto: true, contrast: 20, brightness: 6 };
const CARD_CORNER_MM = 3.18; // raggio degli angoli delle tessere ISO/IEC 7810 ID-1
let adjBeforePhotocopy = null, adjFrame = 0;
function readAdjust() {
  return {
    gray: $('adjGray').checked, auto: $('adjAuto').checked,
    contrast: Number($('adjContrast').value) || 0, brightness: Number($('adjBrightness').value) || 0,
    rounded: $('adjRounded').checked
  };
}
function writeAdjust(a) {
  $('adjGray').checked = a.gray; $('adjAuto').checked = a.auto;
  $('adjContrast').value = a.contrast; $('adjBrightness').value = a.brightness;
}
const isPhotocopy = a => a.gray === ADJ_PHOTOCOPY.gray && a.auto === ADJ_PHOTOCOPY.auto && a.contrast === ADJ_PHOTOCOPY.contrast && a.brightness === ADJ_PHOTOCOPY.brightness;
const signed = n => (n > 0 ? '+' : '') + n;
function onAdjustChange() {
  const a = readAdjust();
  $('adjContrastVal').textContent = signed(a.contrast);
  $('adjBrightnessVal').textContent = signed(a.brightness);
  $('photocopyMode').setAttribute('aria-pressed', String(isPhotocopy(a)));
  cancelAnimationFrame(adjFrame);
  adjFrame = requestAnimationFrame(() => SIDES.forEach(paintPreview));
}
function togglePhotocopy() {
  const a = readAdjust();
  if (isPhotocopy(a)) { writeAdjust(adjBeforePhotocopy || ADJ_DEFAULT); adjBeforePhotocopy = null; }
  else { adjBeforePhotocopy = a; writeAdjust(ADJ_PHOTOCOPY); }
  onAdjustChange();
}
// Tabella di conversione unica: livelli automatici → luminosità → contrasto.
function buildLut(a, d, gray) {
  let lo = 0, hi = 255;
  if (a.auto) {
    const hist = new Uint32Array(256); let n = 0;
    for (let i = 0; i < d.length; i += 16) { // un pixel ogni quattro basta per l'istogramma
      hist[gray ? d[i] : Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++; n++;
    }
    let acc = 0; for (lo = 0; lo < 255 && (acc += hist[lo]) < n * 0.01; lo++);
    acc = 0; for (hi = 255; hi > 0 && (acc += hist[hi]) < n * 0.03; hi--);
    if (hi - lo < 40) { lo = 0; hi = 255; }
  }
  const C = a.contrast * 2.55, f = (259 * (C + 255)) / (255 * (259 - C)), b = a.brightness * 2.55;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = f * ((v - lo) * 255 / (hi - lo) + b - 128) + 128;
  return lut;
}
function applyAdjustments(src, a) {
  if (!a.gray && !a.auto && !a.contrast && !a.brightness) return src;
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;
  if (a.gray) for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const lut = buildLut(a, d, a.gray);
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  ctx.putImageData(img, 0, 0);
  return c;
}
function applyRoundedCorners(src, mmW) {
  const r = Math.min(CARD_CORNER_MM / mmW * src.width, src.width / 2, src.height / 2), w = src.width, h = src.height;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.beginPath();
  ctx.moveTo(r, 0); ctx.arcTo(w, 0, w, h, r); ctx.arcTo(w, h, 0, h, r); ctx.arcTo(0, h, 0, 0, r); ctx.arcTo(0, 0, w, 0, r); ctx.closePath();
  ctx.save(); ctx.clip(); ctx.drawImage(src, 0, 0); ctx.restore();
  return c;
}
function processDocument(raw, mmW, a = readAdjust()) {
  let c = applyAdjustments(raw, a);
  if (a.rounded) c = applyRoundedCorners(c, mmW);
  return c;
}
function paintPreview(side) {
  const s = state[side], c = previewCanvas(side), ctx = c.getContext('2d');
  if (!s.previewRaw) { ctx.clearRect(0, 0, c.width, c.height); s.preview = null; return; }
  const out = processDocument(s.previewRaw, dimensions()[0]);
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(out, (c.width - out.width) / 2, (c.height - out.height) / 2);
  s.preview = out;
}

function schedulePreview(side, delay = 250) {
  const s = state[side];
  clearTimeout(s.previewTimer);
  s.previewTimer = setTimeout(() => renderPreview(side), delay);
}

/* ---------- Rilevamento automatico ---------- */
async function autoDetect(side) {
  const s = state[side];
  if (!s.image) return;
  const id = s.imageId;
  setConfidence(side, 'Rilevamento…');
  setStatus('Avvio del motore di rilevamento (il primo avvio può richiedere qualche secondo)…');
  try {
    const p = imagePixels(s.image);
    s.workerLoaded = false;
    const result = await visionRequest('detect', { side, width: p.width, height: p.height, buffer: p.buffer }, [p.buffer]);
    if (state[side].imageId !== id) return;
    s.workerScaleX = p.scaleX; s.workerScaleY = p.scaleY; s.workerLoaded = true;
    if (result.points && result.points.length === 4) {
      s.points = orientPoints(result.points.map(q => ({ x: q.x / p.scaleX, y: q.y / p.scaleY })));
      setConfidence(side, 'Proposta automatica', 'warn');
      setStatus('Rilevamento completato. Verifica i quattro angoli.');
      toast(`${side === 'front' ? 'Fronte' : 'Retro'} individuato: verifica i quattro angoli.`);
    } else {
      const m = s.image;
      s.points = [{ x: m.width * .08, y: m.height * .08 }, { x: m.width * .92, y: m.height * .08 }, { x: m.width * .92, y: m.height * .92 }, { x: m.width * .08, y: m.height * .92 }];
      setConfidence(side, 'Da regolare', 'warn');
      setStatus('Rilevamento non riuscito: regola gli angoli o usa la selezione manuale.');
      toast('Rilevamento automatico non riuscito: regola i quattro angoli manualmente.');
    }
    s.originalPoints = copyPoints(s.points); s.selected = -1;
    drawEditor(side);
  } catch (err) {
    if (state[side].imageId !== id) return;
    setConfidence(side, 'Motore non disponibile', 'warn');
    setStatus('Rilevamento non disponibile: usa “Imposta angoli manualmente”.');
    toast(err.message || 'Errore nel motore di rilevamento.');
    console.error(err);
  }
}
async function detectAll() {
  const loaded = SIDES.filter(k => state[k].image);
  if (!loaded.length) { toast('Carica prima almeno una fotografia.'); return; }
  const pending = loaded.filter(k => !state[k].points);
  const btn = $('detectAll'); btn.disabled = true;
  try { for (const side of (pending.length ? pending : loaded)) await autoDetect(side); }
  finally { btn.disabled = false; }
}
function resetCorners(side) {
  const s = state[side];
  if (!s.image) return;
  if (s.originalPoints) { s.points = copyPoints(s.originalPoints); s.selected = -1; drawEditor(side); }
  else autoDetect(side);
}
function rotateSide(side) {
  const s = state[side];
  if (!s.points || s.points.length !== 4) { toast('Rileva o imposta prima i quattro angoli.'); return; }
  const rot = p => [p[3], p[0], p[1], p[2]];
  s.points = rot(s.points);
  if (s.originalPoints && s.originalPoints.length === 4) s.originalPoints = rot(s.originalPoints);
  drawEditor(side);
}

/* ---------- Selezione manuale dei quattro angoli ---------- */
function updateManualControls(side) {
  const s = state[side], on = s.manualSelecting;
  $('manualUndo').classList.toggle('hidden', !on);
  $('manualRestart').classList.toggle('hidden', !on);
  $('manualUndo').disabled = !on || !s.points || s.points.length === 0;
}
function manualHelp(n) {
  return n === 0
    ? 'Clicca i quattro angoli del documento (l’ordine viene sistemato automaticamente). Trascina la foto per spostarti, rotellina o pinch per lo zoom.'
    : `Punto ${n}/4 acquisito. Ora indica l’angolo successivo (suggerito: ${CORNER_LABELS[n]}).`;
}
async function startManualSelection(side) {
  const s = state[side];
  if (!s.image) return;
  s.backupPoints = s.points && s.points.length === 4 ? copyPoints(s.points) : null;
  s.backupOriginal = copyPoints(s.originalPoints);
  s.points = []; s.selected = -1; s.manualSelecting = false;
  openImageEditor(side);
  $('imageEditorHelp').textContent = 'Preparazione della correzione…';
  try {
    await ensureWorkerImage(side);
    if (modalSide !== side) return;
    s.manualSelecting = true;
    updateManualControls(side);
    $('imageEditorHelp').textContent = manualHelp(0);
    setStatus('Selezione manuale: indica i quattro angoli.');
    mainCanvas(side).style.cursor = 'crosshair';
    drawEditor(side, true);
  } catch (err) {
    s.manualSelecting = false; updateManualControls(side);
    $('imageEditorHelp').textContent = 'Non è stato possibile preparare la correzione prospettica: ' + (err.message || 'errore');
    toast('Motore prospettico non disponibile: ' + (err.message || 'errore'));
    console.error(err);
  }
}
function addManualPoint(side, raw) {
  const s = state[side], v = s.view;
  if (!s.manualSelecting || !v) return;
  const ip = canvasToImage(v, raw);
  const tol = 0.03 * Math.max(s.image.width, s.image.height);
  if (ip.x < -tol || ip.y < -tol || ip.x > s.image.width + tol || ip.y > s.image.height + tol) {
    toast('Clicca sopra la fotografia per inserire l’angolo.'); return;
  }
  s.points.push({ x: clamp(ip.x, 0, s.image.width - 1), y: clamp(ip.y, 0, s.image.height - 1) });
  s.selected = s.points.length - 1;
  updateManualControls(side);
  if (s.points.length < 4) { $('imageEditorHelp').textContent = manualHelp(s.points.length); drawEditor(side, true); }
  else finishManualSelection(side);
}
function finishManualSelection(side) {
  const s = state[side];
  s.manualSelecting = false; s.loupe = null; s.hover = null; s.selected = -1;
  s.points = orientPoints(sortCorners(s.points));
  s.originalPoints = copyPoints(s.points); s.backupPoints = null; s.backupOriginal = null;
  updateManualControls(side);
  setConfidence(side, 'Selezione manuale', 'good');
  const tooSmall = quadArea(s.points) < 0.01 * s.image.width * s.image.height;
  $('imageEditorHelp').textContent = tooSmall
    ? 'Attenzione: i punti sono molto vicini tra loro. Controlla di aver cliccato gli angoli del documento.'
    : 'Angoli acquisiti e ordinati. Puoi trascinarli (o selezionarli e usare le frecce) per rifinire, poi conferma.';
  setStatus('Angoli inseriti manualmente. Verifica l’anteprima.');
  drawEditor(side);
  toast('Quattro angoli acquisiti.');
}
function undoManualPoint() {
  if (!modalSide) return;
  const s = state[modalSide];
  if (!s.manualSelecting || !s.points || !s.points.length) return;
  s.points.pop(); s.selected = s.points.length - 1;
  updateManualControls(modalSide);
  $('imageEditorHelp').textContent = manualHelp(s.points.length);
  drawEditor(modalSide, true);
}
function restartManualPoints() {
  if (!modalSide) return;
  const s = state[modalSide];
  s.points = []; s.selected = -1; s.manualSelecting = true;
  updateManualControls(modalSide);
  $('imageEditorHelp').textContent = manualHelp(0);
  drawEditor(modalSide, true);
}

/* ---------- Gestione puntatore (mouse, penna, touch) ---------- */
function hitHandle(side, raw, pointerType) {
  const s = state[side], v = s.view;
  if (!s.points || !v) return -1;
  const radius = (pointerType === 'touch' ? 28 : 16) * cssToCanvas(mainCanvas(side));
  let idx = -1, best = radius;
  s.points.forEach((q, i) => { const d = dist(imageToCanvas(v, q), raw); if (d < best) { best = d; idx = i; } });
  return idx;
}
function updateCursor(side, raw, pointerType) {
  const s = state[side], c = mainCanvas(side), inModal = modalSide === side;
  if (raw && hitHandle(side, raw, pointerType) >= 0) c.style.cursor = 'move';
  else if (inModal && s.manualSelecting) c.style.cursor = 'crosshair';
  else if (inModal && s.zoom > MIN_ZOOM) c.style.cursor = 'grab';
  else c.style.cursor = inModal ? 'default' : 'zoom-in';
}
function startPinch(side) {
  const s = state[side], [a, b] = [...s.pointers.values()];
  if (s.dragging >= 0) { s.dragging = -1; s.dragOffset = null; }
  s.gesture = null; s.loupe = null; s.hover = null;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  s.pinch = { startDist: Math.max(1, dist(a, b)), startZoom: s.zoom, imgPt: canvasToImage(fitView(side), mid) };
}
function updatePinch(side) {
  const s = state[side], [a, b] = [...s.pointers.values()];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  placeImagePoint(side, s.pinch.startZoom * dist(a, b) / s.pinch.startDist, s.pinch.imgPt, mid);
  updateModalZoom(); drawEditor(side, true);
}
function finishPointsEdit(side) {
  const s = state[side];
  if (s.pointsDirty) {
    s.pointsDirty = false;
    if (s.points && s.points.length === 4) { drawEditor(side); return; }
  }
  drawEditor(side, true);
}
function onPointerDown(side, e) {
  const s = state[side], c = mainCanvas(side);
  if (!s.image || !s.view) return;
  const inModal = modalSide === side, raw = canvasPixelPoint(c, e);
  // Nell'anteprima piccola il touch serve a scorrere la pagina: un tocco apre l'editor.
  if (!inModal && e.pointerType === 'touch') { s.gesture = { id: e.pointerId, start: raw, moved: false, button: 0, tapOpens: true }; return; }
  e.preventDefault();
  s.pointers.set(e.pointerId, raw);
  try { c.setPointerCapture(e.pointerId); } catch (_) { /* ignorato */ }
  if (inModal && s.pointers.size === 2) { startPinch(side); return; }
  if (s.pointers.size > 1) return;
  if (e.button === 0) {
    const idx = hitHandle(side, raw, e.pointerType);
    if (idx >= 0) {
      const ip = canvasToImage(s.view, raw);
      s.dragging = idx; s.selected = idx;
      s.dragOffset = { x: s.points[idx].x - ip.x, y: s.points[idx].y - ip.y }; // nessun "salto" del punto
      s.loupe = imageToCanvas(s.view, s.points[idx]);
      c.style.cursor = 'move';
      drawEditor(side, true);
      return;
    }
  }
  // Non si decide ancora: diventa clic (= nuovo punto) solo se il puntatore non si sposta.
  s.gesture = { id: e.pointerId, start: raw, panX: s.panX, panY: s.panY, moved: false, button: e.button };
}
function onPointerMove(side, e) {
  const s = state[side], c = mainCanvas(side);
  if (!s.image || !s.view) return;
  const inModal = modalSide === side, raw = canvasPixelPoint(c, e), k = cssToCanvas(c);
  if (s.pointers.has(e.pointerId)) s.pointers.set(e.pointerId, raw);
  if (s.pinch) { if (s.pointers.size >= 2) updatePinch(side); return; }
  if (s.dragging >= 0) {
    const ip = canvasToImage(s.view, raw);
    s.points[s.dragging] = {
      x: clamp(ip.x + s.dragOffset.x, 0, s.image.width - 1),
      y: clamp(ip.y + s.dragOffset.y, 0, s.image.height - 1)
    };
    s.pointsDirty = true;
    s.loupe = imageToCanvas(s.view, s.points[s.dragging]);
    drawEditor(side, true);
    return;
  }
  const g = s.gesture;
  if (g && g.id === e.pointerId) {
    if (!g.moved && dist(raw, g.start) > TAP_TOLERANCE * k) g.moved = true;
    if (g.tapOpens) return;
    if (g.moved && inModal && s.zoom > MIN_ZOOM) {
      s.panX = g.panX + raw.x - g.start.x; s.panY = g.panY + raw.y - g.start.y;
      s.loupe = null; s.hover = null; c.style.cursor = 'grabbing';
      drawEditor(side, true);
    } else if (inModal && s.manualSelecting && !g.moved) {
      s.hover = raw; s.loupe = raw; drawEditor(side, true);
    }
    return;
  }
  if (e.pointerType !== 'touch') {
    if (inModal && s.manualSelecting) { s.hover = raw; s.loupe = raw; drawEditor(side, true); }
    updateCursor(side, raw, e.pointerType);
  }
}
function onPointerUp(side, e, cancelled) {
  const s = state[side], c = mainCanvas(side);
  if (!s.image) return;
  const raw = canvasPixelPoint(c, e);
  s.pointers.delete(e.pointerId);
  if (s.pinch) {
    if (s.pointers.size < 2) {
      s.pinch = null;
      const rest = [...s.pointers.entries()][0];
      // Il dito rimasto continua a spostare la foto, ma non inserisce punti.
      s.gesture = rest ? { id: rest[0], start: rest[1], panX: s.panX, panY: s.panY, moved: true, button: 0 } : null;
      finishPointsEdit(side);
    }
    return;
  }
  if (s.dragging >= 0) {
    s.dragging = -1; s.dragOffset = null;
    s.loupe = s.manualSelecting && e.pointerType === 'mouse' ? raw : null;
    finishPointsEdit(side);
    updateCursor(side, raw, e.pointerType);
    return;
  }
  const g = s.gesture; s.gesture = null;
  if (g && g.id === e.pointerId && !g.moved && !cancelled) {
    if (g.tapOpens) { openImageEditor(side); return; }
    if (g.button === 0 && s.manualSelecting && modalSide === side) { addManualPoint(side, raw); }
    else if (g.button === 0 && s.selected >= 0) { s.selected = -1; }
  }
  if (e.pointerType === 'touch') { s.loupe = null; s.hover = null; }
  updateCursor(side, e.pointerType === 'touch' ? null : raw, e.pointerType);
  drawEditor(side, true);
}
function onPointerLeave(side, e) {
  const s = state[side];
  if (!s.image || e.pointerType === 'touch' || s.dragging >= 0 || s.pinch) return;
  if (s.hover || s.loupe) { s.hover = null; s.loupe = null; drawEditor(side, true); }
}
function onWheel(side, e) {
  const s = state[side];
  if (!s.image || modalSide !== side) return; // nell'anteprima piccola la rotellina scorre la pagina
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? mainCanvas(side).height : 1;
  const dy = clamp(e.deltaY * unit, -300, 300);
  // ctrlKey = pinch sul trackpad: delta piccoli, serve una sensibilità maggiore
  zoomAt(side, s.zoom * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.002)), canvasPixelPoint(mainCanvas(side), e));
}
for (const side of SIDES) {
  const c = mainCanvas(side);
  c.addEventListener('pointerdown', e => onPointerDown(side, e));
  c.addEventListener('pointermove', e => onPointerMove(side, e));
  c.addEventListener('pointerup', e => onPointerUp(side, e, false));
  c.addEventListener('pointercancel', e => onPointerUp(side, e, true));
  c.addEventListener('pointerleave', e => onPointerLeave(side, e));
  c.addEventListener('wheel', e => onWheel(side, e), { passive: false });
  c.addEventListener('dblclick', () => { if (modalSide !== side && state[side].image) openImageEditor(side); });
  c.addEventListener('contextmenu', e => { if (modalSide === side) e.preventDefault(); });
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
// Testo per il font standard Helvetica (codifica WinAnsi, con le lettere accentate italiane).
function winAnsiHex(str) {
  const special = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
  let hex = '';
  for (const ch of String(str)) {
    const cp = ch.codePointAt(0);
    const code = special[ch] || ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) ? cp : 0x3f);
    hex += code.toString(16).padStart(2, '0');
  }
  return '<' + hex.toUpperCase() + '>';
}
// Scrittore PDF minimo. pages = [{ images:[{jpeg,pw,ph,x,y,w,h}], texts:[{x,y,size,text}] }]
// Ogni documento è un'immagine JPEG separata, posizionata in punti tipografici.
function makePdf(pages, title) {
  const enc = new TextEncoder(), objects = [], f = n => n.toFixed(3);
  const add = o => { objects.push(o); return objects.length; };
  const catalogId = add(null), pagesId = add(null);
  const infoId = add(`<< /Producer ${pdfText('Documenti PDF ' + APP_VERSION)} /Title ${pdfText(title)} /CreationDate (${pdfDate()}) >>`);
  const fontId = pages.some(pg => pg.texts && pg.texts.length) ? add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>') : 0;
  const pageIds = [], imageIds = new Map();
  for (const pg of pages) {
    const xobjs = [], ops = [];
    pg.images.forEach((it, i) => {
      let id = imageIds.get(it.jpeg);
      if (!id) {
        id = add({ dict: `<< /Type /XObject /Subtype /Image /Width ${it.pw} /Height ${it.ph} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${it.jpeg.length} >>`, bytes: it.jpeg });
        imageIds.set(it.jpeg, id);
      }
      xobjs.push(`/Im${i} ${id} 0 R`);
      ops.push(`q ${f(it.w)} 0 0 ${f(it.h)} ${f(it.x)} ${f(it.y)} cm /Im${i} Do Q`);
    });
    for (const t of pg.texts || []) ops.push(`BT 0.25 g /F1 ${t.size} Tf ${f(t.x)} ${f(t.y)} Td ${winAnsiHex(t.text)} Tj ET`);
    const cb = enc.encode(ops.join('\n'));
    const contentId = add({ dict: `<< /Length ${cb.length} >>`, bytes: cb });
    const fontRes = fontId ? ` /Font << /F1 ${fontId} 0 R >>` : '';
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << ${xobjs.join(' ')} >>${fontRes} >> /Contents ${contentId} 0 R >>`));
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] /Count ${pageIds.length} >>`;
  const chunks = [], offsets = [];
  let pos = 0;
  const push = b => { chunks.push(b); pos += b.length; };
  push(enc.encode('%PDF-1.4\n'));
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  objects.forEach((o, i) => {
    offsets.push(pos);
    push(enc.encode(`${i + 1} 0 obj\n`));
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
  // Sfondo bianco esplicito: eventuali pixel trasparenti diventerebbero neri nel JPEG.
  const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(canvas, 0, 0);
  return new Promise((resolve, reject) => c.toBlob(b => (b ? b.arrayBuffer().then(buf => resolve(new Uint8Array(buf)), reject) : reject(new Error('Codifica JPEG non riuscita.'))), 'image/jpeg', quality));
}
// Posizioni in punti PDF (origine in basso a sinistra).
function computeLayout(sides, mmW, mmH, layout) {
  const w = mmW * PT_PER_MM, h = mmH * PT_PER_MM;
  const availW = A4.w - 2 * PDF_MARGIN, availH = A4.h - 2 * PDF_MARGIN;
  let note = '', minScale = 1;
  if (layout === 'side' && sides.length === 2 && 2 * w + PDF_GAP > availW && w <= availW && 2 * h + PDF_GAP <= availH) {
    layout = 'stack';
    note = 'Il formato non entra affiancato in un A4: fronte e retro sono stati sovrapposti per mantenere le dimensioni reali.';
  }
  const pages = [];
  if (layout === 'separate') {
    for (const side of sides) {
      const sc = Math.min(1, availW / w, availH / h); minScale = Math.min(minScale, sc);
      const dw = w * sc, dh = h * sc;
      pages.push([{ side, x: (A4.w - dw) / 2, y: A4.h - PDF_MARGIN - dh, w: dw, h: dh }]);
    }
  } else if (layout === 'side' && sides.length === 2) {
    const sc = Math.min(1, availW / (2 * w + PDF_GAP), availH / h); minScale = sc;
    const dw = w * sc, dh = h * sc, gap = PDF_GAP * sc, start = (A4.w - (2 * dw + gap)) / 2, y = A4.h - PDF_MARGIN - dh;
    pages.push([{ side: sides[0], x: start, y, w: dw, h: dh }, { side: sides[1], x: start + dw + gap, y, w: dw, h: dh }]);
  } else {
    const n = sides.length, sc = Math.min(1, availW / w, (availH - PDF_GAP * (n - 1)) / (h * n)); minScale = sc;
    const dw = w * sc, dh = h * sc, gap = PDF_GAP * sc, total = dh * n + gap * (n - 1);
    // Sovrapposti: centrati in pagina. Un solo lato con impaginazione affiancata: in alto, come gli altri.
    let top = layout === 'stack' ? (A4.h + total) / 2 : A4.h - PDF_MARGIN;
    const items = [];
    for (const side of sides) { items.push({ side, x: (A4.w - dw) / 2, y: top - dh, w: dw, h: dh }); top -= dh + gap; }
    pages.push(items);
  }
  if (minScale < 0.999) note += (note ? ' ' : '') + `Attenzione: un documento è stato ridotto al ${Math.round(minScale * 100)}% per stare nella pagina.`;
  return { pages, note };
}
function getPdfFilename() {
  let name = ($('pdfFilename')?.value || 'documento-A4').trim();
  name = name.replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-').replace(/[. ]+$/g, '').trim();
  return (name || 'documento-A4') + '.pdf';
}

/* ---------- Più documenti nello stesso PDF ---------- */
const queue = [];
let queueSeq = 0;
const completeSides = () => SIDES.filter(k => state[k].image && state[k].points && state[k].points.length === 4);
const incompleteSides = () => SIDES.filter(k => state[k].image && !(state[k].points && state[k].points.length === 4));
function makeThumb(canvases) {
  const H = 64, gap = 4, widths = canvases.map(c => Math.round(c.width * H / c.height));
  const t = document.createElement('canvas');
  t.width = widths.reduce((a, b) => a + b, 0) + gap * (canvases.length - 1); t.height = H;
  const ctx = t.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, t.width, t.height);
  let x = 0; canvases.forEach((c, i) => { ctx.drawImage(c, x, 0, widths[i], H); x += widths[i] + gap; });
  return t.toDataURL('image/jpeg', 0.8);
}
// Fotografa il documento attuale (fronte/retro, formato, impaginazione e regolazioni) a 300 dpi.
async function buildEntry(label) {
  const sides = completeSides();
  if (!sides.length) return null;
  const [mmW, mmH] = dimensions(), a = readAdjust();
  const pw = Math.round(mmW / 25.4 * EXPORT_DPI), ph = Math.round(mmH / 25.4 * EXPORT_DPI);
  const docs = [], thumbs = [];
  for (const side of sides) {
    const proc = processDocument(await warpSide(side, pw, ph), mmW, a);
    docs.push({ side, jpeg: await canvasToJpeg(proc, JPEG_QUALITY), pw, ph });
    thumbs.push(proc);
  }
  return {
    id: ++queueSeq, label, mmW, mmH, layout: $('layout').value,
    profileLabel: $('profile').value === 'custom' ? `${mmW} × ${mmH} mm` : $('profile').selectedOptions[0].textContent.split(' — ')[0],
    docs, thumb: makeThumb(thumbs)
  };
}
async function addToQueue() {
  const btn = $('addToQueue');
  if (btn.disabled) return;
  const incomplete = incompleteSides();
  if (incomplete.length) { toast(`Completa gli angoli del ${incomplete.map(k => SIDE_NAME[k]).join(' e del ')} oppure rimuovi la foto prima di aggiungere.`); return; }
  if (!completeSides().length) { toast('Carica le foto del documento e imposta gli angoli prima di aggiungerlo.'); return; }
  btn.disabled = true;
  try {
    const entry = await buildEntry($('docLabel').value.trim());
    queue.push(entry);
    renderQueue();
    SIDES.forEach(clearSide);
    $('docLabel').value = '';
    toast(`Documento aggiunto: ${queue.length} nel PDF. Carica le foto del prossimo, oppure genera il PDF.`);
    setStatus(`${queue.length} ${queue.length === 1 ? 'documento' : 'documenti'} nell’elenco. Carica il prossimo.`);
    document.querySelector('.settings').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    toast(err.message || 'Impossibile aggiungere il documento.'); console.error(err);
  } finally { btn.disabled = false; }
}
function renderQueue() {
  const list = $('queueList');
  list.textContent = '';
  $('queueWrap').classList.toggle('hidden', !queue.length);
  $('queueCount').textContent = `${queue.length} ${queue.length === 1 ? 'documento' : 'documenti'} · una pagina ciascuno`;
  queue.forEach((e, i) => {
    const li = document.createElement('li');
    const img = document.createElement('img'); img.src = e.thumb; img.alt = '';
    const info = document.createElement('div'); info.className = 'queue-info';
    const title = document.createElement('b'); title.textContent = e.label || `Documento ${i + 1}`;
    const sub = document.createElement('small'); sub.textContent = `${e.profileLabel} · ${e.docs.map(d => SIDE_NAME[d.side]).join(' + ')}`;
    info.append(title, sub);
    const actions = document.createElement('div'); actions.className = 'queue-actions';
    for (const [act, txt, lbl, dis] of [['up', '↑', 'Sposta su', i === 0], ['down', '↓', 'Sposta giù', i === queue.length - 1], ['remove', '✕', 'Rimuovi', false]]) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'zoom-button'; b.textContent = txt;
      b.dataset.action = act; b.dataset.id = e.id; b.title = lbl; b.setAttribute('aria-label', lbl); b.disabled = dis;
      actions.append(b);
    }
    li.append(img, info, actions);
    list.append(li);
  });
}
function onQueueClick(e) {
  const b = e.target.closest('button[data-action]');
  if (!b) return;
  const i = queue.findIndex(q => q.id === Number(b.dataset.id));
  if (i < 0) return;
  if (b.dataset.action === 'remove') queue.splice(i, 1);
  else if (b.dataset.action === 'up' && i > 0) [queue[i - 1], queue[i]] = [queue[i], queue[i - 1]];
  else if (b.dataset.action === 'down' && i < queue.length - 1) [queue[i + 1], queue[i]] = [queue[i], queue[i + 1]];
  renderQueue();
}

async function exportPdf() {
  const btn = $('exportPdf');
  if (btn.disabled) return;
  const current = completeSides(), incomplete = incompleteSides();
  if (!queue.length && !current.length) { toast('Carica almeno una fotografia e completa il rilevamento degli angoli.'); return; }
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Generazione…';
  try {
    const entries = [...queue];
    if (current.length) entries.push(await buildEntry($('docLabel').value.trim()));
    const pages = [], notes = new Set();
    for (const e of entries) {
      const { pages: pp, note } = computeLayout(e.docs.map(d => d.side), e.mmW, e.mmH, e.layout);
      if (note) notes.add(note);
      for (const items of pp) {
        pages.push({
          images: items.map(it => { const d = e.docs.find(x => x.side === it.side); return { ...it, jpeg: d.jpeg, pw: d.pw, ph: d.ph }; }),
          texts: e.label ? [{ x: PDF_MARGIN, y: A4.h - PDF_MARGIN + 9, size: 9, text: e.label }] : []
        });
      }
    }
    const filename = getPdfFilename();
    const blob = makePdf(pages, filename.replace(/\.pdf$/i, ''));
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    let msg = `PDF generato: ${entries.length} ${entries.length === 1 ? 'documento' : 'documenti'}, ${pages.length} ${pages.length === 1 ? 'pagina' : 'pagine'} (${(blob.size / 1024).toFixed(0)} KB).`;
    if (incomplete.length) msg += ` Escluso il ${incomplete.map(k => SIDE_NAME[k]).join(' e il ')} in lavorazione: angoli non impostati.`;
    for (const n of notes) msg += ' ' + n;
    toast(msg);
  } catch (err) {
    toast(err.message || 'Errore durante la generazione del PDF.'); console.error(err);
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}

/* ---------- Editor ingrandito ---------- */
let modalSide = null, modalCanvasHome = null, modalCanvasNext = null, modalResizeObserver = null;
function updateModalZoom() { if (modalSide) $('modalZoomValue').textContent = Math.round(state[modalSide].zoom * 100) + '%'; }
function sizeModalCanvas() {
  if (!modalSide) return;
  const canvas = mainCanvas(modalSide), stage = $('imageEditorStage');
  const rect = stage.getBoundingClientRect(), dpr = Math.max(1, window.devicePixelRatio || 1);
  if (rect.width < 2 || rect.height < 2) return;
  const nextW = Math.max(2, Math.round(rect.width * dpr)), nextH = Math.max(2, Math.round(rect.height * dpr));
  if (canvas.width === nextW && canvas.height === nextH) return;
  const s = state[modalSide];
  s.panX *= nextW / canvas.width; s.panY *= nextH / canvas.height;
  canvas.width = nextW; canvas.height = nextH;
  drawEditor(modalSide, true);
}
function resetInteraction(s) {
  s.pointers.clear(); s.gesture = null; s.pinch = null; s.hover = null; s.loupe = null;
  s.dragging = -1; s.dragOffset = null; s.selected = -1;
}
function openImageEditor(side) {
  const s = state[side];
  if (!s.image || modalSide) return;
  const canvas = mainCanvas(side);
  modalSide = side; modalCanvasHome = canvas.parentElement; modalCanvasNext = canvas.nextSibling;
  $('imageEditorTitle').textContent = side === 'front' ? 'Correzione fronte' : 'Correzione retro';
  $('imageEditorHelp').textContent = 'Trascina i punti numerati per regolare gli angoli; selezionane uno e usa le frecce per rifinirlo. Rotellina o pinch per lo zoom sul puntatore, trascina la foto per spostarti.';
  $('imageEditorStage').appendChild(canvas);
  canvas.style.width = '100%'; canvas.style.height = '100%'; canvas.style.maxWidth = 'none'; canvas.style.maxHeight = 'none';
  $('imageEditorModal').classList.add('open'); $('imageEditorModal').setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  resetInteraction(s);
  s.zoom = 1; s.panX = 0; s.panY = 0;
  updateModalZoom(); updateManualControls(side);
  requestAnimationFrame(() => {
    sizeModalCanvas(); drawEditor(side, true); updateCursor(side, null, 'mouse');
    if (modalResizeObserver) modalResizeObserver.disconnect();
    modalResizeObserver = new ResizeObserver(() => sizeModalCanvas());
    modalResizeObserver.observe($('imageEditorStage'));
  });
  $('closeImageEditor').focus();
}
function closeImageEditor() {
  if (!modalSide) return;
  const side = modalSide, canvas = mainCanvas(side), s = state[side];
  if (s.manualSelecting) {
    // Selezione incompleta: si ripristinano gli angoli precedenti invece di lasciare 1–3 punti.
    s.manualSelecting = false;
    s.points = s.backupPoints; s.originalPoints = s.backupOriginal;
    toast(s.points ? 'Selezione manuale annullata: ripristinati gli angoli precedenti.' : 'Selezione manuale annullata.');
  }
  s.backupPoints = null; s.backupOriginal = null;
  if (modalResizeObserver) { modalResizeObserver.disconnect(); modalResizeObserver = null; }
  if (modalCanvasNext && modalCanvasNext.parentNode === modalCanvasHome) modalCanvasHome.insertBefore(canvas, modalCanvasNext);
  else modalCanvasHome.appendChild(canvas);
  canvas.style.width = ''; canvas.style.height = ''; canvas.style.maxWidth = ''; canvas.style.maxHeight = '';
  canvas.width = 900; canvas.height = 600;
  resetInteraction(s);
  s.zoom = 1; s.panX = 0; s.panY = 0;
  updateManualControls(side);
  modalSide = null; modalCanvasHome = null; modalCanvasNext = null;
  $('imageEditorModal').classList.remove('open'); $('imageEditorModal').setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
  updateCursor(side, null, 'mouse');
  drawEditor(side);
}
function nudgeSelected(side, dx, dy) {
  const s = state[side], v = s.view;
  if (!s.points || s.selected < 0 || s.selected >= s.points.length || !v) return false;
  const step = cssToCanvas(mainCanvas(side)) / v.scale; // 1 pixel dello schermo
  const p = s.points[s.selected];
  s.points[s.selected] = { x: clamp(p.x + dx * step, 0, s.image.width - 1), y: clamp(p.y + dy * step, 0, s.image.height - 1) };
  drawEditor(side, true);
  if (s.points.length === 4) schedulePreview(side);
  return true;
}
document.addEventListener('keydown', e => {
  if (!modalSide) return;
  const side = modalSide, s = state[side];
  if (e.key === 'Escape') { e.preventDefault(); closeImageEditor(); return; }
  if (e.target instanceof HTMLInputElement) return;
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (arrows[e.key]) {
    const m = e.shiftKey ? 10 : 1;
    if (nudgeSelected(side, arrows[e.key][0] * m, arrows[e.key][1] * m)) e.preventDefault();
  } else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(side, 1.25); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(side, 1 / 1.25); }
  else if (e.key === '0') { e.preventDefault(); fitZoom(side); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && s.manualSelecting) { e.preventDefault(); undoManualPoint(); }
  else if (/^[1-4]$/.test(e.key) && s.points && s.points.length === 4 && !s.manualSelecting) {
    s.selected = Number(e.key) - 1; drawEditor(side, true);
  }
});

/* ---------- Collegamento eventi ---------- */
$('profile').addEventListener('change', () => { showCustom(); $('adjRounded').checked = $('profile').value === 'id1'; onAdjustChange(); for (const k of SIDES) if (state[k].points) renderPreview(k); });
for (const id of ['customWidth', 'customHeight']) $(id).addEventListener('input', () => { updateExportInfo(); for (const k of SIDES) if (state[k].points) schedulePreview(k, 400); });
for (const side of SIDES) {
  $(side + 'File').addEventListener('change', e => loadFile(side, e.target.files[0]));
  document.querySelector(`[data-clear="${side}"]`).addEventListener('click', () => clearSide(side));
  document.querySelector(`[data-redetect="${side}"]`).addEventListener('click', () => autoDetect(side));
  document.querySelector(`[data-reset="${side}"]`).addEventListener('click', () => resetCorners(side));
  document.querySelector(`[data-rotate="${side}"]`).addEventListener('click', () => rotateSide(side));
  document.querySelector(`[data-open-editor="${side}"]`).addEventListener('click', () => openImageEditor(side));
  document.querySelector(`[data-manual-side="${side}"]`).addEventListener('click', () => startManualSelection(side));
  setSideButtons(side, false);
}
$('detectAll').addEventListener('click', detectAll);
$('exportPdf').addEventListener('click', exportPdf);
$('addToQueue').addEventListener('click', addToQueue);
$('queueList').addEventListener('click', onQueueClick);
$('clearQueue').addEventListener('click', () => { queue.length = 0; renderQueue(); toast('Elenco svuotato.'); });
for (const id of ['adjGray', 'adjAuto', 'adjContrast', 'adjBrightness', 'adjRounded']) $(id).addEventListener('input', onAdjustChange);
$('photocopyMode').addEventListener('click', togglePhotocopy);
$('resetAdjust').addEventListener('click', () => { writeAdjust(ADJ_DEFAULT); adjBeforePhotocopy = null; onAdjustChange(); });
for (const zone of document.querySelectorAll('.dropzone')) {
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('dragover'); loadFile(zone.htmlFor.replace('File', ''), e.dataTransfer.files[0]); });
}
// Incolla un'immagine dagli appunti (Ctrl+V) nel primo lato libero.
document.addEventListener('paste', e => {
  if (modalSide || e.target instanceof HTMLInputElement) return;
  const item = [...(e.clipboardData?.items || [])].find(i => i.kind === 'file' && i.type.startsWith('image/'));
  if (!item) return;
  const target = !state.front.image ? 'front' : !state.back.image ? 'back' : null;
  e.preventDefault();
  if (!target) { toast('Fronte e retro sono già caricati: rimuovine uno per incollare una nuova immagine.'); return; }
  loadFile(target, item.getAsFile());
});
$('modalZoomIn').addEventListener('click', () => { if (modalSide) zoomBy(modalSide, 1.25); });
$('modalZoomOut').addEventListener('click', () => { if (modalSide) zoomBy(modalSide, 1 / 1.25); });
$('modalZoomFit').addEventListener('click', () => { if (modalSide) fitZoom(modalSide); });
$('manualUndo').addEventListener('click', undoManualPoint);
$('manualRestart').addEventListener('click', restartManualPoints);
$('closeImageEditor').addEventListener('click', closeImageEditor);
$('closeImageEditorDone').addEventListener('click', closeImageEditor);
$('imageEditorModal').addEventListener('click', e => { if (e.target === $('imageEditorModal')) closeImageEditor(); });
showCustom();
onAdjustChange();
// OpenCV viene caricato solo quando serve il rilevamento automatico.
window.addEventListener('load', () => setStatus('Pronto. Seleziona, trascina o incolla (Ctrl+V) una fotografia per iniziare.'));

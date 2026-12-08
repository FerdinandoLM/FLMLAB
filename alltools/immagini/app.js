/* FLMLAB — strumenti immagini (tutto nel browser) */
import { $, fmtBytes, baseName, savingText, toast, downloadBlob, makeZip, setupDropzone, FileRow, buildOptions } from '../../assets/tools-common.js';

/* ---------- utilità immagine ---------- */
async function loadImage(blob) {
  if (blob.type !== 'image/svg+xml' && 'createImageBitmap' in window) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { /* fallback sotto */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } catch (e) {
    throw new Error('Impossibile leggere l\'immagine (formato non supportato da questo browser?)');
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function drawToCanvas(src, w, h, background) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, w, h); }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  return c;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Codifica non riuscita'))), type, quality));
}

const dims = (img) => [img.naturalWidth || img.width, img.naturalHeight || img.height];
const fit = (w, h, max) => (max && Math.max(w, h) > max ? (w >= h ? [max, Math.round(h * max / w)] : [Math.round(w * max / h), max]) : [w, h]);
const pct = (v) => v + '%';

/* ---------- definizione strumenti ---------- */
const TOOLS = {
  'heic-jpg': {
    title: 'Da HEIC a JPG',
    desc: 'Converti le foto HEIC/HEIF dell\'iPhone in JPG, direttamente nel browser.',
    accept: '.heic,.heif,image/heic,image/heif',
    hint: 'File .heic o .heif, anche più di uno',
    options: [{ id: 'q', label: 'Qualità JPG', type: 'range', min: 50, max: 100, value: 92, format: pct }],
    async run(file, o) {
      const { heicTo, isHeic } = await import('../../assets/vendor/heic-to.csp.js');
      if (!(await isHeic(file))) {
        // alcuni file .heic sono in realtà JPG: li ricodifichiamo comunque
        const img = await loadImage(file);
        const [w, h] = dims(img);
        return { blob: await canvasToBlob(drawToCanvas(img, w, h, '#fff'), 'image/jpeg', o.q() / 100), ext: 'jpg', info: 'non era HEIC' };
      }
      const blob = await heicTo({ blob: file, type: 'image/jpeg', quality: o.q() / 100 });
      return { blob, ext: 'jpg' };
    }
  },
  compress: {
    title: 'Compressore immagini',
    desc: 'Riduci il peso di immagini JPG, PNG e WebP senza caricarle su nessun server.',
    accept: 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp',
    hint: 'JPG, PNG o WebP, anche in blocco',
    options: [
      { id: 'q', label: 'Qualità', type: 'range', min: 30, max: 95, value: 75, format: pct },
      { id: 'max', label: 'Lato massimo', type: 'select', value: '0', options: [['0', 'Dimensioni originali'], ['3840', '3840 px (4K)'], ['2560', '2560 px'], ['1920', '1920 px (Full HD)'], ['1280', '1280 px'], ['800', '800 px']] },
      { id: 'fmt', label: 'Formato di uscita', type: 'select', value: 'same', options: [['same', 'Stesso formato'], ['image/jpeg', 'JPG'], ['image/webp', 'WebP']] }
    ],
    note: 'Per i PNG mantenuti come PNG la compressione riduce la tavolozza a 256 colori (con qualità 95% resta senza perdita). Se il risultato è più pesante dell\'originale viene restituito il file originale.',
    async run(file, o) {
      const img = await loadImage(file);
      const [w0, h0] = dims(img);
      const [w, h] = fit(w0, h0, Number(o.max()));
      let type = o.fmt() === 'same' ? file.type : o.fmt();
      if (!/^image\/(jpeg|png|webp)$/.test(type)) type = 'image/jpeg';
      const q = o.q();
      let blob;
      if (type === 'image/png') {
        const c = drawToCanvas(img, w, h);
        const data = c.getContext('2d').getImageData(0, 0, w, h).data;
        if (!window.UPNG) throw new Error('Libreria PNG non caricata');
        blob = new Blob([window.UPNG.encode([data.buffer], w, h, q >= 95 ? 0 : 256)], { type: 'image/png' });
      } else {
        const c = drawToCanvas(img, w, h, type === 'image/jpeg' ? '#fff' : null);
        blob = await canvasToBlob(c, type, q / 100);
      }
      const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
      const resized = w !== w0 || h !== h0;
      if (blob.size >= file.size && !resized && type === file.type) {
        return { blob: file, ext, info: 'già ottimizzata, mantenuto l\'originale', keepName: true };
      }
      return { blob, ext, info: savingText(file.size, blob.size) + (resized ? ' · ' + w + '×' + h : '') };
    }
  },
  'svg-png': {
    title: 'Da SVG a PNG',
    desc: 'Rasterizza file SVG in PNG nitidi alla scala che preferisci.',
    accept: '.svg,image/svg+xml',
    hint: 'File .svg, anche più di uno',
    options: [
      { id: 'scale', label: 'Scala', type: 'select', value: '2', options: [['1', '1× (dimensione originale)'], ['2', '2×'], ['3', '3×'], ['4', '4×'], ['8', '8×']] },
      { id: 'width', label: 'Oppure larghezza esatta (px)', type: 'number', min: 1, max: 16000, placeholder: 'Automatica' },
      { id: 'bg', label: 'Sfondo', type: 'select', value: 'transparent', options: [['transparent', 'Trasparente'], ['#ffffff', 'Bianco'], ['#000000', 'Nero']] }
    ],
    async run(file, o) {
      const text = await file.text();
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
      const svg = doc.documentElement;
      if (!svg || svg.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) throw new Error('SVG non valido');
      const num = (v) => { const m = /^\s*([\d.]+)\s*(px)?\s*$/.exec(v || ''); return m ? parseFloat(m[1]) : NaN; };
      const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
      let bw = num(svg.getAttribute('width')), bh = num(svg.getAttribute('height'));
      const hasVb = vb.length === 4 && vb[2] > 0 && vb[3] > 0;
      if (!(bw > 0) && !(bh > 0)) { bw = hasVb ? vb[2] : 300; bh = hasVb ? vb[3] : 150; }
      else if (!(bw > 0)) bw = hasVb ? bh * vb[2] / vb[3] : bh * 2;
      else if (!(bh > 0)) bh = hasVb ? bw * vb[3] / vb[2] : bw / 2;
      if (!hasVb) svg.setAttribute('viewBox', '0 0 ' + bw + ' ' + bh);
      const wanted = Number(o.width());
      const scale = wanted > 0 ? wanted / bw : Number(o.scale());
      const W = Math.max(1, Math.round(bw * scale)), H = Math.max(1, Math.round(bh * scale));
      if (W * H > 268e6) throw new Error('Dimensioni troppo grandi (' + W + '×' + H + ')');
      svg.setAttribute('width', W); svg.setAttribute('height', H);
      svg.setAttribute('preserveAspectRatio', svg.getAttribute('preserveAspectRatio') || 'xMidYMid meet');
      const out = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
      const img = await loadImage(out);
      const bg = o.bg() === 'transparent' ? null : o.bg();
      const blob = await canvasToBlob(drawToCanvas(img, W, H, bg), 'image/png');
      return { blob, ext: 'png', info: W + '×' + H };
    }
  },
  'png-jpg': {
    title: 'Da PNG a JPG',
    desc: 'Converti immagini PNG in JPG, anche molte insieme.',
    accept: 'image/png,.png',
    hint: 'File .png, anche in blocco',
    options: [
      { id: 'q', label: 'Qualità JPG', type: 'range', min: 50, max: 100, value: 92, format: pct },
      { id: 'bg', label: 'Colore per le zone trasparenti', type: 'color', value: '#ffffff' }
    ],
    async run(file, o) {
      const img = await loadImage(file);
      const [w, h] = dims(img);
      return { blob: await canvasToBlob(drawToCanvas(img, w, h, o.bg()), 'image/jpeg', o.q() / 100), ext: 'jpg' };
    }
  },
  'jpg-png': {
    title: 'Da JPG a PNG',
    desc: 'Converti immagini JPG in PNG senza perdita, anche molte insieme.',
    accept: 'image/jpeg,.jpg,.jpeg',
    hint: 'File .jpg o .jpeg, anche in blocco',
    options: [],
    async run(file) {
      const img = await loadImage(file);
      const [w, h] = dims(img);
      return { blob: await canvasToBlob(drawToCanvas(img, w, h), 'image/png'), ext: 'png' };
    }
  },
  'webp-png': {
    title: 'Da WebP a PNG',
    desc: 'Converti immagini WebP in PNG, mantenendo la trasparenza.',
    accept: 'image/webp,.webp',
    hint: 'File .webp, anche in blocco',
    options: [],
    async run(file) {
      const img = await loadImage(file);
      const [w, h] = dims(img);
      return { blob: await canvasToBlob(drawToCanvas(img, w, h), 'image/png'), ext: 'png' };
    }
  }
};

/* ---------- pagina ---------- */
const params = new URLSearchParams(location.search);
const toolId = TOOLS[params.get('t')] ? params.get('t') : 'heic-jpg';
const tool = TOOLS[toolId];

document.title = tool.title + ' · FLMLAB';
$('#toolTitle').textContent = tool.title;
$('#toolDesc').textContent = tool.desc;
$('#acceptHint').textContent = tool.hint;
$('#fileInput').accept = tool.accept;
if (tool.note) { $('#toolNote').textContent = tool.note; $('#toolNote').hidden = false; }

const sw = $('#toolSwitch');
for (const [id, t] of Object.entries(TOOLS)) {
  const a = document.createElement('a');
  a.className = 'chip'; a.href = '?t=' + id; a.textContent = t.title;
  a.setAttribute('aria-pressed', String(id === toolId));
  sw.appendChild(a);
}

const opts = buildOptions($('#options'), tool.options);
const list = $('#fileList');
let rows = [];
let busy = false;

function acceptFile(f) {
  const exts = tool.accept.split(',').filter((s) => s.startsWith('.'));
  const name = f.name.toLowerCase();
  return exts.some((e) => name.endsWith(e)) || tool.accept.split(',').includes(f.type);
}

async function processQueue() {
  if (busy) return;
  busy = true;
  let row;
  while ((row = rows.find((r) => r.state === 'queued'))) {
    row.state = 'working';
    row.setMeta(fmtBytes(row.file.size) + ' · elaborazione…');
    row.progress(0.4);
    try {
      const r = await tool.run(row.file, opts);
      const name = r.keepName ? row.file.name : baseName(row.file.name) + '.' + r.ext;
      row.done(r.blob, name, r.info);
      if (r.blob.type.startsWith('image/')) {
        if (row.thumbUrl) URL.revokeObjectURL(row.thumbUrl);
        row.thumbUrl = URL.createObjectURL(r.blob);
        row.setThumb(row.thumbUrl);
      }
      row.state = 'done';
    } catch (e) {
      row.fail(e);
      row.state = 'error';
    }
    updateSummary();
  }
  busy = false;
}

function updateSummary() {
  const done = rows.filter((r) => r.state === 'done');
  const before = done.reduce((s, r) => s + r.file.size, 0);
  const after = done.reduce((s, r) => s + r.result.blob.size, 0);
  $('#zipBtn').disabled = done.length < 1;
  $('#zipBtn').textContent = done.length > 1 ? 'Scarica tutto (ZIP)' : 'Scarica file';
  $('#summary').textContent = done.length ? done.length + ' di ' + rows.length + ' pronti · ' + fmtBytes(before) + ' → ' + fmtBytes(after) : '';
}

function addFiles(files) {
  const ok = files.filter(acceptFile);
  if (ok.length < files.length) toast((files.length - ok.length) + ' file ignorati: formato non previsto per questo strumento');
  if (!ok.length) return;
  $('#resultsPanel').classList.remove('hidden');
  for (const f of ok) {
    const r = new FileRow(list, f);
    r.state = 'queued';
    rows.push(r);
  }
  processQueue();
}

setupDropzone($('#drop'), $('#fileInput'), addFiles);

$('#redoBtn').addEventListener('click', () => {
  if (busy) return toast('Attendi la fine dell\'elaborazione in corso');
  rows.forEach((r) => { r.state = 'queued'; r.actions.innerHTML = ''; });
  processQueue();
});
$('#clearBtn').addEventListener('click', () => {
  if (busy) return toast('Attendi la fine dell\'elaborazione in corso');
  rows.forEach((r) => r.thumbUrl && URL.revokeObjectURL(r.thumbUrl));
  rows = []; list.innerHTML = '';
  $('#resultsPanel').classList.add('hidden');
  updateSummary();
});
$('#zipBtn').addEventListener('click', async () => {
  const done = rows.filter((r) => r.state === 'done');
  if (done.length === 1) return downloadBlob(done[0].result.blob, done[0].result.name);
  $('#zipBtn').disabled = true;
  try {
    downloadBlob(await makeZip(done.map((r) => r.result)), 'flmlab-' + toolId + '.zip');
  } finally { $('#zipBtn').disabled = false; }
});

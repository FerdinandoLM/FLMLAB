/* FLMLAB — funzioni condivise dagli strumenti foto e video (ES module) */

export const $ = (sel, root = document) => root.querySelector(sel);

export function fmtBytes(n) {
  if (!isFinite(n)) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1).replace('.', ',') + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1).replace('.', ',') + ' MB';
  return (n / 1073741824).toFixed(2).replace('.', ',') + ' GB';
}

export function fmtTime(s) {
  if (!isFinite(s)) return '—';
  const m = Math.floor(s / 60), sec = s - m * 60;
  return m + ':' + (sec < 10 ? '0' : '') + sec.toFixed(1).replace('.', ',');
}

/** Converte "1:23,5", "83.5" o "83" in secondi. */
export function parseTime(str) {
  str = String(str || '').trim().replace(',', '.');
  if (!str) return NaN;
  const parts = str.split(':').map(Number);
  if (parts.some(isNaN)) return NaN;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

export const baseName = (name) => name.replace(/\.[^.]+$/, '');

export function savingText(before, after) {
  const d = Math.round((1 - after / before) * 100);
  return d > 0 ? '−' + d + '%' : (d < 0 ? '+' + (-d) + '%' : '=');
}

let toastTimer;
export function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ---------- ZIP (metodo "store", senza compressione: i media sono già compressi) ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** files: [{name, blob}] → Blob zip */
export async function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const used = new Set();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    let name = f.name, i = 1;
    while (used.has(name)) name = baseName(f.name) + ' (' + (i++) + ')' + (f.name.match(/\.[^.]+$/) || [''])[0];
    used.add(name);
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true); lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, nameBytes.length, true); lh.setUint16(28, 0, true);
    parts.push(lh.buffer, nameBytes, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true);
    ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true); ch.setUint16(28, nameBytes.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((s, p) => s + (p.byteLength ?? p.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/* ---------- Dropzone ---------- */
export function setupDropzone(zone, input, onFiles) {
  zone.addEventListener('click', () => input.click());
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { if (input.files.length) onFiles([...input.files]); input.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('over'); }));
  zone.addEventListener('drop', (e) => { const f = [...(e.dataTransfer?.files || [])]; if (f.length) onFiles(f); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
}

/* ---------- Riga file nella lista risultati ---------- */
const ICON_FILE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';

export class FileRow {
  constructor(list, file) {
    this.file = file;
    this.result = null;
    this.el = document.createElement('li');
    this.el.className = 'file-row';
    this.el.innerHTML = '<div class="file-thumb">' + ICON_FILE + '</div>' +
      '<div class="file-body"><div class="file-name"></div><div class="file-meta"></div><div class="progress hidden"><i></i></div></div>' +
      '<div class="file-actions"></div>';
    this.el.querySelector('.file-name').textContent = file.name;
    this.meta = this.el.querySelector('.file-meta');
    this.bar = this.el.querySelector('.progress');
    this.actions = this.el.querySelector('.file-actions');
    this.setMeta(fmtBytes(file.size) + ' · in attesa');
    list.appendChild(this.el);
  }
  setThumb(url) {
    const t = this.el.querySelector('.file-thumb');
    t.innerHTML = '';
    const img = document.createElement('img');
    img.alt = ''; img.src = url;
    t.appendChild(img);
  }
  setMeta(text, cls) {
    this.meta.innerHTML = '';
    if (cls) { const s = document.createElement('span'); s.className = cls; s.textContent = text; this.meta.appendChild(s); }
    else this.meta.textContent = text;
  }
  progress(p) {
    this.bar.classList.toggle('hidden', p == null);
    if (p != null) this.bar.firstChild.style.width = Math.round(Math.min(1, Math.max(0, p)) * 100) + '%';
  }
  done(blob, name, info) {
    this.result = { blob, name };
    this.progress(null);
    this.meta.innerHTML = '';
    const ok = document.createElement('span'); ok.className = 'ok'; ok.textContent = 'Pronto';
    this.meta.append(ok, document.createTextNode(' · ' + fmtBytes(this.file.size) + ' → ' + fmtBytes(blob.size) + (info ? ' · ' + info : '')));
    this.actions.innerHTML = '';
    const b = document.createElement('button');
    b.className = 'btn secondary small'; b.textContent = 'Scarica';
    b.addEventListener('click', () => downloadBlob(blob, name));
    this.actions.appendChild(b);
  }
  fail(err) {
    this.progress(null);
    const msg = typeof err === 'string' ? err : (err && err.message) || 'Errore sconosciuto';
    this.setMeta('Errore: ' + msg, 'err');
    console.error(err);
  }
}

/** Opzioni: crea campi nella griglia opzioni da una descrizione semplice. */
export function buildOptions(grid, defs) {
  grid.innerHTML = '';
  const get = {};
  for (const d of defs) {
    const label = document.createElement('label');
    if (d.span) label.className = 'span-2';
    label.append(document.createTextNode(d.label));
    let el;
    if (d.type === 'select') {
      el = document.createElement('select');
      for (const [v, t] of d.options) { const o = document.createElement('option'); o.value = v; o.textContent = t; el.appendChild(o); }
      el.value = d.value;
      get[d.id] = () => el.value;
    } else if (d.type === 'range') {
      const val = document.createElement('span'); val.className = 'range-val';
      label.appendChild(val);
      el = document.createElement('input'); el.type = 'range';
      el.min = d.min; el.max = d.max; el.step = d.step || 1; el.value = d.value;
      const fmt = d.format || ((v) => v);
      const upd = () => { val.textContent = fmt(Number(el.value)); };
      el.addEventListener('input', upd); upd();
      get[d.id] = () => Number(el.value);
    } else {
      el = document.createElement('input'); el.type = d.type || 'text';
      if (d.placeholder) el.placeholder = d.placeholder;
      if (d.value != null) el.value = d.value;
      if (d.min != null) el.min = d.min;
      if (d.max != null) el.max = d.max;
      get[d.id] = () => el.value;
    }
    el.id = 'opt-' + d.id;
    label.appendChild(el);
    grid.appendChild(label);
  }
  return get;
}

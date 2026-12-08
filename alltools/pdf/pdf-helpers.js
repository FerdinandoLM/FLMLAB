/* FLMLAB — utilità condivise PDF (PDF.js, pdf-lib, QPDF WASM) */

let pdfjsPromise = null;
const ASSET_BASE = new URL('../../assets/vendor/', import.meta.url);

export async function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(new URL('pdfjs/pdf.min.mjs', ASSET_BASE).href).then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL('pdfjs/pdf.worker.min.mjs', ASSET_BASE).href;
      return m;
    });
  }
  return pdfjsPromise;
}

export async function openPdfJs(bytesOrFile, password = '') {
  const pdfjs = await getPdfJs();
  const raw = bytesOrFile instanceof Uint8Array
    ? bytesOrFile.slice()
    : new Uint8Array(await bytesOrFile.arrayBuffer());
  const task = pdfjs.getDocument({
    data: raw,
    password: password || undefined,
    isEvalSupported: false,
    cMapUrl: new URL('pdfjs/cmaps/', ASSET_BASE).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('pdfjs/standard_fonts/', ASSET_BASE).href,
    wasmUrl: new URL('pdfjs/wasm/', ASSET_BASE).href
  });
  const doc = await task.promise;
  if (!doc.destroy) doc.destroy = () => task.destroy();
  return doc;
}

export async function renderPageToCanvas(pdfDoc, pageNumber, scale = 1, canvas = null) {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const c = canvas || document.createElement('canvas');
  c.width = Math.max(1, Math.floor(viewport.width));
  c.height = Math.max(1, Math.floor(viewport.height));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvas: c, canvasContext: ctx, viewport }).promise;
  return c;
}

export function getPdfLib() {
  if (!window.PDFLib) throw new Error('Libreria pdf-lib non caricata');
  return window.PDFLib;
}

/** Esegue QPDF in WebAssembly sul buffer di ingresso e restituisce Uint8Array. */
export async function runQpdf(inputBytes, buildArgs) {
  if (typeof window.Module !== 'function') throw new Error('Modulo QPDF non caricato');
  const logs = [];
  const wasmUrl = new URL('qpdf.wasm', ASSET_BASE).href;
  const q = await window.Module({
    locateFile: () => wasmUrl,
    print: (t) => logs.push(t),
    printErr: (t) => logs.push(t)
  });
  const data = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  q.FS.writeFile('/in.pdf', data);
  const args = buildArgs('/in.pdf', '/out.pdf');
  const code = q.callMain(args);
  // In QPDF: 0 = ok, 3 = completato con avvisi non bloccanti
  if (code !== 0 && code !== 3) {
    const msg = logs.join(' ');
    if (/invalid password/i.test(msg)) throw new Error('Password errata o documento protetto');
    throw new Error('Operazione QPDF non riuscita' + (msg ? ': ' + msg.slice(0, 160) : ''));
  }
  return q.FS.readFile('/out.pdf');
}

/**
 * Interpreta una stringa di intervalli (es. "1-3, 5, 8-10" o vuoto = tutte)
 * restituendo un array di gruppi: [{ label, pages: [indici 0-based] }].
 */
export function parseRangeGroups(spec, totalPages) {
  const s = String(spec || '').trim();
  if (!s) {
    return Array.from({ length: totalPages }, (_, i) => ({ label: 'pag-' + (i + 1), pages: [i] }));
  }
  const groups = [];
  for (const raw of s.split(',')) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(\d+)(?:\s*-\s*(\d+)?)?$/.exec(part);
    if (!m) throw new Error('Intervallo non valido: "' + part + '" (esempio: 1-3, 5, 7-9)');
    const a = parseInt(m[1], 10);
    const b = part.includes('-') ? (m[2] ? parseInt(m[2], 10) : totalPages) : a;
    if (a < 1 || b < 1 || a > totalPages || b > totalPages || b < a) {
      throw new Error('Intervallo fuori limite: "' + part + '" (il PDF ha ' + totalPages + ' pagine)');
    }
    const pages = [];
    for (let p = a; p <= b; p++) pages.push(p - 1);
    groups.push({ label: a === b ? 'pag-' + a : 'pag-' + a + '-' + b, pages });
  }
  if (!groups.length) throw new Error('Specifica almeno una pagina');
  return groups;
}

/** Converte una stringa in soli caratteri compatibili con WinAnsi (Latin-1) per i font standard PDF. */
export function winAnsiSafe(str) {
  return String(str || '')
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .split('')
    .map((c) => (c.charCodeAt(0) <= 255 ? c : c.normalize('NFD').replace(/[\u0300-\u036f]/g, '')))
    .join('')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '');
}

export function hexToRgb01(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return { r: 0.12, g: 0.37, b: 0.68 };
  const n = parseInt(m[1], 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Esportazione immagine non riuscita'))), type, quality));
}

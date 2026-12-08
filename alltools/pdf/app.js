/* FLMLAB — 12 strumenti PDF (100% locale nel browser) */
import {
  $, fmtBytes, baseName, savingText,
  toast, downloadBlob, makeZip, setupDropzone, FileRow, buildOptions
} from '../../assets/tools-common.js';
import {
  openPdfJs, renderPageToCanvas, getPdfLib, runQpdf,
  parseRangeGroups, winAnsiSafe, hexToRgb01, canvasToBlob
} from './pdf-helpers.js';
import { createAnnotateWorkspace } from './tool-annotate.js';

const pct = (v) => v + '%';

async function loadRasterImage(blob) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* fallback */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function pdfFirstPageThumb(blobOrBytes) {
  try {
    const doc = await openPdfJs(blobOrBytes);
    const c = await renderPageToCanvas(doc, 1, 0.22);
    await doc.destroy();
    return c.toDataURL('image/jpeg', 0.78);
  } catch {
    return null;
  }
}

/* ---------- definizione dei 12 strumenti ---------- */
const TOOLS = {
  merge: {
    title: 'Unisci PDF',
    desc: 'Combina più documenti PDF in un unico file nell\'ordine che preferisci.',
    accept: 'application/pdf,.pdf',
    hint: 'Seleziona due o più file .pdf (puoi riordinarli dopo il caricamento)',
    mode: 'order',
    defaultOutName: 'documento-unito',
    actionLabel: 'Unisci PDF',
    options: []
  },

  split: {
    title: 'Dividi PDF',
    desc: 'Separa tutte le pagine di un PDF oppure estrai intervalli personalizzati.',
    accept: 'application/pdf,.pdf',
    hint: 'File .pdf, anche più di uno',
    options: [
      {
        id: 'mode', label: 'Modalità divisione', type: 'select', value: 'all',
        options: [
          ['all', 'Ogni pagina in un PDF singolo (ZIP)'],
          ['ranges-sep', 'Intervalli in PDF separati (ZIP)'],
          ['ranges-one', 'Estrai intervalli in un unico PDF'],
          ['every', 'Dividi ogni N pagine (ZIP)']
        ]
      },
      { id: 'ranges', label: 'Intervalli pagine (es. 1-3, 5, 8-10)', type: 'text', placeholder: 'Usato per le modalità a intervalli' },
      { id: 'every', label: 'Pagine per blocco (N)', type: 'number', min: 1, max: 500, value: 2 }
    ],
    async run(file, o) {
      const { PDFDocument } = getPdfLib();
      const src = await PDFDocument.load(await file.arrayBuffer());
      const total = src.getPageCount();
      if (!total) throw new Error('Il PDF non contiene pagine');
      const mode = o.mode();

      if (mode === 'ranges-one') {
        const groups = parseRangeGroups(o.ranges() || ('1-' + total), total);
        const indices = groups.flatMap((g) => g.pages);
        const out = await PDFDocument.create();
        (await out.copyPages(src, indices)).forEach((p) => out.addPage(p));
        const bytes = await out.save();
        return {
          blob: new Blob([bytes], { type: 'application/pdf' }),
          ext: 'pdf',
          suffix: '-estratto',
          info: indices.length + ' di ' + total + ' pagine'
        };
      }

      let groups;
      if (mode === 'all') {
        groups = Array.from({ length: total }, (_, i) => ({ label: 'pag-' + String(i + 1).padStart(2, '0'), pages: [i] }));
      } else if (mode === 'every') {
        const step = Math.max(1, parseInt(o.every(), 10) || 1);
        groups = [];
        for (let i = 0; i < total; i += step) {
          const end = Math.min(total, i + step);
          const pages = [];
          for (let p = i; p < end; p++) pages.push(p);
          groups.push({ label: 'pag-' + (i + 1) + '-' + end, pages });
        }
      } else {
        if (!String(o.ranges() || '').trim()) throw new Error('Inserisci gli intervalli da separare (es. 1-3, 4-6)');
        groups = parseRangeGroups(o.ranges(), total);
      }

      const parts = [];
      const base = baseName(file.name);
      for (const g of groups) {
        const out = await PDFDocument.create();
        (await out.copyPages(src, g.pages)).forEach((p) => out.addPage(p));
        parts.push({ name: base + '-' + g.label + '.pdf', blob: new Blob([await out.save()], { type: 'application/pdf' }) });
      }
      if (parts.length === 1) {
        return { blob: parts[0].blob, ext: 'pdf', suffix: '-' + groups[0].label, info: '1 documento' };
      }
      return {
        blob: await makeZip(parts),
        ext: 'zip',
        suffix: '-diviso',
        info: parts.length + ' PDF nello ZIP'
      };
    }
  },

  rotate: {
    title: 'Ruota PDF',
    desc: 'Ruota tutte o singole pagine del PDF di 90°, 180° o 270° senza perdita di qualità.',
    accept: 'application/pdf,.pdf',
    hint: 'Seleziona un file .pdf per visualizzare e ruotare le pagine',
    mode: 'pages',
    options: []
  },

  organize: {
    title: 'Organizza pagine',
    desc: 'Riordina trascinando le miniature, ruota, duplica o elimina pagine dal PDF.',
    accept: 'application/pdf,.pdf',
    hint: 'Seleziona un file .pdf per gestire le singole pagine',
    mode: 'pages',
    options: []
  },

  'pdf-img': {
    title: 'Da PDF a immagine',
    desc: 'Converti le pagine di un PDF in immagini JPG o PNG nitide.',
    accept: 'application/pdf,.pdf',
    hint: 'File .pdf, anche più di uno',
    options: [
      { id: 'fmt', label: 'Formato immagine', type: 'select', value: 'image/jpeg', options: [['image/jpeg', 'JPG (più leggero)'], ['image/png', 'PNG (senza perdita)']] },
      { id: 'scale', label: 'Risoluzione', type: 'select', value: '2', options: [['1.5', 'Media (~110 DPI)'], ['2', 'Alta (~150 DPI, consigliata)'], ['3', 'Molto alta (~220 DPI)']] },
      { id: 'q', label: 'Qualità JPG', type: 'range', min: 60, max: 100, value: 90, format: pct },
      { id: 'ranges', label: 'Pagine (vuoto = tutte, es. 1-4, 7)', type: 'text', placeholder: 'Tutte le pagine' }
    ],
    async run(file, o, row) {
      const doc = await openPdfJs(file);
      try {
        const total = doc.numPages;
        const spec = String(o.ranges() || '').trim();
        const pageNums = spec
          ? parseRangeGroups(spec, total).flatMap((g) => g.pages.map((i) => i + 1))
          : Array.from({ length: total }, (_, i) => i + 1);
        const type = o.fmt();
        const ext = type === 'image/png' ? 'png' : 'jpg';
        const scale = Number(o.scale()) || 2;
        const q = o.q() / 100;
        const base = baseName(file.name);
        const outFiles = [];
        let firstBlob = null;

        for (let i = 0; i < pageNums.length; i++) {
          const p = pageNums[i];
          const c = await renderPageToCanvas(doc, p, scale);
          const b = await canvasToBlob(c, type, type === 'image/jpeg' ? q : undefined);
          if (!firstBlob) firstBlob = b;
          outFiles.push({ name: base + '-pag-' + String(p).padStart(2, '0') + '.' + ext, blob: b });
          row.progress((i + 1) / pageNums.length);
        }

        if (outFiles.length === 1) {
          return { blob: outFiles[0].blob, ext, suffix: '-pag-' + pageNums[0], info: '1 immagine ' + ext.toUpperCase(), thumbBlob: firstBlob };
        }
        return {
          blob: await makeZip(outFiles),
          ext: 'zip',
          suffix: '-' + ext,
          info: outFiles.length + ' immagini ' + ext.toUpperCase() + ' nello ZIP',
          thumbBlob: firstBlob
        };
      } finally {
        await doc.destroy();
      }
    }
  },

  'img-pdf': {
    title: 'Da immagine a PDF',
    desc: 'Converti e impagina foto JPG, PNG e WebP in un unico documento PDF.',
    accept: 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp',
    hint: 'Seleziona una o più immagini JPG, PNG o WebP (riordinabili)',
    stepTitle: 'Carica le immagini',
    mode: 'order',
    defaultOutName: 'immagini',
    actionLabel: 'Crea PDF',
    options: [
      { id: 'size', label: 'Formato foglio', type: 'select', value: 'a4', options: [['a4', 'A4 (210 × 297 mm)'], ['letter', 'Lettera USA'], ['fit', 'Adatta pagina all\'immagine']] },
      { id: 'orient', label: 'Orientamento', type: 'select', value: 'auto', options: [['auto', 'Automatico per ogni foto'], ['portrait', 'Verticale'], ['landscape', 'Orizzontale']] },
      { id: 'margin', label: 'Margine', type: 'select', value: '24', options: [['0', 'Nessun margine'], ['24', 'Normale'], ['48', 'Ampio']] }
    ]
  },

  watermark: {
    title: 'Filigrana PDF',
    desc: 'Applica una filigrana di testo o un\'immagine (logo/timbro) su tutte le pagine del PDF.',
    accept: 'application/pdf,.pdf',
    hint: 'File .pdf, anche più di uno',
    options: [
      { id: 'kind', label: 'Tipo filigrana', type: 'select', value: 'text', options: [['text', 'Testo'], ['image', 'Immagine (PNG/JPG)']] },
      { id: 'text', label: 'Testo filigrana', type: 'text', value: 'RISERVATO' },
      { id: 'pos', label: 'Posizione', type: 'select', value: 'diag', options: [['diag', 'Diagonale al centro'], ['tile', 'Ripetuta su tutta la pagina'], ['center', 'Orizzontale al centro'], ['br', 'In basso a destra'], ['tr', 'In alto a destra']] },
      { id: 'size', label: 'Dimensione (pt o % larghezza)', type: 'number', min: 10, max: 160, value: 52 },
      { id: 'opacity', label: 'Opacità', type: 'range', min: 5, max: 85, value: 22, format: pct },
      { id: 'color', label: 'Colore testo', type: 'color', value: '#1f5fae' }
    ],
    hasWatermarkImage: true,
    async run(file, o) {
      const { PDFDocument, StandardFonts, rgb, degrees } = getPdfLib();
      const doc = await PDFDocument.load(await file.arrayBuffer());
      const pages = doc.getPages();
      const opacity = o.opacity() / 100;
      const pos = o.pos();
      const sz = Math.max(8, Number(o.size()) || 48);

      if (o.kind() === 'image') {
        const imgInput = $('#wmImageFile');
        const imgFile = imgInput && imgInput.files && imgInput.files[0];
        if (!imgFile) throw new Error('Seleziona un\'immagine PNG o JPG per la filigrana');
        const buf = await imgFile.arrayBuffer();
        const emb = imgFile.type === 'image/png' || imgFile.name.toLowerCase().endsWith('.png')
          ? await doc.embedPng(buf)
          : await doc.embedJpg(buf);
        const ratio = emb.height / emb.width;
        for (const p of pages) {
          const { width, height } = p.getSize();
          const w = width * Math.min(0.95, sz / 100);
          const h = w * ratio;
          if (pos === 'tile') {
            for (let y = h * 0.6; y < height; y += h * 2.2) {
              for (let x = w * 0.3; x < width; x += w * 1.8) {
                p.drawImage(emb, { x, y, width: w, height: h, opacity });
              }
            }
          } else {
            let x = (width - w) / 2, y = (height - h) / 2, rot = degrees(0);
            if (pos === 'br') { x = width - w - 24; y = 24; }
            else if (pos === 'tr') { x = width - w - 24; y = height - h - 24; }
            else if (pos === 'diag') { rot = degrees(35); }
            p.drawImage(emb, { x, y, width: w, height: h, opacity, rotate: rot });
          }
        }
      } else {
        const txt = winAnsiSafe(o.text()).trim();
        if (!txt) throw new Error('Inserisci il testo della filigrana');
        const font = await doc.embedFont(StandardFonts.HelveticaBold);
        const c = hexToRgb01(o.color());
        const color = rgb(c.r, c.g, c.b);
        const tw = font.widthOfTextAtSize(txt, sz);

        for (const p of pages) {
          const { width, height } = p.getSize();
          if (pos === 'tile') {
            const stepX = Math.max(tw + 70, 180), stepY = Math.max(sz * 3.4, 130);
            for (let y = -40; y < height + 80; y += stepY) {
              for (let x = -40; x < width + 80; x += stepX) {
                p.drawText(txt, { x, y, size: sz * 0.65, font, color, opacity, rotate: degrees(35) });
              }
            }
          } else if (pos === 'diag') {
            const rad = 40 * Math.PI / 180;
            const x = (width - tw * Math.cos(rad)) / 2;
            const y = (height - tw * Math.sin(rad)) / 2;
            p.drawText(txt, { x, y, size: sz, font, color, opacity, rotate: degrees(40) });
          } else if (pos === 'center') {
            p.drawText(txt, { x: (width - tw) / 2, y: (height - sz) / 2, size: sz, font, color, opacity });
          } else if (pos === 'br') {
            p.drawText(txt, { x: Math.max(18, width - tw - 24), y: 24, size: sz * 0.5, font, color, opacity });
          } else {
            p.drawText(txt, { x: Math.max(18, width - tw * 0.5 - 24), y: height - sz * 0.5 - 24, size: sz * 0.5, font, color, opacity });
          }
        }
      }

      const bytes = await doc.save();
      return { blob: new Blob([bytes], { type: 'application/pdf' }), ext: 'pdf', suffix: '-filigrana', info: pages.length + ' pagine' };
    }
  },

  pagenums: {
    title: 'Numeri di pagina',
    desc: 'Aggiungi la numerazione alle pagine del PDF scegliendo posizione, formato e margini.',
    accept: 'application/pdf,.pdf',
    hint: 'File .pdf, anche più di uno',
    options: [
      { id: 'pos', label: 'Posizione', type: 'select', value: 'bc', options: [['bc', 'In basso al centro'], ['br', 'In basso a destra'], ['bl', 'In basso a sinistra'], ['tc', 'In alto al centro'], ['tr', 'In alto a destra'], ['tl', 'In alto a sinistra']] },
      { id: 'fmt', label: 'Formato', type: 'select', value: 'n-of-t', options: [['n-of-t', '1 / N'], ['page-it', 'Pagina 1 di N'], ['n', 'Solo numero (1)']] },
      { id: 'size', label: 'Dimensione testo (pt)', type: 'number', min: 7, max: 28, value: 10 },
      { id: 'startAt', label: 'Numero iniziale', type: 'number', min: 1, max: 9999, value: 1 },
      { id: 'skipFirst', label: 'Prima pagina', type: 'select', value: '0', options: [['0', 'Numera anche la prima pagina'], ['1', 'Salta la prima pagina (copertina)']] },
      { id: 'margin', label: 'Margine dal bordo (pt)', type: 'number', min: 10, max: 80, value: 24 }
    ],
    async run(file, o) {
      const { PDFDocument, StandardFonts, rgb } = getPdfLib();
      const doc = await PDFDocument.load(await file.arrayBuffer());
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const pages = doc.getPages();
      const total = pages.length;
      const sz = Math.max(6, Number(o.size()) || 10);
      const startAt = Math.max(1, parseInt(o.startAt(), 10) || 1);
      const skip = Number(o.skipFirst()) === 1 ? 1 : 0;
      const margin = Math.max(8, Number(o.margin()) || 24);
      const pos = o.pos();
      const fmt = o.fmt();
      const totalDisplayed = total - skip + startAt - 1;

      for (let i = skip; i < total; i++) {
        const n = i - skip + startAt;
        const label = fmt === 'n' ? String(n) : (fmt === 'page-it' ? 'Pagina ' + n + ' di ' + totalDisplayed : n + ' / ' + totalDisplayed);
        const p = pages[i];
        const { width, height } = p.getSize();
        const tw = font.widthOfTextAtSize(label, sz);
        const x = pos.endsWith('l') ? margin : (pos.endsWith('r') ? width - tw - margin : (width - tw) / 2);
        const y = pos.startsWith('b') ? margin : height - margin - sz;
        p.drawText(label, { x, y, size: sz, font, color: rgb(0.22, 0.28, 0.35) });
      }
      const bytes = await doc.save();
      return { blob: new Blob([bytes], { type: 'application/pdf' }), ext: 'pdf', suffix: '-numerato', info: (total - skip) + ' pagine numerate' };
    }
  },

  annotate: {
    title: 'Annota PDF',
    desc: 'Disegna a mano libera, evidenzia, traccia rettangoli o frecce e inserisci testo sulle pagine.',
    accept: 'application/pdf,.pdf',
    hint: 'Seleziona un file .pdf per aprirlo nell\'editor di annotazione',
    mode: 'annotate',
    options: []
  },

  protect: {
    title: 'Proteggi PDF',
    desc: 'Cifra il PDF con algoritmo standard AES-256 impostando password di apertura e permessi.',
    accept: 'application/pdf,.pdf',
    hint: 'Imposta la password qui sotto e carica uno o più file .pdf',
    options: [
      { id: 'upw', label: 'Password per aprire il PDF', type: 'password', placeholder: 'Obbligatoria per bloccare l\'apertura' },
      { id: 'opw', label: 'Password permessi (opzionale)', type: 'password', placeholder: 'Lascia vuoto per usare la stessa' },
      { id: 'print', label: 'Permesso di stampa', type: 'select', value: 'full', options: [['full', 'Stampa consentita'], ['low', 'Solo bassa risoluzione'], ['none', 'Stampa disabilitata']] },
      { id: 'modify', label: 'Permesso di modifica', type: 'select', value: 'none', options: [['none', 'Modifica disabilitata'], ['annotate', 'Solo annotazioni e moduli'], ['all', 'Modifica consentita']] }
    ],
    note: 'La cifratura avviene interamente nel browser tramite QPDF WebAssembly (AES a 256 bit). Ricorda di conservare la password.',
    async run(file, o) {
      const upw = o.upw();
      const opw = o.opw() || (upw ? upw + '#flm' : '');
      if (!upw && !o.opw()) throw new Error('Inserisci una password nel campo sopra e premi "Rielabora con le opzioni attuali"');
      const inBytes = new Uint8Array(await file.arrayBuffer());
      const outBytes = await runQpdf(inBytes, (inp, out) => [
        '--encrypt', upw, opw, '256',
        '--print=' + o.print(),
        '--modify=' + o.modify(),
        '--', inp, out
      ]);
      return { blob: new Blob([outBytes], { type: 'application/pdf' }), ext: 'pdf', suffix: '-protetto', info: 'AES-256' };
    }
  },

  unlock: {
    title: 'Sblocca PDF',
    desc: 'Rimuovi la password di apertura o le restrizioni da un PDF di cui conosci la password.',
    accept: 'application/pdf,.pdf',
    hint: 'Inserisci la password del PDF e seleziona il file',
    options: [
      { id: 'pw', label: 'Password attuale del PDF', type: 'password', placeholder: 'Lascia vuoto se ha solo restrizioni di stampa/modifica' }
    ],
    note: 'Se il PDF ha solo restrizioni di stampa/copia senza password di apertura, lascia pure il campo vuoto.',
    async run(file, o) {
      const pw = o.pw() || '';
      const inBytes = new Uint8Array(await file.arrayBuffer());
      const outBytes = await runQpdf(inBytes, (inp, out) => ['--password=' + pw, '--decrypt', inp, out]);
      return { blob: new Blob([outBytes], { type: 'application/pdf' }), ext: 'pdf', suffix: '-sbloccato', info: 'password rimossa' };
    }
  },

  compress: {
    title: 'Comprimi PDF',
    desc: 'Riduci le dimensioni del PDF ottimizzando i flussi senza perdita oppure ricomprimendo le scansioni.',
    accept: 'application/pdf,.pdf',
    hint: 'File .pdf, anche più di uno',
    options: [
      {
        id: 'mode', label: 'Metodo di compressione', type: 'select', value: 'lossless',
        options: [
          ['lossless', 'Senza perdita (mantiene testo selezionabile e vettori)'],
          ['balanced', 'Scansioni — 150 DPI (forte riduzione peso)'],
          ['strong', 'Scansioni — 110 DPI (massima compressione)']
        ]
      },
      { id: 'q', label: 'Qualità immagini (solo modalità Scansioni)', type: 'range', min: 45, max: 90, value: 72, format: pct }
    ],
    note: 'Usa "Senza perdita" per documenti nativi con testo selezionabile; usa "Scansioni" per PDF fotografici molto pesanti (le pagine vengono convertite in immagini compresse).',
    async run(file, o, row) {
      const inBytes = new Uint8Array(await file.arrayBuffer());
      const mode = o.mode();

      if (mode === 'lossless') {
        const opt = await runQpdf(inBytes, (inp, out) => [
          '--stream-data=compress',
          '--object-streams=generate',
          '--recompress-flate',
          '--compression-level=9',
          inp, out
        ]);
        if (opt.byteLength >= file.size) {
          return { blob: file, ext: 'pdf', keepName: true, info: 'già ottimizzato senza perdita' };
        }
        return { blob: new Blob([opt], { type: 'application/pdf' }), ext: 'pdf', suffix: '-compresso', info: savingText(file.size, opt.byteLength) };
      }

      const dpi = mode === 'strong' ? 110 : 150;
      const scale = dpi / 72;
      const q = o.q() / 100;
      const pdfJsDoc = await openPdfJs(inBytes);
      try {
        const { PDFDocument } = getPdfLib();
        const outDoc = await PDFDocument.create();
        const total = pdfJsDoc.numPages;
        for (let p = 1; p <= total; p++) {
          const page = await pdfJsDoc.getPage(p);
          const vp1 = page.getViewport({ scale: 1 });
          const c = await renderPageToCanvas(pdfJsDoc, p, scale);
          const jpgBlob = await canvasToBlob(c, 'image/jpeg', q);
          const jpgEmb = await outDoc.embedJpg(await jpgBlob.arrayBuffer());
          const outPage = outDoc.addPage([vp1.width, vp1.height]);
          outPage.drawImage(jpgEmb, { x: 0, y: 0, width: vp1.width, height: vp1.height });
          row.progress(p / total);
        }
        const rawOut = await outDoc.save();
        if (rawOut.byteLength >= file.size) {
          return { blob: file, ext: 'pdf', keepName: true, info: 'l\'originale è già più leggero' };
        }
        return {
          blob: new Blob([rawOut], { type: 'application/pdf' }),
          ext: 'pdf',
          suffix: '-compresso',
          info: savingText(file.size, rawOut.byteLength) + ' · ' + dpi + ' DPI'
        };
      } finally {
        await pdfJsDoc.destroy();
      }
    }
  }
};

/* ---------- inizializzazione interfaccia ---------- */
const params = new URLSearchParams(location.search);
const toolId = TOOLS[params.get('t')] ? params.get('t') : 'merge';
const tool = TOOLS[toolId];

document.title = tool.title + ' · FLMLAB';
$('#toolTitle').textContent = tool.title;
$('#toolDesc').textContent = tool.desc;
$('#acceptHint').textContent = tool.hint;
$('#fileInput').accept = tool.accept;
if (tool.stepTitle) $('#step1Title').textContent = tool.stepTitle;
if (tool.note) { $('#toolNote').textContent = tool.note; $('#toolNote').hidden = false; }

const sw = $('#toolSwitch');
for (const [id, t] of Object.entries(TOOLS)) {
  const a = document.createElement('a');
  a.className = 'chip'; a.href = '?t=' + id; a.textContent = t.title;
  a.setAttribute('aria-pressed', String(id === toolId));
  sw.appendChild(a);
}

const opts = buildOptions($('#options'), tool.options);
if (tool.hasWatermarkImage) {
  const lbl = document.createElement('label');
  lbl.textContent = 'Immagine filigrana (se scelto Immagine)';
  const inp = document.createElement('input');
  inp.type = 'file'; inp.id = 'wmImageFile'; inp.accept = 'image/png,image/jpeg,.png,.jpg,.jpeg';
  lbl.appendChild(inp);
  $('#options').appendChild(lbl);
}

const workspace = $('#workspace');
const list = $('#fileList');
let rows = [];
let busy = false;

function acceptFile(f) {
  const parts = tool.accept.split(',');
  const exts = parts.filter((s) => s.startsWith('.'));
  const name = f.name.toLowerCase();
  return exts.some((e) => name.endsWith(e)) || parts.includes(f.type);
}

function updateSummary() {
  const done = rows.filter((r) => r.state === 'done');
  const before = done.reduce((s, r) => s + r.file.size, 0);
  const after = done.reduce((s, r) => s + r.result.blob.size, 0);
  $('#zipBtn').disabled = done.length < 1;
  $('#zipBtn').textContent = done.length > 1 ? 'Scarica tutto (ZIP)' : 'Scarica file';
  $('#summary').textContent = done.length ? done.length + ' di ' + rows.length + ' pronti · ' + fmtBytes(before) + ' → ' + fmtBytes(after) : '';
}

async function pushResultCard({ origFile, blob, name, info, thumbBlob }) {
  $('#resultsPanel').classList.remove('hidden');
  const row = new FileRow(list, origFile);
  row.done(blob, name, info);
  row.state = 'done';
  rows.push(row);
  updateSummary();

  if (thumbBlob) {
    row.thumbUrl = URL.createObjectURL(thumbBlob);
    row.setThumb(row.thumbUrl);
  } else if (blob.type === 'application/pdf') {
    const thumb = await pdfFirstPageThumb(blob);
    if (thumb) row.setThumb(thumb);
  }
}

/* ---------- Modalità 1: Lista file riordinabile (merge, img-pdf) ---------- */
let stagedFiles = [];
function initOrderWorkspace() {
  $('#redoBtn').classList.add('hidden');
  workspace.innerHTML =
    '<div class="order-head">' +
      '<b id="orderCount">0 elementi selezionati</b>' +
      '<div class="annot-tools">' +
        '<input type="text" id="outFileName" value="' + tool.defaultOutName + '" placeholder="Nome file" aria-label="Nome file di uscita">' +
        '<button type="button" class="btn secondary small" id="orderClearBtn">Svuota elenco</button>' +
        '<button type="button" class="btn primary small" id="orderRunBtn">' + tool.actionLabel + '</button>' +
      '</div>' +
    '</div>' +
    '<ul class="order-list" id="orderList"></ul>';

  const ul = workspace.querySelector('#orderList');
  let dragIdx = null;

  function renderList() {
    workspace.classList.toggle('hidden', stagedFiles.length === 0);
    workspace.querySelector('#orderCount').textContent = stagedFiles.length + (stagedFiles.length === 1 ? ' file nell\'ordine di unione' : ' file nell\'ordine di unione');
    ul.innerHTML = '';
    stagedFiles.forEach((item, i) => {
      const li = document.createElement('li');
      li.className = 'order-item';
      li.draggable = true;
      li.innerHTML =
        '<span class="order-idx">' + (i + 1) + '</span>' +
        '<div class="order-thumb">' + (item.thumb ? '' : 'PDF') + '</div>' +
        '<div class="order-info"><div></div><small></small></div>' +
        '<div class="icon-btns">' +
          '<button type="button" class="icon-btn" data-act="up" title="Sposta su"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="icon-btn" data-act="down" title="Sposta giù"' + (i === stagedFiles.length - 1 ? ' disabled' : '') + '>↓</button>' +
          '<button type="button" class="icon-btn danger" data-act="del" title="Rimuovi">✕</button>' +
        '</div>';
      if (item.thumb) {
        const img = document.createElement('img');
        img.alt = ''; img.src = item.thumb;
        li.querySelector('.order-thumb').appendChild(img);
      }
      li.querySelector('.order-info div').textContent = item.file.name;
      li.querySelector('.order-info small').textContent = item.meta || fmtBytes(item.file.size);

      li.addEventListener('dragstart', () => { dragIdx = i; li.classList.add('dragging'); });
      li.addEventListener('dragend', () => { dragIdx = null; li.classList.remove('dragging'); });
      li.addEventListener('dragover', (e) => e.preventDefault());
      li.addEventListener('drop', (e) => {
        e.preventDefault();
        if (dragIdx == null || dragIdx === i) return;
        const [moved] = stagedFiles.splice(dragIdx, 1);
        stagedFiles.splice(i, 0, moved);
        renderList();
      });

      li.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        const act = b.dataset.act;
        if (act === 'up' && i > 0) [stagedFiles[i - 1], stagedFiles[i]] = [stagedFiles[i], stagedFiles[i - 1]];
        else if (act === 'down' && i < stagedFiles.length - 1) [stagedFiles[i + 1], stagedFiles[i]] = [stagedFiles[i], stagedFiles[i + 1]];
        else if (act === 'del') {
          if (item.revoke) URL.revokeObjectURL(item.thumb);
          stagedFiles.splice(i, 1);
        }
        renderList();
      }));
      ul.appendChild(li);
    });
  }

  workspace.querySelector('#orderClearBtn').addEventListener('click', () => {
    stagedFiles.forEach((it) => it.revoke && URL.revokeObjectURL(it.thumb));
    stagedFiles = [];
    renderList();
  });

  workspace.querySelector('#orderRunBtn').addEventListener('click', async () => {
    if (!stagedFiles.length) return toast('Aggiungi almeno un file');
    if (toolId === 'merge' && stagedFiles.length < 2) return toast('Aggiungi almeno 2 PDF da unire');
    const btn = workspace.querySelector('#orderRunBtn');
    btn.disabled = true;
    try {
      const { PDFDocument } = getPdfLib();
      const outDoc = await PDFDocument.create();
      let totalSize = 0;

      if (toolId === 'merge') {
        let totalPages = 0;
        for (const it of stagedFiles) {
          totalSize += it.file.size;
          const src = await PDFDocument.load(await it.file.arrayBuffer());
          const copied = await outDoc.copyPages(src, src.getPageIndices());
          copied.forEach((p) => outDoc.addPage(p));
          totalPages += copied.length;
        }
        const outBytes = await outDoc.save();
        const outName = (workspace.querySelector('#outFileName').value.trim() || 'documento-unito').replace(/\.pdf$/i, '') + '.pdf';
        await pushResultCard({
          origFile: { name: stagedFiles.length + ' file PDF', size: totalSize },
          blob: new Blob([outBytes], { type: 'application/pdf' }),
          name: outName,
          info: totalPages + ' pagine totali'
        });
      } else {
        // img-pdf
        const sizeOpt = opts.size();
        const orientOpt = opts.orient();
        const margin = Number(opts.margin()) || 0;

        for (const it of stagedFiles) {
          totalSize += it.file.size;
          const f = it.file;
          let emb, iw, ih;
          if (f.type === 'image/jpeg' || /\.jpe?g$/i.test(f.name)) {
            emb = await outDoc.embedJpg(await f.arrayBuffer());
            iw = emb.width; ih = emb.height;
          } else if (f.type === 'image/png' || /\.png$/i.test(f.name)) {
            emb = await outDoc.embedPng(await f.arrayBuffer());
            iw = emb.width; ih = emb.height;
          } else {
            const bmp = await loadRasterImage(f);
            iw = bmp.naturalWidth || bmp.width;
            ih = bmp.naturalHeight || bmp.height;
            const c = document.createElement('canvas'); c.width = iw; c.height = ih;
            c.getContext('2d').drawImage(bmp, 0, 0);
            const png = await canvasToBlob(c, 'image/png');
            emb = await outDoc.embedPng(await png.arrayBuffer());
          }

          let pw, ph;
          if (sizeOpt === 'fit') {
            pw = iw + margin * 2;
            ph = ih + margin * 2;
          } else {
            const baseDim = sizeOpt === 'letter' ? [612, 792] : [595.28, 841.89];
            const land = orientOpt === 'landscape' || (orientOpt === 'auto' && iw > ih);
            [pw, ph] = land ? [baseDim[1], baseDim[0]] : baseDim;
          }
          const page = outDoc.addPage([pw, ph]);
          const availW = Math.max(10, pw - margin * 2), availH = Math.max(10, ph - margin * 2);
          const ratio = Math.min(availW / iw, availH / ih);
          const dw = iw * ratio, dh = ih * ratio;
          page.drawImage(emb, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
        }

        const outBytes = await outDoc.save();
        const outName = (workspace.querySelector('#outFileName').value.trim() || 'immagini').replace(/\.pdf$/i, '') + '.pdf';
        await pushResultCard({
          origFile: { name: stagedFiles.length + ' immagini', size: totalSize },
          blob: new Blob([outBytes], { type: 'application/pdf' }),
          name: outName,
          info: stagedFiles.length + (stagedFiles.length === 1 ? ' pagina' : ' pagine')
        });
      }
    } catch (e) {
      toast('Errore: ' + (e.message || e));
      console.error(e);
    } finally {
      btn.disabled = false;
    }
  });

  return async function addStaged(files) {
    for (const f of files) {
      const entry = { file: f, thumb: null, revoke: false, meta: fmtBytes(f.size) };
      if (toolId === 'img-pdf') {
        entry.thumb = URL.createObjectURL(f);
        entry.revoke = true;
      } else {
        try {
          const { PDFDocument } = getPdfLib();
          const d = await PDFDocument.load(await f.arrayBuffer());
          entry.meta = d.getPageCount() + ' pag. · ' + fmtBytes(f.size);
        } catch { /* ignore */ }
        pdfFirstPageThumb(f).then((u) => { if (u) { entry.thumb = u; renderList(); } });
      }
      stagedFiles.push(entry);
    }
    renderList();
  };
}

/* ---------- Modalità 2: Griglia miniature pagine (rotate, organize) ---------- */
function initPagesWorkspace() {
  $('#fileInput').multiple = false;
  $('#redoBtn').classList.add('hidden');
  let srcBytes = null;
  let srcFile = null;
  let pageItems = []; // [{ origIdx, rot, thumbCanvas }]
  let dragIdx = null;

  workspace.innerHTML =
    '<div class="page-toolbar">' +
      '<div class="group">' +
        '<button type="button" class="btn secondary small" id="pgRotR">↻ Tutte +90°</button>' +
        '<button type="button" class="btn secondary small" id="pgRotL">↺ Tutte −90°</button>' +
        '<button type="button" class="btn secondary small" id="pgRot180">Tutte 180°</button>' +
        '<button type="button" class="btn ghost small" id="pgReset">Ripristina</button>' +
      '</div>' +
      '<div class="group">' +
        '<span class="hint" id="pgInfo"></span>' +
        '<button type="button" class="btn primary small" id="pgExport">Esporta PDF</button>' +
      '</div>' +
    '</div>' +
    '<div class="page-grid" id="pageGrid"></div>';

  const grid = workspace.querySelector('#pageGrid');
  const isOrganize = toolId === 'organize';

  function renderGrid() {
    grid.innerHTML = '';
    workspace.querySelector('#pgInfo').textContent = srcFile ? (srcFile.name + ' · ' + pageItems.length + ' pagine') : '';
    pageItems.forEach((it, idx) => {
      const card = document.createElement('div');
      card.className = 'page-card';
      if (isOrganize) card.draggable = true;

      const stage = document.createElement('div');
      stage.className = 'page-stage';
      const badge = document.createElement('span');
      badge.className = 'page-badge';
      badge.textContent = isOrganize ? (idx + 1) + ' (orig. ' + (it.origIdx + 1) + ')' : 'Pag. ' + (it.origIdx + 1);
      stage.appendChild(badge);

      if (it.rot) {
        const rb = document.createElement('span');
        rb.className = 'rot-badge';
        rb.textContent = '+' + it.rot + '°';
        stage.appendChild(rb);
      }
      if (it.canvas) {
        it.canvas.className = 'rot-' + it.rot;
        stage.appendChild(it.canvas);
      }
      stage.addEventListener('click', () => {
        it.rot = (it.rot + 90) % 360;
        renderGrid();
      });

      const btns = document.createElement('div');
      btns.className = 'icon-btns';
      if (isOrganize) {
        btns.innerHTML =
          '<button type="button" class="icon-btn" data-a="left" title="Sposta prima"' + (idx === 0 ? ' disabled' : '') + '>←</button>' +
          '<button type="button" class="icon-btn" data-a="right" title="Sposta dopo"' + (idx === pageItems.length - 1 ? ' disabled' : '') + '>→</button>' +
          '<button type="button" class="icon-btn" data-a="rot" title="Ruota +90°">↻</button>' +
          '<button type="button" class="icon-btn" data-a="dup" title="Duplica pagina">⧉</button>' +
          '<button type="button" class="icon-btn danger" data-a="del" title="Rimuovi pagina"' + (pageItems.length <= 1 ? ' disabled' : '') + '>✕</button>';
      } else {
        btns.innerHTML =
          '<button type="button" class="icon-btn" data-a="rotL" title="Ruota −90°">↺</button>' +
          '<button type="button" class="icon-btn" data-a="rot" title="Ruota +90°">↻</button>';
      }

      btns.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        const a = b.dataset.a;
        if (a === 'rot') it.rot = (it.rot + 90) % 360;
        else if (a === 'rotL') it.rot = (it.rot + 270) % 360;
        else if (a === 'left' && idx > 0) [pageItems[idx - 1], pageItems[idx]] = [pageItems[idx], pageItems[idx - 1]];
        else if (a === 'right' && idx < pageItems.length - 1) [pageItems[idx + 1], pageItems[idx]] = [pageItems[idx], pageItems[idx + 1]];
        else if (a === 'dup') {
          const cloneCanvas = document.createElement('canvas');
          if (it.canvas) {
            cloneCanvas.width = it.canvas.width; cloneCanvas.height = it.canvas.height;
            cloneCanvas.getContext('2d').drawImage(it.canvas, 0, 0);
          }
          pageItems.splice(idx + 1, 0, { origIdx: it.origIdx, rot: it.rot, canvas: cloneCanvas });
        } else if (a === 'del' && pageItems.length > 1) {
          pageItems.splice(idx, 1);
        }
        renderGrid();
      }));

      if (isOrganize) {
        card.addEventListener('dragstart', () => { dragIdx = idx; card.classList.add('dragging'); });
        card.addEventListener('dragend', () => { dragIdx = null; card.classList.remove('dragging'); });
        card.addEventListener('dragover', (e) => e.preventDefault());
        card.addEventListener('drop', (e) => {
          e.preventDefault();
          if (dragIdx == null || dragIdx === idx) return;
          const [moved] = pageItems.splice(dragIdx, 1);
          pageItems.splice(idx, 0, moved);
          renderGrid();
        });
      }

      card.append(stage, btns);
      grid.appendChild(card);
    });
  }

  let initialSnap = [];
  workspace.querySelector('#pgRotR').addEventListener('click', () => { pageItems.forEach((p) => { p.rot = (p.rot + 90) % 360; }); renderGrid(); });
  workspace.querySelector('#pgRotL').addEventListener('click', () => { pageItems.forEach((p) => { p.rot = (p.rot + 270) % 360; }); renderGrid(); });
  workspace.querySelector('#pgRot180').addEventListener('click', () => { pageItems.forEach((p) => { p.rot = (p.rot + 180) % 360; }); renderGrid(); });
  workspace.querySelector('#pgReset').addEventListener('click', () => {
    pageItems = initialSnap.map((s) => ({ origIdx: s.origIdx, rot: 0, canvas: s.canvas }));
    renderGrid();
  });

  workspace.querySelector('#pgExport').addEventListener('click', async () => {
    if (!srcBytes || !pageItems.length) return;
    const btn = workspace.querySelector('#pgExport');
    btn.disabled = true;
    try {
      const { PDFDocument, degrees } = getPdfLib();
      const srcDoc = await PDFDocument.load(srcBytes);
      const outDoc = await PDFDocument.create();
      const copied = await outDoc.copyPages(srcDoc, pageItems.map((p) => p.origIdx));
      copied.forEach((page, i) => {
        const cur = page.getRotation().angle || 0;
        const add = pageItems[i].rot || 0;
        if (add) page.setRotation(degrees((cur + add) % 360));
        outDoc.addPage(page);
      });
      const outBytes = await outDoc.save();
      await pushResultCard({
        origFile: srcFile,
        blob: new Blob([outBytes], { type: 'application/pdf' }),
        name: baseName(srcFile.name) + (isOrganize ? '-organizzato.pdf' : '-ruotato.pdf'),
        info: pageItems.length + ' pagine'
      });
    } catch (e) {
      toast('Errore esportazione: ' + (e.message || e));
    } finally {
      btn.disabled = false;
    }
  });

  return async function loadPagesFile(file) {
    srcFile = file;
    srcBytes = new Uint8Array(await file.arrayBuffer());
    const pdfJsDoc = await openPdfJs(srcBytes);
    const total = pdfJsDoc.numPages;
    pageItems = Array.from({ length: total }, (_, i) => ({ origIdx: i, rot: 0, canvas: document.createElement('canvas') }));
    initialSnap = pageItems.map((p) => ({ ...p }));
    workspace.classList.remove('hidden');
    renderGrid();

    for (let i = 0; i < total; i++) {
      await renderPageToCanvas(pdfJsDoc, i + 1, 0.34, pageItems[i].canvas);
    }
    await pdfJsDoc.destroy();
  };
}

/* ---------- Modalità 3: Coda batch diretta ---------- */
async function processQueue() {
  if (busy) return;
  busy = true;
  let row;
  while ((row = rows.find((r) => r.state === 'queued'))) {
    row.state = 'working';
    row.setMeta(fmtBytes(row.file.size) + ' · elaborazione…');
    row.progress(0.2);
    try {
      const r = await tool.run(row.file, opts, row);
      const name = r.keepName ? row.file.name : baseName(row.file.name) + (r.suffix || '') + '.' + r.ext;
      row.done(r.blob, name, r.info);
      if (r.thumbBlob) {
        if (row.thumbUrl) URL.revokeObjectURL(row.thumbUrl);
        row.thumbUrl = URL.createObjectURL(r.thumbBlob);
        row.setThumb(row.thumbUrl);
      } else if (r.blob.type === 'application/pdf') {
        const th = await pdfFirstPageThumb(r.blob);
        if (th) row.setThumb(th);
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

/* ---------- collegamento dropzone e pulsanti ---------- */
let customHandler = null;
if (tool.mode === 'order') customHandler = initOrderWorkspace();
else if (tool.mode === 'pages') customHandler = initPagesWorkspace();
else if (tool.mode === 'annotate') {
  $('#fileInput').multiple = false;
  $('#redoBtn').classList.add('hidden');
  const annot = createAnnotateWorkspace(workspace, pushResultCard);
  customHandler = (files) => annot.loadFile(files[0]);
}

async function addFiles(files) {
  const ok = files.filter(acceptFile);
  if (ok.length < files.length) toast((files.length - ok.length) + ' file ignorati: formato non previsto per questo strumento');
  if (!ok.length) return;
  if (customHandler) {
    try { await customHandler(tool.mode === 'order' ? ok : [ok[0]]); }
    catch (e) { toast('Impossibile aprire il PDF: ' + (e.message || e)); console.error(e); }
    return;
  }
  $('#resultsPanel').classList.remove('hidden');
  for (const f of ok) {
    const r = new FileRow(list, f);
    r.state = 'queued';
    rows.push(r);
  }
  processQueue();
}

setupDropzone($('#drop'), $('#fileInput'), addFiles);

// Invio nei campi password/testo avvia subito la rielaborazione se ci sono file caricati
$('#options').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && rows.length && !busy) {
    e.preventDefault();
    $('#redoBtn').click();
  }
});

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
  if (!done.length) return;
  if (done.length === 1) return downloadBlob(done[0].result.blob, done[0].result.name);
  $('#zipBtn').disabled = true;
  try {
    downloadBlob(await makeZip(done.map((r) => r.result)), 'flmlab-pdf-' + toolId + '.zip');
  } finally { $('#zipBtn').disabled = false; }
});

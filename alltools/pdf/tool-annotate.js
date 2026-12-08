/* FLMLAB — editor interattivo "Annota PDF" (100% locale) */
import { fmtBytes, baseName, toast } from '../../assets/tools-common.js';
import { openPdfJs, renderPageToCanvas, getPdfLib, canvasToBlob } from './pdf-helpers.js';

export function createAnnotateWorkspace(container, onExportReady) {
  let pdfBytes = null;
  let pdfJsDoc = null;
  let fileName = 'documento.pdf';
  let fileSize = 0;
  let pageNum = 1;
  let pageCount = 0;
  let activeTool = 'pen';
  let strokesByPage = {}; // { [pageNum]: Array<Stroke> }
  let drawing = null;

  container.innerHTML =
    '<div class="annot-bar">' +
      '<div class="annot-tools" role="toolbar" aria-label="Strumenti di annotazione">' +
        '<button type="button" class="tool-pill" data-t="pen" aria-pressed="true">Pennarello</button>' +
        '<button type="button" class="tool-pill" data-t="highlight" aria-pressed="false">Evidenziatore</button>' +
        '<button type="button" class="tool-pill" data-t="rect" aria-pressed="false">Rettangolo</button>' +
        '<button type="button" class="tool-pill" data-t="arrow" aria-pressed="false">Freccia</button>' +
        '<button type="button" class="tool-pill" data-t="text" aria-pressed="false">Testo</button>' +
        '<input type="color" id="annColor" value="#d92b2b" title="Colore">' +
        '<select id="annSize" title="Spessore / dimensione">' +
          '<option value="small">Sottile</option>' +
          '<option value="med" selected>Medio</option>' +
          '<option value="large">Grande</option>' +
        '</select>' +
        '<button type="button" class="icon-btn" id="annUndo" title="Annulla ultimo tratto">↶ Annulla</button>' +
        '<button type="button" class="icon-btn danger" id="annClear" title="Pulisci annotazioni pagina">Pulisci</button>' +
      '</div>' +
      '<div class="annot-tools">' +
        '<button type="button" class="icon-btn" id="annPrev">‹</button>' +
        '<span class="hint" id="annPageLbl">Pagina 1 / 1</span>' +
        '<button type="button" class="icon-btn" id="annNext">›</button>' +
        '<button type="button" class="btn primary small" id="annSave">Salva PDF annotato</button>' +
      '</div>' +
    '</div>' +
    '<div class="annot-bar hidden" id="annTextBar">' +
      '<input type="text" id="annTextInput" placeholder="Scrivi il testo da inserire nel punto cliccato e premi Invio…">' +
      '<div class="annot-tools">' +
        '<button type="button" class="btn primary small" id="annTextOk">Inserisci</button>' +
        '<button type="button" class="btn secondary small" id="annTextCancel">Annulla</button>' +
      '</div>' +
    '</div>' +
    '<div class="annot-stage-wrap">' +
      '<div class="annot-stage" id="annStage">' +
        '<canvas id="annPdfCanvas"></canvas>' +
        '<canvas id="annInkCanvas" class="ink-layer"></canvas>' +
      '</div>' +
    '</div>';

  const pdfCanvas = container.querySelector('#annPdfCanvas');
  const inkCanvas = container.querySelector('#annInkCanvas');
  const inkCtx = inkCanvas.getContext('2d');
  const colorEl = container.querySelector('#annColor');
  const sizeEl = container.querySelector('#annSize');
  const pageLbl = container.querySelector('#annPageLbl');
  const textBar = container.querySelector('#annTextBar');
  const textInput = container.querySelector('#annTextInput');
  let pendingTextPos = null;

  container.querySelectorAll('.tool-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTool = btn.dataset.t;
      container.querySelectorAll('.tool-pill').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      if (activeTool === 'highlight' && colorEl.value === '#d92b2b') colorEl.value = '#f5c400';
      textBar.classList.add('hidden');
    });
  });

  function sizeFactor(kind, sizeKey) {
    if (kind === 'highlight') return { small: 0.018, med: 0.028, large: 0.042 }[sizeKey];
    if (kind === 'text') return { small: 0.018, med: 0.025, large: 0.036 }[sizeKey];
    return { small: 0.0025, med: 0.0045, large: 0.008 }[sizeKey];
  }

  function drawStroke(ctx, W, H, s) {
    ctx.save();
    const base = Math.max(W, H);
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1.5, s.size * base);

    if (s.type === 'highlight') {
      ctx.globalAlpha = 0.36;
      ctx.lineCap = 'butt';
    }
    if ((s.type === 'pen' || s.type === 'highlight') && s.pts.length) {
      ctx.beginPath();
      ctx.moveTo(s.pts[0][0] * W, s.pts[0][1] * H);
      for (let i = 1; i < s.pts.length; i++) ctx.lineTo(s.pts[i][0] * W, s.pts[i][1] * H);
      if (s.pts.length === 1) ctx.lineTo(s.pts[0][0] * W + 0.5, s.pts[0][1] * H + 0.5);
      ctx.stroke();
    } else if (s.type === 'rect') {
      const x = Math.min(s.x0, s.x1) * W, y = Math.min(s.y0, s.y1) * H;
      const w = Math.abs(s.x1 - s.x0) * W, h = Math.abs(s.y1 - s.y0) * H;
      ctx.strokeRect(x, y, w, h);
    } else if (s.type === 'arrow') {
      const x0 = s.x0 * W, y0 = s.y0 * H, x1 = s.x1 * W, y1 = s.y1 * H;
      const head = Math.max(10, ctx.lineWidth * 3.4);
      const ang = Math.atan2(y1 - y0, x1 - x0);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - head * Math.cos(ang - Math.PI / 6), y1 - head * Math.sin(ang - Math.PI / 6));
      ctx.lineTo(x1 - head * Math.cos(ang + Math.PI / 6), y1 - head * Math.sin(ang + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
    } else if (s.type === 'text' && s.text) {
      const px = Math.max(11, Math.round(s.size * base));
      ctx.font = '600 ' + px + 'px Inter, ui-sans-serif, system-ui, sans-serif';
      ctx.textBaseline = 'top';
      const lines = s.text.split('\n');
      lines.forEach((ln, idx) => ctx.fillText(ln, s.x * W, s.y * H + idx * px * 1.2));
    }
    ctx.restore();
  }

  function redrawInk(previewStroke = null) {
    const W = inkCanvas.width, H = inkCanvas.height;
    inkCtx.clearRect(0, 0, W, H);
    const list = strokesByPage[pageNum] || [];
    for (const s of list) drawStroke(inkCtx, W, H, s);
    if (previewStroke) drawStroke(inkCtx, W, H, previewStroke);
  }

  async function renderCurrentPage() {
    if (!pdfJsDoc) return;
    await renderPageToCanvas(pdfJsDoc, pageNum, 1.45, pdfCanvas);
    inkCanvas.width = pdfCanvas.width;
    inkCanvas.height = pdfCanvas.height;
    pageLbl.textContent = 'Pagina ' + pageNum + ' / ' + pageCount;
    container.querySelector('#annPrev').disabled = pageNum <= 1;
    container.querySelector('#annNext').disabled = pageNum >= pageCount;
    redrawInk();
  }

  function relPos(e) {
    const r = inkCanvas.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
    ];
  }

  function pushStroke(s) {
    if (!strokesByPage[pageNum]) strokesByPage[pageNum] = [];
    strokesByPage[pageNum].push(s);
    redrawInk();
  }

  inkCanvas.addEventListener('pointerdown', (e) => {
    if (!pdfJsDoc) return;
    const [x, y] = relPos(e);
    if (activeTool === 'text') {
      pendingTextPos = [x, y];
      textBar.classList.remove('hidden');
      textInput.value = '';
      textInput.focus();
      return;
    }
    inkCanvas.setPointerCapture(e.pointerId);
    const color = colorEl.value;
    const size = sizeFactor(activeTool, sizeEl.value);
    if (activeTool === 'pen' || activeTool === 'highlight') {
      drawing = { type: activeTool, color, size, pts: [[x, y]] };
    } else {
      drawing = { type: activeTool, color, size, x0: x, y0: y, x1: x, y1: y };
    }
    redrawInk(drawing);
  });

  inkCanvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const [x, y] = relPos(e);
    if (drawing.pts) drawing.pts.push([x, y]);
    else { drawing.x1 = x; drawing.y1 = y; }
    redrawInk(drawing);
  });

  const finishPointer = () => {
    if (!drawing) return;
    const s = drawing;
    drawing = null;
    pushStroke(s);
  };
  inkCanvas.addEventListener('pointerup', finishPointer);
  inkCanvas.addEventListener('pointercancel', finishPointer);

  function commitText() {
    const val = textInput.value.trim();
    if (val && pendingTextPos) {
      pushStroke({
        type: 'text',
        color: colorEl.value,
        size: sizeFactor('text', sizeEl.value),
        x: pendingTextPos[0],
        y: pendingTextPos[1],
        text: val
      });
    }
    pendingTextPos = null;
    textBar.classList.add('hidden');
  }
  container.querySelector('#annTextOk').addEventListener('click', commitText);
  container.querySelector('#annTextCancel').addEventListener('click', () => { pendingTextPos = null; textBar.classList.add('hidden'); });
  textInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitText(); }
    else if (e.key === 'Escape') { pendingTextPos = null; textBar.classList.add('hidden'); }
  });

  container.querySelector('#annUndo').addEventListener('click', () => {
    const list = strokesByPage[pageNum];
    if (list && list.length) { list.pop(); redrawInk(); }
  });
  container.querySelector('#annClear').addEventListener('click', () => {
    strokesByPage[pageNum] = [];
    redrawInk();
  });
  container.querySelector('#annPrev').addEventListener('click', () => {
    if (pageNum > 1) { pageNum--; renderCurrentPage(); }
  });
  container.querySelector('#annNext').addEventListener('click', () => {
    if (pageNum < pageCount) { pageNum++; renderCurrentPage(); }
  });

  container.querySelector('#annSave').addEventListener('click', async () => {
    if (!pdfBytes) return;
    const btn = container.querySelector('#annSave');
    btn.disabled = true;
    try {
      const { PDFDocument, degrees } = getPdfLib();
      const doc = await PDFDocument.load(pdfBytes);
      const pages = doc.getPages();
      let editedCount = 0;

      for (let i = 0; i < pages.length; i++) {
        const strokes = strokesByPage[i + 1];
        if (!strokes || !strokes.length) continue;
        editedCount++;
        const pJs = await pdfJsDoc.getPage(i + 1);
        const vp = pJs.getViewport({ scale: 2 });
        const ov = document.createElement('canvas');
        ov.width = Math.max(1, Math.round(vp.width));
        ov.height = Math.max(1, Math.round(vp.height));
        const octx = ov.getContext('2d');
        for (const s of strokes) drawStroke(octx, ov.width, ov.height, s);

        const pngBlob = await canvasToBlob(ov, 'image/png');
        const pngImg = await doc.embedPng(await pngBlob.arrayBuffer());
        const page = pages[i];
        const { width, height } = page.getSize();
        const rot = ((page.getRotation().angle % 360) + 360) % 360;
        if (rot === 90) {
          page.drawImage(pngImg, { x: width, y: 0, width: height, height: width, rotate: degrees(90) });
        } else if (rot === 180) {
          page.drawImage(pngImg, { x: width, y: height, width, height, rotate: degrees(180) });
        } else if (rot === 270) {
          page.drawImage(pngImg, { x: 0, y: height, width: height, height: width, rotate: degrees(270) });
        } else {
          page.drawImage(pngImg, { x: 0, y: 0, width, height });
        }
      }

      const outBytes = await doc.save();
      const outBlob = new Blob([outBytes], { type: 'application/pdf' });
      onExportReady({
        origFile: { name: fileName, size: fileSize },
        blob: outBlob,
        name: baseName(fileName) + '-annotato.pdf',
        info: editedCount ? editedCount + (editedCount === 1 ? ' pagina annotata' : ' pagine annotate') : 'nessuna annotazione'
      });
    } catch (e) {
      toast('Errore durante il salvataggio: ' + (e.message || e));
      console.error(e);
    } finally {
      btn.disabled = false;
    }
  });

  return {
    async loadFile(file) {
      if (pdfJsDoc && pdfJsDoc.destroy) { try { await pdfJsDoc.destroy(); } catch { /* ignore */ } }
      fileName = file.name;
      fileSize = file.size;
      pdfBytes = new Uint8Array(await file.arrayBuffer());
      pdfJsDoc = await openPdfJs(pdfBytes);
      pageCount = pdfJsDoc.numPages;
      pageNum = 1;
      strokesByPage = {};
      container.classList.remove('hidden');
      await renderCurrentPage();
      toast('Caricato ' + file.name + ' (' + pageCount + ' pagine, ' + fmtBytes(file.size) + ')');
    }
  };
}

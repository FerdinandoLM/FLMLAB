/* FLMLAB — strumenti video pubblici (solo Compressore video e Taglia video) */
import {
  $, fmtBytes, fmtTime, parseTime, baseName, savingText,
  toast, downloadBlob, makeZip, setupDropzone, FileRow, buildOptions
} from '../assets/tools-common.js';
import {
  Input, Output, Conversion, BlobSource, BufferTarget, ALL_FORMATS,
  Mp4OutputFormat, WebMOutputFormat, MkvOutputFormat, Quality,
  getFirstEncodableVideoCodec, getFirstEncodableAudioCodec
} from '../assets/vendor/mediabunny.min.mjs';

const even = (n) => Math.max(2, Math.round(n) & ~1);

function scaleToMaxH(w, h, maxH) {
  if (!maxH || h <= maxH) return [even(w), even(h)];
  const r = maxH / h;
  return [even(w * r), even(maxH)];
}

async function pickMp4VideoCodec(w, h) {
  const c = await getFirstEncodableVideoCodec(['avc', 'vp9', 'av1'], { width: w, height: h });
  if (!c) throw new Error('Nessun encoder video compatibile con MP4 disponibile in questo browser');
  return c;
}

async function runConversion(file, row, cfg) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const target = new BufferTarget();
    const output = new Output({ format: cfg.format, target });
    const conv = await Conversion.init({
      input,
      output,
      video: cfg.video,
      audio: cfg.audio,
      trim: cfg.trim,
      copy: cfg.copy
    });
    if (!conv.isValid) {
      const reasons = conv.discardedTracks.map((d) => d.reason).join(', ');
      throw new Error('Conversione non supportata per queste tracce' + (reasons ? ' (' + reasons + ')' : ''));
    }
    conv.onProgress = (p) => row.progress(p);
    await conv.execute();
    const mime = await output.getMimeType();
    return new Blob([target.buffer], { type: mime.split(';')[0] || cfg.mime });
  } finally {
    input.dispose();
  }
}

function captureVideoThumb(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      v.removeAttribute('src'); v.load();
      URL.revokeObjectURL(url);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 2500);
    v.addEventListener('error', () => { clearTimeout(timer); finish(null); }, { once: true });
    v.addEventListener('loadeddata', () => {
      v.currentTime = Math.min(0.2, (v.duration || 0) * 0.1);
    }, { once: true });
    v.addEventListener('seeked', () => {
      clearTimeout(timer);
      try {
        const w = 88, h = Math.max(2, Math.round((v.videoHeight || 88) * w / (v.videoWidth || 88)));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(v, 0, 0, w, h);
        finish(c.toDataURL('image/jpeg', 0.78));
      } catch { finish(null); }
    }, { once: true });
    v.src = url;
  });
}

const TOOLS = {
  compress: {
    title: 'Compressore video',
    desc: 'Riduci il peso dei video regolando qualità e risoluzione, privatamente nel browser.',
    accept: 'video/*,.mp4,.mov,.webm,.mkv,.m4v',
    hint: 'MP4, MOV, WebM o MKV, anche più di uno',
    options: [
      { id: 'q', label: 'Compressione', type: 'select', value: 'medium', options: [['low', 'Forte — file molto leggero'], ['medium', 'Bilanciata (consigliata)'], ['high', 'Leggera — alta qualità'], ['very-low', 'Massima compressione']] },
      { id: 'maxH', label: 'Risoluzione massima', type: 'select', value: '720', options: [['0', 'Originale'], ['1080', '1080p (Full HD)'], ['720', '720p (HD)'], ['480', '480p (SD)']] },
      { id: 'audio', label: 'Traccia audio', type: 'select', value: 'keep', options: [['keep', 'Mantieni audio'], ['mute', 'Rimuovi audio']] }
    ],
    async run(file, o, row) {
      const maxH = Number(o.maxH());
      const mute = o.audio() === 'mute';
      const aCodec = mute ? null : await getFirstEncodableAudioCodec(['aac', 'opus', 'mp3']);
      let outDims = '';
      const blob = await runConversion(file, row, {
        format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
        mime: 'video/mp4',
        copy: false,
        video: async (t) => {
          const [w, h] = scaleToMaxH(await t.getDisplayWidth(), await t.getDisplayHeight(), maxH);
          outDims = w + '×' + h;
          return { codec: await pickMp4VideoCodec(w, h), width: w, height: h, quality: new Quality(o.q()), forceTranscode: true };
        },
        audio: mute ? { discard: true } : (aCodec ? { codec: aCodec, quality: new Quality('low'), forceTranscode: true } : { forceTranscode: true })
      });
      return { blob, ext: 'mp4', info: savingText(file.size, blob.size) + (outDims ? ' · ' + outDims : '') };
    }
  },

  trim: {
    title: 'Taglia video',
    desc: 'Estrai un intervallo temporale da un video: senza perdita di default, oppure preciso al fotogramma.',
    accept: 'video/*,.mp4,.mov,.webm,.mkv,.m4v',
    hint: 'Seleziona un video per scegliere inizio e fine nell\'anteprima',
    options: [],
    note: 'In modalità "Senza perdita" il taglio avviene ai fotogrammi chiave più vicini ed è quasi istantaneo; scegli "Preciso al fotogramma" per tagliare al decimo di secondo ricodificando.',
    async run(file, o, row) {
      const start = parseTime($('#trimStart').value);
      const end = parseTime($('#trimEnd').value);
      if (!isFinite(start) || !isFinite(end) || end <= start || start < 0) {
        throw new Error('Inserisci un intervallo valido (Fine maggiore di Inizio)');
      }
      const precise = $('#trimMode').value === 'precise';
      const lower = file.name.toLowerCase();
      let format, ext, mime;
      if (!precise && lower.endsWith('.webm')) {
        format = new WebMOutputFormat(); ext = 'webm'; mime = 'video/webm';
      } else if (!precise && lower.endsWith('.mkv')) {
        format = new MkvOutputFormat(); ext = 'mkv'; mime = 'video/x-matroska';
      } else {
        format = new Mp4OutputFormat({ fastStart: 'in-memory' }); ext = 'mp4'; mime = 'video/mp4';
      }
      const aCodec = precise ? await getFirstEncodableAudioCodec(['aac', 'opus', 'mp3']) : undefined;
      const blob = await runConversion(file, row, {
        format,
        mime,
        trim: { start, end },
        copy: precise ? false : { mode: 'preferred', shiftTolerance: Infinity, boundaryPolicy: 'expand' },
        video: precise ? async (t) => {
          const w = even(await t.getDisplayWidth()), h = even(await t.getDisplayHeight());
          return { codec: await pickMp4VideoCodec(w, h), width: w, height: h, quality: new Quality('high'), forceTranscode: true };
        } : undefined,
        audio: precise ? (aCodec ? { codec: aCodec, forceTranscode: true } : { forceTranscode: true }) : undefined
      });
      return {
        blob,
        ext,
        suffix: '-clip',
        info: fmtTime(start) + ' → ' + fmtTime(end) + (precise ? ' · preciso' : ' · senza perdita')
      };
    }
  }
};

const params = new URLSearchParams(location.search);
const toolId = TOOLS[params.get('t')] ? params.get('t') : 'compress';
const tool = TOOLS[toolId];

document.title = tool.title + ' · FLMLAB';
$('#toolTitle').textContent = tool.title;
$('#toolDesc').textContent = tool.desc;
$('#acceptHint').textContent = tool.hint;
$('#fileInput').accept = tool.accept;
if (toolId === 'trim') {
  $('#fileInput').multiple = false;
  $('#dropLabel').textContent = 'Trascina qui il video da tagliare o fai clic per sceglierlo';
  $('#redoBtn').classList.add('hidden');
}
if (tool.note) { $('#toolNote').textContent = tool.note; $('#toolNote').hidden = false; }
if (typeof VideoEncoder === 'undefined') $('#codecWarn').hidden = false;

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
let trimFile = null;
let trimUrl = null;

function acceptFile(f) {
  if (tool.accept.includes('video/*') && f.type.startsWith('video/')) return true;
  const parts = tool.accept.split(',');
  const exts = parts.filter((s) => s.startsWith('.'));
  const name = f.name.toLowerCase();
  return exts.some((e) => name.endsWith(e)) || parts.includes(f.type);
}

async function processQueue() {
  if (busy) return;
  busy = true;
  let row;
  while ((row = rows.find((r) => r.state === 'queued'))) {
    row.state = 'working';
    row.setMeta(fmtBytes(row.file.size) + ' · elaborazione in corso…');
    row.progress(0.02);
    try {
      const r = await tool.run(row.file, opts, row);
      const name = baseName(row.file.name) + (r.suffix || '') + '.' + r.ext;
      row.done(r.blob, name, r.info);
      const thumb = await captureVideoThumb(r.blob);
      if (thumb) row.setThumb(thumb);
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

function loadTrimPreview(file) {
  trimFile = file;
  if (trimUrl) URL.revokeObjectURL(trimUrl);
  trimUrl = URL.createObjectURL(file);
  const v = $('#trimVideo');
  v.src = trimUrl;
  $('#trimBox').classList.remove('hidden');
  $('#trimStart').value = '0:00,0';
  $('#trimInfo').textContent = file.name + ' (' + fmtBytes(file.size) + ')';
  v.onloadedmetadata = () => {
    if (isFinite(v.duration) && v.duration > 0) {
      $('#trimEnd').value = fmtTime(v.duration);
      $('#trimInfo').textContent = file.name + ' · durata ' + fmtTime(v.duration);
    }
  };
}

function addFiles(files) {
  const ok = files.filter(acceptFile);
  if (ok.length < files.length) toast((files.length - ok.length) + ' file ignorati: formato non previsto per questo strumento');
  if (!ok.length) return;
  if (toolId === 'trim') {
    loadTrimPreview(ok[0]);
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

if (toolId === 'trim') {
  const v = $('#trimVideo');
  $('#setStartBtn').addEventListener('click', () => { $('#trimStart').value = fmtTime(v.currentTime || 0); });
  $('#setEndBtn').addEventListener('click', () => { $('#trimEnd').value = fmtTime(v.currentTime || 0); });
  $('#runTrimBtn').addEventListener('click', () => {
    if (!trimFile) return toast('Carica prima un video');
    if (busy) return toast('Attendi la fine del taglio in corso');
    $('#resultsPanel').classList.remove('hidden');
    const r = new FileRow(list, trimFile);
    r.state = 'queued';
    rows.push(r);
    processQueue();
  });
}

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
    downloadBlob(await makeZip(done.map((r) => r.result)), 'flmlab-' + toolId + '.zip');
  } finally { $('#zipBtn').disabled = false; }
});

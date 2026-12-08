/* FLMLAB — strumenti video (elaborazione locale nel browser con Mediabunny + WebCodecs) */
import {
  $, fmtBytes, fmtTime, parseTime, baseName, savingText,
  toast, downloadBlob, makeZip, setupDropzone, FileRow, buildOptions
} from '../../assets/tools-common.js';
import {
  Input, Output, Conversion, BlobSource, BufferTarget, ALL_FORMATS,
  Mp4OutputFormat, WebMOutputFormat, MkvOutputFormat,
  CanvasSink, CanvasSource, Quality,
  getFirstEncodableVideoCodec, getFirstEncodableAudioCodec
} from '../../assets/vendor/mediabunny.min.mjs';
import { GIFEncoder, quantize, applyPalette } from '../../assets/vendor/gifenc.esm.js';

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

async function pickWebmVideoCodec(w, h) {
  const c = await getFirstEncodableVideoCodec(['vp9', 'vp8', 'av1'], { width: w, height: h });
  if (!c) throw new Error('Nessun encoder video WebM (VP9/VP8/AV1) disponibile in questo browser');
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

const QUALITY_OPTS = [
  ['very-high', 'Molto alta'],
  ['high', 'Alta (consigliata)'],
  ['medium', 'Media'],
  ['low', 'Bassa (file più leggero)']
];

/* ---------- definizione degli 8 strumenti ---------- */
const TOOLS = {
  'mov-mp4': {
    title: 'Da MOV a MP4',
    desc: 'Converti video QuickTime (.mov) in MP4, con remux senza perdita quando i codec lo consentono.',
    accept: '.mov,.qt,video/quicktime',
    hint: 'File .mov (QuickTime / iPhone), anche più di uno',
    options: [
      { id: 'mode', label: 'Modalità', type: 'select', value: 'auto', options: [['auto', 'Senza perdita se possibile (consigliata)'], ['transcode', 'Ricodifica sempre in H.264']] },
      { id: 'q', label: 'Qualità (se ricodificato)', type: 'select', value: 'high', options: QUALITY_OPTS }
    ],
    note: 'Se il file MOV contiene già video H.264/HEVC e audio compatibile, il passaggio a MP4 è istantaneo e senza perdita di qualità.',
    async run(file, o, row) {
      const force = o.mode() === 'transcode';
      const aCodec = force ? await getFirstEncodableAudioCodec(['aac', 'opus', 'mp3']) : undefined;
      const blob = await runConversion(file, row, {
        format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
        mime: 'video/mp4',
        copy: force ? false : { mode: 'preferred', shiftTolerance: Infinity },
        video: force ? async (t) => {
          const w = even(await t.getDisplayWidth()), h = even(await t.getDisplayHeight());
          return { codec: await pickMp4VideoCodec(w, h), width: w, height: h, quality: new Quality(o.q()), forceTranscode: true };
        } : undefined,
        audio: force ? (aCodec ? { codec: aCodec, forceTranscode: true } : { forceTranscode: true }) : undefined
      });
      return { blob, ext: 'mp4', info: force ? 'ricodificato' : savingText(file.size, blob.size) };
    }
  },

  'mkv-mp4': {
    title: 'Da MKV a MP4',
    desc: 'Converti file Matroska (.mkv) in MP4, senza ricodifica quando i codec sono già compatibili.',
    accept: '.mkv,video/x-matroska',
    hint: 'File .mkv, anche più di uno',
    options: [
      { id: 'mode', label: 'Modalità', type: 'select', value: 'auto', options: [['auto', 'Remux senza perdita se possibile'], ['transcode', 'Ricodifica sempre in H.264']] },
      { id: 'q', label: 'Qualità (se ricodificato)', type: 'select', value: 'high', options: QUALITY_OPTS }
    ],
    async run(file, o, row) {
      const force = o.mode() === 'transcode';
      const aCodec = force ? await getFirstEncodableAudioCodec(['aac', 'opus', 'mp3']) : undefined;
      const blob = await runConversion(file, row, {
        format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
        mime: 'video/mp4',
        copy: force ? false : { mode: 'preferred', shiftTolerance: Infinity },
        video: force ? async (t) => {
          const w = even(await t.getDisplayWidth()), h = even(await t.getDisplayHeight());
          return { codec: await pickMp4VideoCodec(w, h), width: w, height: h, quality: new Quality(o.q()), forceTranscode: true };
        } : undefined,
        audio: force ? (aCodec ? { codec: aCodec, forceTranscode: true } : { forceTranscode: true }) : undefined
      });
      return { blob, ext: 'mp4', info: force ? 'ricodificato' : savingText(file.size, blob.size) };
    }
  },

  'webm-mp4': {
    title: 'Da WebM a MP4',
    desc: 'Converti video WebM (VP8/VP9) in MP4 H.264 riproducibile su qualsiasi dispositivo.',
    accept: '.webm,video/webm',
    hint: 'File .webm, anche più di uno',
    options: [
      { id: 'q', label: 'Qualità video', type: 'select', value: 'high', options: QUALITY_OPTS }
    ],
    async run(file, o, row) {
      const aCodec = await getFirstEncodableAudioCodec(['aac', 'mp3', 'opus']);
      const blob = await runConversion(file, row, {
        format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
        mime: 'video/mp4',
        copy: false,
        video: async (t) => {
          const w = even(await t.getDisplayWidth()), h = even(await t.getDisplayHeight());
          return { codec: await pickMp4VideoCodec(w, h), width: w, height: h, quality: new Quality(o.q()), forceTranscode: true };
        },
        audio: aCodec ? { codec: aCodec, forceTranscode: true } : { forceTranscode: true }
      });
      return { blob, ext: 'mp4', info: 'H.264 MP4' };
    }
  },

  'mp4-webm': {
    title: 'Da MP4 a WebM',
    desc: 'Converti video MP4 in WebM (VP9 + Opus) compatti e pronti per il web.',
    accept: '.mp4,.m4v,video/mp4',
    hint: 'File .mp4 o .m4v, anche più di uno',
    options: [
      { id: 'q', label: 'Qualità WebM', type: 'select', value: 'medium', options: [['high', 'Alta'], ['medium', 'Bilanciata (consigliata)'], ['low', 'Compatta']] },
      { id: 'maxH', label: 'Altezza massima', type: 'select', value: '0', options: [['0', 'Risoluzione originale'], ['1080', '1080p'], ['720', '720p'], ['480', '480p']] }
    ],
    async run(file, o, row) {
      const aCodec = await getFirstEncodableAudioCodec(['opus', 'vorbis']);
      const maxH = Number(o.maxH());
      const blob = await runConversion(file, row, {
        format: new WebMOutputFormat(),
        mime: 'video/webm',
        copy: false,
        video: async (t) => {
          const [w, h] = scaleToMaxH(await t.getDisplayWidth(), await t.getDisplayHeight(), maxH);
          return { codec: await pickWebmVideoCodec(w, h), width: w, height: h, quality: new Quality(o.q()), forceTranscode: true };
        },
        audio: aCodec ? { codec: aCodec, forceTranscode: true } : { discard: true }
      });
      return { blob, ext: 'webm', info: savingText(file.size, blob.size) };
    }
  },

  'video-gif': {
    title: 'Da video a GIF',
    desc: 'Trasforma un video in una GIF animata, controllando fps, larghezza, durata e ripetizione.',
    accept: 'video/*,.mp4,.mov,.webm,.mkv,.m4v',
    hint: 'MP4, MOV, WebM o MKV',
    options: [
      { id: 'width', label: 'Larghezza GIF', type: 'select', value: '480', options: [['320', '320 px (leggera)'], ['480', '480 px (consigliata)'], ['640', '640 px'], ['800', '800 px']] },
      { id: 'fps', label: 'Fotogrammi al secondo', type: 'select', value: '12', options: [['8', '8 fps'], ['10', '10 fps'], ['12', '12 fps (consigliati)'], ['15', '15 fps'], ['20', '20 fps']] },
      { id: 'loop', label: 'Ripetizione', type: 'select', value: '0', options: [['0', 'Ciclo continuo'], ['-1', 'Una sola volta']] },
      { id: 'start', label: 'Inizio (secondi)', type: 'number', min: 0, value: 0 },
      { id: 'dur', label: 'Durata massima (secondi)', type: 'number', min: 1, max: 60, value: 8 }
    ],
    note: 'Per ottenere GIF fluide e leggere rimani entro 8–12 secondi e 480 px di larghezza.',
    async run(file, o, row) {
      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      try {
        const vTrack = await input.getPrimaryVideoTrack();
        if (!vTrack) throw new Error('Nessuna traccia video trovata nel file');
        const total = (await input.getDurationFromMetadata()) ?? (await input.computeDuration());
        const start = Math.max(0, Number(o.start()) || 0);
        const maxDur = Math.min(60, Math.max(0.5, Number(o.dur()) || 8));
        const end = Math.min(total, start + maxDur);
        if (!(end > start)) throw new Error('L\'istante iniziale supera la durata del video (' + fmtTime(total) + ')');

        const w0 = await vTrack.getDisplayWidth(), h0 = await vTrack.getDisplayHeight();
        const W = Math.max(16, Math.min(w0, Number(o.width()) || 480));
        const H = Math.max(16, Math.round(h0 * W / w0));
        const fps = Number(o.fps()) || 12;
        const step = 1 / fps;
        const ts = [];
        for (let t = start; t < end - 1e-4 && ts.length < 600; t += step) ts.push(t);
        if (!ts.length) ts.push(start);

        const sink = new CanvasSink(vTrack, { width: W, height: H, fit: 'contain', poolSize: 2 });
        const work = document.createElement('canvas');
        work.width = W; work.height = H;
        const wctx = work.getContext('2d', { willReadFrequently: true });

        const gif = GIFEncoder();
        const delay = Math.round(1000 / fps);
        const repeat = Number(o.loop());
        let idx = 0;

        for await (const wrapped of sink.canvasesAtTimestamps(ts)) {
          if (!wrapped) continue;
          wctx.clearRect(0, 0, W, H);
          wctx.drawImage(wrapped.canvas, 0, 0, W, H);
          const rgba = wctx.getImageData(0, 0, W, H).data;
          const palette = quantize(rgba, 256, { format: 'rgb565' });
          const index = applyPalette(rgba, palette, 'rgb565');
          gif.writeFrame(index, W, H, { palette, delay, repeat });
          idx++;
          row.progress(idx / ts.length);
          if (idx % 3 === 0) await new Promise((r) => setTimeout(r, 0));
        }
        if (!idx) throw new Error('Impossibile decodificare fotogrammi da questo video');
        gif.finish();
        return {
          blob: new Blob([gif.bytes()], { type: 'image/gif' }),
          ext: 'gif',
          info: W + '×' + H + ' · ' + idx + ' fotogrammi'
        };
      } finally {
        input.dispose();
      }
    }
  },

  'gif-mp4': {
    title: 'Da GIF a MP4',
    desc: 'Converti GIF animate in video MP4 H.264 silenziosi e molto più leggeri.',
    accept: 'image/gif,.gif',
    hint: 'File .gif animati, anche più di uno',
    options: [
      { id: 'q', label: 'Qualità MP4', type: 'select', value: 'high', options: QUALITY_OPTS },
      { id: 'bg', label: 'Sfondo per trasparenza', type: 'color', value: '#ffffff' }
    ],
    stepTitle: 'Carica le GIF',
    async run(file, o, row) {
      if (!window.GifReader) throw new Error('Libreria GIF non caricata');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const reader = new window.GifReader(bytes);
      const n = reader.numFrames();
      if (!n) throw new Error('Nessun fotogramma trovato nella GIF');

      const W0 = reader.width, H0 = reader.height;
      const W = even(W0), H = even(H0);
      const codec = await pickMp4VideoCodec(W, H);

      const rawCanvas = document.createElement('canvas');
      rawCanvas.width = W0; rawCanvas.height = H0;
      const rawCtx = rawCanvas.getContext('2d');
      const imgData = rawCtx.createImageData(W0, H0);
      const comp = imgData.data;

      const outCanvas = document.createElement('canvas');
      outCanvas.width = W; outCanvas.height = H;
      const outCtx = outCanvas.getContext('2d');

      const target = new BufferTarget();
      const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
      const source = new CanvasSource(outCanvas, { codec, quality: new Quality(o.q()) });
      output.addVideoTrack(source);
      await output.start();

      let ts = 0;
      const bg = o.bg() || '#ffffff';
      for (let i = 0; i < n; i++) {
        const info = reader.frameInfo(i);
        const prev = info.disposal === 3 ? comp.slice() : null;
        reader.decodeAndBlitFrameRGBA(i, comp);
        rawCtx.putImageData(imgData, 0, 0);

        outCtx.fillStyle = bg;
        outCtx.fillRect(0, 0, W, H);
        outCtx.drawImage(rawCanvas, 0, 0);

        const dur = info.delay >= 2 ? info.delay / 100 : 0.1;
        await source.add(ts, dur);
        ts += dur;

        if (info.disposal === 2) {
          for (let y = info.y; y < info.y + info.height; y++) {
            const rowStart = (y * W0 + info.x) * 4;
            comp.fill(0, rowStart, rowStart + info.width * 4);
          }
        } else if (info.disposal === 3 && prev) {
          comp.set(prev);
        }
        row.progress((i + 1) / n);
        if (i % 5 === 0) await new Promise((r) => setTimeout(r, 0));
      }

      source.close();
      await output.finalize();
      const blob = new Blob([target.buffer], { type: 'video/mp4' });
      return { blob, ext: 'mp4', info: savingText(file.size, blob.size) + ' · ' + n + ' fotogrammi' };
    }
  },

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

/* ---------- inizializzazione pagina ---------- */
const params = new URLSearchParams(location.search);
const toolId = TOOLS[params.get('t')] ? params.get('t') : 'mov-mp4';
const tool = TOOLS[toolId];

document.title = tool.title + ' · FLMLAB';
$('#toolTitle').textContent = tool.title;
$('#toolDesc').textContent = tool.desc;
$('#acceptHint').textContent = tool.hint;
$('#fileInput').accept = tool.accept;
if (tool.stepTitle) $('#step1Title').textContent = tool.stepTitle;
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
      if (r.blob.type === 'image/gif') {
        if (row.thumbUrl) URL.revokeObjectURL(row.thumbUrl);
        row.thumbUrl = URL.createObjectURL(r.blob);
        row.setThumb(row.thumbUrl);
      } else {
        const thumb = await captureVideoThumb(r.blob);
        if (thumb) row.setThumb(thumb);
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

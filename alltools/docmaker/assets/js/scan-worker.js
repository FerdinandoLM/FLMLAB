// Worker di visione per le scansioni.
// - detect: individua il foglio nella foto (OpenCV, caricato solo al primo uso)
// - warp:   correzione prospettica in JavaScript puro (warp-core.js)
// Il worker non conserva immagini: ogni richiesta porta con sé i propri pixel.
'use strict';
importScripts('warp-core.js');

let cvPromise = null;
function ensureOpenCV() {
  if (cvPromise) return cvPromise;
  cvPromise = new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const timer = setTimeout(() => done(reject, new Error('Timeout inizializzazione OpenCV.')), 60000);
    try {
      importScripts('../../../../assets/vendor/opencv.js');
      const cv = self.cv;
      if (!cv) throw new Error('OpenCV.js non ha esposto il modulo cv.');
      cv.onAbort = reason => done(reject, new Error('OpenCV abort: ' + reason));
      const ready = () => (cv.Mat && cv.findContours ? done(resolve, true) : done(reject, new Error('API OpenCV non disponibili.')));
      if (cv.Mat && cv.findContours && cv.calledRun) ready();
      else if (typeof cv.then === 'function') cv.then(ready);
      else { const poll = () => { if (settled) return; if (cv.Mat && cv.findContours) ready(); else setTimeout(poll, 100); }; poll(); }
    } catch (err) { done(reject, err); }
  }).catch(err => { cvPromise = null; throw err; });
  return cvPromise;
}

function interiorAnglesOk(q) {
  for (let i = 0; i < 4; i++) {
    const p = q[(i + 3) % 4], c = q[i], n = q[(i + 1) % 4];
    const a1 = Math.atan2(p.y - c.y, p.x - c.x), a2 = Math.atan2(n.y - c.y, n.x - c.x);
    let ang = Math.abs(a1 - a2) * 180 / Math.PI; if (ang > 180) ang = 360 - ang;
    if (ang < 50 || ang > 130) return false;
  }
  return true;
}
function polyArea(q) {
  let a = 0;
  for (let i = 0; i < q.length; i++) { const p = q[i], n = q[(i + 1) % q.length]; a += p.x * n.y - n.x * p.y; }
  return Math.abs(a) / 2;
}
function matToPoints(m) {
  const pts = [];
  for (let j = 0; j < m.rows; j++) pts.push({ x: m.data32S[j * 2], y: m.data32S[j * 2 + 1] });
  return pts;
}
// Prova ad approssimare un contorno con un quadrilatero convesso, con tolleranze crescenti.
function quadFromContour(cv, cnt) {
  const tryOn = (c, epsList) => {
    const peri = cv.arcLength(c, true);
    for (const eps of epsList) {
      const approx = new cv.Mat();
      try {
        cv.approxPolyDP(c, approx, eps * peri, true);
        if (approx.rows === 4 && cv.isContourConvex(approx)) return matToPoints(approx);
      } finally { approx.delete(); }
    }
    return null;
  };
  let q = tryOn(cnt, [0.015, 0.02, 0.03, 0.04]);
  if (q) return { q, kind: 'quad' };
  const hull = new cv.Mat();
  try {
    cv.convexHull(cnt, hull, false, true);
    q = tryOn(hull, [0.02, 0.03, 0.04, 0.06, 0.08]);
    if (q) return { q, kind: 'quad' };
  } finally { hull.delete(); }
  try {
    const rect = cv.minAreaRect(cnt);
    const pts = cv.RotatedRect.points(rect).map(p => ({ x: p.x, y: p.y }));
    return { q: pts, kind: 'rect' };
  } catch (_) { return null; }
}

function detect(data) {
  const cv = self.cv, { width, height, buffer } = data;
  const scale = Math.min(1, 800 / Math.max(width, height));
  const w = Math.max(2, Math.round(width * scale)), h = Math.max(2, Math.round(height * scale)), imgArea = w * h;
  const mats = [];
  const M = m => { mats.push(m); return m; };
  try {
    const src = M(new cv.Mat(height, width, cv.CV_8UC4)); src.data.set(new Uint8Array(buffer));
    const small = M(new cv.Mat()); cv.resize(src, small, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
    const gray = M(new cv.Mat()); cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
    const blur = M(new cv.Mat()); cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
    const candidates = [];
    const collect = (bin, source) => {
      const contours = new cv.MatVector(), hier = new cv.Mat();
      try {
        cv.findContours(bin, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
        const list = [];
        for (let i = 0; i < contours.size(); i++) {
          const c = contours.get(i), area = Math.abs(cv.contourArea(c));
          if (area > imgArea * 0.12) list.push({ c, area }); else c.delete();
        }
        list.sort((a, b) => b.area - a.area);
        list.forEach(({ c }, i) => {
          try {
            if (i >= 6) return;
            const r = quadFromContour(cv, c);
            if (!r) return;
            const q = self.WarpCore.sortCorners(r.q);
            const ratio = polyArea(q) / imgArea;
            if (ratio < 0.12 || ratio > 0.995 || !interiorAnglesOk(q)) return;
            const { w: qw, h: qh } = self.WarpCore.quadSize(q);
            const ar = Math.max(qw, qh) / Math.max(1, Math.min(qw, qh));
            if (ar > 2.4) return;
            const ratioFit = 1 - Math.min(0.45, Math.abs(ar - 1.414) * 0.35);
            // un contorno che coincide con il bordo della foto non è un foglio
            const touches = q.filter(p => p.x < 2 || p.y < 2 || p.x > w - 3 || p.y > h - 3).length;
            const borderPenalty = touches >= 3 ? 0.5 : 1;
            const score = ratio * ratioFit * (r.kind === 'quad' ? 1 : 0.85) * borderPenalty * (source === 'edges' ? 1 : 0.97);
            candidates.push({ q, score, kind: r.kind });
          } finally { c.delete(); }
        });
      } finally { contours.delete(); hier.delete(); }
    };
    // Strategia 1: bordi (Canny)
    const edges = M(new cv.Mat()); cv.Canny(blur, edges, 40, 130);
    const k3 = M(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
    cv.dilate(edges, edges, k3, new cv.Point(-1, -1), 2);
    collect(edges, 'edges');
    // Strategia 2: foglio chiaro su sfondo più scuro (soglia di Otsu + chiusura)
    const bin = M(new cv.Mat()); cv.threshold(blur, bin, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    const k9 = M(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)));
    cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, k9);
    cv.morphologyEx(bin, bin, cv.MORPH_OPEN, k9);
    collect(bin, 'bright');
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (!best) return { points: null, kind: null };
    return { points: best.q.map(p => ({ x: p.x / scale, y: p.y / scale })), kind: best.kind };
  } finally { mats.forEach(m => { try { m.delete(); } catch (_) {} }); }
}

function warp(data) {
  const { width, height, buffer, points, outW, outH, ss } = data;
  const out = self.WarpCore.warpPixels(new Uint8ClampedArray(buffer), width, height, points, outW, outH, ss);
  return { buffer: out.buffer };
}

self.onmessage = async e => {
  const m = e.data || {};
  try {
    let result;
    if (m.type === 'warp') result = warp(m);
    else if (m.type === 'detect') { await ensureOpenCV(); result = detect(m); }
    else throw new Error('Comando sconosciuto: ' + m.type);
    self.postMessage({ type: 'result', id: m.id, result }, result.buffer ? [result.buffer] : []);
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, error: String((err && err.message) || err) });
  }
};
self.postMessage({ type: 'ready' });

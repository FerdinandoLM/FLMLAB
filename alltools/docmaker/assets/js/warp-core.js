// Funzioni geometriche condivise tra pagina e worker: ordinamento dei vertici,
// omografia e correzione prospettica con interpolazione bilineare e supersampling.
(function (root) {
  'use strict';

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
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    return { w: (d(q[0], q[1]) + d(q[3], q[2])) / 2, h: (d(q[0], q[3]) + d(q[1], q[2])) / 2 };
  }

  function solveLinear8(A, b) {
    for (let col = 0; col < 8; col++) {
      let pivot = col;
      for (let row = col + 1; row < 8; row++) if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
      if (Math.abs(A[pivot][col]) < 1e-10) throw new Error('I quattro punti non definiscono una prospettiva valida.');
      [A[col], A[pivot]] = [A[pivot], A[col]]; [b[col], b[pivot]] = [b[pivot], b[col]];
      const div = A[col][col];
      for (let j = col; j < 8; j++) A[col][j] /= div;
      b[col] /= div;
      for (let row = 0; row < 8; row++) {
        if (row === col) continue;
        const f = A[row][col];
        if (!f) continue;
        for (let j = col; j < 8; j++) A[row][j] -= f * A[col][j];
        b[row] -= f * b[col];
      }
    }
    return b;
  }

  // Omografia che porta i pixel della pagina raddrizzata (destinazione) nella foto (sorgente).
  function homography(points, outW, outH) {
    const dest = [[0, 0], [outW - 1, 0], [outW - 1, outH - 1], [0, outH - 1]];
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = dest[i], { x: u, y: v } = points[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    return solveLinear8(A, b);
  }

  // src: RGBA Uint8ClampedArray (sw × sh). Restituisce RGBA outW × outH.
  function warpPixels(src, sw, sh, points, outW, outH, ssIn) {
    if (!(outW > 0 && outH > 0 && outW * outH <= 60e6)) throw new Error('Dimensioni di uscita non valide.');
    if (!Array.isArray(points) || points.length !== 4) throw new Error('Servono quattro angoli.');
    const h = homography(points, outW, outH);
    const out = new Uint8ClampedArray(outW * outH * 4);
    const ss = Math.max(1, Math.min(3, ssIn | 0 || 1)), n = ss * ss, offs = [];
    for (let i = 0; i < ss; i++) offs.push((i + 0.5) / ss - 0.5);
    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        let r = 0, g = 0, bl = 0, a = 0;
        for (let oy = 0; oy < ss; oy++) for (let ox = 0; ox < ss; ox++) {
          const px = x + offs[ox], py = y + offs[oy], den = h[6] * px + h[7] * py + 1;
          if (Math.abs(den) < 1e-12) { r += 255; g += 255; bl += 255; a += 255; continue; }
          const sx = (h[0] * px + h[1] * py + h[2]) / den, sy = (h[3] * px + h[4] * py + h[5]) / den;
          if (sx < 0 || sy < 0 || sx > sw - 1 || sy > sh - 1) { r += 255; g += 255; bl += 255; a += 255; continue; }
          const x0 = sx | 0, y0 = sy | 0, x1 = x0 + 1 < sw ? x0 + 1 : x0, y1 = y0 + 1 < sh ? y0 + 1 : y0, fx = sx - x0, fy = sy - y0;
          const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
          const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
          r += src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
          g += src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
          bl += src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
          a += src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11;
        }
        const di = (y * outW + x) * 4;
        out[di] = r / n; out[di + 1] = g / n; out[di + 2] = bl / n; out[di + 3] = a / n;
      }
    }
    return out;
  }

  // Supersampling consigliato in base al rapporto di riduzione.
  function suggestedSupersampling(points, outW, outH) {
    const q = quadSize(points);
    return Math.max(1, Math.min(3, Math.round(Math.max(q.w / outW, q.h / outH))));
  }

  root.WarpCore = { sortCorners, quadSize, homography, warpPixels, suggestedSupersampling };
})(typeof self !== 'undefined' ? self : this);

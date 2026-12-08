(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const TIPI = {
    diritti: { cc: '15892953', causale: 'DIRITTI DI SEGRETERIA E ISTRUTTORIA', nome: 'diritti' },
    sanzioni: { cc: '13917950', causale: 'SANZIONE', nome: 'sanzioni' }
  };
  const FIELD_LIMITS = { intestato: 34, eseg: 24, via: 24, cap: 5, local: 18, causale: 62 };

  /* ---------- importo in lettere ---------- */
  const U = ['zero', 'uno', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci', 'undici', 'dodici', 'tredici', 'quattordici', 'quindici', 'sedici', 'diciassette', 'diciotto', 'diciannove'];
  const T = ['', '', 'venti', 'trenta', 'quaranta', 'cinquanta', 'sessanta', 'settanta', 'ottanta', 'novanta'];
  function below1000(n) {
    let s = '';
    const h = Math.floor(n / 100), r = n % 100;
    if (h) s += (h > 1 ? U[h] : '') + 'cento';
    if (r) {
      if (r < 20) s += (h && r === 8 ? '' : '') + U[r];
      else {
        const t = Math.floor(r / 10), u = r % 10;
        let tens = T[t];
        if (u === 1 || u === 8) tens = tens.slice(0, -1);
        s += tens + (u ? U[u] : '');
      }
    }
    // «centottanta», «centottantuno»: l'elisione di "cento" prima di "ottanta"
    return s.replace('centoottant', 'centottant');
  }
  function words(n) {
    if (n === 0) return 'zero';
    const mil = Math.floor(n / 1e6), th = Math.floor((n % 1e6) / 1000), r = n % 1000;
    let s = '';
    if (mil) s += mil === 1 ? 'unmilione' : below1000(mil) + 'milioni';
    if (th) s += th === 1 ? 'mille' : below1000(th) + 'mila';
    if (r) s += below1000(r);
    return s;
  }

  /* ---------- helpers ---------- */
  function parseImporto(v) {
    const s = v.trim().replace(/€/g, '').replace(/\s/g, '');
    if (!s) return null;
    const m = /^(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d{1,2}))?$/.exec(s.replace(/\.(?=\d{1,2}$)/, ','));
    if (!m) return null;
    const int = parseInt(m[1].replace(/\./g, ''), 10);
    const cents = m[2] ? parseInt(m[2].padEnd(2, '0'), 10) : 0;
    if (int > 99999999 || (int === 0 && cents === 0)) return null;
    return { int, cents };
  }
  // maiuscolo, solo caratteri supportati dal font standard (WinAnsi / Latin-1)
  function clean(s) {
    return s.toUpperCase()
      .replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
      .split('').map((c) => (c.charCodeAt(0) <= 255 ? c : c.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))).join('')
      .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '').replace(/\s+/g, ' ').trim();
  }
  function wrap(s, max, lines) {
    const out = [];
    let cur = '';
    s.split(' ').filter(Boolean).forEach((w) => {
      if (w.length > max) w = w.slice(0, max);
      if (!cur) cur = w;
      else if ((cur + ' ' + w).length <= max) cur += ' ' + w;
      else { out.push(cur); cur = w; }
    });
    if (cur) out.push(cur);
    return { lines: out.slice(0, lines), overflow: out.length > lines };
  }

  /* ---------- stato ---------- */
  const state = { url: null, blob: null, timer: null, seq: 0, template: null, causaleDirty: false };
  const tipo = () => document.querySelector('input[name=tipo]:checked').value;
  const base64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

  function collect() {
    const t = TIPI[tipo()];
    const imp = parseImporto($('importo').value);
    const warn = [];
    const intest = wrap(clean($('intestato').value), FIELD_LIMITS.intestato, 2);
    const caus = wrap(clean($('causale').value), FIELD_LIMITS.causale, 2);
    const nom = wrap(clean($('nominativo').value), FIELD_LIMITS.eseg, 2);
    if (intest.overflow) warn.push('Intestatario troppo lungo');
    if (caus.overflow) warn.push('Causale troppo lunga');
    if (nom.overflow) warn.push('Nominativo troppo lungo');
    if ($('importo').value.trim() && !imp) warn.push('Importo non valido');
    return {
      cc: t.cc, imp, intest: intest.lines, caus: caus.lines, nom: nom.lines,
      via: clean($('via').value).slice(0, FIELD_LIMITS.via),
      cap: $('cap').value.replace(/\D/g, '').slice(0, FIELD_LIMITS.cap),
      loc: clean($('localita').value).slice(0, FIELD_LIMITS.local),
      warn
    };
  }

  async function build(d, editable) {
    const { PDFDocument, StandardFonts } = window.PDFLib;
    if (!state.template) state.template = base64ToBytes(window.BOLLETTINO_B64);
    const doc = await PDFDocument.load(state.template);
    const form = doc.getForm();
    ['stam', 'canc', 'elab', 'linck', 'total', 'dig', 'cont'].forEach((n) => { try { form.removeField(form.getField(n)); } catch (e) { /* assente */ } });
    const set = (n, v) => { try { form.getTextField(n).setText(v || ''); } catch (e) { console.warn('campo', n, e); } };
    const euro = d.imp ? String(d.imp.int).padStart(8, ' ') : '';
    const cents = d.imp ? String(d.imp.cents).padStart(2, '0') : '00';
    const lettere = d.imp ? words(d.imp.int) + '/' + String(d.imp.cents).padStart(2, '0') : '';
    set('CC', d.cc); set('euro', euro); set('dpvir', cents); set('letter', lettere);
    set('intes1', d.intest[0]); set('intes2', d.intest[1]);
    set('inte a', d.intest[0]); set('inte b', d.intest[1]);
    set('cas1', d.caus[0]); set('cas2', d.caus[1]);
    set('posta.0', d.caus[0]); set('posta.1', d.caus[1]);
    set('eseg1', d.nom[0]); set('eseg2', d.nom[1]);
    set('posta.2', d.nom[0]); set('posta.3', d.nom[1]);
    set('via', d.via); set('posta.4', d.via);
    set('cap', d.cap);
    set('local', d.loc); set('posta.6', d.loc);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    form.updateFieldAppearances(font);
    if (!editable) form.flatten();
    try {
      // ripulisce i riferimenti rimasti ai campi eliminati e gli script del modulo originale
      const { PDFName, PDFDict, PDFRef } = window.PDFLib;
      const ctx = doc.context;
      const annots = doc.getPage(0).node.Annots();
      if (annots) for (let i = annots.size() - 1; i >= 0; i--) {
        const r = annots.get(i);
        if (r instanceof PDFRef && !ctx.lookup(r)) annots.remove(i);
      }
      form.acroForm.dict.delete(PDFName.of('CO'));
      const names = doc.catalog.lookup(PDFName.of('Names'));
      if (names instanceof PDFDict) names.delete(PDFName.of('JavaScript'));
      doc.catalog.delete(PDFName.of('OpenAction'));
    } catch (e) { console.warn('pulizia PDF', e); }
    return doc.save();
  }

  /* ---------- aggiornamento ---------- */
  function refreshLetters() {
    const imp = parseImporto($('importo').value);
    $('lettere').value = imp ? words(imp.int) + '/' + String(imp.cents).padStart(2, '0') : '';
  }
  async function render() {
    const seq = ++state.seq;
    refreshLetters();
    const d = collect();
    $('warn').textContent = d.warn.join(' · ');
    try {
      const bytes = await build(d, $('editable').checked);
      if (seq !== state.seq) return;
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      if (state.url) URL.revokeObjectURL(state.url);
      state.url = url; state.blob = blob;
      $('preview').src = url + '#toolbar=0&navpanes=0&view=Fit';
      $('pdfLoading').classList.add('hidden');
      $('downloadBtn').disabled = false; $('printBtn').disabled = false;
    } catch (e) {
      console.error(e);
      $('pdfLoading').textContent = 'Errore nella generazione del PDF';
      $('pdfLoading').classList.remove('hidden');
    }
  }
  const schedule = () => { clearTimeout(state.timer); state.timer = setTimeout(render, 350); };

  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 1800);
  }

  /* ---------- eventi ---------- */
  document.querySelectorAll('input[name=tipo]').forEach((r) => r.addEventListener('change', () => {
    if (!state.causaleDirty) $('causale').value = TIPI[tipo()].causale;
    render();
  }));
  $('causale').addEventListener('input', () => { state.causaleDirty = true; schedule(); });
  ['importo', 'intestato', 'nominativo', 'via', 'cap', 'localita'].forEach((id) => $(id).addEventListener('input', schedule));
  $('editable').addEventListener('change', render);
  $('importo').addEventListener('blur', () => {
    const imp = parseImporto($('importo').value);
    if (imp) $('importo').value = imp.int.toLocaleString('it-IT') + ',' + String(imp.cents).padStart(2, '0');
  });
  $('resetBtn').addEventListener('click', () => {
    ['importo', 'nominativo', 'via', 'cap', 'localita'].forEach((id) => { $(id).value = ''; });
    $('intestato').value = 'COMUNE DI GRAMMICHELE';
    state.causaleDirty = false; $('causale').value = TIPI[tipo()].causale;
    render();
  });
  $('downloadBtn').addEventListener('click', () => {
    if (!state.blob) return;
    const slug = clean($('nominativo').value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    const a = document.createElement('a');
    a.href = state.url; a.download = 'bollettino-' + TIPI[tipo()].nome + (slug ? '-' + slug : '') + '.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    toast('PDF scaricato');
  });
  $('printBtn').addEventListener('click', () => {
    try { $('preview').contentWindow.focus(); $('preview').contentWindow.print(); }
    catch (e) { window.open(state.url, '_blank'); }
  });

  $('causale').value = TIPI[tipo()].causale;
  if (window.PDFLib && window.BOLLETTINO_B64) render();
  else $('pdfLoading').textContent = 'Libreria PDF non disponibile';

  window.PAG = { words, parseImporto };
})();

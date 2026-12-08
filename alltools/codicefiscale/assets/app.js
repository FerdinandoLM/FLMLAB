(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MONTHS = 'ABCDEHLMPRST';
  const MONTH_NAMES = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const OMO = 'LMNPQRSTUV';
  const DIGIT_POS = [6, 7, 9, 10, 12, 13, 14];
  const ODD_D = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21];
  const ODD_L = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23];

  /* ---------- luoghi ---------- */
  const LUOGHI = (window.CF_LUOGHI || []).map((r) => {
    const p = r.trim().split('|');
    return { code: p[0], prov: p[1], name: p[2], active: p[3] === '1', key: p[2].replace(/[^A-Z0-9 ]/g, '') };
  }).filter((l) => l.code && l.name);
  const BY_CODE = new Map();
  LUOGHI.forEach((l) => { if (!BY_CODE.has(l.code)) BY_CODE.set(l.code, []); BY_CODE.get(l.code).push(l); });

  const clean = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z]/g, '');
  const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const titleCase = (s) => s.toLowerCase().replace(/(^|[\s'-])([a-zà-ÿ])/g, (m, a, b) => a + b.toUpperCase());
  const luogoLabel = (l) => titleCase(l.name) + (l.prov === 'EE' ? ' (Stato estero)' : ' (' + l.prov + ')');

  function checkChar(s15) {
    let sum = 0;
    for (let i = 0; i < 15; i++) {
      const c = s15[i];
      const isDigit = c >= '0' && c <= '9';
      const v = isDigit ? +c : c.charCodeAt(0) - 65;
      sum += (i % 2 === 0) ? (isDigit ? ODD_D[v] : ODD_L[v]) : v;
    }
    return String.fromCharCode(65 + (sum % 26));
  }

  function surnameCode(s) {
    const t = clean(s), c = t.replace(/[AEIOU]/g, ''), v = t.replace(/[^AEIOU]/g, '');
    return (c + v + 'XXX').slice(0, 3);
  }
  function nameCode(s) {
    const t = clean(s), c = t.replace(/[AEIOU]/g, ''), v = t.replace(/[^AEIOU]/g, '');
    if (c.length >= 4) return c[0] + c[2] + c[3];
    return (c + v + 'XXX').slice(0, 3);
  }
  const pad = (n, l = 2) => String(n).padStart(l, '0');

  function compute(d) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.data || '');
    if (!clean(d.cognome) || !clean(d.nome) || !m || !d.luogo) return null;
    const y = +m[1], mo = +m[2], da = +m[3];
    const base = surnameCode(d.cognome) + nameCode(d.nome) + pad(y % 100) + MONTHS[mo - 1] + pad(d.sesso === 'F' ? da + 40 : da) + d.luogo.code;
    return base + checkChar(base);
  }

  function omocodie(cf) {
    const arr = cf.slice(0, 15).split(''), out = [];
    for (let k = DIGIT_POS.length - 1; k >= 0; k--) {
      const p = DIGIT_POS[k];
      arr[p] = OMO[+arr[p]];
      const b = arr.join('');
      out.push(b + checkChar(b));
    }
    return out;
  }

  /* ---------- inverso ---------- */
  function decode(raw) {
    const cf = raw.toUpperCase().replace(/\s+/g, '');
    const res = { cf, errors: [], warnings: [] };
    if (cf.length !== 16) { res.errors.push('Il codice deve essere di 16 caratteri (ne hai inseriti ' + cf.length + ').'); return res; }
    if (!/^[A-Z0-9]{16}$/.test(cf)) { res.errors.push('Sono ammessi solo lettere e cifre.'); return res; }
    const arr = cf.split('');
    let omo = 0;
    DIGIT_POS.forEach((p) => {
      const i = OMO.indexOf(arr[p]);
      if (i >= 0) { arr[p] = String(i); omo++; }
    });
    const n = arr.join('');
    if (!/^[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]$/.test(n)) { res.errors.push('Formato non valido: lettere e cifre non sono nelle posizioni previste.'); return res; }
    res.omocodia = omo;
    res.checkOk = checkChar(cf.slice(0, 15)) === cf[15];
    if (!res.checkOk) res.errors.push('Carattere di controllo errato (atteso «' + checkChar(cf.slice(0, 15)) + '»).');
    res.surname = n.slice(0, 3); res.name = n.slice(3, 6);
    const mi = MONTHS.indexOf(n[8]);
    if (mi < 0) { res.errors.push('Lettera del mese non valida («' + n[8] + '»).'); return res; }
    let day = +n.slice(9, 11);
    res.sesso = day > 40 ? 'F' : 'M';
    if (day > 40) day -= 40;
    const yy = +n.slice(6, 8), now = new Date(), cands = [];
    [1900, 2000].forEach((c) => {
      const dt = new Date(c + yy, mi, day);
      if (dt.getMonth() === mi && dt.getDate() === day && dt <= now) cands.push(dt);
    });
    if (!cands.length) { res.errors.push('Data di nascita non valida (giorno ' + day + ' del mese di ' + MONTH_NAMES[mi] + ').'); }
    else { cands.sort((a, b) => b - a); res.dates = cands; }
    const code = n.slice(11, 15);
    const places = BY_CODE.get(code);
    res.code = code;
    if (!places) res.errors.push('Codice catastale «' + code + '» non presente in archivio.');
    else res.places = places.slice().sort((a, b) => (b.active - a.active));
    return res;
  }

  const fmtDate = (d) => d.getDate() + ' ' + MONTH_NAMES[d.getMonth()] + ' ' + d.getFullYear();
  function age(d) {
    const n = new Date();
    let a = n.getFullYear() - d.getFullYear();
    if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--;
    return a;
  }
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

  function renderDecode(r) {
    const box = $('resInv');
    box.textContent = '';
    if (!r.cf) { box.appendChild(el('span', 'hint', 'Inserisci 16 caratteri.')); return; }
    if (r.cf.length < 16) { box.appendChild(el('span', 'hint', 'Inserisci 16 caratteri (' + r.cf.length + '/16).')); return; }
    const ok = !r.errors.length;
    const pill = el('span', 'status-pill-lite ' + (ok ? 'good' : 'bad'), ok ? 'Codice valido' : 'Codice non valido');
    box.appendChild(pill);
    if (r.omocodia) box.appendChild(el('span', 'status-pill-lite warn', ' Omocodia (' + r.omocodia + (r.omocodia === 1 ? ' cifra sostituita' : ' cifre sostituite') + ')')).style.marginLeft = '6px';
    r.errors.forEach((e) => { const p = el('p', 'hint', '• ' + e); p.style.color = '#a2381f'; box.appendChild(p); });
    if (r.sesso || r.dates || r.places) {
      const dl = el('dl', 'data-table');
      const row = (k, v, sm) => {
        dl.appendChild(el('dt', null, k));
        const dd = el('dd', null, v);
        if (sm) { dd.appendChild(document.createTextNode(' ')); dd.appendChild(el('small', null, sm)); }
        dl.appendChild(dd);
      };
      if (r.sesso) row('Sesso', r.sesso === 'M' ? 'Maschio' : 'Femmina');
      if (r.dates) {
        row('Data di nascita', fmtDate(r.dates[0]), '(' + age(r.dates[0]) + ' anni)');
        if (r.dates[1]) row('Alternativa', fmtDate(r.dates[1]), '(il codice non distingue il secolo)');
      }
      if (r.places) {
        const p = r.places[0];
        row('Luogo di nascita', luogoLabel(p), 'cod. ' + r.code + (p.active ? '' : ' · comune soppresso'));
        const others = r.places.filter((x) => x.name !== p.name).map((x) => titleCase(x.name));
        if (others.length) row('Altre denominazioni', others.join(', '));
      }
      row('Cognome', r.surname, 'lettere derivate dal cognome');
      row('Nome', r.name, 'lettere derivate dal nome');
      box.appendChild(dl);
    }
  }

  /* ---------- UI calcolo ---------- */
  let luogoSel = null, active = -1, shown = [];
  const list = $('luogoList');

  function search(q) {
    const s = norm(q);
    if (s.length < 2) return [];
    const res = [];
    if (/^[A-Z]\d{3}$/.test(s)) (BY_CODE.get(s) || []).forEach((l) => res.push(l));
    const starts = [], incl = [];
    for (const l of LUOGHI) {
      const k = norm(l.name);
      if (k.startsWith(s)) starts.push(l); else if (k.includes(s)) incl.push(l);
    }
    const rank = (a, b) => (b.active - a.active) || a.name.length - b.name.length;
    const seen = new Set();
    return res.concat(starts.sort(rank), incl.sort(rank)).filter((l) => {
      const k = l.code + l.name; if (seen.has(k)) return false; seen.add(k); return true;
    }).slice(0, 12);
  }
  function showList() {
    list.textContent = '';
    shown = search($('luogo').value);
    active = -1;
    if (!shown.length) {
      if (norm($('luogo').value).length >= 2) { list.appendChild(el('li', 'empty', 'Nessun risultato')); list.classList.remove('hidden'); } else list.classList.add('hidden');
      return;
    }
    shown.forEach((l, i) => {
      const li = el('li', null, titleCase(l.name));
      li.setAttribute('role', 'option');
      li.appendChild(el('small', null, (l.prov === 'EE' ? 'Estero' : l.prov) + ' · ' + l.code + (l.active ? '' : ' · soppresso')));
      li.addEventListener('mousedown', (e) => { e.preventDefault(); pick(l); });
      list.appendChild(li);
    });
    list.classList.remove('hidden');
  }
  function pick(l) {
    luogoSel = l;
    $('luogo').value = titleCase(l.name);
    $('luogoSel').textContent = luogoLabel(l) + ' · ' + l.code;
    list.classList.add('hidden');
    update();
  }
  function update() {
    const cf = compute({ cognome: $('cognome').value, nome: $('nome').value, sesso: $('sesso').value, data: $('data').value, luogo: luogoSel });
    $('cfOut').textContent = cf || '—';
    $('copyBtn').disabled = !cf;
    $('calcHint').textContent = cf ? 'Codice calcolato.' : 'Compila tutti i campi.';
    const box = $('omoBox'), ol = $('omoList');
    ol.textContent = '';
    if (cf) { omocodie(cf).forEach((c) => ol.appendChild(el('li', null, c))); box.hidden = false; } else box.hidden = true;
  }

  $('luogo').addEventListener('input', () => { luogoSel = null; $('luogoSel').textContent = '—'; showList(); update(); });
  $('luogo').addEventListener('focus', showList);
  $('luogo').addEventListener('blur', () => setTimeout(() => list.classList.add('hidden'), 100));
  $('luogo').addEventListener('keydown', (e) => {
    const items = list.querySelectorAll('li:not(.empty)');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!items.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((li, i) => li.classList.toggle('active', i === active));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (shown.length) pick(shown[Math.max(active, 0)]);
    } else if (e.key === 'Escape') list.classList.add('hidden');
  });
  ['cognome', 'nome', 'sesso', 'data'].forEach((id) => $(id).addEventListener('input', update));
  $('resetBtn').addEventListener('click', () => {
    ['cognome', 'nome', 'data', 'luogo'].forEach((id) => { $(id).value = ''; });
    luogoSel = null; $('luogoSel').textContent = '—'; update();
  });

  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 1800);
  }
  $('copyBtn').addEventListener('click', async () => {
    const v = $('cfOut').textContent;
    try { await navigator.clipboard.writeText(v); toast('Codice fiscale copiato'); }
    catch (e) {
      const r = document.createRange(); r.selectNodeContents($('cfOut'));
      const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast('Premi Ctrl+C per copiare');
    }
  });

  /* ---------- UI inverso e schede ---------- */
  $('cfIn').addEventListener('input', () => {
    const v = $('cfIn').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    $('cfIn').value = v;
    renderDecode(v.length === 16 ? decode(v) : { cf: v, errors: [] });
  });
  function tab(which) {
    const calc = which === 'calc';
    $('tabCalc').setAttribute('aria-selected', calc); $('tabInv').setAttribute('aria-selected', !calc);
    $('paneCalc').classList.toggle('hidden', !calc); $('paneInv').classList.toggle('hidden', calc);
    location.hash = calc ? '' : 'inverso';
  }
  $('tabCalc').addEventListener('click', () => tab('calc'));
  $('tabInv').addEventListener('click', () => tab('inv'));
  if (location.hash === '#inverso') tab('inv');

  // esposto per verifiche
  window.CF = { compute, decode, checkChar, search };
})();

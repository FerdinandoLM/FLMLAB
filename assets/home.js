/* FLMLAB — home: ricerca e filtro per categoria */
(function () {
  'use strict';
  var search = document.getElementById('search');
  var chips = Array.prototype.slice.call(document.querySelectorAll('.chip'));
  var sections = Array.prototype.slice.call(document.querySelectorAll('.tool-section'));
  var cards = Array.prototype.slice.call(document.querySelectorAll('.tool-card'));
  var countEl = document.getElementById('resultCount');
  var emptyEl = document.getElementById('emptyState');
  var total = cards.length;
  var cat = 'all';

  function norm(s) {
    return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  cards.forEach(function (c) {
    c._text = norm(c.textContent + ' ' + (c.getAttribute('data-k') || '') + ' ' + c.closest('.tool-section').getAttribute('data-section'));
  });

  document.getElementById('toolTotal').textContent = total;
  chips.forEach(function (ch) {
    var c = ch.getAttribute('data-cat');
    var n = c === 'all' ? total : document.querySelectorAll('[data-section="' + c + '"] .tool-card').length;
    ch.querySelector('small').textContent = n;
  });

  function apply() {
    var terms = norm(search.value).split(/\s+/).filter(Boolean);
    var shown = 0;
    sections.forEach(function (sec) {
      var secOk = cat === 'all' || sec.getAttribute('data-section') === cat;
      var visible = 0;
      sec.querySelectorAll('.tool-card').forEach(function (card) {
        var ok = secOk && terms.every(function (t) { return card._text.indexOf(t) !== -1; });
        card.classList.toggle('hidden', !ok);
        if (ok) visible++;
      });
      sec.classList.toggle('hidden', visible === 0);
      shown += visible;
    });
    countEl.textContent = shown + ' di ' + total + ' strumenti';
    emptyEl.classList.toggle('hidden', shown > 0);
  }

  function setCat(c, updateHash) {
    cat = c;
    chips.forEach(function (ch) { ch.setAttribute('aria-pressed', String(ch.getAttribute('data-cat') === c)); });
    if (updateHash) history.replaceState(null, '', c === 'all' ? location.pathname : '#' + c);
    apply();
  }

  chips.forEach(function (ch) {
    ch.addEventListener('click', function () { setCat(ch.getAttribute('data-cat'), true); });
  });
  search.addEventListener('input', apply);
  search.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      var first = cards.filter(function (c) { return !c.classList.contains('hidden'); })[0];
      if (first) first.click();
    } else if (e.key === 'Escape') {
      search.value = ''; apply();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === '/' && document.activeElement !== search && !/input|textarea|select/i.test(document.activeElement.tagName)) {
      e.preventDefault(); search.focus();
    }
  });

  var validCats = chips.map(function (c) { return c.getAttribute('data-cat'); }).filter(function (c) { return c !== 'all'; });
  var h = location.hash.slice(1);
  setCat(validCats.indexOf(h) !== -1 ? h : 'all', false);
})();

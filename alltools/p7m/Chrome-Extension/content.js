let lastContextP7m = null;
let lastMarkedElement = null;

function cleanCandidate(value) {
  if (!value) return null;
  const text = String(value).replace(/\u00a0/g, ' ').trim();
  // Il testo può contenere subito dopo .p7m la dimensione (es. p7m254.8 KB)
  // perché textContent non rappresenta <br> come un vero spazio.
  const match = text.match(/([^\\/:*?"<>|\r\n]+?\.p7m)/i);
  if (!match) return null;
  let name = match[1].trim();
  // Evita di inglobare etichette molto lunghe prima del filename quando possibile.
  const pieces = name.split(/\s{2,}|\t/).filter(Boolean);
  if (pieces.length > 1) name = pieces[pieces.length - 1];
  return name;
}

function extractP7mFilenameFromElement(element) {
  if (!(element instanceof Element)) return null;

  // Prima gli attributi tipici, che sono i più affidabili.
  for (const attr of ['download', 'title', 'aria-label', 'data-filename', 'data-file-name', 'data-name']) {
    const value = element.getAttribute?.(attr);
    const found = cleanCandidate(value);
    if (found) return found;
  }

  // I singoli text node sono fondamentali nel caso:
  // <div>documento.pdf.p7m<br><span>254.8 KB</span></div>
  try {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    let guard = 0;
    while ((node = walker.nextNode()) && guard++ < 250) {
      const found = cleanCandidate(node.nodeValue || '');
      if (found) return found;
    }
  } catch (_) {}

  // innerText mantiene normalmente i ritorni a capo generati da <br>.
  const inner = typeof element.innerText === 'string' ? element.innerText : '';
  if (inner) {
    for (const line of inner.split(/\r?\n/)) {
      const found = cleanCandidate(line);
      if (found) return found;
    }
  }

  return cleanCandidate(element.textContent || '');
}

function p7mHint(anchor) {
  const href = anchor.href || '';
  const download = anchor.getAttribute('download') || '';
  const text = anchor.innerText || anchor.textContent || '';
  return /\.p7m(?:$|[?#])/i.test(href) || /\.p7m$/i.test(download) || Boolean(cleanCandidate(text));
}

function isClickableElement(el) {
  if (!(el instanceof Element)) return false;
  return el.matches([
    'a[href]', 'button', '[role="button"]', '[ng-click]', '[data-ng-click]',
    '[x-ng-click]', '[onclick]', '.btn'
  ].join(','));
}

function contextObject(element, filename) {
  return {
    element,
    filename,
    ngClick: element.getAttribute('ng-click') || element.getAttribute('data-ng-click') || element.getAttribute('x-ng-click') || ''
  };
}

function findP7mContextTarget(start) {
  if (!(start instanceof Element)) return null;

  // Primo passaggio: risale dal nodo cliccato verso il controllo cliccabile.
  let current = start;
  for (let i = 0; current && i < 16; i++, current = current.parentElement) {
    const candidateName = extractP7mFilenameFromElement(current);
    if (candidateName && isClickableElement(current)) {
      return contextObject(current, candidateName);
    }
  }

  // Secondo passaggio: trova un controllo cliccabile dentro il contenitore
  // dell'allegato (utile per markup Angular più complesso).
  current = start;
  for (let i = 0; current && i < 10; i++, current = current.parentElement) {
    const candidateName = extractP7mFilenameFromElement(current);
    if (!candidateName) continue;
    const clickables = Array.from(current.querySelectorAll?.('[ng-click], [data-ng-click], [x-ng-click], button, [role="button"], a[href], .btn') || []);
    const clickable = clickables.find(el => {
      const name = extractP7mFilenameFromElement(el);
      return name && name.toLowerCase() === candidateName.toLowerCase();
    });
    if (clickable) return contextObject(clickable, candidateName);
  }

  return null;
}

function markContextElement(element) {
  if (lastMarkedElement instanceof Element) {
    lastMarkedElement.removeAttribute('data-p7m-preview-marker');
  }
  const marker = `p7m-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  element.setAttribute('data-p7m-preview-marker', marker);
  lastMarkedElement = element;
  return marker;
}

function showToast(message, kind = 'info') {
  const old = document.getElementById('p7m-preview-toast');
  old?.remove();

  const box = document.createElement('div');
  box.id = 'p7m-preview-toast';
  box.textContent = message;
  Object.assign(box.style, {
    position: 'fixed', right: '18px', bottom: '18px', zIndex: '2147483647',
    maxWidth: '520px', padding: '12px 14px', borderRadius: '10px',
    fontFamily: 'system-ui, sans-serif', fontSize: '14px', lineHeight: '1.4',
    boxShadow: '0 10px 30px rgba(0,0,0,.2)',
    background: kind === 'error' ? '#fff0f0' : kind === 'success' ? '#eef9f2' : '#eef4ff',
    color: kind === 'error' ? '#8f2028' : kind === 'success' ? '#17643a' : '#203b73',
    border: kind === 'error' ? '1px solid #e8b8bc' : kind === 'success' ? '1px solid #b9dfc8' : '1px solid #c9d7f3'
  });
  document.documentElement.appendChild(box);
  setTimeout(() => box.remove(), 8500);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunkSize, bytes.length))));
  }
  return btoa(parts.join(''));
}

document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || !event.isTrusted) return;
  const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!target || !p7mHint(target)) return;
  const href = target.href;
  if (!href || !/^(https?|file):/i.test(href)) return;

  event.preventDefault();
  event.stopImmediatePropagation();
  const newTab = Boolean(event.ctrlKey || event.metaKey || event.shiftKey || target.target === '_blank');
  chrome.runtime.sendMessage({ type: 'openP7m', url: href, newTab });
}, true);

document.addEventListener('contextmenu', event => {
  const target = event.target instanceof Element ? event.target : null;
  const found = target ? findP7mContextTarget(target) : null;

  if (found) {
    const marker = markContextElement(found.element);
    lastContextP7m = {
      marker,
      filename: found.filename,
      ngClick: found.ngClick,
      timestamp: Date.now()
    };
  } else {
    lastContextP7m = null;
  }

  chrome.runtime.sendMessage({
    type: 'rememberP7mContext',
    available: Boolean(found),
    marker: found ? lastContextP7m.marker : '',
    filename: found?.filename || '',
    ngClick: found?.ngClick || '',
    pageUrl: location.href,
    timestamp: Date.now()
  }).catch(() => {});
}, true);

window.addEventListener('message', async event => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.source !== 'P7M_PREVIEW_PAGE_CAPTURE') return;

  if (data.type === 'status') {
    showToast(data.message || 'P7M Preview…', data.kind || 'info');
    return;
  }
  if (data.type === 'error') {
    showToast(data.message || 'Impossibile acquisire l’allegato P7M.', 'error');
    return;
  }
  if (data.type !== 'captured' || !(data.buffer instanceof ArrayBuffer) || !data.token) return;

  try {
    showToast('P7M acquisito: apertura anteprima…', 'success');
    const key = `p7m_capture_${data.token}`;
    const base64 = arrayBufferToBase64(data.buffer);
    await chrome.storage.local.set({
      [key]: {
        filename: data.filename || 'documento.p7m',
        contentType: data.contentType || 'application/pkcs7-mime',
        base64,
        created: Date.now()
      }
    });
    await chrome.runtime.sendMessage({ type: 'capturedP7mStored', token: data.token });
  } catch (error) {
    showToast(`Errore durante il passaggio del P7M all’estensione: ${error?.message || error}`, 'error');
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'getP7mContext') {
    const current = lastContextP7m;
    const fresh = current && Date.now() - current.timestamp < 60000;
    if (!fresh || !current.marker) {
      sendResponse({ ok: false, error: 'Nessun allegato P7M rilevato sotto il puntatore.' });
      return;
    }
    sendResponse({ ok: true, ...current });
    return;
  }

  if (message?.type === 'showP7mToast') {
    showToast(message.message || 'P7M Preview', message.kind || 'info');
    sendResponse({ ok: true });
  }
});

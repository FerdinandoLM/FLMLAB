const VIEWER = chrome.runtime.getURL('viewer.html');
const EXTENSION_ORIGIN = chrome.runtime.getURL('');
const recent = new Map();
const requestMethods = new Map();
const recentP7mResponses = new Map();
const contextByTab = new Map();

function isHttpUrl(url) { return /^https?:/i.test(url || ''); }
function isP7mUrl(url) {
  if (!url || !/^(https?|file):/i.test(url)) return false;
  try {
    const u = new URL(url);
    if (/\.p7m$/i.test(decodeURIComponent(u.pathname))) return true;
    for (const [, value] of u.searchParams) if (/\.p7m(?:$|[?#])/i.test(value)) return true;
  } catch (_) {}
  return /\.p7m(?:$|[?#])/i.test(url);
}
function headerValue(headers, name) {
  const item = (headers || []).find(h => h.name && h.name.toLowerCase() === name.toLowerCase());
  return item?.value || '';
}
function p7mFilenameFromHeaders(headers) {
  const cd = headerValue(headers, 'content-disposition');
  const utf = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf) { try { return decodeURIComponent(utf[1].replace(/^"|"$/g, '')); } catch (_) {} }
  const plain = cd.match(/filename\s*=\s*"?([^";]+\.p7m)"?/i);
  return plain?.[1] || '';
}
function looksLikeP7mResponse(headers) {
  const cd = headerValue(headers, 'content-disposition');
  const ct = headerValue(headers, 'content-type').toLowerCase();
  return /filename\*?\s*=.*\.p7m/i.test(cd) || /application\/(x-)?pkcs7-mime/i.test(ct) || /application\/pkcs7-signature/i.test(ct);
}
function viewerUrl(src) { return `${VIEWER}?src=${encodeURIComponent(src)}`; }
function capturedViewerUrl(token) { return `${VIEWER}?capture=${encodeURIComponent(token)}`; }
function wasRecentlyHandled(url) {
  const now = Date.now();
  for (const [key, time] of recent) if (now - time > 8000) recent.delete(key);
  const previous = recent.get(url);
  if (previous && now - previous < 1600) return true;
  recent.set(url, now);
  return false;
}
function rememberP7mResponse(details) {
  const method = requestMethods.get(details.requestId) || 'GET';
  recentP7mResponses.set(details.url, { method, filename: p7mFilenameFromHeaders(details.responseHeaders), time: Date.now() });
  const now = Date.now();
  for (const [url, info] of recentP7mResponses) if (now - info.time > 30000) recentP7mResponses.delete(url);
}
function responseInfoFor(url) {
  const info = recentP7mResponses.get(url);
  if (!info || Date.now() - info.time > 30000) return null;
  return info;
}
async function openViewer(src, tabId = null, newTab = false) {
  if (!src || wasRecentlyHandled(src)) return;
  const url = viewerUrl(src);
  if (newTab || tabId == null || tabId < 0) await chrome.tabs.create({ url });
  else {
    try { await chrome.tabs.update(tabId, { url }); }
    catch (_) { await chrome.tabs.create({ url }); }
  }
}
async function openCapturedViewer(token, senderTab) {
  const createProperties = { url: capturedViewerUrl(token) };
  if (senderTab?.index != null) createProperties.index = senderTab.index + 1;
  await chrome.tabs.create(createProperties);
}
function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'open-p7m-link', title: 'Apri link P7M con P7M Preview', contexts: ['link'] });
    chrome.contextMenus.create({ id: 'open-p7m-element', title: 'Apri allegato P7M con P7M Preview', contexts: ['all'] });
  });
}
async function toast(tabId, frameId, message, kind = 'info') {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'showP7mToast', message, kind }, Number.isInteger(frameId) ? { frameId } : undefined);
  } catch (_) {
    try { await chrome.tabs.sendMessage(tabId, { type: 'showP7mToast', message, kind }); } catch (_) {}
  }
}

// Questa funzione gira nel MAIN world e quindi vede l'AngularJS reale della pagina.
function captureAngularP7m(marker, filename, ngClickText, token) {
  const post = (type, message, extra = {}) => window.postMessage({
    source: 'P7M_PREVIEW_PAGE_CAPTURE', type, token, message, ...extra
  }, '*');
  const postError = message => post('error', String(message || 'Errore sconosciuto'));
  const postStatus = (message, kind = 'info') => post('status', message, { kind });

  const safeName = String(filename || 'documento.p7m');
  const escapedMarker = String(marker || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const el = document.querySelector(`[data-p7m-preview-marker="${escapedMarker}"]`);
  if (!el) {
    postError('Il controllo dell’allegato non è più disponibile. Rifai click destro sul nome del P7M.');
    return { ok: false, stage: 'element', error: 'Elemento marcato non trovato' };
  }

  const ng = window.angular;
  if (!ng?.element) {
    postError('Il portale usa un controllo dinamico, ma AngularJS non è accessibile nel contesto della pagina.');
    return { ok: false, stage: 'angular', error: 'window.angular non disponibile' };
  }

  const filenameFromObject = obj => {
    if (!obj || typeof obj !== 'object') return '';
    for (const key of ['fileName', 'filename', 'name', 'file_name', 'displayName', 'description']) {
      const value = obj[key];
      if (typeof value === 'string' && value) return value;
    }
    return '';
  };

  const sameAttachment = obj => {
    const name = filenameFromObject(obj);
    if (!name) return false;
    const norm = v => String(v).replace(/\s+/g, ' ').trim().toLowerCase();
    const a = norm(name), b = norm(safeName);
    return a === b || a.endsWith(b) || b.endsWith(a);
  };

  let injector = null;
  for (const node of [el, document.body, document.documentElement, document.querySelector('[ng-app]'), document.querySelector('[data-ng-app]')]) {
    if (!node || injector) continue;
    try { injector = ng.element(node).injector?.() || null; } catch (_) {}
  }

  let rootScope = null;
  try { if (injector) rootScope = injector.get('$rootScope'); } catch (_) {}

  const scopes = [];
  const seen = new Set();
  const addScope = scope => {
    if (!scope || typeof scope !== 'object' || seen.has(scope)) return;
    seen.add(scope);
    scopes.push(scope);
  };

  // Primo tentativo: scope collegato al nodo, se debugInfo è attivo.
  let node = el;
  for (let i = 0; node && i < 15; i++, node = node.parentElement) {
    try {
      const wrapped = ng.element(node);
      addScope(wrapped.scope?.());
      addScope(wrapped.isolateScope?.());
    } catch (_) {}
  }

  // Fallback robusto: percorre l'albero interno degli scope partendo da $rootScope.
  const queue = [];
  if (rootScope) queue.push(rootScope);
  let guard = 0;
  while (queue.length && guard++ < 12000) {
    const scope = queue.shift();
    if (!scope || seen.has(scope)) continue;
    addScope(scope);
    let child = scope.$$childHead;
    let childGuard = 0;
    while (child && childGuard++ < 2000) {
      if (!seen.has(child)) queue.push(child);
      child = child.$$nextSibling;
    }
  }

  const expr = String(ngClickText || el.getAttribute('ng-click') || el.getAttribute('data-ng-click') || el.getAttribute('x-ng-click') || '');
  const attachmentVar = (expr.match(/([A-Za-z_$][\w$]*)\.isMessage\b/) || [])[1] || 'attachment';
  const viewerVar = (expr.match(/([A-Za-z_$][\w$]*)\.downloadAttachment\s*\(/) || [])[1] || 'messageViewer';

  let attachment = null;
  let messageViewer = null;
  let matchedScope = null;

  for (const scope of scopes) {
    const directAttachment = scope?.[attachmentVar] || scope?.attachment;
    const directViewer = scope?.[viewerVar] || scope?.messageViewer;
    if (directAttachment && sameAttachment(directAttachment)) {
      attachment = directAttachment;
      matchedScope = scope;
      if (directViewer && typeof directViewer.downloadAttachment === 'function') messageViewer = directViewer;
      break;
    }
  }

  // Alcuni portali tengono attachment e messageViewer su scope genitore diversi.
  if (attachment && !messageViewer && matchedScope) {
    let cursor = matchedScope;
    for (let i = 0; cursor && i < 30; i++, cursor = cursor.$parent) {
      const candidate = cursor?.[viewerVar] || cursor?.messageViewer;
      if (candidate && typeof candidate.downloadAttachment === 'function') {
        messageViewer = candidate;
        break;
      }
    }
  }

  // Ultimo fallback: cerca per forma dell'oggetto, senza dipendere dal nome della variabile.
  if (!attachment) {
    for (const scope of scopes) {
      for (const key of Object.keys(scope || {})) {
        if (key.startsWith('$')) continue;
        let value;
        try { value = scope[key]; } catch (_) { continue; }
        if (value && typeof value === 'object' && sameAttachment(value)) {
          attachment = value;
          matchedScope = scope;
          break;
        }
      }
      if (attachment) break;
    }
  }
  if (!messageViewer) {
    for (const scope of scopes) {
      for (const key of Object.keys(scope || {})) {
        if (key.startsWith('$')) continue;
        let value;
        try { value = scope[key]; } catch (_) { continue; }
        if (value && typeof value === 'object' && typeof value.downloadAttachment === 'function') {
          messageViewer = value;
          break;
        }
      }
      if (messageViewer) break;
    }
  }

  if (!attachment) {
    postError(`Allegato “${safeName}” individuato nel DOM, ma non nello scope AngularJS. Scope esaminati: ${scopes.length}.`);
    return { ok: false, stage: 'attachment', error: 'attachment non trovato', scopes: scopes.length, expr };
  }

  let active = true;
  let captured = false;
  const restoreFns = [];
  const restore = () => {
    if (!active) return;
    active = false;
    while (restoreFns.length) { try { restoreFns.pop()(); } catch (_) {} }
  };

  const sendBuffer = async (value, contentType = '') => {
    if (!active || captured || value == null) return false;
    try {
      let buffer = null;
      let mime = contentType || '';
      if (value instanceof Blob) {
        mime = mime || value.type || '';
        buffer = await value.arrayBuffer();
      } else if (value instanceof ArrayBuffer) {
        buffer = value.slice(0);
      } else if (ArrayBuffer.isView(value)) {
        buffer = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
      }
      if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8) return false;
      if (!active || captured) return false;
      captured = true;
      restore();
      window.postMessage({
        source: 'P7M_PREVIEW_PAGE_CAPTURE', type: 'captured', token,
        filename: safeName, contentType: mime || 'application/pkcs7-mime', buffer
      }, '*', [buffer]);
      return true;
    } catch (error) {
      postError(`Errore durante l’acquisizione del P7M: ${error?.message || error}`);
      restore();
      return false;
    }
  };

  // Intercetta i percorsi più comuni usati da AngularJS/FileSaver.
  try {
    const originalCreateObjectURL = URL.createObjectURL;
    URL.createObjectURL = function(object) {
      if (active && object instanceof Blob) sendBuffer(object, object.type || '');
      return originalCreateObjectURL.call(URL, object);
    };
    restoreFns.push(() => { URL.createObjectURL = originalCreateObjectURL; });
  } catch (_) {}

  try {
    if (typeof window.saveAs === 'function') {
      const originalSaveAs = window.saveAs;
      window.saveAs = function(value, name, ...rest) {
        if (active && (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value))) {
          sendBuffer(value, value?.type || '');
          return;
        }
        return originalSaveAs.call(this, value, name, ...rest);
      };
      restoreFns.push(() => { window.saveAs = originalSaveAs; });
    }
  } catch (_) {}

  try {
    const originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function(...args) {
      if (active) {
        this.addEventListener('loadend', () => {
          if (!active || captured) return;
          try {
            const cd = this.getResponseHeader('content-disposition') || '';
            const ct = this.getResponseHeader('content-type') || '';
            const hinted = /\.p7m/i.test(cd) || /pkcs7/i.test(ct) || /octet-stream/i.test(ct);
            if (!hinted) return;
            if (this.response instanceof Blob || this.response instanceof ArrayBuffer || ArrayBuffer.isView(this.response)) {
              sendBuffer(this.response, ct);
            }
          } catch (_) {}
        }, { once: true });
      }
      return originalSend.apply(this, args);
    };
    restoreFns.push(() => { XMLHttpRequest.prototype.send = originalSend; });
  } catch (_) {}

  try {
    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
      window.fetch = async function(...args) {
        const response = await originalFetch.apply(this, args);
        if (active && !captured) {
          try {
            const cd = response.headers.get('content-disposition') || '';
            const ct = response.headers.get('content-type') || '';
            if (/\.p7m/i.test(cd) || /pkcs7/i.test(ct) || /octet-stream/i.test(ct)) {
              response.clone().arrayBuffer().then(buffer => sendBuffer(buffer, ct)).catch(() => {});
            }
          } catch (_) {}
        }
        return response;
      };
      restoreFns.push(() => { window.fetch = originalFetch; });
    }
  } catch (_) {}

  const preventBlobDownload = event => {
    if (!active) return;
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!anchor) return;
    const href = anchor.href || '';
    const download = anchor.download || '';
    if (href.startsWith('blob:') || /\.p7m$/i.test(download)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (href.startsWith('blob:')) {
        fetch(href).then(r => r.blob()).then(blob => sendBuffer(blob, blob.type || '')).catch(() => {});
      }
    }
  };
  document.addEventListener('click', preventBlobDownload, true);
  restoreFns.push(() => document.removeEventListener('click', preventBlobDownload, true));

  const timeout = setTimeout(() => {
    if (active && !captured) {
      postError('Il comando di download è stato eseguito, ma non ho intercettato i byte del P7M entro 20 secondi.');
      restore();
    }
  }, 20000);
  restoreFns.push(() => clearTimeout(timeout));

  postStatus(`Allegato trovato: ${safeName}. Avvio acquisizione…`);

  try {
    if (messageViewer && typeof messageViewer.downloadAttachment === 'function') {
      const messageId = messageViewer?.message?.messageIdentifier
        ?? matchedScope?.messageViewer?.message?.messageIdentifier
        ?? matchedScope?.message?.messageIdentifier
        ?? null;
      messageViewer.downloadAttachment(messageId, attachment);
      return { ok: true, stage: 'direct-downloadAttachment', scopes: scopes.length, expr };
    }

    // Se troviamo l'attachment ma non il controller, forziamo solo per la durata
    // del click il ramo "downloadAttachment" dell'ng-click già compilato dal portale.
    if ('isMessage' in attachment) {
      const originalIsMessage = attachment.isMessage;
      attachment.isMessage = false;
      try {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      } finally {
        attachment.isMessage = originalIsMessage;
      }
      return { ok: true, stage: 'forced-click', scopes: scopes.length, expr };
    }

    restore();
    postError('Ho trovato l’allegato Angular, ma non il metodo di download del portale.');
    return { ok: false, stage: 'viewer', error: 'messageViewer non trovato', scopes: scopes.length, expr };
  } catch (error) {
    restore();
    postError(`Errore nell’avvio del download: ${error?.message || error}`);
    return { ok: false, stage: 'invoke', error: String(error?.message || error), scopes: scopes.length, expr };
  }
}



// --- v0.6: acquisizione a livello browser tramite Chrome DevTools Protocol ---
// Serve per i portali che avviano un download nativo (anche POST), senza esporre
// il corpo della risposta a fetch/XHR/Blob della pagina.
const activeDebugCaptures = new Map();

function cdpHeader(headers, name) {
  const wanted = String(name || '').toLowerCase();
  const item = (headers || []).find(h => String(h?.name || '').toLowerCase() === wanted);
  return item?.value || '';
}

function filenameFromCdpHeaders(headers, fallback = 'documento.p7m') {
  const cd = cdpHeader(headers, 'content-disposition');
  const utf = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf) {
    try { return decodeURIComponent(utf[1].replace(/^"|"$/g, '')); } catch (_) {}
  }
  const plain = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  return (plain?.[1] || fallback || 'documento.p7m').trim();
}

function responseLooksLikeSelectedP7m(params, state) {
  const headers = params?.responseHeaders || [];
  const cd = cdpHeader(headers, 'content-disposition');
  const ct = cdpHeader(headers, 'content-type').toLowerCase();
  if (/\.p7m(?:"|;|$)/i.test(cd)) return true;
  if (/application\/(?:x-)?pkcs7-(?:mime|signature)/i.test(ct)) return true;
  // Alcuni gestionali restituiscono application/octet-stream con Content-Disposition: attachment.
  if (/attachment/i.test(cd) && /\.p7m$/i.test(state?.filename || '')) return true;
  return false;
}

function bytesToBase64(bytes) {
  const chunk = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length))));
  }
  return btoa(parts.join(''));
}

async function continueFetchRequest(source, requestId) {
  try {
    await chrome.debugger.sendCommand(source, 'Fetch.continueRequest', { requestId });
    return;
  } catch (_) {}
  // Chrome recenti espongono anche continueResponse. Lo usiamo solo come fallback.
  try { await chrome.debugger.sendCommand(source, 'Fetch.continueResponse', { requestId }); } catch (_) {}
}

async function enableFetchCapture(source) {
  await chrome.debugger.sendCommand(source, 'Fetch.enable', {
    patterns: [{ urlPattern: '*', requestStage: 'Response' }]
  });

  // Aggancia automaticamente eventuali iframe OOPIF. Per gli iframe nello stesso
  // processo non serve un target separato: Fetch sul target principale li vede già.
  try {
    await chrome.debugger.sendCommand(source, 'Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: 'iframe', exclude: false }]
    });
  } catch (_) {}
}

async function stopDebuggerCapture(tabId) {
  const state = activeDebugCaptures.get(tabId);
  if (!state) return;
  activeDebugCaptures.delete(tabId);
  if (state.timeoutId) clearTimeout(state.timeoutId);

  const root = { tabId };
  try { await chrome.debugger.sendCommand(root, 'Fetch.disable'); } catch (_) {}
  try {
    await chrome.debugger.sendCommand(root, 'Target.setAutoAttach', {
      autoAttach: false,
      waitForDebuggerOnStart: false,
      flatten: true
    });
  } catch (_) {}
  try { await chrome.debugger.detach(root); } catch (_) {}
}

async function startDebuggerCapture(tabId, frameId, filename) {
  if (activeDebugCaptures.has(tabId)) await stopDebuggerCapture(tabId);

  const root = { tabId };
  try {
    await chrome.debugger.attach(root, '1.3');
  } catch (error) {
    throw new Error(`Chrome non consente l'intercettazione del download. Se gli Strumenti per sviluppatori sono aperti su questa scheda, chiudili e riprova. Dettaglio: ${error?.message || error}`);
  }

  const token = crypto.randomUUID();
  const state = {
    tabId,
    frameId,
    filename: filename || 'documento.p7m',
    token,
    captured: false,
    startedAt: Date.now(),
    timeoutId: null
  };
  activeDebugCaptures.set(tabId, state);

  try {
    await enableFetchCapture(root);
  } catch (error) {
    activeDebugCaptures.delete(tabId);
    try { await chrome.debugger.detach(root); } catch (_) {}
    throw new Error(`Non riesco ad attivare l'intercettazione di rete: ${error?.message || error}`);
  }

  state.timeoutId = setTimeout(async () => {
    const current = activeDebugCaptures.get(tabId);
    if (!current || current.token !== token || current.captured) return;
    await toast(tabId, frameId, 'P7M Preview: il download è partito, ma non ho riconosciuto la risposta P7M entro 25 secondi.', 'error');
    await stopDebuggerCapture(tabId);
  }, 25000);

  return state;
}

async function storeDebuggerCapture(state, filename, contentType, base64) {
  const key = `p7m_capture_${state.token}`;
  await chrome.storage.local.set({
    [key]: {
      filename: filename || state.filename || 'documento.p7m',
      contentType: contentType || 'application/pkcs7-mime',
      base64,
      created: Date.now()
    }
  });

  const tab = await chrome.tabs.get(state.tabId).catch(() => null);
  await openCapturedViewer(state.token, tab);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  void (async () => {
    const tabId = source.tabId;
    if (tabId == null) return;
    const state = activeDebugCaptures.get(tabId);
    if (!state) return;

    if (method === 'Target.attachedToTarget') {
      const childSessionId = params?.sessionId;
      if (!childSessionId) return;
      const child = { tabId, sessionId: childSessionId };
      try { await enableFetchCapture(child); } catch (_) {}
      return;
    }

    if (method !== 'Fetch.requestPaused') return;
    const requestId = params?.requestId;
    if (!requestId) return;

    // Con il pattern Response ci aspettiamo responseStatusCode. Gestiamo comunque
    // in modo conservativo eventuali pause in fase Request.
    if (params.responseStatusCode == null && !params.responseErrorReason) {
      await continueFetchRequest(source, requestId);
      return;
    }

    const status = Number(params.responseStatusCode || 0);
    if ([301, 302, 303, 307, 308].includes(status) || !responseLooksLikeSelectedP7m(params, state)) {
      await continueFetchRequest(source, requestId);
      return;
    }

    if (state.captured) {
      await continueFetchRequest(source, requestId);
      return;
    }
    state.captured = true;

    try {
      const bodyResult = await chrome.debugger.sendCommand(source, 'Fetch.getResponseBody', { requestId });
      let base64 = bodyResult?.body || '';
      if (!bodyResult?.base64Encoded) {
        base64 = bytesToBase64(new TextEncoder().encode(base64));
      }
      if (!base64) throw new Error('La risposta P7M intercettata è vuota.');

      const headers = params.responseHeaders || [];
      const filename = filenameFromCdpHeaders(headers, state.filename);
      const contentType = cdpHeader(headers, 'content-type') || 'application/pkcs7-mime';

      // Sostituiamo la risposta con 204: il browser non deve salvare il P7M su disco.
      try {
        await chrome.debugger.sendCommand(source, 'Fetch.fulfillRequest', {
          requestId,
          responseCode: 204,
          responsePhrase: 'No Content',
          responseHeaders: [
            { name: 'Content-Length', value: '0' },
            { name: 'Cache-Control', value: 'no-store' }
          ],
          body: ''
        });
      } catch (_) {
        try { await chrome.debugger.sendCommand(source, 'Fetch.failRequest', { requestId, errorReason: 'Aborted' }); } catch (_) {}
      }

      await storeDebuggerCapture(state, filename, contentType, base64);
      await toast(tabId, state.frameId, `P7M Preview: ${filename} acquisito. Apro l’anteprima…`, 'success');
      await stopDebuggerCapture(tabId);
    } catch (error) {
      try { await continueFetchRequest(source, requestId); } catch (_) {}
      state.captured = false;
      await toast(tabId, state.frameId, `P7M Preview: risposta trovata ma non leggibile — ${error?.message || error}`, 'error');
      await stopDebuggerCapture(tabId);
    }
  })();
});

chrome.debugger.onDetach.addListener((source, reason) => {
  const tabId = source.tabId;
  if (tabId == null) return;
  const state = activeDebugCaptures.get(tabId);
  if (!state) return;
  activeDebugCaptures.delete(tabId);
  if (state.timeoutId) clearTimeout(state.timeoutId);
  void toast(tabId, state.frameId, `P7M Preview: intercettazione interrotta da Chrome (${reason}).`, 'error');
});

// Questa funzione viene eseguita nel MAIN world soltanto per richiamare il metodo
// di download del portale. I byte sono acquisiti dal debugger, non dalla pagina.
function invokeAngularP7mDownload(marker, filename, ngClickText) {
  const safeName = String(filename || 'documento.p7m');
  const escapedMarker = String(marker || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const el = document.querySelector(`[data-p7m-preview-marker="${escapedMarker}"]`);
  if (!el) return { ok: false, stage: 'element', error: 'Elemento dell’allegato non trovato' };

  const ng = window.angular;
  if (!ng?.element) return { ok: false, stage: 'angular', error: 'AngularJS non è accessibile nella pagina' };

  const filenameFromObject = obj => {
    if (!obj || typeof obj !== 'object') return '';
    for (const key of ['fileName', 'filename', 'name', 'file_name', 'displayName', 'description']) {
      const value = obj[key];
      if (typeof value === 'string' && value) return value;
    }
    return '';
  };
  const normalize = value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const sameAttachment = obj => {
    const found = normalize(filenameFromObject(obj));
    const wanted = normalize(safeName);
    return found && (found === wanted || found.endsWith(wanted) || wanted.endsWith(found));
  };

  let injector = null;
  for (const node of [el, document.body, document.documentElement, document.querySelector('[ng-app]'), document.querySelector('[data-ng-app]')]) {
    if (!node || injector) continue;
    try { injector = ng.element(node).injector?.() || null; } catch (_) {}
  }

  let rootScope = null;
  try { if (injector) rootScope = injector.get('$rootScope'); } catch (_) {}
  const scopes = [];
  const seen = new Set();
  const add = scope => {
    if (!scope || typeof scope !== 'object' || seen.has(scope)) return;
    seen.add(scope);
    scopes.push(scope);
  };

  let node = el;
  for (let i = 0; node && i < 15; i++, node = node.parentElement) {
    try {
      const wrapped = ng.element(node);
      add(wrapped.scope?.());
      add(wrapped.isolateScope?.());
    } catch (_) {}
  }

  const queue = rootScope ? [rootScope] : [];
  let guard = 0;
  while (queue.length && guard++ < 12000) {
    const scope = queue.shift();
    if (!scope || seen.has(scope)) continue;
    add(scope);
    let child = scope.$$childHead;
    let childGuard = 0;
    while (child && childGuard++ < 2000) {
      if (!seen.has(child)) queue.push(child);
      child = child.$$nextSibling;
    }
  }

  const expr = String(ngClickText || el.getAttribute('ng-click') || el.getAttribute('data-ng-click') || el.getAttribute('x-ng-click') || '');
  const attachmentVar = (expr.match(/([A-Za-z_$][\w$]*)\.isMessage\b/) || [])[1] || 'attachment';
  const viewerVar = (expr.match(/([A-Za-z_$][\w$]*)\.downloadAttachment\s*\(/) || [])[1] || 'messageViewer';

  let attachment = null;
  let viewer = null;
  let matchedScope = null;
  for (const scope of scopes) {
    const candidateAttachment = scope?.[attachmentVar] || scope?.attachment;
    if (candidateAttachment && sameAttachment(candidateAttachment)) {
      attachment = candidateAttachment;
      matchedScope = scope;
      const candidateViewer = scope?.[viewerVar] || scope?.messageViewer;
      if (candidateViewer && typeof candidateViewer.downloadAttachment === 'function') viewer = candidateViewer;
      break;
    }
  }

  if (!attachment) {
    for (const scope of scopes) {
      for (const key of Object.keys(scope || {})) {
        if (key.startsWith('$')) continue;
        let value;
        try { value = scope[key]; } catch (_) { continue; }
        if (value && typeof value === 'object' && sameAttachment(value)) {
          attachment = value;
          matchedScope = scope;
          break;
        }
      }
      if (attachment) break;
    }
  }

  if (attachment && !viewer && matchedScope) {
    let cursor = matchedScope;
    for (let i = 0; cursor && i < 30; i++, cursor = cursor.$parent) {
      const candidate = cursor?.[viewerVar] || cursor?.messageViewer;
      if (candidate && typeof candidate.downloadAttachment === 'function') {
        viewer = candidate;
        break;
      }
    }
  }
  if (!viewer) {
    for (const scope of scopes) {
      for (const key of Object.keys(scope || {})) {
        if (key.startsWith('$')) continue;
        let value;
        try { value = scope[key]; } catch (_) { continue; }
        if (value && typeof value === 'object' && typeof value.downloadAttachment === 'function') {
          viewer = value;
          break;
        }
      }
      if (viewer) break;
    }
  }

  if (!attachment) return { ok: false, stage: 'attachment', error: `Allegato ${safeName} non trovato nello scope AngularJS` };

  try {
    if (viewer && typeof viewer.downloadAttachment === 'function') {
      const messageId = viewer?.message?.messageIdentifier
        ?? matchedScope?.messageViewer?.message?.messageIdentifier
        ?? matchedScope?.message?.messageIdentifier
        ?? null;
      viewer.downloadAttachment(messageId, attachment);
      return { ok: true, stage: 'direct' };
    }

    if ('isMessage' in attachment) {
      const original = attachment.isMessage;
      attachment.isMessage = false;
      try {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      } finally {
        attachment.isMessage = original;
      }
      return { ok: true, stage: 'forced-click' };
    }
  } catch (error) {
    return { ok: false, stage: 'invoke', error: String(error?.message || error) };
  }

  return { ok: false, stage: 'viewer', error: 'Metodo downloadAttachment non trovato' };
}

chrome.runtime.onInstalled.addListener(setupMenus);
chrome.runtime.onStartup.addListener(setupMenus);
setupMenus();

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === 'rememberP7mContext' && sender.tab?.id != null) {
    const key = sender.tab.id;
    if (message.available) {
      contextByTab.set(key, {
        marker: message.marker,
        filename: message.filename,
        ngClick: message.ngClick || '',
        frameId: sender.frameId ?? 0,
        pageUrl: message.pageUrl || '',
        time: Date.now()
      });
    } else {
      contextByTab.delete(key);
    }
    return;
  }

  if (message?.type === 'openP7m' && message.url) {
    openViewer(message.url, sender.tab?.id ?? null, Boolean(message.newTab));
    return;
  }

  if (message?.type === 'capturedP7mStored' && message.token) {
    openCapturedViewer(message.token, sender.tab).catch(console.error);
  }
});


// Fallback DOM: se il context script non ha registrato il target (es. iframe dinamico),
// cerca i controlli P7M nel frame in cui è stato aperto il menu contestuale.
function discoverP7mContextInFrame() {
  const clean = value => {
    if (!value) return null;
    const match = String(value).replace(/\u00a0/g, ' ').trim().match(/([^\\/:*?"<>|\r\n]+?\.p7m)/i);
    return match ? match[1].trim() : null;
  };
  const filenameOf = el => {
    if (!(el instanceof Element)) return null;
    for (const attr of ['download','title','aria-label','data-filename','data-file-name','data-name']) {
      const found = clean(el.getAttribute?.(attr));
      if (found) return found;
    }
    try {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node, guard = 0;
      while ((node = walker.nextNode()) && guard++ < 250) {
        const found = clean(node.nodeValue || '');
        if (found) return found;
      }
    } catch (_) {}
    const inner = typeof el.innerText === 'string' ? el.innerText : '';
    for (const line of inner.split(/\r?\n/)) {
      const found = clean(line);
      if (found) return found;
    }
    return clean(el.textContent || '');
  };
  const selector = '[ng-click], [data-ng-click], [x-ng-click], a[href], button, [role="button"], .btn';
  const candidates = [];
  for (const el of document.querySelectorAll(selector)) {
    const filename = filenameOf(el);
    if (!filename) continue;
    const marker = `p7m-fallback-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    el.setAttribute('data-p7m-preview-marker', marker);
    candidates.push({
      marker,
      filename,
      ngClick: el.getAttribute('ng-click') || el.getAttribute('data-ng-click') || el.getAttribute('x-ng-click') || ''
    });
    if (candidates.length >= 20) break;
  }
  return candidates;
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void (async () => {
    if (info.menuItemId === 'open-p7m-link' && info.linkUrl) {
      await openViewer(info.linkUrl, tab?.id ?? null, true);
      return;
    }

    if (info.menuItemId !== 'open-p7m-element' || tab?.id == null) return;

    let context = contextByTab.get(tab.id);
    if (!context || Date.now() - context.time > 60000) {
      // Fallback: interroga tutti i frame e usa quello che ha un contesto recente.
      try {
        const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
        for (const frame of frames || []) {
          try {
            const candidate = await chrome.tabs.sendMessage(tab.id, { type: 'getP7mContext' }, { frameId: frame.frameId });
            if (candidate?.ok) {
              context = { ...candidate, frameId: frame.frameId, time: Date.now() };
              break;
            }
          } catch (_) {}
        }
      } catch (_) {}
    }

    if (!context?.marker) {
      // Ultimo fallback: scansione diretta del frame del menu contestuale.
      try {
        const fallbackFrame = Number.isInteger(info.frameId) ? info.frameId : 0;
        const scanned = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [fallbackFrame] },
          world: 'ISOLATED',
          func: discoverP7mContextInFrame
        });
        const candidates = scanned?.[0]?.result || [];
        if (candidates.length === 1) {
          context = { ...candidates[0], frameId: fallbackFrame, time: Date.now() };
        } else if (candidates.length > 1) {
          await toast(tab.id, fallbackFrame, `P7M Preview: il frame contiene ${candidates.length} allegati P7M e non posso stabilire quale hai selezionato. Ricarica la pagina e rifai click destro sul nome del file.`, 'error');
          return;
        }
      } catch (_) {}
    }

    if (!context?.marker) {
      await toast(tab.id, info.frameId ?? 0, 'P7M Preview: non trovo l’allegato selezionato. Ricarica la pagina dopo aver aggiornato l’estensione e rifai click destro sul nome .p7m.', 'error');
      return;
    }

    const frameId = Number.isInteger(context.frameId) ? context.frameId : (Number.isInteger(info.frameId) ? info.frameId : 0);
    await toast(tab.id, frameId, `P7M Preview: preparo l’intercettazione di ${context.filename}…`, 'info');

    try {
      await startDebuggerCapture(tab.id, frameId, context.filename);
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [frameId] },
        world: 'MAIN',
        func: invokeAngularP7mDownload,
        args: [context.marker, context.filename, context.ngClick || '']
      });

      const result = results?.[0]?.result;
      if (!result?.ok) {
        await stopDebuggerCapture(tab.id);
        await toast(tab.id, frameId, `P7M Preview: ${result?.error || 'non è stato possibile avviare il download del portale.'}`, 'error');
        return;
      }

      await toast(tab.id, frameId, `P7M Preview: download avviato dal portale; attendo i byte del P7M…`, 'info');
    } catch (error) {
      await stopDebuggerCapture(tab.id);
      await toast(tab.id, frameId, `P7M Preview: ${error?.message || error}`, 'error');
      console.error('P7M Preview v0.6 capture error', error);
    }
  })();
});

chrome.webNavigation.onBeforeNavigate.addListener(details => {
  if (details.frameId !== 0 || !isP7mUrl(details.url)) return;
  openViewer(details.url, details.tabId, false);
});

chrome.webRequest.onBeforeRequest.addListener(details => {
  requestMethods.set(details.requestId, details.method || 'GET');
}, { urls: ['http://*/*', 'https://*/*'] });

chrome.webRequest.onCompleted.addListener(details => { requestMethods.delete(details.requestId); }, { urls: ['http://*/*', 'https://*/*'] });
chrome.webRequest.onErrorOccurred.addListener(details => { requestMethods.delete(details.requestId); }, { urls: ['http://*/*', 'https://*/*'] });

chrome.webRequest.onHeadersReceived.addListener(details => {
  if (details.initiator && details.initiator.startsWith(EXTENSION_ORIGIN)) return;
  if (!looksLikeP7mResponse(details.responseHeaders)) return;
  rememberP7mResponse(details);
  if (details.type === 'main_frame' && details.tabId >= 0) {
    const method = requestMethods.get(details.requestId) || 'GET';
    if (method === 'GET') openViewer(details.url, details.tabId, false);
  }
}, { urls: ['http://*/*', 'https://*/*'] }, ['responseHeaders']);

chrome.downloads.onCreated.addListener(async item => {
  const src = item.finalUrl || item.url || '';
  const filename = item.filename || '';
  if (!/\.p7m$/i.test(filename) && !isP7mUrl(src)) return;
  if (src.startsWith(EXTENSION_ORIGIN)) return;

  const responseInfo = responseInfoFor(src) || responseInfoFor(item.url || '');
  const directGet = isHttpUrl(src) && (isP7mUrl(src) || responseInfo?.method === 'GET');
  if (!directGet) return;

  try { await chrome.downloads.cancel(item.id); } catch (_) {}
  try { await chrome.downloads.erase({ id: item.id }); } catch (_) {}

  if (wasRecentlyHandled(src)) return;
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const active = tabs[0];
  await chrome.tabs.create({ url: viewerUrl(src), index: active?.index != null ? active.index + 1 : undefined });
});

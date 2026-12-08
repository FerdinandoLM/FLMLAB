const SIGNED_DATA_OID = '1.2.840.113549.1.7.2';

class Asn1Error extends Error {}

function base64ToBytes(text) {
  const clean = text.replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function normalizeCmsBytes(input) {
  let bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const prefix = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 8192)));

  const pem = prefix.match(/-----BEGIN (?:CMS|PKCS7)-----([\s\S]*?)-----END (?:CMS|PKCS7)-----/i);
  if (pem) return base64ToBytes(pem[1]);

  if (/^(?:MIME-Version:|Content-Type:)/i.test(prefix)) {
    let sep = prefix.indexOf('\r\n\r\n');
    let sepLen = 4;
    if (sep < 0) {
      sep = prefix.indexOf('\n\n');
      sepLen = 2;
    }
    if (sep >= 0) {
      const headers = prefix.slice(0, sep);
      const bodyOffset = sep + sepLen;
      if (/Content-Transfer-Encoding:\s*base64/i.test(headers)) {
        const bodyText = new TextDecoder('latin1').decode(bytes.subarray(bodyOffset));
        return base64ToBytes(bodyText);
      }
      return bytes.subarray(bodyOffset);
    }
  }

  return bytes;
}

function readTag(bytes, offset) {
  if (offset >= bytes.length) throw new Asn1Error('Tag ASN.1 troncato.');
  const first = bytes[offset++];
  const tagClass = first >> 6;
  const constructed = Boolean(first & 0x20);
  let tagNumber = first & 0x1f;

  if (tagNumber === 0x1f) {
    tagNumber = 0;
    let count = 0;
    while (offset < bytes.length) {
      const b = bytes[offset++];
      tagNumber = tagNumber * 128 + (b & 0x7f);
      count++;
      if (!(b & 0x80)) break;
      if (count > 6) throw new Asn1Error('Tag ASN.1 troppo lungo.');
    }
  }

  return { tagClass, constructed, tagNumber, offset };
}

function readLength(bytes, offset) {
  if (offset >= bytes.length) throw new Asn1Error('Lunghezza ASN.1 mancante.');
  const first = bytes[offset++];
  if (first < 0x80) return { length: first, indefinite: false, offset };
  if (first === 0x80) return { length: null, indefinite: true, offset };

  const count = first & 0x7f;
  if (count === 0 || count > 6 || offset + count > bytes.length) {
    throw new Asn1Error('Lunghezza ASN.1 non valida.');
  }

  let length = 0;
  for (let i = 0; i < count; i++) length = length * 256 + bytes[offset++];
  return { length, indefinite: false, offset };
}

function parseNode(bytes, start = 0, limit = bytes.length, depth = 0) {
  if (depth > 80) throw new Asn1Error('Struttura ASN.1 troppo profonda.');
  const tag = readTag(bytes, start);
  const len = readLength(bytes, tag.offset);
  const valueStart = len.offset;
  const children = [];
  let valueEnd;
  let end;

  if (len.indefinite) {
    if (!tag.constructed) throw new Asn1Error('Lunghezza indefinita su elemento ASN.1 primitivo.');
    let cursor = valueStart;
    while (cursor + 1 < limit) {
      if (bytes[cursor] === 0 && bytes[cursor + 1] === 0) {
        valueEnd = cursor;
        end = cursor + 2;
        break;
      }
      const child = parseNode(bytes, cursor, limit, depth + 1);
      children.push(child);
      if (child.end <= cursor) throw new Asn1Error('Struttura ASN.1 non avanzante.');
      cursor = child.end;
    }
    if (end == null) throw new Asn1Error('Elemento ASN.1 indefinito non terminato.');
  } else {
    valueEnd = valueStart + len.length;
    end = valueEnd;
    if (valueEnd > limit || valueEnd > bytes.length) throw new Asn1Error('Elemento ASN.1 troncato.');

    if (tag.constructed) {
      let cursor = valueStart;
      while (cursor < valueEnd) {
        const child = parseNode(bytes, cursor, valueEnd, depth + 1);
        children.push(child);
        if (child.end <= cursor) throw new Asn1Error('Struttura ASN.1 non avanzante.');
        cursor = child.end;
      }
      if (cursor !== valueEnd) throw new Asn1Error('Lunghezza ASN.1 incoerente.');
    }
  }

  return {
    start,
    end,
    valueStart,
    valueEnd,
    tagClass: tag.tagClass,
    constructed: tag.constructed,
    tagNumber: tag.tagNumber,
    children
  };
}

function oidFromNode(bytes, node) {
  if (node.tagClass !== 0 || node.tagNumber !== 6) return null;
  const data = bytes.subarray(node.valueStart, node.valueEnd);
  if (!data.length) return '';

  const values = [];
  let value = 0;
  for (const b of data) {
    value = value * 128 + (b & 0x7f);
    if (!(b & 0x80)) {
      values.push(value);
      value = 0;
    }
  }
  if (!values.length) return '';
  const first = values.shift();
  const a = first < 40 ? 0 : first < 80 ? 1 : 2;
  const b = first - a * 40;
  return [a, b, ...values].join('.');
}

function concatChunks(chunks) {
  const size = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function collectOctets(bytes, node, chunks) {
  if (node.tagClass === 0 && node.tagNumber === 4 && !node.constructed) {
    chunks.push(bytes.subarray(node.valueStart, node.valueEnd));
    return;
  }
  for (const child of node.children || []) collectOctets(bytes, child, chunks);
}

function isUniversal(node, tagNumber) {
  return node && node.tagClass === 0 && node.tagNumber === tagNumber;
}

export function extractCmsContent(input) {
  const bytes = normalizeCmsBytes(input);
  const root = parseNode(bytes, 0, bytes.length);
  if (!isUniversal(root, 16) || root.children.length < 2) {
    throw new Asn1Error('Il file non contiene una struttura CMS ContentInfo valida.');
  }

  const contentType = oidFromNode(bytes, root.children[0]);
  if (contentType !== SIGNED_DATA_OID) {
    throw new Asn1Error(`Il contenuto CMS non è SignedData (${contentType || 'OID sconosciuto'}).`);
  }

  const wrapper = root.children[1];
  if (wrapper.tagClass !== 2 || wrapper.tagNumber !== 0) {
    throw new Asn1Error('SignedData CMS non trovato.');
  }

  const signedData = wrapper.children.find(n => isUniversal(n, 16));
  if (!signedData || signedData.children.length < 3) {
    throw new Asn1Error('Struttura SignedData incompleta.');
  }

  const encap = signedData.children[2];
  if (!isUniversal(encap, 16) || encap.children.length < 2) {
    throw new Asn1Error('Contenuto incapsulato non presente: la firma potrebbe essere detached.');
  }

  const eContentType = oidFromNode(bytes, encap.children[0]);
  const eContent = encap.children.find((n, i) => i > 0 && n.tagClass === 2 && n.tagNumber === 0);
  if (!eContent) throw new Asn1Error('Il P7M non contiene il documento incapsulato.');

  const chunks = [];
  collectOctets(bytes, eContent, chunks);
  if (!chunks.length) throw new Asn1Error('Impossibile leggere il documento incapsulato.');

  const signerInfos = signedData.children[signedData.children.length - 1];
  const signerCount = isUniversal(signerInfos, 17) ? signerInfos.children.length : null;

  return {
    content: concatChunks(chunks),
    contentType,
    eContentType,
    signerCount
  };
}

export function extractNestedP7m(input, filename = 'documento.p7m', maxDepth = 5) {
  let bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let name = filename || 'documento.p7m';
  const layers = [];

  for (let depth = 0; depth < maxDepth; depth++) {
    const normalized = normalizeCmsBytes(bytes);
    const result = extractCmsContent(normalized);
    layers.push({ eContentType: result.eContentType, signerCount: result.signerCount });
    bytes = result.content;
    name = stripOneP7m(name);

    if (depth >= maxDepth - 1) break;
    try {
      extractCmsContent(bytes);
    } catch (_) {
      break;
    }
  }

  return { content: bytes, filename: name || 'documento', layers };
}

export function looksLikeAsn1(bytes) {
  return bytes && bytes.length > 4 && bytes[0] === 0x30;
}

export function stripOneP7m(name) {
  return String(name || 'documento.p7m').replace(/\.p7m$/i, '') || 'documento';
}

export function filenameFromResponse(response, sourceUrl) {
  const cd = response.headers.get('content-disposition') || '';
  const star = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (star) {
    try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch (_) {}
  }
  const plain = cd.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  if (plain) return (plain[1] || plain[2] || '').trim();

  try {
    const u = new URL(sourceUrl);
    const last = u.pathname.split('/').filter(Boolean).pop();
    if (last) return decodeURIComponent(last);
  } catch (_) {}
  return 'documento.p7m';
}

function startsWithAscii(bytes, text) {
  if (bytes.length < text.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[i] !== text.charCodeAt(i)) return false;
  return true;
}

function ext(name) {
  const m = String(name).toLowerCase().match(/\.([a-z0-9]{1,10})$/);
  return m ? m[1] : '';
}

export function detectMime(bytes, filename = '') {
  if (startsWithAscii(bytes, '%PDF-')) return 'application/pdf';
  if (bytes.length >= 8 && bytes[0] === 0x89 && startsWithAscii(bytes.subarray(1), 'PNG\r\n\x1a\n')) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (startsWithAscii(bytes, 'GIF87a') || startsWithAscii(bytes, 'GIF89a')) return 'image/gif';
  if (bytes.length >= 12 && startsWithAscii(bytes, 'RIFF') && startsWithAscii(bytes.subarray(8), 'WEBP')) return 'image/webp';
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const e = ext(filename);
    if (e === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (e === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (e === 'pptx') return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    return 'application/zip';
  }

  const e = ext(filename);
  const known = {
    xml: 'application/xml', txt: 'text/plain', csv: 'text/csv', html: 'text/html', htm: 'text/html',
    json: 'application/json', rtf: 'application/rtf', pdf: 'application/pdf', png: 'image/png',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp'
  };
  if (known[e]) return known[e];

  const probe = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 1024))).replace(/^\uFEFF/, '').trimStart();
  if (probe.startsWith('<?xml') || /^<[A-Za-z_:][^>]*>/.test(probe)) return 'application/xml';

  let printable = 0;
  const sample = bytes.subarray(0, Math.min(bytes.length, 2048));
  for (const b of sample) if (b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127) || b >= 0xc0) printable++;
  if (sample.length && printable / sample.length > 0.92) return 'text/plain';
  return 'application/octet-stream';
}

export async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

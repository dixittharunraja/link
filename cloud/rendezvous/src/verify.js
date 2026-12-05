// Proof that a device owns its rendezvous address: its certificate hashes to the address, and it signed
// this socket's challenge with the certificate's key. Kept apart from index.js so it runs under Node tests.

// What a device signs: this prefix and the challenge, so the signature cannot be reused elsewhere.
// Matches signed_message in core/internet.rs and LinkRendezvous.java.
const SIGNED_PREFIX = 'link-rendezvous-v1:';
const MAX_FIELD = 16 * 1024;

/** Whether `hello` proves the address: its certificate hashes to it and signed this socket's challenge. */
export async function verifyHello(meta, hello) {
  try {
    const cert = unbase64(hello.cert);
    const sig = unbase64(hello.sig);
    if (hex(new Uint8Array(await crypto.subtle.digest('SHA-256', cert))) !== meta.address) return false;
    const spki = subjectPublicKeyInfo(cert);
    const data = new TextEncoder().encode(SIGNED_PREFIX + meta.nonce);
    // The PC's key is ECDSA P-256 and the phone's RSA; the certificate's key decides which import works.
    try {
      const key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, ecdsaDerToRaw(sig), data);
    } catch {
      const key = await crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, data);
    }
  } catch {
    return false;
  }
}

/** One DER element at `at`: its tag, where its content starts and where it ends. */
function tlv(bytes, at) {
  const tag = bytes[at];
  let len = bytes[at + 1];
  let start = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4) throw new Error('bad length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + bytes[start + i];
    start += n;
  }
  const end = start + len;
  if (end > bytes.length) throw new Error('truncated');
  return { tag, at, start, end };
}

function children(bytes, parent) {
  const out = [];
  for (let at = parent.start; at < parent.end; ) {
    const child = tlv(bytes, at);
    out.push(child);
    at = child.end;
  }
  return out;
}

/** The certificate's SubjectPublicKeyInfo, as DER (X.509: Certificate > TBSCertificate > 7th field, counting the optional version). */
function subjectPublicKeyInfo(certBytes) {
  const bytes = new Uint8Array(certBytes);
  const cert = tlv(bytes, 0);
  const tbs = tlv(bytes, cert.start);
  let fields = children(bytes, tbs);
  if (fields[0]?.tag === 0xa0) fields = fields.slice(1);
  // serialNumber, signature, issuer, validity, subject, subjectPublicKeyInfo
  const spki = fields[5];
  if (!spki || spki.tag !== 0x30) throw new Error('no public key');
  return bytes.slice(spki.at, spki.end);
}

/** ECDSA-Sig-Value (DER SEQUENCE of r and s) to the fixed 64-byte form WebCrypto verifies. */
function ecdsaDerToRaw(sig) {
  const bytes = new Uint8Array(sig);
  const seq = tlv(bytes, 0);
  const [r, s] = children(bytes, seq);
  const out = new Uint8Array(64);
  for (const [part, offset] of [[r, 0], [s, 32]]) {
    let value = bytes.slice(part.start, part.end);
    while (value.length > 32 && value[0] === 0) value = value.slice(1);
    if (value.length > 32) throw new Error('bad signature');
    out.set(value, offset + 32 - value.length);
  }
  return out;
}

export function hex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function unbase64(text) {
  if (typeof text !== 'string' || text.length > MAX_FIELD) throw new Error('bad base64');
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
}

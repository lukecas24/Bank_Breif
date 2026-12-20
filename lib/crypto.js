import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// AES-256-GCM. Format: v1:iv:tag:ct (base64 parts). Key read lazily from TOKEN_ENC_KEY.
function key() {
  const k = Buffer.from(process.env.TOKEN_ENC_KEY || '', 'base64');
  if (k.length !== 32) throw new Error('TOKEN_ENC_KEY must be 32 bytes, base64');
  return k;
}

export function encrypt(plain) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

export function decrypt(enc) {
  const parts = String(enc).split(':');
  if (parts[0] !== 'v1') throw new Error('unknown encryption version');
  if (parts.length !== 4) throw new Error('malformed ciphertext');
  const [, iv, tag, ct] = parts.map((p, i) => (i ? Buffer.from(p, 'base64') : p));
  if (iv.length !== 12 || tag.length !== 16) throw new Error('malformed ciphertext');
  const d = createDecipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

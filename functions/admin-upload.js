// Staff-only photo upload. POST { data: <base64 image> } -> { url } (public Supabase Storage link).
// The browser shrinks photos first; the server still checks size and the real file type (not the name the browser claims).
import crypto from 'node:crypto';
import { getDb } from './lib/db.js';
import { json, originAllowed } from './lib/http.js';
import { staffFrom } from './lib/staff-auth.js';

const MAX_BYTES = 4 * 1024 * 1024;            // Netlify functions accept about 6 MB of request, and base64 adds a third
const BUCKET = 'site-images';

export function sniff(buf) {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ['jpg', 'image/jpeg'];
  if (buf.length > 12 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return ['png', 'image/png'];
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return ['webp', 'image/webp'];
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'GIF8') return ['gif', 'image/gif'];
  return null;
}

export const handler = async (event) => {
  if (!staffFrom(event)) return json(401, { error: 'Sign in required' });
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!originAllowed(event)) return json(403, { error: 'Request origin not allowed' });
  let b;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
    if (raw.length > MAX_BYTES * 1.4) return json(413, { error: 'That photo is too large. Try a smaller one.' });
    b = JSON.parse(raw);
  } catch { return json(400, { error: 'Bad upload.' }); }
  const b64 = String(b?.data || '').replace(/^data:[^,]*,/, '');
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(b64)) return json(400, { error: 'Bad upload.' });
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length || buf.length > MAX_BYTES) return json(413, { error: 'That photo is too large. Try a smaller one.' });
  const kind = sniff(buf);
  if (!kind) return json(400, { error: 'Only JPG, PNG, WebP or GIF photos can be uploaded.' });
  const d = new Date(), key = `u/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomBytes(8).toString('hex')}.${kind[0]}`;
  const db = getDb();
  const { error } = await db.storage.from(BUCKET).upload(key, buf, { contentType: kind[1], cacheControl: '31536000', upsert: false });
  if (error) return json(500, { error: 'Could not store the photo. Did you run schema/005-site-content.sql?' });
  return json(200, { ok: true, url: db.storage.from(BUCKET).getPublicUrl(key).data.publicUrl });
};

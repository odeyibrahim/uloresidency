// Staff-only promo editor API. GET list | POST save | DELETE ?slug=
import { getDb } from './lib/db.js';
import { json, readJson, originAllowed } from './lib/http.js';
import { staffFrom } from './lib/staff-auth.js';
import { triggerRebuild } from './lib/rebuild.js';
const D = v => (v ? (isNaN(Date.parse(v)) ? undefined : new Date(v).toISOString()) : null);
export const handler = async (event) => {
  if (!staffFrom(event)) return json(401, { error: 'Sign in required' });
  const db = getDb();
  if (event.httpMethod === 'GET') { const { data } = await db.from('site_promos').select('*').order('created_at', { ascending: false }).limit(100); return json(200, { promos: data || [] }); }
  if (!originAllowed(event)) return json(403, { error: 'Request origin not allowed' });
  if (event.httpMethod === 'DELETE') {
    const slug = (event.queryStringParameters || {}).slug || '';
    if (!/^[a-z0-9-]{2,60}$/.test(slug)) return json(400, { error: 'Bad slug' });
    await db.from('site_promos').delete().eq('slug', slug); return json(200, { ok: true, rebuild: await triggerRebuild() });
  }
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  const b = readJson(event) || {};
  const row = { slug: String(b.slug || '').trim(), title: String(b.title || '').trim().slice(0, 120), banner_text: String(b.banner_text || '').slice(0, 160), body: String(b.body || '').slice(0, 8000),
    image_url: String(b.image_url || '').trim(), cta_label: String(b.cta_label || 'Book now').slice(0, 40), starts_at: D(b.starts_at), ends_at: D(b.ends_at), published: b.published === true, updated_at: new Date().toISOString() };
  if (!/^[a-z0-9-]{2,60}$/.test(row.slug)) return json(400, { error: 'Address: 2 to 60 lowercase letters, numbers or dashes.' });
  if (row.title.length < 3) return json(400, { error: 'Add a title.' });
  if (row.image_url && !/^https:\/\//.test(row.image_url) && !/^\/images\/[\w.-]+$/.test(row.image_url)) return json(400, { error: 'Image link must start with https://' });
  if (row.starts_at === undefined || row.ends_at === undefined) return json(400, { error: 'Check the dates.' });
  const { error } = await db.from('site_promos').upsert(row, { onConflict: 'slug' });
  return error ? json(500, { error: 'Could not save.' }) : json(200, { ok: true, rebuild: await triggerRebuild() });
};

// Staff-only site editor API.  GET -> current content | POST -> validate, save, rebuild | DELETE -> back to the repo version.
// Only fields listed in lib/content.js can change; prices, room ids, slugs and guest limits cannot.
import { getDb } from './lib/db.js';
import { json, originAllowed } from './lib/http.js';
import { staffFrom } from './lib/staff-auth.js';
import { baseContent } from './lib/site-config.js';
import { mergeContent } from './lib/content.js';
import { triggerRebuild } from './lib/rebuild.js';

const MAX_BODY = 200000;
function readBody(event) {
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  if (!raw || raw.length > MAX_BODY) return null;
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

export const handler = async (event) => {
  const who = staffFrom(event);
  if (!who) return json(401, { error: 'Sign in required' });
  let base;
  try { base = baseContent(); } catch { return json(500, { error: 'The site file is missing from the server bundle. Check included_files in netlify.toml.' }); }
  const db = getDb();

  if (event.httpMethod === 'GET') {
    const { data, error } = await db.from('site_content').select('value,updated_at,updated_by').eq('key', 'site').maybeSingle();
    if (error) return json(500, { error: 'Could not load saved edits. Did you run schema/005-site-content.sql?' });
    const m = data?.value ? mergeContent(base, data.value) : null;
    return json(200, {
      content: m?.ok ? m.content : base, source: m?.ok ? 'saved' : 'repo',
      warning: m && !m.ok ? 'The saved edits were not valid, so the repo version is shown.' : undefined,
      updatedAt: data?.updated_at || null, updatedBy: data?.updated_by || null, canPublish: /^https:\/\/api\.netlify\.com\/build_hooks\//.test(process.env.NETLIFY_BUILD_HOOK || '')
    });
  }

  if (!originAllowed(event)) return json(403, { error: 'Request origin not allowed' });

  if (event.httpMethod === 'DELETE') {
    const { error } = await db.from('site_content').delete().eq('key', 'site');
    if (error) return json(500, { error: 'Could not reset.' });
    return json(200, { ok: true, rebuild: await triggerRebuild() });
  }
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  const input = readBody(event);
  if (!input) return json(400, { error: 'Nothing to save, or the request was too large.' });
  const m = mergeContent(base, input);
  if (!m.ok) return json(400, { error: 'Some fields need fixing.', errors: m.errors });
  const { error } = await db.from('site_content').upsert({ key: 'site', value: m.override, updated_at: new Date().toISOString(), updated_by: String(who).slice(0, 40) }, { onConflict: 'key' });
  if (error) return json(500, { error: 'Could not save. Did you run schema/005-site-content.sql?' });
  return json(200, { ok: true, rebuild: await triggerRebuild() });
};

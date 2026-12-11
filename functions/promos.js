// GET /api/promos -> live promotions (published, inside their dates). Public, cached for a minute.
import { getDb } from './lib/db.js';
import { json } from './lib/http.js';
export const handler = async () => {
  const now = new Date().toISOString();
  const { data, error } = await getDb().from('site_promos').select('slug,title,banner_text')
    .eq('published', true).or('starts_at.is.null,starts_at.lte.' + now).or('ends_at.is.null,ends_at.gt.' + now).order('starts_at', { ascending: false }).limit(3);
  if (error) return json(200, { promos: [] });
  return json(200, { promos: data }, { 'Cache-Control': 'public, max-age=60' });
};

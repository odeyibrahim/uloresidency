// GET /offers/<slug> -> a real server-rendered page (good for search engines and sharing).
// Uses the same name, logo, contact details and "visible to Google" switch as the rest of the site.
import { getDb } from './lib/db.js';
import { esc } from './lib/http.js';
import { currentContent } from './lib/site-config.js';
const abs = (S, u) => (String(u || '').startsWith('/') ? S.url + u : u);
const page = (status, S, title, desc, slug, img, inner) => {
  const url = S.url + (slug ? '/offers/' + slug : '/'), im = abs(S, img || S.ogImage);
  const robots = status === 200 && S.indexable ? 'index, follow, max-image-preview:large' : 'noindex, nofollow';
  return { statusCode: status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' },
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · ${esc(S.name)}</title>
<meta name="description" content="${esc(desc)}"><meta name="robots" content="${robots}"><link rel="canonical" href="${esc(url)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:type" content="website"><meta property="og:url" content="${esc(url)}"><meta property="og:image" content="${esc(im)}"><meta name="twitter:card" content="summary_large_image">
<style>:root{--bg:#f8f5ef;--text:#1c1a18;--soft:#6b6158;--gold:#d4a373}@media(prefers-color-scheme:dark){:root{--bg:#1c1a18;--text:#f0ede8;--soft:#b0a79c}}
body{margin:0;background:var(--bg);color:var(--text);font:17px/1.7 system-ui,sans-serif}main{max-width:680px;margin:0 auto;padding:6vh 20px 60px}a.home{color:var(--soft);font-size:14px}
h1{font:italic 400 clamp(2.2rem,7vw,3.4rem)/1.1 Georgia,serif;margin:18px 0}img.p{width:100%;border-radius:8px;margin:12px 0}p{color:var(--soft)}
a.btn{display:inline-block;background:var(--gold);color:#1c1a18;padding:14px 28px;text-decoration:none;letter-spacing:.1em;text-transform:uppercase;font-size:14px;margin-top:20px}</style></head><body><main><a class="home" href="/">← ${esc(S.name)}</a>${inner}</main></body></html>` };
};
export const handler = async (event) => {
  const db = getDb(), S = (await currentContent(db)).site;
  const slug = String((event.queryStringParameters || {}).slug || '').replace(/\/+$/, '');
  const now = new Date().toISOString();
  const { data: p } = /^[a-z0-9-]{2,60}$/.test(slug) ? await db.from('site_promos').select('title,banner_text,body,image_url,cta_label')
    .eq('slug', slug).eq('published', true).or('starts_at.is.null,starts_at.lte.' + now).or('ends_at.is.null,ends_at.gt.' + now).single() : { data: null };
  if (!p) return page(404, S, 'Offer not found', 'This offer has ended.', '', '', '<h1>This offer has ended</h1><a class="btn" href="/#rooms">See our rooms</a>');
  const paras = String(p.body || '').split(/\n{2,}/).map(t => t.trim()).filter(Boolean);
  const desc = (p.banner_text || paras[0] || p.title).slice(0, 160);
  const img = /^https:\/\//.test(p.image_url || '') || /^\/images\/[\w.-]+$/.test(p.image_url || '') ? p.image_url : '';
  return page(200, S, p.title, desc, slug, img, `<h1>${esc(p.title)}</h1>${img ? `<img class="p" src="${esc(abs(S, img))}" alt="${esc(p.title)}">` : ''}${paras.map(t => `<p>${esc(t).replace(/\n/g, '<br>')}</p>`).join('')}<a class="btn" href="/#rooms">${esc(p.cta_label || 'Book now')}</a>`);
};

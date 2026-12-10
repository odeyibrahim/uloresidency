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
<link rel="stylesheet" href="/site.css"></head><body><header class="hdr"><a class="brand" href="/">${esc(S.name)}</a><a class="btn" href="/book/">Book now</a></header><main>${inner}</main><a class="wafab" href="https://wa.me/${esc(S.whatsapp)}">WhatsApp us</a><script src="/site.js"></script></body></html>` };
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
  return page(200, S, p.title, desc, slug, img, `<h1>${esc(p.title)}</h1>${img ? `<img class="hero" src="${esc(abs(S, img))}" alt="${esc(p.title)}">` : ''}${paras.map(t => `<p>${esc(t).replace(/\n/g, '<br>')}</p>`).join('')}<a class="btn" href="/#rooms">${esc(p.cta_label || 'Book now')}</a>`);
};

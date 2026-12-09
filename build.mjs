// Static site generator. Reads content/site.json (+ edits saved in the admin, if Supabase is reachable) and src/home.html, writes public/.
// Run: node build.mjs   (Netlify runs it on every deploy and on every admin save). Never fails because of the network: it falls back to the repo content.
// Env (all optional): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (read saved edits and live promos), SKIP_REMOTE=1, SKIP_IMAGE_DOWNLOAD=1.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { mergeContent } from './functions/lib/content.js';
import { tierLines } from './functions/lib/refund.js';

const BASE = JSON.parse(fs.readFileSync('content/site.json', 'utf8')), OUT = 'public';
const sbUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, ''), sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const remote = !!(sbUrl && sbKey && !process.env.SKIP_REMOTE);
const sb = async q => { const r = await fetch(`${sbUrl}/rest/v1/${q}`, { headers: { apikey: sbKey, Authorization: 'Bearer ' + sbKey }, signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };

// ---------- content: repo + saved edits ----------
let C = BASE, source = 'repo content only';
if (remote) {
  try {
    const rows = await sb('site_content?key=eq.site&select=value');
    if (rows[0]?.value) { const m = mergeContent(BASE, rows[0].value); if (m.ok) { C = m.content; source = 'repo + saved edits'; } else console.warn('saved edits ignored:', m.errors.join('; ')); }
    else source = 'repo content (no saved edits yet)';
  } catch (e) { console.warn('could not read saved edits, using the repo version:', e.message); }
}
C = structuredClone(C);
let promos = [];
if (remote) { try { const now = Date.now(); promos = (await sb('site_promos?published=eq.true&select=slug,starts_at,ends_at')).filter(p => (!p.starts_at || Date.parse(p.starts_at) <= now) && (!p.ends_at || Date.parse(p.ends_at) > now)); } catch { /* sitemap just omits promos */ } }

// ---------- photos: copy remote images into public/images so the site never depends on other sites ----------
const IMG = path.join(OUT, 'images'); let copied = 0, wanted = 0;
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg' };
const map = new Map();
async function localize(u) {
  if (typeof u !== 'string' || !/^https:\/\//.test(u)) return u;
  if (map.has(u)) return map.get(u);
  wanted++;
  const name = crypto.createHash('sha1').update(u).digest('hex').slice(0, 12);
  try {
    fs.mkdirSync(IMG, { recursive: true });
    const have = fs.readdirSync(IMG).find(f => f.startsWith(name + '.'));
    if (have) { map.set(u, '/images/' + have); copied++; return map.get(u); }
    const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
    const ct = (r.headers.get('content-type') || '').split(';')[0].trim(), buf = Buffer.from(await r.arrayBuffer());
    if (!r.ok || !EXT[ct] || buf.length < 200 || buf.length > 12e6) throw new Error(`HTTP ${r.status} ${ct}`);
    fs.writeFileSync(path.join(IMG, name + EXT[ct]), buf); map.set(u, `/images/${name}${EXT[ct]}`); copied++;
  } catch (e) { console.warn('kept remote photo (could not copy):', u, e.message); map.set(u, u); }
  return map.get(u);
}
if (!process.env.SKIP_IMAGE_DOWNLOAD) {
  const urls = new Set([C.site.logo, C.site.heroImage, C.site.ogImage, ...C.gallery, ...C.rooms.flatMap(r => [r.hero, ...r.gallery])]);
  const list = [...urls]; for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(localize));
  for (const k of ['logo', 'heroImage', 'ogImage']) C.site[k] = map.get(C.site[k]) || C.site[k];
  C.gallery = C.gallery.map(u => map.get(u) || u);
  for (const r of C.rooms) { r.hero = map.get(r.hero) || r.hero; r.gallery = r.gallery.map(u => map.get(u) || u); }
}

const S = C.site;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '₦' + Math.round(n).toLocaleString('en-NG');
const priceText = r => (r.from ? 'from ' : '') + money(r.price) + ' / night';
const url = p => S.url + p, abs = u => (String(u).startsWith('/') ? S.url + u : u), today = new Date().toISOString().slice(0, 10);
const jsStr = s => JSON.stringify(String(s)).replace(/</g, '\\u003c');
const write = (p, t) => { const f = path.join(OUT, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
for (const d of ['rooms', 'gallery', 'contact', 'refund-policy', 'privacy-policy']) fs.rmSync(path.join(OUT, d), { recursive: true, force: true });
const prices = C.rooms.map(r => r.price), lowest = Math.min(...prices), highest = Math.max(...prices);
const ld = o => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...o }).replace(/</g, '\\u003c')}</script>`;
const hotel = () => ({ '@type': 'Hotel', name: S.name, url: url('/'), image: abs(S.ogImage), telephone: S.phone, sameAs: [S.instagram], numberOfRooms: S.roomsTotal,
  priceRange: `${money(lowest)} - ${money(highest)}`, checkinTime: S.checkIn, checkoutTime: S.checkOut,
  address: { '@type': 'PostalAddress', streetAddress: S.street, addressLocality: S.locality, addressRegion: S.region, addressCountry: S.country } });
function head({ title, desc, path: p, img = S.ogImage, extra = [] }) {
  const im = abs(img);
  return [`<meta name="description" content="${esc(desc)}"/>`, `<link rel="canonical" href="${esc(url(p))}"/>`,
    `<meta name="robots" content="${S.indexable ? 'index, follow, max-image-preview:large' : 'noindex, nofollow'}"/>`,
    `<meta property="og:title" content="${esc(title)}"/>`, `<meta property="og:description" content="${esc(desc)}"/>`, '<meta property="og:type" content="website"/>',
    `<meta property="og:url" content="${esc(url(p))}"/>`, `<meta property="og:site_name" content="${esc(S.name)}"/>`, '<meta property="og:locale" content="en_NG"/>',
    `<meta property="og:image" content="${esc(im)}"/>`, '<meta name="twitter:card" content="summary_large_image"/>', `<meta name="twitter:title" content="${esc(title)}"/>`,
    `<meta name="twitter:description" content="${esc(desc)}"/>`, `<meta name="twitter:image" content="${esc(im)}"/>`, ...extra].join('\n');
}
const crumbs = items => ld({ '@type': 'BreadcrumbList', itemListElement: items.map(([name, p], i) => ({ '@type': 'ListItem', position: i + 1, name, item: url(p) })) });

// ---------- home ----------
const roomSection = (r, i) => `<section class="room" id="${r.id}" data-room="${r.id}" aria-label="${esc(r.name)}"><div class="room-bg"><img src="${esc(r.hero)}" alt="${esc(r.name)} at ${esc(S.name)}, ${esc(S.locality)}, Lagos" loading="lazy" decoding="async"/></div><div class="room-num" aria-hidden="true">0${i + 1}</div>
<div class="card"><div class="badge">${esc(r.badge)}</div><h2>${esc(r.name)}</h2><div class="price">${priceText(r)}</div><p class="desc">${esc(r.desc)}</p>
<ul class="tags">${r.tags.map(t => `<li>${esc(t)}</li>`).join('')}</ul><div class="meta">${r.meta.map(m => `<span>${esc(m)}</span>`).join('')}</div><div class="avail" id="av-${r.id}"></div>
<div class="acts"><button class="btn btn-gold" data-book="${r.id}">Check availability</button><button class="btn btn-line" data-photos="${r.id}">See photos</button><a class="btn btn-line" href="/rooms/${r.slug}/">Room details</a></div></div></section>`;
const roomsJson = C.rooms.map(({ id, name, price, units, max, hero, meta, availKeys, gallery }) => ({ id, name, price, units, max, hero, meta, availKeys, gallery }));
const address = `${S.street}, ${S.locality}, ${S.region}, Nigeria`;
const fill = {
  TITLE: esc(S.title), HEAD_SEO: head({ title: S.title, desc: S.description, path: '/', extra: [ld(hotel())] }), LOGO: esc(S.logo), HERO_IMAGE: esc(S.heroImage),
  PILLS: C.rooms.map(r => `<a href="#${r.id}">${esc(r.name)}</a>`).join(''),
  MENU_ROOMS: C.rooms.map(r => `<a class="big" href="#${r.id}">${esc(r.name)}</a>`).join(''),
  IDX: C.rooms.map(r => `<a href="#${r.id}"><i style="background-image:url('${esc(r.hero)}')"></i><span>${esc(r.name)}<small>${priceText(r)}</small></span></a>`).join(''),
  ROOM_SECTIONS: C.rooms.map(roomSection).join('\n'), ROOM_OPTIONS: C.rooms.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join(''),
  GALLERY: C.gallery.map((g, i) => `<button type="button" aria-label="Open photo ${i + 1}"><img src="${esc(g)}" alt="${esc(S.name)} photo ${i + 1}" loading="lazy"></button>`).join(''),
  ROOMS_JSON: JSON.stringify(roomsJson).replace(/</g, '\\u003c'), HERO_LEAD: esc(S.heroLead), STORY: S.story.map(p => `<p data-r>${p}</p>`).join(''),
  FAC: `<ul class="fac" data-r>${S.facilities.map(f => `<li>${esc(f)}</li>`).join('')}</ul>`, ROOMS_TOTAL: esc(S.roomsTotal), ROOM_TYPES: C.rooms.length,
  STORY_HEADING: esc(S.storyHeading), ROOMS_HEADING: esc(S.roomsHeading), FOOTER_BLURB: esc(S.footerBlurb),
  WA: esc(S.whatsapp), PHONE: esc(S.phone), PHONE_TEXT: esc(S.phoneText), PHONE_TEXT_JS: jsStr(S.phoneText), INSTAGRAM: esc(S.instagram), MAP: esc(S.map),
  ADDRESS_HTML: `${esc(S.street)}<br>${esc(S.locality)}, Lagos`, ADDRESS_JS: jsStr(address.replace('Street,', 'St,').replace('Dr.', 'Dr')), CHECKIN: esc(S.checkIn), CHECKOUT: esc(S.checkOut) };
let home = fs.readFileSync('src/home.html', 'utf8');
for (const [k, v] of Object.entries(fill)) home = home.split(`{{${k}}}`).join(v);
if (/\{\{[A-Z_]+\}\}/.test(home)) throw new Error('Unfilled marker in home template: ' + home.match(/\{\{[A-Z_]+\}\}/)[0]);
write('index.html', home);

// ---------- shared shell for the other pages ----------
const css = `:root{--bg:#f8f5ef;--text:#1c1a18;--soft:#6b6158;--border:#e5dfd8;--gold:#d4a373;--gd:#8f6a3a}@media(prefers-color-scheme:dark){:root{--bg:#1c1a18;--text:#f0ede8;--soft:#b0a79c;--border:#3a3630;--gd:#d4a373}}
*{box-sizing:border-box;margin:0}body{background:var(--bg);color:var(--text);font:17px/1.7 system-ui,-apple-system,sans-serif}a{color:inherit}img{display:block;max-width:100%;height:auto}
.h{background:#1c1a18;color:#fff;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:10px max(16px,4vw)}.h img{height:42px}.h nav{display:flex;gap:6px 22px;flex-wrap:wrap;align-items:center;font-size:13px;letter-spacing:.14em;text-transform:uppercase}.h nav a{text-decoration:none;padding:12px 0}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:46px;padding:0 24px;background:var(--gold);color:#1c1a18!important;text-decoration:none;font-size:13px;letter-spacing:.14em;text-transform:uppercase}.btn.o{background:none;border:1px solid var(--border);color:var(--text)!important}
main{max-width:980px;margin:0 auto;padding:28px max(16px,4vw) 70px}.crumb{font-size:14px;color:var(--soft);margin-bottom:18px}h1{font:italic 400 clamp(2.3rem,7vw,3.6rem)/1.1 Georgia,serif;margin:8px 0 6px}h2{font:italic 400 1.9rem Georgia,serif;margin:36px 0 12px}
.kick{color:var(--gd);letter-spacing:.2em;text-transform:uppercase;font-size:13px}.hero{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:6px;margin:16px 0}p{color:var(--soft);margin:12px 0;max-width:42rem}
.tags,.meta{display:flex;flex-wrap:wrap;gap:8px;list-style:none;padding:0;margin:14px 0}.tags li,.meta span{font-size:14px;padding:5px 14px;border:1px solid var(--border);border-radius:30px;color:var(--soft)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px;margin-top:14px}.grid img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:4px}.row{display:flex;gap:12px;flex-wrap:wrap;margin:22px 0}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}.cards a{border:1px solid var(--border);padding:14px;text-decoration:none;border-radius:6px}.cards small{display:block;color:var(--soft)}
footer{background:#1c1a18;color:#d8d2c9;padding:34px max(16px,4vw);font-size:15px}footer a{display:inline-block;padding:8px 14px 8px 0}`;
const page = ({ title, desc, path: p, body, extra = [], img, status }) => write(status ? p : p + 'index.html', `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
${head({ title, desc, path: status ? '/' : p, img, extra })}<meta name="theme-color" content="#1c1a18"><style>${css}</style></head><body>
<header class="h"><a href="/"><img src="${esc(S.logo)}" alt="${esc(S.name)}"></a><nav><a href="/#rooms">Rooms</a><a href="/gallery/">Gallery</a><a href="/contact/">Contact</a><a class="btn" href="/#book">Book now</a></nav></header>
<main>${body}</main><footer><b>${esc(S.name)}</b><br>${esc(S.street)}, ${esc(S.locality)}, ${esc(S.region)}<br><a href="tel:${esc(S.phone)}">${esc(S.phoneText)}</a><a href="https://wa.me/${esc(S.whatsapp)}" rel="noopener">WhatsApp</a><a href="${esc(S.instagram)}" rel="noopener">Instagram</a><a href="/refund-policy/">Refund policy</a><a href="/privacy-policy/">Privacy policy</a><br>© ${new Date().getFullYear()} ${esc(S.name)}. Payments are processed securely by Paystack.</footer></body></html>`);

// ---------- room pages ----------
for (const r of C.rooms) {
  const p = `/rooms/${r.slug}/`, title = `${r.name} in ${S.locality}, Lagos | ${S.name}`;
  const desc = `${r.name} at ${S.name}: ${r.desc}`.slice(0, 155).replace(/\s+\S*$/, '') + '…';
  page({ title, desc, path: p, img: r.hero, extra: [crumbs([['Home', '/'], ['Rooms', '/#rooms'], [r.name, p]]),
      ld({ '@type': 'HotelRoom', name: r.name, description: r.desc, image: r.gallery.map(abs), url: url(p), occupancy: { '@type': 'QuantitativeValue', maxValue: r.max },
        containedInPlace: { '@type': 'Hotel', name: S.name, url: url('/') }, amenityFeature: r.tags.map(name => ({ '@type': 'LocationFeatureSpecification', name, value: true })) })],
    body: `<div class="crumb"><a href="/">Home</a> / <a href="/#rooms">Rooms</a> / ${esc(r.name)}</div><div class="kick">${esc(r.badge)}</div><h1>${esc(r.name)}</h1>
<p><b>${priceText(r)}</b>. Live prices and availability are shown when you pick your dates.</p><img class="hero" src="${esc(r.hero)}" alt="${esc(r.name)} at ${esc(S.name)}, ${esc(S.locality)}, Lagos">
<p>${esc(r.desc)}</p><ul class="tags">${r.tags.map(t => `<li>${esc(t)}</li>`).join('')}</ul><div class="meta">${r.meta.map(m => `<span>${esc(m)}</span>`).join('')}</div>
<div class="row"><a class="btn" href="/#book-${r.id}">Check availability</a><a class="btn o" href="https://wa.me/${esc(S.whatsapp)}" rel="noopener">Ask on WhatsApp</a></div>
<h2>Photos</h2><div class="grid">${r.gallery.map((g, i) => `<img src="${esc(g)}" alt="${esc(r.name)} photo ${i + 1}" loading="lazy">`).join('')}</div>
<h2>Other rooms</h2><div class="cards">${C.rooms.filter(o => o.id !== r.id).map(o => `<a href="/rooms/${o.slug}/">${esc(o.name)}<small>${priceText(o)}</small></a>`).join('')}</div>` });
}
// ---------- gallery, contact, 404 ----------
page({ title: `Photo gallery | ${S.name}, ${S.locality}`, desc: `Photos of the rooms, pool and spaces at ${S.name}, a boutique hotel in ${S.locality}, Lagos.`, path: '/gallery/',
  extra: [crumbs([['Home', '/'], ['Gallery', '/gallery/']])], body: `<div class="crumb"><a href="/">Home</a> / Gallery</div><h1>The moments</h1><div class="grid">${C.gallery.map((g, i) => `<a href="${esc(g)}"><img src="${esc(g)}" alt="${esc(S.name)} photo ${i + 1}" loading="lazy"></a>`).join('')}</div>` });
page({ title: `Contact and location | ${S.name}, ${S.locality}, Lagos`, desc: `Find ${S.name} at ${S.street}, ${S.locality}, Lagos. Call or WhatsApp ${S.phoneText}. Check-in ${S.checkIn}, check-out ${S.checkOut}.`, path: '/contact/',
  extra: [crumbs([['Home', '/'], ['Contact', '/contact/']]), ld(hotel())], body: `<div class="crumb"><a href="/">Home</a> / Contact</div><h1>Find us</h1>
<p>${esc(address)}.</p><p>Check-in from ${esc(S.checkIn)}. Check-out by ${esc(S.checkOut)}.</p>
<div class="row"><a class="btn" href="${esc(S.map)}" rel="noopener">Open in Maps</a><a class="btn o" href="tel:${esc(S.phone)}">${esc(S.phoneText)}</a><a class="btn o" href="https://wa.me/${esc(S.whatsapp)}" rel="noopener">WhatsApp</a></div>` });
page({ title: `${S.refundHeading} | ${S.name}`, desc: `How cancellations and refunds work at ${S.name}, ${S.locality}, Lagos.`, path: '/refund-policy/',
  extra: [crumbs([['Home', '/'], ['Refund policy', '/refund-policy/']])], body: `<div class="crumb"><a href="/">Home</a> / Refund policy</div><h1>${esc(S.refundHeading)}</h1><p>${esc(S.refundIntro)}</p>
<h2>Refund schedule</h2><ul class="tags">${tierLines(S.refundTiers).map(t => `<li>${esc(t)}</li>`).join('')}</ul>
<h2>Terms</h2>${S.refundTerms.map(t => `<p>${esc(t)}</p>`).join('')}
<div class="row"><a class="btn" href="https://wa.me/${esc(S.whatsapp)}" rel="noopener">Cancel or ask on WhatsApp</a><a class="btn o" href="tel:${esc(S.phone)}">${esc(S.phoneText)}</a></div>` });
page({ title: `Privacy policy | ${S.name}`, desc: `How ${S.name} collects, uses and protects your personal data when you book a stay.`, path: '/privacy-policy/',
  extra: [crumbs([['Home', '/'], ['Privacy policy', '/privacy-policy/']])], body: `<div class="crumb"><a href="/">Home</a> / Privacy policy</div><h1>Privacy policy</h1>
<p>Last updated ${esc(today)}. This policy explains what ${esc(S.name)} (${esc(address)}) does with your personal data when you book a stay or contact us. We handle your data in line with the Nigeria Data Protection Act 2023.</p>
<h2>What we collect</h2><p>When you book, we collect your name, email address, phone number, the dates and room you choose, the number of guests, and any special requests you type. Payments are made on Paystack's secure page: we receive a payment reference and the amount, but never your card number or PIN. If you contact us on WhatsApp or by phone, we keep the details you share to answer you.</p>
<h2>Why we use it</h2><p>To confirm and manage your booking, take payment, send your confirmation, receipt and arrival reminder, handle changes, cancellations and refunds, and keep the accounting and legal records a hotel must keep. We do not sell your data and we do not use it for advertising.</p>
<h2>How we contact you</h2><p>We send booking updates by email and, where we can, by text message or WhatsApp to the phone number you gave. These are about your booking only.</p>
<h2>Who handles it for us</h2><p>We use these services to run the booking, and they process your data only for that purpose:</p>
<ul class="tags"><li>Netlify: hosts this website</li><li>Supabase: stores booking records</li><li>Paystack: payments and refunds</li><li>Veurion (TravelHub247): room availability and reservations</li><li>Resend: sends our emails</li><li>Termii: sends text messages</li><li>Telegram and WhatsApp: alert our staff to new bookings (the alert includes your name and phone number)</li></ul>
<p>Some of these providers store data outside Nigeria. We choose providers that protect data with appropriate safeguards, and we share only what each one needs.</p>
<h2>How long we keep it</h2><p>We keep booking and payment records for as long as we need them to run your stay and to meet tax, accounting and legal duties, then delete or anonymise them.</p>
<h2>Your rights</h2><p>You may ask us to show you the data we hold about you, correct it, delete it where the law allows, or stop using it for a purpose you object to. You may also complain to the Nigeria Data Protection Commission. To make a request, reply to any of our emails or contact us using the details below.</p>
<h2>Security</h2><p>Our site uses HTTPS, our records are kept in access-controlled systems, and only our staff can see bookings. No system is perfectly secure, so we also limit what we collect.</p>
<div class="row"><a class="btn" href="https://wa.me/${esc(S.whatsapp)}" rel="noopener">Contact us on WhatsApp</a><a class="btn o" href="tel:${esc(S.phone)}">${esc(S.phoneText)}</a></div>` });
page({ title: `Page not found | ${S.name}`, desc: 'This page could not be found.', path: '404.html', status: true, body: '<h1>Page not found</h1><p>The page you wanted is not here.</p><div class="row"><a class="btn" href="/">Back to the home page</a></div>' });

// ---------- sitemap and robots ----------
const paths = ['/', ...C.rooms.map(r => `/rooms/${r.slug}/`), '/gallery/', '/contact/', '/refund-policy/', '/privacy-policy/', ...promos.map(p => `/offers/${p.slug}`)];
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map(p => `<url><loc>${url(p)}</loc><lastmod>${today}</lastmod></url>`).join('\n')}\n</urlset>\n`);
write('robots.txt', S.indexable ? `User-agent: *\nAllow: /\nDisallow: /staff.html\nDisallow: /admin.html\nDisallow: /status.html\nDisallow: /api/\n\nSitemap: ${url('/sitemap.xml')}\n` : 'User-agent: *\nDisallow: /\n');
console.log(`built ${paths.length} pages + 404 (${source}; photos copied: ${copied}/${wanted})${S.indexable ? '' : '; site is hidden from Google: turn on "Visible to Google" in /admin.html (or set "indexable": true in content/site.json) to launch'}`);

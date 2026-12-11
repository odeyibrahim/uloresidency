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
  const urls = new Set([C.site.logo, C.site.heroImage, C.site.ogImage, C.site.storyImage, ...C.gallery, ...C.rooms.flatMap(r => [r.hero, ...r.gallery])]);
  const list = [...urls]; for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(localize));
  for (const k of ['logo', 'heroImage', 'ogImage', 'storyImage']) C.site[k] = map.get(C.site[k]) || C.site[k];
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
for (const d of ['rooms', 'gallery', 'contact', 'refund-policy', 'privacy-policy', 'book']) fs.rmSync(path.join(OUT, d), { recursive: true, force: true });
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

// ---------- responsive photo sizes (optional: needs the "sharp" package, which Netlify installs; without it the original photo is used) ----------
let sharp = null; try { sharp = (await import('sharp')).default; } catch { /* no resized copies, site still works */ }
const VAR = new Map();   // '/images/x.jpg' -> { orig, list: [[width, '/images/w/x-480.webp'], ...] }
if (sharp) {
  const locals = new Set([C.site.heroImage, C.site.ogImage, C.site.storyImage, ...C.gallery, ...C.rooms.flatMap(r => [r.hero, ...r.gallery])].filter(u => /^\/images\/[\w.-]+\.(jpe?g|png|webp)$/i.test(u || '')));
  fs.mkdirSync(path.join(IMG, 'w'), { recursive: true });
  for (const u of locals) {
    try {
      const src = path.join(OUT, u); if (!fs.existsSync(src)) continue;
      const base = path.basename(u).replace(/\.[^.]+$/, ''), meta = await sharp(src).metadata(), list = [];
      for (const w of [480, 960, 1600]) {
        if (w >= meta.width) continue;
        const f = `/images/w/${base}-${w}.webp`, out = path.join(OUT, f);
        if (!fs.existsSync(out)) await sharp(src).resize({ width: w }).webp({ quality: 78 }).toFile(out);
        list.push([w, f]);
      }
      VAR.set(u, { orig: meta.width, list });
    } catch (e) { console.warn('no resized copies for', u, e.message); }
  }
}
// <img> with srcset when resized copies exist
const img = (u, { alt = '', sizes = '100vw', cls = '', lazy = true, high = false } = {}) => {
  const v = VAR.get(u), set = v && v.list.length ? ` srcset="${v.list.map(([w, f]) => `${esc(f)} ${w}w`).join(', ')}, ${esc(u)} ${v.orig}w" sizes="${esc(sizes)}"` : '';
  return `<img${cls ? ` class="${cls}"` : ''} src="${esc(u)}"${set} alt="${esc(alt)}"${high ? ' fetchpriority="high"' : lazy ? ' loading="lazy"' : ''} decoding="async">`;
};

// ---------- home ----------
const photos = r => [...new Set([r.hero, ...r.gallery])];
const roomCard = r => { const ph = photos(r);
  return `<article class="rc" id="${r.id}" data-room="${r.id}" aria-label="${esc(r.name)}"><div class="rc-media"><div class="rc-strip">${ph.slice(0, 4).map((u, i) => `<button type="button" data-photos="${r.id}" data-i="${i}" aria-label="View photo ${i + 1} of ${esc(r.name)}">${img(u, { alt: `${r.name} at ${S.name}, ${S.locality}, Lagos${i ? ', photo ' + (i + 1) : ''}`, sizes: '(min-width:700px) 340px, 92vw', lazy: i > 0 || true })}</button>`).join('')}</div>${ph.length > 1 ? `<span class="rc-count">${ph.length} photos</span>` : ''}</div>
<div class="rc-body"><div class="badge">${esc(r.badge)}</div><h3>${esc(r.name)}</h3><div class="price">${priceText(r)}</div><div class="meta">${r.meta.map(m => `<span>${esc(m)}</span>`).join('')}</div>
<ul class="tags">${r.tags.slice(0, 4).map(t => `<li>${esc(t)}</li>`).join('')}</ul>
<div class="rc-acts"><button class="btn btn-gold" data-book="${r.id}">Check availability</button><a class="btn btn-dark" href="/rooms/${r.slug}/">Details</a></div></div></article>`; };
const roomsJson = C.rooms.map(r => ({ id: r.id, name: r.name, max: r.max, hero: r.hero, photos: photos(r) }));
const address = `${S.street}, ${S.locality}, ${S.region}, Nigeria`;
const kv = t => { const i = String(t).indexOf(':'); return i > 0 ? [t.slice(0, i).trim(), t.slice(i + 1).trim()] : ['', String(t)]; };
const expect = (S.expect || []).map(kv);
const reviews = (S.reviews || []).map(t => { const i = String(t).lastIndexOf('|'); return i > 0 ? [t.slice(0, i).trim(), t.slice(i + 1).trim()] : [String(t), '']; });
const tiersSorted = [...S.refundTiers].sort((a, b) => b.days - a.days);
const REFUND_LINE = tiersSorted[0] && tiersSorted[0].percent === 100 && tiersSorted[0].days > 0 ? `Full refund if you cancel ${tiersSorted[0].days} or more days before check-in.` : 'Refunds depend on how far ahead of check-in you cancel.';
const heroPre = (() => { const v = VAR.get(S.heroImage); return `<link rel="preload" as="image" href="${esc(abs(S.heroImage))}"${v && v.list.length ? ` imagesrcset="${v.list.map(([w, f]) => `${esc(f)} ${w}w`).join(', ')}, ${esc(S.heroImage)} ${v.orig}w" imagesizes="100vw"` : ''} fetchpriority="high"/>`; })();
const fill = {
  TITLE: esc(S.title), HEAD_SEO: head({ title: S.title, desc: S.description, path: '/', extra: [ld(hotel()), heroPre] }), LOGO: esc(S.logo),
  HERO_TAG: img(S.heroImage, { alt: `${S.name}, a boutique hotel in ${S.locality}, Lagos`, high: true }), CTA_TAG: img(S.heroImage, { alt: '', sizes: '100vw' }),
  MENU_ROOMS: C.rooms.map(r => `<a class="big" href="#${r.id}">${esc(r.name)}</a>`).join(''),
  ROOM_CARDS: C.rooms.map(roomCard).join('\n'),
  GALLERY: C.gallery.map((g, i) => `<button type="button" aria-label="Open photo ${i + 1}">${img(g, { alt: `${S.name} photo ${i + 1}`, sizes: '(min-width:1000px) 25vw, (min-width:700px) 33vw, 50vw' })}</button>`).join(''),
  ROOMS_JSON: JSON.stringify(roomsJson).replace(/</g, '\\u003c'), HERO_LEAD: esc(S.heroLead), STORY: S.story.map(p => `<p data-r>${p}</p>`).join(''),
  FAC: `<ul class="fac" data-r>${S.facilities.map(f => `<li>${esc(f)}</li>`).join('')}</ul>`, ROOMS_TOTAL: esc(S.roomsTotal), ROOM_TYPES: C.rooms.length,
  STORY_HEADING: esc(S.storyHeading), ROOMS_HEADING: esc(S.roomsHeading), FOOTER_BLURB: esc(S.footerBlurb),
  STORY_IMAGE: S.storyImage ? `<div class="story-img" data-r>${img(S.storyImage, { alt: 'Nsibidi symbols painted on the wall behind two wooden chairs at Ulõ Residency', sizes: '(min-width:860px) 36vw, 92vw' })}</div>` : '',
  EXPECT_SECTION: expect.length ? `<section class="sec" id="expect" aria-labelledby="exH"><div class="wrap"><div class="kick" data-r>your stay</div><h2 class="t" id="exH" data-r>${esc(S.expectHeading || 'What to expect')}</h2><div class="expect" data-r>${expect.map(([k, v]) => `<div>${k ? `<h3>${esc(k)}</h3>` : ''}<p>${esc(v)}</p></div>`).join('')}</div></div></section>` : '',
  REVIEWS_SECTION: reviews.length ? `<section class="sec deep" id="reviews" aria-labelledby="rvH"><div class="wrap"><div class="kick" data-r>guest words</div><h2 class="t" id="rvH" data-r>What guests say</h2><div class="reviews" data-r>${reviews.map(([q, n]) => `<figure><blockquote>${esc(q)}</blockquote>${n ? `<figcaption>${esc(n)}</figcaption>` : ''}</figure>`).join('')}</div></div></section>` : '',
  REFUND_LINE: esc(REFUND_LINE), REFUND_LINE_JS: jsStr(REFUND_LINE),
  WA: esc(S.whatsapp), PHONE: esc(S.phone), PHONE_TEXT: esc(S.phoneText), PHONE_TEXT_JS: jsStr(S.phoneText), INSTAGRAM: esc(S.instagram), MAP: esc(S.map),
  ADDRESS_HTML: `${esc(S.street)}<br>${esc(S.locality)}, Lagos`, ADDRESS_JS: jsStr(address.replace('Street,', 'St,').replace('Dr.', 'Dr')), CHECKIN: esc(S.checkIn), CHECKOUT: esc(S.checkOut) };
let home = fs.readFileSync('src/home.html', 'utf8');
for (const [k, v] of Object.entries(fill)) home = home.split(`{{${k}}}`).join(v);
if (/\{\{[A-Z_]+\}\}/.test(home)) throw new Error('Unfilled marker in home template: ' + home.match(/\{\{[A-Z_]+\}\}/)[0]);
// ---------- shared shell for the other pages ----------
// ---------- one header, footer and stylesheet, all taken from the home page ----------
const cut = re => home.match(re)[0];
const away = h => h.replaceAll('href="#top"', 'href="/"').replaceAll('href="#', 'href="/#').replace(/<button class="([^"]*)" data-book>([^<]*)<\/button>/g, '<a class="$1" href="/book/">$2</a>');
const fab = cut(/<a class="wafab"[\s\S]*?<\/a>/);
const top = away(cut(/<header class="hdr" id="hdr">[\s\S]*?<\/header>/).replace('class="hdr"', 'class="hdr solid"') + cut(/<div class="menu" id="menu"[\s\S]*?(?=<main id="main">)/));
const bottom = away(cut(/<footer class="foot"[\s\S]*?<\/footer>/) + cut(/<div class="bar">[\s\S]*?<\/div>(?=\s*<div class="lb")/)) + fab + '<script src="/site.js"></script>';
const fonts = '<link rel="preload" as="font" type="font/woff" href="/fonts/inter-400.woff" crossorigin><link rel="preload" as="font" type="font/woff" href="/fonts/cardo-400.woff" crossorigin>';
write('site.css', cut(/<style>[\s\S]*?<\/style>/).slice(7, -8) + fs.readFileSync('src/site.css', 'utf8'));
write('site.js', fs.readFileSync('src/site.js', 'utf8'));
const linked = home.replace(/<style>[\s\S]*?<\/style>/, '<link rel="stylesheet" href="/site.css"/>');
write('index.html', linked);
write('book/index.html', linked.replace('<body>', '<body class="book">').split(`rel="canonical" href="${esc(url('/'))}"`).join(`rel="canonical" href="${esc(url('/book/'))}"`).replace('var h=location.hash;', "var h=location.hash||'#book';"));
const head2 = fonts + '<link rel="stylesheet" href="/site.css">';
write('status.html', fs.readFileSync('src/status.html', 'utf8').replace(/<style>[\s\S]*?<\/style>/, head2).replace('<body><main>', `<body>${top}<main class="doc">`).replace('</main>', `</main>${bottom}`).replace("['Your room is held. Pay to confirm',", "['Pay to confirm your stay',"));
fs.writeFileSync('content/chrome.json', JSON.stringify({ head: head2, top, bottom }));
const page = ({ title, desc, path: p, body, extra = [], img, status }) => write(status ? p : p + 'index.html', `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${esc(title)}</title>
${head({ title, desc, path: status ? '/' : p, img, extra })}<meta name="theme-color" content="#1c1a18">${head2}</head><body>${top}<main class="doc">${body}</main>${bottom}</body></html>`);

// ---------- room pages ----------
for (const r of C.rooms) {
  const p = `/rooms/${r.slug}/`, title = `${r.name} in ${S.locality}, Lagos | ${S.name}`;
  const desc = `${r.name} at ${S.name}: ${r.desc}`.slice(0, 155).replace(/\s+\S*$/, '') + '…';
  page({ title, desc, path: p, img: r.hero, extra: [crumbs([['Home', '/'], ['Rooms', '/#rooms'], [r.name, p]]),
      ld({ '@type': 'HotelRoom', name: r.name, description: r.desc, image: r.gallery.map(abs), url: url(p), occupancy: { '@type': 'QuantitativeValue', maxValue: r.max },
        containedInPlace: { '@type': 'Hotel', name: S.name, url: url('/') }, amenityFeature: r.tags.map(name => ({ '@type': 'LocationFeatureSpecification', name, value: true })) })],
    body: `<div class="crumb"><a href="/">Home</a> / <a href="/#rooms">Rooms</a> / ${esc(r.name)}</div><div class="kick">${esc(r.badge)}</div><h1>${esc(r.name)}</h1>
<p><b>${priceText(r)}</b>. Live prices and availability are shown when you pick your dates.</p>${img(r.hero, { alt: `${r.name} at ${S.name}, ${S.locality}, Lagos`, cls: 'hero', lazy: false })}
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
<h2>Visit counts</h2><p>To see where visitors get stuck while booking, we count anonymous steps (for example "searched for dates" or "chose a room") against a random visit number. This contains no name, email, phone number or payment detail and is deleted after 90 days.</p>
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
const paths = ['/', '/book/', ...C.rooms.map(r => `/rooms/${r.slug}/`), '/gallery/', '/contact/', '/refund-policy/', '/privacy-policy/', ...promos.map(p => `/offers/${p.slug}`)];
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map(p => `<url><loc>${url(p)}</loc><lastmod>${today}</lastmod></url>`).join('\n')}\n</urlset>\n`);
write('robots.txt', S.indexable ? `User-agent: *\nAllow: /\nDisallow: /staff.html\nDisallow: /admin.html\nDisallow: /status.html\nDisallow: /api/\n\nSitemap: ${url('/sitemap.xml')}\n` : 'User-agent: *\nDisallow: /\n');
console.log(`built ${paths.length} pages + 404 (${source}; photos copied: ${copied}/${wanted})${S.indexable ? '' : '; site is hidden from Google: turn on "Visible to Google" in /admin.html (or set "indexable": true in content/site.json) to launch'}`);

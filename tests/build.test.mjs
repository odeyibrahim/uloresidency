import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
execFileSync('node', ['build.mjs'], { stdio: 'pipe', env: { ...process.env, SKIP_REMOTE: '1', SKIP_IMAGE_DOWNLOAD: '1' } });
const C = JSON.parse(fs.readFileSync('content/site.json', 'utf8')), read = p => fs.readFileSync('public/' + p, 'utf8');
test('every room has a page with title, canonical, schema and a booking link', () => {
  for (const r of C.rooms) {
    const h = read(`rooms/${r.slug}/index.html`);
    assert.match(h, /<title>[^<]+<\/title>/); assert.ok(h.includes(`rel="canonical" href="${C.site.url}/rooms/${r.slug}/"`)); assert.ok(h.includes('"@type":"HotelRoom"')); assert.ok(h.includes(`/#book-${r.id}`));
  }
});
test('home: booking bar first, one compact card per room, gallery filled, no leftovers, no heavy scripts', () => {
  const h = read('index.html'); assert.ok(!/\{\{[A-Z_]+\}\}/.test(h)); assert.ok(!h.includes('\\1') && !h.includes('\\2'));
  for (const r of C.rooms) { assert.equal(h.split(`id="${r.id}" data-room`).length, 2); assert.ok(h.includes(`href="/rooms/${r.slug}/"`)); assert.ok(h.includes(`data-book="${r.id}"`)); }
  assert.ok(h.indexOf('id="finder"') > 0 && h.indexOf('id="finder"') < h.indexOf('id="rooms"')); assert.ok(h.includes('id="fIn"') && h.includes('id="fOut"'));
  assert.ok(h.includes('id="grid"') && h.includes('id="faq"'));
  assert.equal((h.match(/<button type="button" aria-label="Open photo/g) || []).length, C.gallery.length);
  assert.ok(!/gsap|lenis|id="pre"/i.test(h), 'no animation libraries or preloader'); assert.ok(!h.includes('js.paystack.co/v2/inline.js"></script>'), 'paystack loads only when booking starts');
  assert.ok(h.includes('Full refund if you cancel 7 or more days before check-in.'));
  assert.ok(h.includes('id="expect"') && !h.includes('id="reviews"'));
});
test('book page shows only the booking bar', () => { const b = read('book/index.html'); assert.ok(b.includes('<body class="book">') && b.includes('id="finder"')); assert.ok(read('site.css').includes('body.book #main>section:not(.hero)')); });
test('home shows the contact details from the content file', () => {
  const h = read('index.html'); assert.ok(h.includes(`https://wa.me/${C.site.whatsapp}`)); assert.ok(h.includes(`tel:${C.site.phone}`)); assert.ok(h.includes(C.site.heroLead));
});
test('sitemap lists every page; robots matches the indexable flag', () => {
  const m = read('sitemap.xml'); for (const r of C.rooms) assert.ok(m.includes(`/rooms/${r.slug}/`));
  assert.equal(read('robots.txt').includes('Disallow: /\n') && !read('robots.txt').includes('Sitemap'), !C.site.indexable);
});
test('room data is sane', () => { for (const r of C.rooms) { assert.ok(r.price > 0 && r.max > 0 && r.gallery.length > 0 && /^[a-z-]+$/.test(r.slug)); } });
test('privacy page exists, is in the sitemap and footer, and checkout has a consent line and no false WhatsApp promise', () => {
  const p = read('privacy-policy/index.html'); assert.match(p, /<h1>Privacy policy<\/h1>/); for (const x of ['Paystack', 'Veurion', 'Supabase', 'Resend']) assert.ok(p.includes(x), x);
  assert.ok(read('sitemap.xml').includes('/privacy-policy/')); assert.ok(read('contact/index.html').includes('/privacy-policy/'));
  const h = read('index.html'); assert.ok(h.includes('/privacy-policy/')); assert.ok(h.includes('By continuing you agree')); assert.ok(!/we message you on WhatsApp|by email and WhatsApp/.test(h));
});
test('room count matches the rooms table in the hotel\'s room sheet (14 rooms, 12 sellable units)', () => {
  assert.equal(C.site.roomsTotal, 14); assert.equal(C.rooms.reduce((n, r) => n + r.units, 0), 12);
});

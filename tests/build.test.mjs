import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
execFileSync('node', ['build.mjs'], { stdio: 'pipe', env: { ...process.env, SKIP_REMOTE: '1', SKIP_IMAGE_DOWNLOAD: '1' } });
const C = JSON.parse(fs.readFileSync('content/site.json', 'utf8')), read = p => fs.readFileSync('public/' + p, 'utf8');
test('every room has a page with title, canonical, schema and a booking link', () => {
  for (const r of C.rooms) {
    const h = read(`rooms/${r.slug}/index.html`);
    assert.match(h, /<title>[^<]+<\/title>/); assert.ok(h.includes(`rel="canonical" href="${C.site.url}/rooms/${r.slug}/"`)); assert.ok(h.includes('"@type":"HotelRoom"')); assert.ok(h.includes(`/#book-${r.id}`));
  }
});
test('home has every room, pills, menu, gallery and dropdown filled; no leftovers', () => {
  const h = read('index.html'); assert.ok(!/\{\{[A-Z_]+\}\}/.test(h)); assert.ok(!h.includes('\\1') && !h.includes('\\2'));
  for (const r of C.rooms) assert.equal(h.split(`id="${r.id}" data-room`).length, 2);
  assert.equal((h.match(/<select id="roomSel">(.*?)<\/select>/s)[1].match(/<option/g) || []).length, C.rooms.length);
  assert.ok(h.includes('id="pills"') && h.includes('id="grid"'));
  assert.equal((h.match(/<button type="button" aria-label="Open photo/g) || []).length, C.gallery.length);
});
test('home shows the contact details from the content file', () => {
  const h = read('index.html'); assert.ok(h.includes(`https://wa.me/${C.site.whatsapp}`)); assert.ok(h.includes(`tel:${C.site.phone}`)); assert.ok(h.includes(C.site.heroLead));
});
test('sitemap lists every page; robots matches the indexable flag', () => {
  const m = read('sitemap.xml'); for (const r of C.rooms) assert.ok(m.includes(`/rooms/${r.slug}/`));
  assert.equal(read('robots.txt').includes('Disallow: /\n') && !read('robots.txt').includes('Sitemap'), !C.site.indexable);
});
test('room data is sane', () => { for (const r of C.rooms) { assert.ok(r.price > 0 && r.max > 0 && r.gallery.length > 0 && /^[a-z-]+$/.test(r.slug)); } });

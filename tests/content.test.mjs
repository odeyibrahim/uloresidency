import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

process.env.SITE_URL = 'https://uloresidency.com';
process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
process.env.STAFF_PASSWORD = 'a-long-staff-password'; process.env.STAFF_SESSION_SECRET = 's'.repeat(40);
delete process.env.NETLIFY_BUILD_HOOK;

const { state, reset } = await import('./stub-supabase.mjs');
const { mergeContent } = await import('../functions/lib/content.js');
const { handler: content } = await import('../functions/admin-content.js');
const { handler: upload, sniff } = await import('../functions/admin-upload.js');
const { handler: login } = await import('../functions/staff-login.js');
const base = JSON.parse(fs.readFileSync('content/site.json', 'utf8'));
const ORIGIN = { origin: 'https://uloresidency.com' };
beforeEach(() => reset());
const post = (h, body, headers = ORIGIN) => h({ httpMethod: 'POST', headers, body: JSON.stringify(body) });
async function cookie() { const r = await post(login, { password: process.env.STAFF_PASSWORD }); return { ...ORIGIN, cookie: r.headers['Set-Cookie'].split(';')[0] }; }

test('merge: edits text and photos, ignores locked fields, strips html', () => {
  const m = mergeContent(base, { site: { heroLead: '<b>Welcome</b> to a lovely hotel in Lagos', url: 'https://evil.com', indexable: true }, rooms: { comfort: { desc: 'A brand new description for this room, long enough.', price: 1, max: 99, slug: 'x', hero: '/images/a.jpg' } } });
  assert.ok(m.ok, JSON.stringify(m.errors));
  assert.equal(m.content.site.heroLead, 'Welcome to a lovely hotel in Lagos');
  assert.equal(m.content.site.url, base.site.url); assert.equal(m.content.site.indexable, true);
  const r = m.content.rooms.find(x => x.id === 'comfort');
  assert.equal(r.price, 95000); assert.equal(r.max, 2); assert.equal(r.slug, 'comfort-zone'); assert.equal(r.hero, '/images/a.jpg');
});
test('merge: bad values are rejected with a readable message', () => {
  const m = mergeContent(base, { site: { phone: '0801', checkIn: '25:00', map: 'javascript:alert(1)' }, rooms: { nope: {} } });
  assert.equal(m.ok, false); assert.ok(m.errors.length >= 4);
  assert.equal(mergeContent(base, { site: { logo: 'http://insecure.com/a.png' } }).ok, false);
});
test('admin content: needs login and a good origin; saves only valid edits; reset works', async () => {
  assert.equal((await content({ httpMethod: 'GET', headers: {} })).statusCode, 401);
  const c = await cookie();
  const g = JSON.parse((await content({ httpMethod: 'GET', headers: c })).body); assert.equal(g.source, 'repo');
  assert.equal((await post(content, { site: { title: 'x' } }, { cookie: c.cookie })).statusCode, 403);
  assert.equal((await post(content, { site: { phone: 'bad' } }, c)).statusCode, 400); assert.equal(state.content.length, 0);
  const ok = await post(content, { site: { footerBlurb: 'Home in Lekki.' } }, c); assert.equal(ok.statusCode, 200);
  assert.equal(JSON.parse(ok.body).rebuild, 'not_configured'); assert.equal(state.content[0].value.site.footerBlurb, 'Home in Lekki.');
  const g2 = JSON.parse((await content({ httpMethod: 'GET', headers: c })).body); assert.equal(g2.source, 'saved'); assert.equal(g2.content.site.footerBlurb, 'Home in Lekki.');
  assert.equal((await content({ httpMethod: 'DELETE', headers: c })).statusCode, 200); assert.equal(state.content.length, 0);
});
test('upload: checks the real file type and size', async () => {
  assert.equal(sniff(Buffer.from('<html>not an image at all</html>')), null);
  const c = await cookie();
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
  const r = await post(upload, { data: 'data:image/png;base64,' + png.toString('base64') }, c); assert.equal(r.statusCode, 200);
  assert.match(JSON.parse(r.body).url, /site-images\/u\/\d{4}\/\d{2}\/[0-9a-f]{16}\.png$/);
  assert.equal((await post(upload, { data: Buffer.from('hello world, not a picture').toString('base64') }, c)).statusCode, 400);
  assert.equal((await post(upload, { data: png.toString('base64') }, { cookie: c.cookie })).statusCode, 403);
});

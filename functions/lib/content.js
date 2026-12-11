// Editable site content: what the browser admin may change, and how it is validated.
// Shared by functions/admin-content.js (on save) and build.mjs (on read), so a bad saved value can never break the site.
// Locked on purpose: room id, slug, price, units, max guests, availKeys, "from" flag, site url and name
// (they must match Veurion, the database and Google's index).

const IMG_HTTPS = /^https:\/\/[^\s"'<>\\]{4,500}$/;
const IMG_LOCAL = /^\/images\/[A-Za-z0-9._-]{1,120}$/;
const clean = s => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
const stripTags = (s, keepEmStrong) => keepEmStrong ? s.replace(/<(?!\/?(?:em|strong)>)[^>]*>/gi, '') : s.replace(/<[^>]*>/g, '');

export const SITE_FIELDS = {
  title: ['t', 10, 120], description: ['t', 30, 300], heroLead: ['t', 10, 300], storyHeading: ['t', 3, 120], roomsHeading: ['t', 3, 120], footerBlurb: ['t', 0, 200], refundHeading: ['t', 3, 120], refundIntro: ['t', 10, 600], refundTiers: ['tiers'], refundTerms: ['list', 1, 12, 400, false], expectHeading: ['t', 3, 120], expect: ['list', 0, 8, 240, false], reviews: ['list', 0, 6, 320, false],
  heroImage: ['img'], logo: ['img'], ogImage: ['img'], storyImage: ['img'],
  phone: ['re', /^\+\d{10,15}$/, 'must be in international format, like +2349119109461'], phoneText: ['t', 5, 30],
  whatsapp: ['re', /^\d{10,15}$/, 'must be digits only with the country code, like 2349119109461'],
  instagram: ['https'], map: ['https'],
  street: ['t', 2, 80], locality: ['t', 2, 60], region: ['t', 2, 40],
  checkIn: ['time'], checkOut: ['time'], roomsTotal: ['int', 1, 500], indexable: ['bool'],
  story: ['list', 1, 8, 600, true], facilities: ['list', 0, 20, 40, false], gallery: ['imglist', 1, 60]
};
export const ROOM_FIELDS = {
  name: ['t', 2, 60], badge: ['t', 0, 40], desc: ['t', 20, 700], hero: ['img'],
  tags: ['list', 0, 10, 40, false], meta: ['list', 0, 6, 40, false], gallery: ['imglist', 1, 12]
};
export const LABEL = {
  title: 'Page title', description: 'Search description', heroLead: 'Hero sentence', storyHeading: 'About heading', roomsHeading: 'Rooms heading', footerBlurb: 'Footer text',
  heroImage: 'Hero photo', storyImage: 'About photo', logo: 'Logo', ogImage: 'Share image', phone: 'Phone', phoneText: 'Phone (as displayed)', whatsapp: 'WhatsApp number', instagram: 'Instagram link', map: 'Map link',
  street: 'Street', locality: 'Area', region: 'State', checkIn: 'Check-in time', checkOut: 'Check-out time', roomsTotal: 'Total rooms', indexable: 'Visible to Google',
  story: 'About paragraphs', refundHeading: 'Refund page heading', refundIntro: 'Refund page introduction', refundTiers: 'Refund schedule', refundTerms: 'Refund terms', expectHeading: 'What-to-expect heading', expect: 'What to expect', reviews: 'Guest reviews', facilities: 'Facilities', name: 'Name', badge: 'Badge', desc: 'Description', hero: 'Main photo', tags: 'Features', meta: 'Quick facts', gallery: 'Photos'
};

export const isImage = s => IMG_HTTPS.test(s) || IMG_LOCAL.test(s);

function one(spec, v, label, errs) {
  const [kind, a, b, c, rich] = spec;
  const bad = m => { errs.push(`${label} ${m}`); return undefined; };
  if (kind === 't') { if (typeof v !== 'string') return bad('must be text'); const s = stripTags(clean(v), false); return s.length < a || s.length > b ? bad(`must be ${a === 0 ? 'at most' : a + ' to'} ${b} characters`) : s; }
  if (kind === 'img') { const s = clean(v); return isImage(s) ? s : bad('must be a photo link starting with https:// (use Upload to add one)'); }
  if (kind === 'https') { const s = clean(v); return IMG_HTTPS.test(s) ? s : bad('must be a link starting with https://'); }
  if (kind === 're') { const s = clean(v).replace(/[\s()-]/g, ''); return a.test(s) ? s : bad(b); }
  if (kind === 'time') { const s = clean(v); return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : bad('must look like 14:00'); }
  if (kind === 'int') { const n = Number(v); return Number.isInteger(n) && n >= a && n <= b ? n : bad(`must be a whole number from ${a} to ${b}`); }
  if (kind === 'tiers') {
    if (!Array.isArray(v) || v.length < 1 || v.length > 6) return bad('needs 1 to 6 lines');
    const out = [];
    for (const x of v) {
      const d = Number(x?.days), p = Number(x?.percent);
      if (!Number.isInteger(d) || d < 0 || d > 365 || !Number.isInteger(p) || p < 0 || p > 100) return bad('lines must look like 7|100 (days 0 to 365, percent 0 to 100)');
      out.push({ days: d, percent: p });
    }
    out.sort((x, y) => y.days - x.days);
    for (let i = 1; i < out.length; i++) {
      if (out[i].days === out[i - 1].days) return bad('has two lines with the same number of days');
      if (out[i].percent > out[i - 1].percent) return bad('cannot refund more the closer it gets to check-in');
    }
    if (out[out.length - 1].days !== 0) return bad('needs a last line for 0 days (the rule that applies closest to check-in)');
    return out;
  }
  if (kind === 'bool') return typeof v === 'boolean' ? v : bad('must be on or off');
  if (kind === 'list' || kind === 'imglist') {
    if (!Array.isArray(v)) return bad('must be a list');
    const out = [];
    for (const x of v) {
      if (typeof x !== 'string') return bad('must contain text only');
      if (kind === 'imglist') { const s = clean(x); if (!s) continue; if (!isImage(s)) return bad('has a photo link that is not valid'); out.push(s); }
      else { const s = stripTags(clean(x), !!rich); if (!s) continue; if (s.length > c) return bad(`has an item longer than ${c} characters`); out.push(s); }
    }
    return out.length < a || out.length > b ? bad(`needs ${a} to ${b} items`) : out;
  }
  return bad('is not editable');
}

// base: the repo's content/site.json. input: { site: {...}, rooms: { <id>: {...} } } (only editable fields are read).
// Returns { ok, content, override } or { ok:false, errors }.
export function mergeContent(base, input) {
  const errs = [], override = { site: {}, rooms: {} };
  const inSite = input && typeof input.site === 'object' && input.site ? input.site : {};
  for (const k of Object.keys(SITE_FIELDS)) if (k in inSite) { const v = one(SITE_FIELDS[k], inSite[k], LABEL[k], errs); if (v !== undefined) override.site[k] = v; }
  const inRooms = input && typeof input.rooms === 'object' && input.rooms ? input.rooms : {};
  const ids = new Set(base.rooms.map(r => r.id));
  for (const id of Object.keys(inRooms)) {
    if (!ids.has(id)) { errs.push(`Unknown room "${id}"`); continue; }
    const name = base.rooms.find(r => r.id === id).name, o = {};
    for (const k of Object.keys(ROOM_FIELDS)) if (k in (inRooms[id] || {})) { const v = one(ROOM_FIELDS[k], inRooms[id][k], `${name}: ${LABEL[k]}`, errs); if (v !== undefined) o[k] = v; }
    if (Object.keys(o).length) override.rooms[id] = o;
  }
  if (errs.length) return { ok: false, errors: errs };
  const content = { ...base, site: { ...base.site, ...override.site }, rooms: base.rooms.map(r => ({ ...r, ...(override.rooms[r.id] || {}) })) };
  // the home-page hero follows the first room when the hero photo was never set separately
  if (!content.site.heroImage) content.site.heroImage = content.rooms[0].hero;
  if (!content.site.url || !/^https:\/\//.test(content.site.url)) return { ok: false, errors: ['Site address is missing in content/site.json'] };
  return { ok: true, content, override };
}

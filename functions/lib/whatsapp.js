// Direct WhatsApp Cloud API sender (message templates only). Never throws.
// Needs WA_TOKEN (permanent system-user token) and WA_PHONE_ID. Template names and texts: lib/templates.js.
const API = 'https://graph.facebook.com/v21.0';

// Meta rejects line breaks, tabs and runs of spaces inside a template value.
export const clean = t => String(t == null ? '' : t).replace(/[\n\r\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 300) || '-';
// Accepts 2348012345678, +234 801 234 5678 or 08012345678 (local format becomes 234...).
export const numbers = s => [...new Set(String(s || '').split(',').map(x => x.replace(/\D/g, '')).map(x => (/^0\d{10}$/.test(x) ? '234' + x.slice(1) : x)).filter(x => x.length >= 11))];
export const configured = () => !!(process.env.WA_TOKEN && process.env.WA_PHONE_ID);

// -> { ok, id } | { ok:false, skipped } | { ok:false, retry, error }.  retry=true means worth trying again (timeout, 429, 5xx).
export async function sendTemplate({ to, template, params }) {
  if (!configured()) return { ok: false, skipped: true, error: 'WA_TOKEN / WA_PHONE_ID not set' };
  try {
    const res = await fetch(`${API}/${process.env.WA_PHONE_ID}/messages`, {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + process.env.WA_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template',
        template: { name: template, language: { code: 'en' }, components: [{ type: 'body', parameters: params.map(t => ({ type: 'text', text: clean(t) })) }] } })
    });
    const j = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, id: j.messages?.[0]?.id || '' };
    return { ok: false, retry: res.status === 429 || res.status >= 500, error: `${res.status} ${j.error?.message || ''}`.trim().slice(0, 200) };
  } catch (e) { return { ok: false, retry: true, error: String(e.message || e).slice(0, 200) }; }
}

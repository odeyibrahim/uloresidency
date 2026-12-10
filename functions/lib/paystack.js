import crypto from 'node:crypto';

export function signatureValid(rawBody, signature) {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key || !signature) return false;
  const expected = crypto.createHmac('sha512', key).update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// amountKobo comes from OUR database, never from the browser.
export async function initialize({ email, amountKobo, reference, callbackUrl, metadata }) {
  const res = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.PAYSTACK_SECRET_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, amount: amountKobo, currency: 'NGN', reference, callback_url: callbackUrl, metadata }),
    signal: AbortSignal.timeout(10000)
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.status || !j.data?.authorization_url) throw new Error('Paystack initialize failed: ' + (j.message || res.status));
  return j.data.authorization_url;
}

// Refund (all or part) of a successful payment. `transaction` is Paystack's transaction id or reference.
// definitive=true means Paystack clearly said no (so it is safe to try again later); false means we do not know what happened.
export async function refund({ transaction, amountKobo }) {
  try {
    const res = await fetch('https://api.paystack.co/refund', {
      method: 'POST', signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + process.env.PAYSTACK_SECRET_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction, amount: amountKobo, currency: 'NGN' })
    });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.status) return { ok: true };
    return { ok: false, definitive: res.status >= 400 && res.status < 500, error: String(j.message || res.status).slice(0, 200) };
  } catch (e) { return { ok: false, definitive: false, error: String(e.message || e).slice(0, 200) }; }
}

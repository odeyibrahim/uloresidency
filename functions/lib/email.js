// Emails through Resend. Every value that came from a person goes through esc().
import { esc, naira, siteUrl } from './http.js';

async function send(to, subject, html) {
  const key = process.env.RESEND_API_KEY, from = process.env.RESEND_FROM;   // e.g. "Ulõ Residency <stay@uloresidency.com>"
  if (!key || !from || !to) { console.warn('email: RESEND_API_KEY / RESEND_FROM / recipient missing; skipped', subject); return false; }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], reply_to: process.env.REPLY_TO || undefined, subject, html }), signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) console.error('email: Resend answered', res.status, subject);
    return res.ok;
  } catch (e) { console.error('email failed', subject, e.message); return false; }
}

const shell = body => `<div style="font-family:Georgia,serif;max-width:560px;margin:auto;color:#1c1a18;line-height:1.6"><h2 style="font-weight:400">Ulõ Residency</h2>${body}<p style="color:#6b6158;font-size:13px">39A Dr Ladi Alakija St, Lekki Phase 1, Lagos · +234 911 910 9461</p></div>`;
const stay = b => `<p><b>${esc(b.room)}</b><br>${esc(b.checkin)} to ${esc(b.checkout)} (${esc(b.nights)} night${b.nights > 1 ? 's' : ''})<br>Reference <b>${esc(b.ref)}</b></p>`;
const policy = () => `<p style="font-size:13px;color:#6b6158">Cancellations and refunds: <a href="${esc(siteUrl())}/refund-policy/">read our refund policy</a>.</p>`;
const hi = b => `Hello ${esc(String(b.name || 'there').split(' ')[0])}`;

export const emailRequestReceived = b => send(b.email, `We received your request ${b.ref}`, shell(
  `<p>${hi(b)}, thank you. We have your request and are checking the dates now.</p>${stay(b)}
   <p>Estimated total <b>${naira(b.amount_kobo)}</b>. Nothing has been charged. When the room is confirmed you will get a secure payment link for exactly this amount.</p>${policy()}`));

export const emailPayLink = b => send(b.email, `Confirm your stay with a payment: ${b.ref}`, shell(
  `<p>Good news ${esc(String(b.name).split(' ')[0])}: ${b.unheld ? 'your dates are available now. The room is not held until you pay.' : 'your dates are available and held for you.'}</p>${stay(b)}
   <p>Amount due <b>${naira(b.amount_kobo)}</b>. Please pay by <b>${esc(b.expires_text)}</b> ${b.unheld ? 'while the link is valid' : 'to keep the room'}.</p>
   <p><a href="${esc(b.pay_url)}" style="background:#d4a373;color:#1c1a18;padding:12px 22px;text-decoration:none;display:inline-block">Pay securely with Paystack</a></p>
   <p style="font-size:13px;color:#6b6158">The link only works for this exact amount. If you did not make this request, ignore this email.</p>${policy()}`));

export const emailDeclined = b => send(b.email, `About your request ${b.ref}`, shell(
  `<p>${hi(b)}, we are sorry: we could not confirm ${esc(b.room)} for ${esc(b.checkin)} to ${esc(b.checkout)}.</p>
   <p>Message us on WhatsApp and we will help you find another room or date.</p>`));

export const emailPaid = b => send(b.email, `Your stay is confirmed: ${b.ref}`, shell(
  `<p>Thank you ${esc(String(b.name).split(' ')[0])}, your payment of <b>${naira(b.amount_kobo)}</b> was received and your stay is confirmed.</p>${stay(b)}
   <p>Check-in from 14:00, check-out by 12:00. Reply to this email or WhatsApp us for airport pickup or a late arrival.</p>${policy()}`));

export const emailCancelled = b => send(b.email, `Your booking was cancelled: ${b.ref}`, shell(
  `<p>${hi(b)}, your booking has been cancelled.</p>${stay(b)}
   <p>${b.refund_kobo > 0 ? `A refund of <b>${naira(b.refund_kobo)}</b> will be sent to the card or account you paid with. We will email you again when it has been sent.` : 'No refund applies under our refund policy.'}</p>
   <p>Reply to this email if you have any questions.</p>${policy()}`));

export const emailRefund = b => send(b.email, `Your refund has been sent: ${b.ref}`, shell(
  `<p>${hi(b)}, we have sent your refund of <b>${naira(b.refund_kobo)}</b> for booking ${esc(b.ref)}.</p>
   <p>Refunds usually reach your account within 5 to 10 business days, depending on your bank. Reply to this email if you have questions.</p>${policy()}`));

export const emailReminder = b => send(b.email, `See you tomorrow: ${b.ref}`, shell(
  `<p>${hi(b)}, we look forward to welcoming you tomorrow.</p>${stay(b)}
   <p>Check-in from 14:00, check-out by 12:00. Reply to this email or WhatsApp us for airport pickup or a late arrival.</p>`));

// Backup channel for the owner: money alerts also arrive by email in case a WhatsApp send fails.
export const emailOwner = (subject, html) => send(process.env.OWNER_EMAIL, subject, shell(html));

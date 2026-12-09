# Ulõ Residency: book, pay and edit online (Veurion + Paystack + Supabase)

Guest picks dates → site asks Veurion for live rooms and prices → guest pays in a Paystack popup on the site → the webhook verifies the amount,
re-checks Veurion and creates the confirmed booking → WhatsApp (sent directly by the site, no n8n) and email confirmations.
If the room is gone or Veurion refuses after payment, the booking lands in **Check payment** on `/staff.html` and the desk is alerted.
Staff edit the site (text, rooms, photos, promotions) at `/admin.html`.

## Deploy
1. Push this folder to GitHub. Netlify: Add new site → Import from Git. Netlify reads `netlify.toml` (build `node build.mjs`, publish `public`, functions `functions`).
2. Supabase SQL editor, run in this order: `schema/ulo-booking-requests.sql`, `002-veurion.sql`, `003-pay-then-book.sql`, `004-reconcile-and-admin.sql`, `005-site-content.sql`, `006-expiry-fix.sql`, **`007-cancel-refund-notify.sql`** (new: cancellations, refunds, reminders, message log). `005` mentions Supabase Storage, so it only runs inside Supabase.
3. Netlify → Environment variables (make sure they apply to **Builds** as well as Functions):
   `SITE_URL` (exact origin; commas allow more, e.g. your `.netlify.app` address while testing), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PAYSTACK_SECRET_KEY` (TEST key first),
   `RESEND_API_KEY`, `RESEND_FROM`, `REPLY_TO`, `OWNER_EMAIL`, `WA_TOKEN`, `WA_PHONE_ID`, `WA_OWNER`, `WA_DESK`, `STAFF_PASSWORD` (12+ chars), `STAFF_SESSION_SECRET` (32+ random chars),
   `VEURION_API_KEY`, `VEURION_COMPANY_ID` (11), and **`NETLIFY_BUILD_HOOK`** (Site configuration → Build & deploy → Build hooks → add one, paste its URL). The hook makes admin edits go live in about a minute.
4. Paystack → Settings → API Keys & Webhooks: webhook URL `https://YOUR-SITE/api/paystack-webhook`.
5. WhatsApp: in Meta WhatsApp Manager create the templates listed in `whatsapp-templates.md` (Utility, English, exact names) and wait for approval. `WA_TOKEN` is a permanent system-user token, `WA_PHONE_ID` the sending number's id. `WA_OWNER` and `WA_DESK` are the staff numbers (several allowed, comma-separated). n8n is no longer used for booking messages.
6. Deploy, then test (below).

## What happens automatically
| When | Guest gets | Owner gets | Front desk gets |
|---|---|---|---|
| Guest sends a request (fallback flow) | email | | WhatsApp |
| Staff approves a request | email + WhatsApp with pay link | | WhatsApp |
| Payment verified and booked in Veurion | email + WhatsApp "confirmed" | WhatsApp + email | WhatsApp |
| Payment problem (wrong amount, room gone, Veurion refused) | | WhatsApp + email | WhatsApp |
| Staff cancels a paid booking | email + WhatsApp (refund per policy) | WhatsApp + email, plus "refund due" | WhatsApp |
| Staff presses Refund (Paystack refund API) | email + WhatsApp "refund sent" | | |
| Day before check-in, from 10:00 Lagos | email + WhatsApp reminder | | |
| Every morning, from 07:00 Lagos | | summary: arrivals, departures, what needs attention | same summary |

Failed WhatsApp sends are retried every 15 minutes for up to 24 hours (4 tries); every attempt is in the `notification_log` table.
Money alerts also reach the owner by email (`OWNER_EMAIL`) in case WhatsApp is down.

## Cancelling and refunding
Staff page, **Paid** tab, **Cancel booking**: it shows what the refund policy gives for today, lets you change the amount, then moves the booking to *Refunds due* (or *Cancelled* when the refund is 0).
**Refunds due** tab, **Refund through Paystack**: sends the money back (full or part) and tells the guest. If Paystack's answer is unclear, the booking stays locked for 10 minutes so it cannot be refunded twice: look in the Paystack dashboard, then press **Mark refunded** if the refund is there.
Veurion has no cancel call, so staff must still cancel the booking in Veurion by hand. The WhatsApp alert and the pop-up give the Veurion booking number.
The refund schedule and terms are edited in `/admin.html`, Refund policy card, and shown at `/refund-policy/`. Tiers are days before check-in (Lagos time) against percent refunded.

## How editing works
`/admin.html` (staff password) saves to Supabase, then calls the build hook. The build merges your saved edits over `content/site.json`, copies every photo into `public/images/`
(so the site no longer depends on the old WordPress or other Netlify sites), and writes plain static pages. If Supabase or a photo download fails, the build keeps the repo content or the original photo link instead of breaking.
- **Editable:** page title and description, hero text, About text, facilities, contact details, hours, room names, badges, descriptions, features, photos, gallery, logo, share image, "Visible to Google", promotions.
- **Locked on purpose:** prices, guest limits, room ids and addresses (they must match Veurion and the database). Change those in `content/site.json` and Veurion.
- **Undo all edits** returns to the repo version. A nightly job also rebuilds so promotions start and end on time in the sitemap.
- Without `NETLIFY_BUILD_HOOK`, edits are saved but only appear on the next deploy.

## Test before going live (Paystack test key)
- Sign in at `/staff.html`, open `/api/veurion-probe?checkin=YYYY-MM-DD&checkout=YYYY-MM-DD&adults=2&calc=1` to see Veurion's raw answer. Then delete `functions/veurion-probe.js`.
- Book a 1-night and a 2-night stay with a test card. Check: Paystack amount = price shown, booking appears in Veurion, popup closes and the page says confirmed, WhatsApp and email arrive.
- Sold-out check: search, book that room in Veurion by hand, then pay. Expect **Check payment** with reason `room_gone`.

- Cancel a test booking from the Paid tab, refund it, and check the guest's WhatsApp and email.
- Run `schema/db-smoke.sql` and `schema/db-smoke-007.sql` in a Supabase dev project. `npm test` runs 38 handler, WhatsApp, refund-math, content and page tests (they do not prove Veurion, Paystack or Meta).
- In `/admin.html` change a room description, save, and watch the live site update; upload a photo; create a test promo.

## Go live
- Swap in the live Paystack key. In `/admin.html` → Text and contact → tick **Visible to Google**, then submit `/sitemap.xml` in Google Search Console.

## Known limits
- Veurion has no cancel or webhook endpoint, so cancellations are still done in Veurion by hand (you are alerted every time).
- The room is booked in Veurion only after payment, so in a rare race the booking goes to Check payment. Held checkouts are 30 minutes.
- WhatsApp delivers a message only once its template is approved by Meta. The refund wording in `content/site.json` is a placeholder until the owner's real rules are entered.
- The old request-and-approve screens remain only as a fallback.
- Not tested against live Veurion, Paystack, WhatsApp, Supabase Storage or a Netlify build; test the steps above first, including a refund on a Paystack test transaction.

# Ulõ Residency: book, pay and edit online (Veurion + Paystack + Supabase)

Guest picks dates → site asks Veurion for live rooms and prices → guest pays in a Paystack popup on the site → the webhook verifies the amount,
re-checks Veurion and creates the confirmed booking → email confirmations, and alerts to staff on Telegram, CallMeBot or WhatsApp (sent directly by the site, no n8n).
If the room is gone or Veurion refuses after payment, the booking lands in **Check payment** on `/staff.html` and the desk is alerted.
Staff edit the site (text, rooms, photos, promotions) at `/admin.html`.

## How booking works now (v4)
The home page opens on a dates-and-guests bar. One search shows every room with its live price; the guest picks a room, enters details (name, email, phone are remembered on their device), and pays. Links like `/?in=2027-02-10&out=2027-02-12&g=2` restore a search, and `/#book-<room id>` from a room page pre-selects that room. `/book/` shows just the bar.
- Airport pickup and early check-in are **requests**, added to the booking notes (and so to Veurion and the desk alert). They are not priced or charged: the desk confirms the price with the guest.
- The cancellation rule is shown next to the pay button, taken from the refund schedule in `/admin.html`.
- The per-night calendar was removed (it probed Veurion night by night and was slow). `functions/calendar.js` is now unused and can be deleted later.
- **Funnel:** the page reports anonymous steps (searched, saw rooms, chose a room, details, started to pay, confirmed) to `/api/track` with a random visit id. `/staff.html` > Funnel shows counts for 30 days; rows older than 90 days are deleted nightly. The privacy page mentions this.
- **Speed:** no preloader, smooth-scroll or animation libraries; Paystack's script loads only when someone starts to book. If the `sharp` package installs on Netlify (it is an optional dependency), the build also writes 480/960/1600px WebP copies to `public/images/w/` and the pages use `srcset`.
- **Content you add in `/admin.html`:** "What to expect" lines (Title: sentence) and guest reviews (quote | name). The reviews section stays hidden until you add one.

## Photos
All site photos live in `public/images/` and are referenced as `/images/<name>` in `content/site.json`. Drop your files in that folder (names are case-sensitive: `Bathroom.jpg`, not `Bathroom.JPG`), commit, deploy. The logo is `public/images/ulo_logo.webp`. Photos added later through `/admin.html` are stored in Supabase and copied into `public/images/` at build time.

## Deploy
1. Push this folder to GitHub. Netlify: Add new site → Import from Git. Netlify reads `netlify.toml` (build `node build.mjs`, publish `public`, functions `functions`).
2. Supabase SQL editor, run in this order: `schema/ulo-booking-requests.sql`, `002-veurion.sql`, `003-pay-then-book.sql`, `004-reconcile-and-admin.sql`, `005-site-content.sql`, `006-expiry-fix.sql`, **`007-cancel-refund-notify.sql`** (cancellations, refunds, reminders, message log), **`008-launch.sql`** (new: "Booked by hand in Veurion", and Comfort Zone / Super Comfort / Sanctuary guest limits corrected to match the website), **`009-grants.sql`** (new: lets the server read and write the tables; without it you get `permission denied for table ...` errors). Then run `010-calendar-reserve.sql` (pay-later links) and **`011-funnel.sql`** (new: anonymous booking-funnel counts shown in the Funnel tab of `/staff.html`). `005` mentions Supabase Storage, so it only runs inside Supabase.
3. Netlify → Environment variables (make sure they apply to **Builds** as well as Functions):
   `SITE_URL` (exact origin; commas allow more, e.g. your `.netlify.app` address while testing), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PAYSTACK_SECRET_KEY` (TEST key first),
   `RESEND_API_KEY`, `RESEND_FROM`, `REPLY_TO`, `OWNER_EMAIL`, the message-channel variables from `.env.example`, `STAFF_PASSWORD` (12+ chars), `STAFF_SESSION_SECRET` (32+ random chars),
   `VEURION_API_KEY`, `VEURION_COMPANY_ID` (11), and **`NETLIFY_BUILD_HOOK`** (Site configuration → Build & deploy → Build hooks → add one, paste its URL). The hook makes admin edits go live in about a minute.
4. Paystack → Settings → API Keys & Webhooks: webhook URL `https://YOUR-SITE/api/paystack-webhook`.
5. Message channels: set up the ones you want (next section). Staff alerts work with Telegram alone; none of them needs Meta.
6. Deploy, then test (below). Scheduled functions (the 15-minute job and the nightly rebuild) run **only on the production deploy**, not on deploy previews: after the first production deploy, open Netlify → Functions → `booking-expire` and check its log shows a run within 15 minutes. Without it nothing expires, repairs or reminds.

## Message channels (pick what suits you)
Every alert is one plain sentence, sent on every channel you set up. Each send and failure is logged in `notification_log`, and failures are retried on the same channel.
| Channel | For | Setup | Cost | Catch |
|---|---|---|---|---|
| **Telegram** | owner, front desk (groups work) | In Telegram, talk to `@BotFather`, send `/newbot`, copy the token into `TELEGRAM_BOT_TOKEN`. Each person (or a group with the bot added) sends the bot a message; open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy the `chat` `id` into `TELEGRAM_OWNER` / `TELEGRAM_DESK`. | free | staff need the Telegram app |
| **CallMeBot** | owner, front desk, as real WhatsApp messages | Each person saves +34 623 78 64 49, WhatsApps it `I allow callmebot to send me messages.` and receives an apikey. Put `number:apikey` pairs in `CALLMEBOT_OWNER` / `CALLMEBOT_DESK`. | free | free tier is "personal use", no groups, no guests, third-party service, can stop working without notice. Treat it as a backup, not the only alert. |
| **Termii SMS** | guests | Register a sender ID, copy your API key and base URL from the Termii dashboard into `TERMII_*`. Ask Termii to enable the `dnd` route (transactional SMS to numbers on the do-not-disturb list). | per SMS | used for guests only when the WhatsApp Cloud API is not set up; sender ID approval takes time |
| **Email (Resend)** | guests, owner backup | already set up | free tier | |
| **WhatsApp Cloud API** | everyone | `whatsapp-templates.md` + `WA_*` variables | about 1 cent per message | needs Meta business verification and template approval, runs under Meta's terms |
Sensible launch setup without Meta: Telegram for owner and desk, CallMeBot as a second alert, email for guests (plus Termii SMS if you want a text too). Add the Cloud API later if guest WhatsApp becomes important.
The staff page also has **Send on WhatsApp** buttons that open a ready-typed chat on the staff member's own phone: no API needed.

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

Failed sends are retried every 15 minutes for up to 24 hours (4 tries); every attempt is in the `notification_log` table. In the table below, "WhatsApp" means whichever staff channels you set up (Telegram, CallMeBot, WhatsApp) and, for guests, WhatsApp or SMS.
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

## When a paid booking cannot be created in Veurion
The guest is NOT told "confirmed". The booking appears in **Check payment** with the reason (`room_gone`, `price_changed`, `veurion_unreachable`, `veurion_error`, `veurion_refused`, `veurion_unknown`) and the owner and desk are alerted.
Either offer the guest other dates and refund them, or book the stay in Veurion yourself and press **Booked by hand in Veurion**, typing the Veurion booking number. That saves the number, marks the booking paid, sends the guest their confirmation and makes the day-before reminder work. A website booking cannot be "honoured" without that number.

## Failed messages
Messages that fail four times are marked `dead` in `notification_log`. They now show in the **Messages** tab on `/staff.html` (last 7 days, phone numbers masked) and the 07:00 summary says how many gave up, so a guest or staff member who never got a message is noticed.

## Guest data
`/privacy-policy/` is generated by `build.mjs` and linked from the footer, the checkout form (with a consent line) and the sitemap. It lists the services that handle guest data (Netlify, Supabase, Paystack, Veurion, Resend, Termii, Telegram/WhatsApp for staff alerts). If you add or remove a service, edit the list in `build.mjs`. Have a Nigerian lawyer read it before launch; it is written in plain language, not as legal advice.

## Test before going live (Paystack test key)
- `functions/veurion-probe.js` has been removed now that the six room types are mapped (`ROOM_MAP` in `functions/lib/veurion.js`).
- Book a 1-night and a 2-night stay with a test card. Check: Paystack amount = price shown, booking appears in Veurion, popup closes and the page says confirmed, WhatsApp and email arrive.
- Sold-out check: search, book that room in Veurion by hand, then pay. Expect **Check payment** with reason `room_gone`.

- Cancel a test booking from the Paid tab, refund it, and check the guest's WhatsApp and email.
- Run `schema/db-smoke.sql`, `db-smoke-007.sql` and `db-smoke-008.sql` in a Supabase dev project. `npm test` runs handler, WhatsApp, refund-math, content and page tests (they do not prove Veurion, Paystack or Meta).
- In `/admin.html` change a room description, save, and watch the live site update; upload a photo; create a test promo.

## Go live
- Swap in the live Paystack key. In `/admin.html` → Text and contact → tick **Visible to Google**, then submit `/sitemap.xml` in Google Search Console.

## Known limits
- Veurion has no cancel or webhook endpoint, so cancellations are still done in Veurion by hand (you are alerted every time).
- The room is booked in Veurion only after payment, so in a rare race the booking goes to Check payment. Held checkouts are 30 minutes.
- With the WhatsApp Cloud API, a message is delivered only once its template is approved by Meta. The refund wording in `content/site.json` is a placeholder until the owner's real rules are entered.
- The old request-and-approve screens remain only as a fallback.
- Not tested against live Veurion, Paystack, WhatsApp, Supabase Storage or a Netlify build; test the steps above first, including a refund on a Paystack test transaction.

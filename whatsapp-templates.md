# WhatsApp templates to submit to Meta (only needed if you use the WhatsApp Cloud API)

The same texts are what Telegram, CallMeBot and SMS send as plain messages, so nothing has to be approved for those.

Generated from `functions/lib/templates.js` (run `npm run templates` after changing it). Submit each one in
**WhatsApp Manager > Message templates**. Category **Utility**, language **English** (code `en`), exact names as below.
Fill the sample values when Meta asks for examples. Approval takes minutes to a day. Until a template is approved, sends for it fail
and are retried for 24 hours (see the notification_log table).

Meta's rules, already followed by every text here: no variable at the very start or end, no two variables side by side,
no line breaks inside a value.

Who gets each message: set WA_OWNER and WA_DESK (digits with country code, comma-separated for several people). Guest messages go to the number the guest typed.

## ulo_request_alert  (4 variables, to front desk)
```
New booking request {{1}}. Stay: {{2}}. Guests and estimate: {{3}}. Guest: {{4}}. Please review it on the front desk page.
```
Samples: ULO-K4M9TX / Sanctuary, 2026-12-20 to 2026-12-22 (2 nights) / 2 guests, est. ₦340,000 / Ada Obi, 08012345678

## ulo_approved_desk  (4 variables, to front desk)
```
Booking {{1}} is approved. Stay: {{2}}. Payment: {{3}}. The guest's payment link is {{4}}. Please keep an eye on this booking.
```
Samples: ULO-K4M9TX / Sanctuary, 2026-12-20 to 2026-12-22 (2 nights) / ₦340,000 link sent, pay by Sat 14:00 / https://checkout.paystack.com/abc

## ulo_pay_link_guest  (5 variables, to guest)
```
Hello {{1}}, your room is held for you. Stay: {{2}}. Amount due: {{3}}. Please pay before {{4}} to keep it, using this secure link: {{5}} Thank you for choosing Ulõ Residency.
```
Samples: Ada / Comfort Zone, 2026-12-20 to 2026-12-23 / ₦285,000 / Sat 14:00 / https://checkout.paystack.com/abc

## ulo_reserve_desk  (3 variables, to front desk)
```
Pay-later booking {{1}}. Stay: {{2}}. Payment: {{3}}. The room is not blocked in Veurion and needs no action yet.
```
Samples: ULO-K4M9TX / Sanctuary, 2026-12-20 to 2026-12-22 (2 nights) / ₦340,000, link ends Sat 14:00

## ulo_reserve_link_guest  (5 variables, to guest)
```
Hello {{1}}, here is your payment link. Stay: {{2}}. Amount: {{3}}. Link ends {{4}}. The room is not held until you pay: {{5}} Thank you.
```
Samples: Ada / Comfort Zone, 2026-12-20 to 2026-12-23 / ₦285,000 / Sat 14:00 / https://checkout.paystack.com/abc

## ulo_paid_alert  (4 variables, to owner and front desk)
```
Payment received for booking {{1}}. Stay: {{2}}. Amount: {{3}}. Guest: {{4}}. Please prepare the room.
```
Samples: ULO-K4M9TX / Sanctuary, 2026-12-20 to 2026-12-22 (2 nights) / ₦340,000 received by Paystack / Ada Obi, 08012345678, 2 guests

## ulo_confirmed_guest  (3 variables, to guest)
```
Hello {{1}}, your stay is confirmed. Reference: {{2}}. Stay: {{3}}. We look forward to welcoming you to Ulõ Residency.
```
Samples: Ada / ULO-K4M9TX / Sanctuary, 2026-12-20 to 2026-12-22 (2 nights)

## ulo_review_alert  (4 variables, to owner and front desk)
```
Payment needs a decision for booking {{1}}. Reason: {{2}}. Details: {{3}}. Next step: {{4}} Please look at it today.
```
Samples: ULO-K4M9TX / room_gone / paid ₦285,000, expected ₦285,000 / Open the staff page and check Paystack today

## ulo_release_alert  (4 variables, to front desk)
```
Booking {{1}} no longer needs its room. Stay: {{2}}. Why: {{3}}. Action: {{4}} Please confirm once it is done.
```
Samples: ULO-K4M9TX / Comfort Zone, 2026-12-20 to 2026-12-23 / Payment window ended / Remove the block in Veurion now

## ulo_cancelled_alert  (4 variables, to owner and front desk)
```
Booking {{1}} was cancelled. Stay: {{2}}. Reason: {{3}}. Refund and next step: {{4}} Please action this today.
```
Samples: ULO-K4M9TX / Sanctuary, 2026-12-20 to 2026-12-22 (2 nights) / Cancelled by Ngozi. Guest changed plans / Refund ₦340,000 due. Cancel Veurion booking 480.

## ulo_cancelled_guest  (4 variables, to guest)
```
Hello {{1}}, your booking {{2}} for {{3}} has been cancelled. Refund: {{4}} Please reply here if you have any questions.
```
Samples: Ada / ULO-K4M9TX / Sanctuary, 2026-12-20 to 2026-12-22 / ₦340,000 will go back to your payment method within 5 to 10 business days.

## ulo_refund_due_alert  (4 variables, to owner)
```
A refund is due for booking {{1}}. Guest: {{2}}. Amount: {{3}}. Next step: {{4}} Thank you.
```
Samples: ULO-K4M9TX / Ada Obi, 08012345678 / ₦340,000 / Refund it from the Refunds due tab on the staff page.

## ulo_refunded_guest  (3 variables, to guest)
```
Hello {{1}}, we have sent your refund of {{2}} for booking {{3}}. It usually reaches your account within 5 to 10 business days. Thank you for your understanding.
```
Samples: Ada / ₦340,000 / ULO-K4M9TX

## ulo_arrival_reminder_guest  (4 variables, to guest)
```
Hello {{1}}, we look forward to seeing you tomorrow. Stay: {{2}}. Check-in: {{3}}. Address and contact: {{4}} Reply here if you need airport pickup or a late arrival.
```
Samples: Ada / Sanctuary, 2026-12-20 to 2026-12-22 (2 nights) / from 14:00 / 39A Dr Ladi Alakija St, Lekki Phase 1, Lagos, +234 911 910 9461.

## ulo_daily_digest  (4 variables, to owner and front desk)
```
Good morning. Front desk summary for {{1}}. Arrivals: {{2}}. Departures: {{3}}. Needs attention: {{4}} Have a good day.
```
Samples: Sat 20 Dec / Ada Obi (Sanctuary) / None / Nothing needs attention.


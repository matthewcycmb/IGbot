# Haircuts in Hugo DMs

Ask Hugo “book me a haircut tomorrow afternoon”. If the request is missing a shop or area, Hugo asks for a preference. “Somewhere nearby” uses a recent coarse location supplied by the same person or their saved city. Without one, Hugo asks for a city or neighbourhood. It never assumes a phone location. Group requests move to a private DM before intake.

## Delivery paths

- **Partner forms** use [Browserbase and Stagehand](hugo-salon-browser.md). Hugo checks structured slots first and uses Stagehand only when the time needs interpretation. A model cannot choose the destination, enter customer data or confirm a reservation.
- **Participating Square merchants** use [Square Bookings](hugo-salon-square.md). Their catalog, terms and availability are verified together. Square may create a customer record even when the booking fails.
- **Public calendar** uses `HUGO_SALON_SETMORE=1` for the [100 Stars Hair Cut calendar](https://100starsbarberampsalon.setmore.com/) in Coquitlam with Alex. Hugo checks the selected date, staff, shop, price and time in Browserbase. By default it sends a link for the customer to finish on Setmore. No slot is held. A timeout sends the public link without quoting an opening.
- **100 Stars guest checkout** is a separate, disabled-by-default option for one haircut. It uses the shop’s guest form in an isolated Browserbase session. See the conditions below before enabling it.
- **Other areas** get a Maps search for a recognized city or a request for a public booking page. An unconfigured URL never grants booking access.

Use `HUGO_WEB_ENABLED=1` and the active Meta private DM channel. For partner forms and Square, set `HUGO_SALON_VENUES` using the relevant partner guide. Deploy after changing configuration. Keep restaurant and waitlist settings independent.

## 100 Stars guest checkout

**Leave `HUGO_SETMORE_GUEST=0` for public use.** Browser fixtures cover simulated submissions and receipts. A real Setmore booking receipt has yet to be verified. A public calendar or a working Browserbase key does not grant permission to submit a booking.

1. Set `BROWSERBASE_API_KEY`, `BROWSERBASE_PROJECT_ID`, `HUGO_WEB_ENABLED=1` and `HUGO_SALON_SETMORE=1` for public lookup. Hugo tries this calendar when no configured haircut venue matches the request. No Square or Setmore merchant API credentials or `HUGO_SALON_VENUES` entry are required for this route.
2. Check that the shop and platform permit the proposed use and review `/privacy-policy`. For a personal pilot, set `HUGO_CONCIERGE=1`, `HUGO_SETMORE_GUEST=1` and `HUGO_SETMORE_GUEST_CHAT` on the server and its workers. Scope it to the single opaque Meta thread ID for the verified private conversation. Hugo rechecks the scope before checkout. An empty, malformed or different ID leaves the customer on the public handoff. There is no wildcard for public use.
3. The only supported service is a 30-minute haircut with Alex for $25 CAD at 100 Stars Barber Shop & Salon, #403-100 Schoolhouse St, Coquitlam, in Vancouver local time. The form allows cancellation or rescheduling up to one hour before the appointment. Setmore’s notice covers appointment-specific communications, including confirmations, receipts and reminders by email. Hugo leaves email and comments blank. The guest form enables text and WhatsApp reminders, so the customer may receive appointment messages on the number provided. Hugo does not submit payment, accept extra terms or complete verification challenges.
4. Hugo asks for missing contact details and waits for a direct affirmative reply to the final quote, even when the user typed both fields. It rechecks the exact slot, price, shop, guest form and terms before entering the customer’s full name and +1 phone number in Browserbase. Hugo requests that Browserbase disable session recording and logging. Setmore can create a customer record for the shop even if the appointment fails.
5. Hugo reports a booking only when the visible receipt confirms the shop, service, staff, date and time and the reference matches Setmore’s booking response. Any displayed price must match. An uncertain result requires checking with the shop before trying again. Only a verified booking can trigger an optional calendar write.

To stop guest checkout, set `HUGO_SETMORE_GUEST=0` across the deployment. Public lookup and handoff can stay enabled. Turn off `HUGO_SALON_SETMORE` as well to stop public calendar lookups. Neither change cancels an existing appointment.

## What a reply does

[Private setup](hugo-onboarding.md) lets someone save contact details and a city. With a complete profile, Hugo quotes the appointment, identifies the saved fields and asks “Works for u?” A direct “yea” on that offer authorizes one booking attempt. With only some fields saved, Hugo asks for what is missing and then confirms. Responses that change the appointment or saved details require a fresh review.

The requester must see the specific price, date, shop and area before Hugo accepts a name and a US or Canadian phone number for that appointment. Changing the time or shop discards contact details and requires a new offer. “Cancel” clears a pending request. To cancel a completed appointment, contact the merchant.

A private draft expires after ten minutes. A submission requires the original signed messages, an unchanged live Instagram conversation, an unexpired offer, a fresh check of the exact slot and an independent database claim. The claim covers a worker interruption and another request by the same person for the same time within 24 hours. An ambiguous receipt is never retried automatically. Check with the shop before trying again.

[Google Calendar through Composio](hugo-salon-calendar.md) is optional and private to the requester. The “Add confirmed haircuts automatically” switch starts off. “Check my calendar” excludes busy intervals. “Add it to my calendar” writes only after a verified booking. A calendar failure cannot trigger another appointment request.

## Speed and checks

Ordinary intake does not use an AI model. Read-only discovery uses a renewable worker lease outside the inbox transaction. It checks at most two matching partner locations at a time, in parallel with the requested calendar. The earliest applicable start wins, with a lower price breaking a tie. Searches count against the existing browser guard of five per person, ten per chat and a configurable account limit of 20 per hour by default. The final booking recheck is part of the same request. These pilot limits are independent of the Browserbase plan.

Run `npm run qa` for the full isolated suite. For a focused pass, run the following from the project root with the existing local test database.

```sh
node --import tsx --test tests/salon-*.test.ts tests/setmore-*.test.ts
node --env-file=.env.local --import tsx --test --test-name-pattern='haircut|signed Meta DM questions' tests/meta-forms.db.ts tests/bot.db.ts
```

The tests substitute merchant, calendar and messaging providers. The Chrome fixtures exercise the actual page interactions. Live private DM checks should stop before sharing contact details or selecting a slot.

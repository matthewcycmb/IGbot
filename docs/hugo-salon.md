# Haircuts in Hugo DMs

Ask Hugo “book me a haircut tomorrow afternoon”. If the request is missing a shop or area, Hugo asks for a preference. “Somewhere nearby” uses a recent coarse location supplied by the same person or their saved city. Without one, Hugo asks for a city or neighbourhood. It never assumes a phone location. Group requests move to a private DM before intake.

## Delivery paths

- **Partner forms** use [Browserbase and Stagehand](hugo-salon-browser.md). Hugo checks structured slots first and uses Stagehand only when the time needs interpretation. A model cannot choose the destination, enter customer data or confirm a reservation.
- **Participating Square merchants** use [Square Bookings](hugo-salon-square.md). Their catalog, terms and availability are verified together. Square may create a customer record even when the booking fails.
- **Public handoff** uses `HUGO_SALON_SETMORE=1` for the [100 Stars Hair Cut calendar](https://100starsbarberampsalon.setmore.com/) in Coquitlam with Alex. This is a read-only example. Hugo checks the selected date, staff, shop, price and live clock labels in Browserbase. It only opens the date picker, and shares the exact matching time link to finish on Setmore. No slot is held. A timeout sends the public link without quoting an opening. Turn the flag off if the site changes or the listing is no longer appropriate.
- **Other areas** get a Maps search for a recognized city or a request for a public booking page. An unconfigured URL never grants booking access.

For automated bookings, set `HUGO_SALON_VENUES` using the relevant partner guide, `HUGO_WEB_ENABLED=1` and the existing active Meta private DM channel. Deploy after changing configuration. No venue is approved by default. Keep the restaurant and waitlist settings independent.

## What a reply does

[Private setup](hugo-onboarding.md) lets someone save contact details and a city. With a complete profile, Hugo quotes the appointment, identifies the saved fields and asks “Works for u?” A direct “yea” on that offer authorizes one booking attempt. With only some fields saved, Hugo asks for what is missing and then confirms. Responses that change the appointment or saved details require a fresh review.

The requester must see the specific price, date, shop and area before Hugo accepts a name and a US or Canadian phone number for that appointment. Changing the time or shop discards contact details and requires a new offer. “Cancel” clears a pending request. To cancel a completed appointment, contact the merchant.

A private draft expires after ten minutes. A submission requires the original signed messages, an unchanged live Instagram conversation, an unexpired offer, a fresh check of the exact slot and an independent database claim. The claim covers a worker interruption and another request by the same person for the same time within 24 hours. An ambiguous receipt is never retried automatically. Check with the shop before trying again.

[Google Calendar through Composio](hugo-salon-calendar.md) is optional and private to the requester. The “Add confirmed haircuts automatically” switch starts off. “Check my calendar” excludes busy intervals. “Add it to my calendar” writes only after a verified booking. A calendar failure cannot trigger another appointment request.

## Speed and checks

Ordinary intake does not use an AI model. Read-only discovery uses a renewable worker lease outside the inbox transaction. It checks at most two matching partner locations at a time, in parallel with the requested calendar. The earliest applicable start wins, with a lower price breaking a tie. Searches count against the existing browser guard of three per person, eight per chat and twenty overall per hour. The final booking recheck is part of the same request. These pilot limits are independent of the Browserbase plan.

Run `npm run qa` for the full isolated suite. For a focused pass, run the following from the project root with the existing local test database.

```sh
node --import tsx --test tests/salon-*.test.ts
node --env-file=.env.local --import tsx --test --test-name-pattern='haircut|signed Meta DM questions' tests/meta-forms.db.ts tests/bot.db.ts
```

The tests substitute merchant, calendar and messaging providers. The Chrome fixtures exercise the actual page interactions. Live private DM checks should stop before sharing contact details or selecting a slot.

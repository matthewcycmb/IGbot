# Hugo concierge for private Instagram DMs

Use these settings on Hugo’s dedicated server and workers. A person can start with a request in their private chat. [Saving a profile or connecting Google Calendar](hugo-onboarding.md) is optional. Google sign-in gives no permission to call a venue, book travel, read Gmail or use someone else’s account.

## Enable one capability at a time

1. Set up [official Meta DMs](hugo-meta.md) with `APPROVED_SCOPE=bot`, `IGBOT_DIRECT_MESSAGES=1` and `META_DM_MODE=active`. The new routes accept fresh text from the verified private sender. Use fixtures for groups.
2. Confirm the target database is Hugo’s. Apply `scripts/schema.sql` before deploying the worker. The worker needs read and write access to `bot_concierge_calls`. Keep the table private and use the same server secrets across workers. Run the [cloud worker and periodic maintenance](hugo-cloud.md).
3. Configure only authorized providers in the server secret store. Check their billing, quotas, data retention and permitted use before enabling them. Redact request bodies, tokens and provider responses from logs. Publish the matching privacy policy. Start with `HUGO_VAPI_LIVE=0`, `HUGO_DUFFEL_TRAVEL=0` and `HUGO_SETMORE_GUEST=0`.
4. Set `HUGO_CONCIERGE=1` and redeploy the app and workers. This enables configured routes, including eligible merchants. Keep merchant settings empty during read-only testing. The existing salon, form and waitlist controls are separate.

## Lookups

| Capability         | Server configuration                                                                                                                                                                                                                                              | Result                                                                                                                                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Business discovery | Enable `HUGO_WEB_ENABLED` and set a restricted `HUGO_GOOGLE_PLACES_API_KEY` with Places API text search access.                                                                                                                                                   | Hugo searches a service or business plus area, preserves attribution and can look for a public booking link. The reviewed directory also works for selected places without Google. A discovered number or link cannot authorize a call or submission. |
| OpenTable          | Use approved production `OPENTABLE_CLIENT_ID`, `OPENTABLE_CLIENT_SECRET`, `IGBOT_OPENTABLE_LIVE=1` and `IGBOT_OPENTABLE_RESTAURANTS`, a JSON map of exact venue names to numeric restaurant IDs. Set `HUGO_OPENTABLE_TIME_ZONE` for those venues.                 | Standard indoor availability for a specified party and quarter-hour slot. The customer completes booking on OpenTable. The operator’s diner profile is unnecessary. The live flag also affects any existing operator integration.                     |
| Mindbody           | Use approved Affiliate credentials in `HUGO_MINDBODY_AFFILIATE_API_KEY`, `HUGO_MINDBODY_CLIENT_KEY` and `HUGO_MINDBODY_CLIENT_SECRET`. Set `HUGO_MINDBODY_LOCATIONS` to a JSON array with `name`, numeric `locationId`, IANA `timeZone` and public booking `url`. | Hugo checks available class capacity at the configured location and sends its link. The customer enrolls there.                                                                                                                                       |
| Duffel             | Enable `HUGO_DUFFEL_TRAVEL=1` with a live `DUFFEL_ACCESS_TOKEN` authorized for the requested inventory. Leave the operator’s traveller details unset for this flow.                                                                                               | Search supported city pairs for nonstop economy flights, or one hotel room near a supported city centre. One to four adults, default one. Search results expire. No passenger identity, order or payment is submitted.                                |

Try “find flights from YVR to SFO on January 14 for two adults” or “find hotels in Toronto from Jan 14 to Jan 17 for 2”. KAYAK and Booking.com open independent searches. The quoted price may differ or disappear. [Duffel Links](https://duffel.com/docs/guides/duffel-links) is closed to new integrations.

## Approved website bookings

Obtain authorization for the exact merchant, service, data sharing and submission endpoint. Set `HUGO_WEB_ENABLED=1`, `BROWSERBASE_API_KEY`, `BROWSERBASE_PROJECT_ID` and `HUGO_CONCIERGE_VENUES`. The last setting accepts up to 100 entries with unique IDs. This fictional entry shows the shape.

```json
[
  {
    "id": "studio-1",
    "name": "Example Studio",
    "area": "Coquitlam",
    "service": "yoga",
    "staff": "Lee",
    "url": "https://studio.example.com/availability",
    "submitUrl": "https://studio.example.com/book",
    "durationMinutes": 45,
    "currency": "CAD",
    "timeZone": "America/Vancouver"
  }
]
```

Use a canonical HTTPS URL. Optional `submitUrl` must share its origin and defaults to `url`. Omit `staff` when the merchant has no named provider. Only supported server-rendered forms with exact terms and explicit no-deposit and no-fee language qualify. Browserbase inspects the public page. Hugo inserts the customer’s name and phone server-side for the approved submission. Test the form and receipt contract in `tests/concierge-browser.test.ts` before enabling a merchant. A missing or changed receipt requires a direct check with the venue before trying again. An explicit calendar request can accompany a supported browser booking. The automatic calendar preference applies to confirmed haircuts.

For a merchant whose booking page moves, see [website navigation and private handoff](hugo-web-agent.md). [Booking and shopping links](hugo-checkout.md) covers public Cal.com events and websites that explicitly publish compatible guest checkout. A business listing or an ordinary booking link alone never enables submission.

### Restaurant links in private DMs

With linked checkout enabled, an unmatched request like “Hugo, book me a table” starts a private draft. Hugo asks for the missing restaurant or public booking link, day, time and party size together. A follow-up link can identify the restaurant. Any supplied name and branch must match the merchant’s published guest checkout. Only a complete request uses browser capacity. If Hugo cannot verify a match, the customer can finish on the original site. The draft cannot authorize a submission.

A customer can send “book a table for 4 tomorrow at 7pm” followed by one approved restaurant’s public booking link in the same message. The canonical HTTPS link must exactly match the `url` of one configured entry with service `restaurant`, `dining` or `table`. A link with extra tracking parameters, a different path or multiple matching branches cannot select a venue. Hugo uses the approved configuration for lookup and submission. The pasted link can neither change the submission destination nor authorize a booking.

This supported browser flow needs no restaurant API key. It still requires operator approval and a compatible form and receipt. Hugo collects missing details, shows the offer and waits for a direct yes before submitting. A Google Places result or an arbitrary restaurant website is only a lead for discovery. Test link selection with `tests/concierge-link.test.ts` and signed messages with `tests/meta-forms.db.ts`.

### Separate Setmore guest checkout

The [100 Stars flow](hugo-salon.md#100-stars-guest-checkout) has its own browser controls. With public lookup enabled, `HUGO_SETMORE_GUEST=0` returns a link for the customer to finish. The optional guest flow enters the approved name and phone in Browserbase for a $25 CAD haircut with Alex. Setmore may save a customer record and send text or WhatsApp reminders. No real receipt has been verified. Obtain operator permission before enabling any submission and keep it off for general traffic pending verification.

## Paid AI phone calls

1. Confirm permission to make automated calls and process transcripts for each destination. Review the built-in Vancouver restaurant list in `src/server/concierge-vapi.ts` and the numbers in `reservation-directory.ts`. Leave calling off if those destinations are unsuitable. `HUGO_VAPI_VENUES` adds reviewed destinations to that list. Each entry has a unique `place`, a North American E.164 `number`, and a `service` of `restaurant`, `haircut` or `repair`. Use Vancouver time. Tables support up to eight people. Other calls are for one appointment.
2. Configure `VAPI_PRIVATE_KEY` and `VAPI_PHONE_NUMBER_ID` for an active [imported outbound number](https://docs.vapi.ai/calls/outbound-calling). Check carrier destination permissions and available credit separately. In a trusted server shell with these variables already set, run this GET-only check while dialing remains off.

   ```sh
   node --import tsx --input-type=module -e "import { verifyVapiConfig } from './src/server/concierge-vapi.ts'; console.log(await verifyVapiConfig())"
   ```

3. Set `HUGO_VAPI_LIVE=1` only when ready for paid calls. Hugo asks the sender to approve the specific business, slot and request before dialing. It verifies the latest DM state again before dispatch. A sent DM or queued call does not establish a booking.
4. The assistant identifies itself as AI, discloses transcription and asks the business to agree before sharing details. The call is capped at 150 seconds. Hugo accepts a booking only after matching the outbound call and the venue’s explicit spoken confirmation of the requested name, date, time and party. A verified readback can omit the year within six months. An unclear result, interrupted call or missing receipt requires checking directly with the business. Never redial automatically.

## After a booking

- A supported browser receipt includes the business, appointment time and confirmation reference. A verified phone reservation includes the business, time and first name. When Hugo cannot confirm the result, check with the venue before sending another request.
- In the same private DM, reply to the receipt with “remind me an hour before” or “remind me 30 minutes before”. Hugo uses the venue’s local time, then applies the usual Instagram messaging window and reminder opt-out rules. The reminder omits contact details and confirmation codes. Users can ask for a calendar alert when a DM would be outside the allowed window.
- “Cancel my reservation” and “reschedule my appointment” can surface a reviewed contact for one unambiguous upcoming booking within the last 20 messages and 24 hours. Reply directly to a receipt to choose it. This is a handoff to the merchant. The booking, calendar and any separate reminders stay unchanged. Cancel scheduled reminders separately with “cancel my reminder”. A stop request before dispatch prevents a pending call from starting.

## Costs, retention and shutdown

- Search and browser jobs share a rolling hourly budget of five per person, ten per chat and `HUGO_WEB_HOURLY_LIMIT` across Hugo, default 20. Failed jobs count. Each job may use several billable provider requests. Call queue limits are two per chat per hour, one per destination per 15 minutes and 12 total per hour. Duplicate requests from the same actor for the same place and time are suppressed for 24 hours unless cancelled. These limits do not cap charges. Set provider budgets and monitor bills separately.
- Vapi’s [artifact settings](https://docs.vapi.ai/assistants/call-recording) disable audio and video recording, packet capture and detailed logging. Speaker transcripts remain enabled. Hugo checks the transcript in memory. The encrypted job payload contains booking details and the call ID while pending. Terminal processing clears the payload. Periodic maintenance deletes queue records older than 24 hours. Instagram, the business, Vapi and other providers have separate retention policies. See the published `/privacy-policy` and `/data-deletion` pages.
- To halt new dialing, turn off `HUGO_VAPI_LIVE` across workers. Keep the worker and credentials available to reconcile existing calls. Turning off `HUGO_CONCIERGE` also stops polling. Neither a flag change nor a chat opt-out reverses a call or a booking already submitted.
- Run `node --import tsx --test tests/concierge-*.test.ts` with simulated providers. Use a dedicated test database for `npm run test:db`. Verify a harmless private lookup separately after deployment. Do not place a live call, create a booking or submit a payment as routine QA.

## Which requests can finish in the chat?

| Request | What Hugo asks | When it can finish |
| --- | --- | --- |
| A table | Missing restaurant or link, date, time and party size. Missing contact details only after a matching offer. | An authorized reservation provider or compatible guest checkout must return a matching confirmation. The private practice merchant always uses fictional details. |
| Public takeout | Restaurant or food and area. | If the workspace pickup pilot is off, Hugo can return a supported public menu and explain who finishes the order. This does not create a purchase. |
| [Operator pickup](hugo-mealme-pickup.md) | Exact item, quantity, restaurant, US ZIP and any missing contact information. | One operator must approve the quoted total including the workspace fee. The order requires a matching MealMe receipt. Public users cannot spend the workspace balance. |
| [Private payment](hugo-browser-payments.md) | The customer approves a merchant’s final order and total on a private page. | Only a configured fixed-price checkout with an authenticated merchant receipt is eligible. A payment alone does not verify fulfillment. |

Hugo asks for missing details before attempting a booking. A menu or search result does not count as a reservation. For uncertain results, check the existing order with the merchant before initiating a new request. Open **Task reports** in the private dashboard for [incident details](hugo-monitoring.md).

### Public menu check on December 29, 2026

With model selection set to abstain, the deployed code path in a local read-only run resolved the [Nuba Kitsilano menu](https://www.nuba.ca/menu?location=kitsilano) in 1,397 ms, [White Spot menu](https://www.whitespot.ca/menu) in 408 ms and [Donair Dude menu](https://donairdude.com/menu) in 621 ms. None of the three required a model selection. These single measurements exclude Instagram transit, checkout and payment time. No order was placed.

## Private booking approval latency

Once a supported offer is delivered and committed, the cloud worker can look up the Instagram conversation ID while the customer reviews it. A five-minute encrypted hint lets a different worker resolve that same account, credential, peer and form. It contains no message text. Expired or unavailable hints fall back to a fresh directory lookup.

Approval always reads current messages. For a linked checkout or pickup, Hugo requests eight to twenty messages according to the number of turns, then checks the participants, every source message, the offer and the customer's approval. Missing or changed evidence prevents submission. The operator can compare the anonymous `verify_history` timing with the conversation lookup and read durations in the provider ledger.

The December 29 private Instagram checks used the same practice restaurant and different times and party sizes. The first approval took 10.41 seconds to show a test receipt, including 6.52 seconds to verify history. After the change, the directory request completed while the user reviewed the offer. The second approval took 6.77 seconds including 2.70 seconds to verify history. Each result is one browser observation. Provider response times varied between runs. Neither test reserved a real table.

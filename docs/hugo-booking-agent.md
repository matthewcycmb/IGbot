# Hugo’s browser booking agent

In a private Instagram DM, send the service, time and public booking link. A request like “Hugo, book me a haircut tomorrow afternoon” can include the link at the end. For a configured business, “Hugo book me a haircut at Cove Studio in Vancouver tomorrow afternoon” can also resolve the site by its exact name. If the branch is ambiguous Hugo needs a more specific request. Cove Studio is a fictional example.

## How it works

1. Hugo checks the request, merchant permission, supported service, date and time zone. Existing provider-specific integrations remain separate.
2. A clean Browserbase session opens the permitted entry point. Playwright observes the rendered page, chooses visible controls, clicks through services and calendars, and reads the next state. It handles links, ordinary buttons, selects, date controls and radio groups. A replaced or still-loading page gets a bounded recheck. A stale click is discarded.
3. Exact controls take the fast path. Stagehand and Browser Use can break ties between eligible navigation controls. When conventional link labels are missing, the existing AI model can evaluate the service and the sections and labels around eligible links. It can select an existing index or abstain. It has no authority to invent a destination, agree to a fee, choose a substitute time, or submit a form.
4. Hugo checks service, local time, provider if given, price and currency, party size when applicable, terms and form fields. It asks for any missing contact details and shows the destination before approval. Say “change details” to enter different values or “stop” to abandon the pending request.
5. A direct affirmative reply triggers a fresh Instagram history check. The browser repeats the journey in a new session. Hugo compares the selected slot, final page, terms, required controls and destination with the quote. It rehearses with fictional values. An expired or edited request, changed profile, cancelled request or different offer stops the submission.
6. Only after a durable booking claim can the server substitute the approved details and send the one checked form. A matching HTML confirmation must include a single reference. A missing or conflicting receipt after submission produces an uncertain outcome. Check the merchant before retrying. If requested, a private calendar entry can follow a verified booking.

### Repeated requests

For 24 hours after a submission attempt, Hugo checks the same customer and appointment start time across booking channels before asking for details or another approval. This protects a customer when a venue accepts a booking but the connection drops before its receipt arrives. A final database check prevents two simultaneous approvals from creating two bookings. A previous attempt alone cannot establish that a reservation exists.

Practice requests use a separate set of claims. If a practice time has already been used, reply with another time, such as “4pm”. Hugo keeps the date and business and checks fresh availability. It never reuses the previous approval.

When diagnosing a stopped browser checkout, check the `agent_stopped` log for the phase and whether dispatch started. The log omits personal details, addresses, page content and receipt data. A failure before dispatch and an unverified submission need different follow-up.

## Connecting a permitted website

Use the existing browser, concierge and link checkout switches and Browserbase project. The browser agent is available when these are enabled. Setting `HUGO_BROWSER_BOOKING=0` disables its new and pending journeys. Existing entity-specific integrations have their own switches.

There are two ways to establish permission for this feature. Neither needs a site-specific script or a merchant API key.

* After checking merchant and platform permission, configure the exact HTTPS entry point and allowed directory in `HUGO_AGENT_SITES`. This is a JSON array. Each service entry provides the identity and terms to verify against the site. An example using a fictional URL follows.
* A site operator may publish one `<meta name="hugo-browser-booking" content='…'>` in the entry page head. The content must be one properly escaped JSON object with the same fields as an array entry. Its URL must match that page exactly and its prefix must be the containing directory. For this path Hugo requires the customer’s public link and manually entered details. Never use the declaration to override a booking platform’s restrictions. A change to the declaration invalidates the offer.

```json
[
  {
    "url": "https://studio.yourdomain.ca/visits/start",
    "prefix": "/visits/",
    "name": "Cove Studio",
    "area": "Vancouver",
    "service": "haircut",
    "timeZone": "America/Vancouver",
    "durationMinutes": 30,
    "currency": "CAD"
  }
]
```

The declaration specifies no click selectors, page order, customer details or submission route. Keep one permission per business, branch, service and entry point. Permissions are rechecked before a write. Empty configuration keeps name-based dispatch off.

### Compatibility

The new path covers pay-later guest bookings with explicit price or free terms, a visible appointment and a supported native HTML form. The browser can handle dynamic content and first-party JavaScript. It uses an offline context with server-mediated HTTPS reads. Requests are limited to the approved origin and path, public query fields and bounded document, script, CSS and JSON responses. Popups, redirects, external widgets, hidden charges, authentication, required payments, unexpected fields and ambiguous times stop this path. The customer can continue from the merchant link. The agent cannot use usernames or payment cards from Instagram. It cannot submit any arbitrary JavaScript action or JSON checkout.

For the final step the form must use a supported same-directory POST destination, URL-encoded fields, one full name or split name and a phone or email contact. The form needs a start timestamp or separate date and time, and matching party size for tables. The server checks the rendered summary against these fields. The returned HTML receipt must identify the same merchant, area, service, price, date, time and any quoted staff or party. It cannot be a pending or waitlist response.

## Setup and verification

See [optional setup](hugo-onboarding.md). A returning customer can send “set up Hugo”. Browser identity autofill is optional. Website sign-in requires separate authorization.

Run `npm run qa`. The browser tests use isolated Chromium contexts, controlled HTTP responses and a simulated model choice. Signed DM tests check the profile revision, source edits, receipt handling and stale approvals. The private `/visit-lab/studio` journey runs only for the configured checkout test chat. It accepts fictional details only and cannot hold inventory or change a calendar. A practice receipt is evidence for that flow alone.

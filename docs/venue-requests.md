# Requesting a table by email or phone

In an approved Instagram group, try “Hugo, book a table for four at Kosoo on Robson next Friday at 7pm.” Hugo prepares a request for the operator to review privately. **A sent email or a started call leaves the table unconfirmed.** Wait for a verified reply or check directly with the restaurant before making other plans.

Group members need no Google login. A DM can get a link or the venue’s public contact details. Only the operator can authorize contact on behalf of a group. A chat reply or a heart reaction cannot send an email or place a call.

For direct availability and instant bookings, see the [Instinct research, OpenTable setup steps and draft partner application](instinct-restaurant-evidence.md).

## If Instagram pauses replies

Hugo receives new messages by webhook. Before sending a reply or approving an action, it also checks recent messages for a missed stop or edit. The last message alone cannot rule out a withdrawal just before it. A request can reach the dashboard even when Hugo cannot safely send its reply.

[Unipile’s rate limits](https://developer.unipile.com/v2.0/docs/rate-limits) apply to individual accounts and methods. The dashboard under **Configuration → Rate limits** shows the allowed ranges. Instagram can impose separate limits. A waiting period can run past midnight.

After a history request returns HTTP 429, Hugo stores the retry time for the bot across restarts. If the response gives no wait time, Hugo uses a one-hour pause. The private dashboard shows the earliest retry time and the last day’s count of undelivered group replies. A short hold can defer an ordinary text reply once if its source will still be under 90 seconds old. Hugo verifies the original message again before delivery. It never retries a booking or an uncertain send on that basis. Check for a pending request or an existing reservation before asking again.

## Set up email on the pilot Mac

1. Follow [Connect Google services](tool-connectors.md) to link the operator’s private Gmail account through Composio. Check that the grant permits sending and, if you plan to monitor replies, reading the relevant messages. A successful draft test alone does not verify either operation.
2. Keep `.local/bot.env` private to the operator with permissions `0600`. The setup helper supplies `COMPOSIO_API_KEY`, `IGBOT_COMPOSIO_USER_ID` and `IGBOT_GMAIL_ACCOUNT_ID`. Set the two switches below and restart the dedicated group service so it picks them up.

```dotenv
IGBOT_TABLE_EMAIL=1
IGBOT_PHONE_LIVE=0
```

Hugo checks for a matching OpenTable connection, approved browser form or signed merchant gateway first. Otherwise it tries an eligible email address, then an enabled phone provider. The selected channel stays fixed for that request. An uncertain email result never triggers a fallback call.

## Which restaurants qualify?

The [reviewed directory](../src/server/reservation-directory.ts) matches one restaurant name or alias and a supported neighbourhood or Vancouver. Hugo uses the directory’s fixed address and phone number. A message cannot supply a recipient or redirect the request. These rules cover one future table for 1 to 8 people at an exact Vancouver time. Contact the venue yourself for special requests, fees, alternate times or a waitlist.

| Venue and official contact page | Vancouver location | Eligible table times for email |
| --- | --- | --- |
| [Kosoo Robson](https://kosoo.ca/) | 1128 Robson Street | Any future time |
| [Amrut Kitchen & Bar](https://amrutkitchenandbar.ca/contact/) | 433 W Pender Street | Any future time |
| [Luppolo Brewing Co](https://www.luppolobrewing.ca/reservations) | 1123 Venables Street | Next Vancouver calendar day |
| [Sun Bo Kong](https://www.sunbokong.com/reservation) | 1363 Kingsway | At least 48 hours ahead |
| [Johnny’s on Oak](https://johnnysonoak.ca/contact-us/) | 3838 Oak Street | Phone only |

Eligibility reflects Hugo’s contact rules. Check opening hours and availability with the venue. All five entries have a listed phone number. When no provider qualifies, Hugo can share contact details or a link for someone to finish the booking.

To delegate the choice, try “Hugo, pick a Korean restaurant in Vancouver and book a table for four next Friday at 7pm.” The current choices are Kosoo for Korean, Amrut for Indian and Sun Bo Kong for vegetarian. Hugo still asks for private approval.

## Review and send

1. Open the private dashboard and find the **Table reservation** card for the right group. Select **Preview email**. This creates a preview without contacting the restaurant.
2. Check the branch, party size, date, time, recipient, subject and complete message. The request asks for that exact slot without a deposit, booking fee, minimum spend or other charge. The displayed CAD 0.00 covers the authorized booking fee. Diners still pay for the meal.
3. Decide separately whether Hugo may check this Gmail thread. Monitoring starts off. If you leave the optional checkbox clear, check your own Gmail for a reply.
4. If you have permission to book for the party, tick the send authorization and choose **Send reservation request**. The preview expires after five minutes or at the table time, whichever comes first. Dismiss an incorrect or expired preview and start again in chat.

The operator’s Gmail display name and sender address are visible to the restaurant. The group can see the venue, party size, time, public link and progress updates. Sender details, message bodies, Gmail IDs, call references and booking codes stay out of the group. Hugo rechecks the account and original Instagram messages before dispatch. A timeout after submission can mean the restaurant already received the request. Check first and avoid a second submission.

## Verify the outcome

**With monitoring enabled**, Hugo fetches the sent message’s metadata and its Gmail thread through Composio. It does not search the inbox or give email text to the chat model. The first automatic check is due after five minutes. Further checks wait 20 minutes, one hour, four hours and 12 hours. There are at most five automatic checks within 24 hours of the original request. **Check status** can request another check while eligible. **Stop checking this thread** disables further checks and discards a late result. It leaves the original email and any reservation in place.

Automatic confirmation requires a matching sent message and exactly one authenticated reply from the listed restaurant in that thread. The reply must match the subject and original message ID and contain only the requested plain-text line, such as `Confirmed 2027-01-12 19:00 for 4`. A signature, quoted conversation, HTML alternative, extra messages or changed details can require manual review. Only a verified result earns an “All booked!” update.

**To record a direct answer**, check the exact branch, date, time and party size with the restaurant. On a pending or unverified card, tick the verification box and select **Table confirmed** or **No booking** once. A submission stuck in progress becomes eligible after three minutes. Leave it unresolved if you are unsure. The group update identifies the organizer as the source. This step stops monitoring and never contacts the restaurant again.

An edited or missing request, a muted or stopped group, or a paused service can suppress a chat update. The dashboard keeps the outcome private in that case. Cancel or change an existing reservation directly with the restaurant.

Hugo encrypts the request and receipt in its database. The worker clears unsubmitted requests after 24 hours and submitted records seven days after the last update. Gmail and the calling service retain their own records separately.

## Limits shared across table providers

| Stage | Per requester | Per group | Across the operator’s account |
| --- | --- | --- | --- |
| New requests per rolling hour | 3 | 6 | 12 |
| Open requests for provider review | 1 | 1 | 3 |
| Preview or quote attempts per rolling hour | 3 | 5 | 10 |
| Submission attempts per rolling 24 hours | 1 | 1 | 3 |

Allow at least one minute between preview attempts for the same request. Across all groups, Hugo permits one submission attempt per hour. Failed attempts still count. Unresolved submissions block further submissions. Within the rolling day, another requested dining time must be at least two hours away from a previously submitted slot. See [the booking limits](../src/server/booking-limits.ts).

## Optional phone service

**Keep live calling off for this pilot.** The [CallForMe adapter](../src/server/phone-tables.ts) supports a separately configured operator account. A live installation would require `IGBOT_PHONE_LIVE=1`, a private `CALLFORME_KEY`, the existing app secret and `IGBOT_PHONE_DINER` containing a consenting diner’s name and North American callback number in international format. The JSON shape is `{"name":"Sam","phone":"+16045550123"}`. This example is fictional. Demo and live modes are mutually exclusive.

With live calling configured, **Review call** shows the venue, diner, callback number and call limit. The provider records and transcribes the AI call. The operator must explicitly authorize this and select **Call the restaurant**. Hugo checks pricing, balance, disabled auto-reload and support for a USD 1 hard cap. A call may cost up to USD 1 even if the table is unavailable. The assistant must identify itself, decline alternate terms or fees and stop if the restaurant objects. Hugo needs the exact destination, human confirmation, matching date, time and party size, and a confirmation number before announcing success.

The [fictional demo check](../scripts/check-table-demo.ts) contacts CallForMe’s Maple Street Pizza test line. It makes an external call using fictional details and suppresses group messages. In three free demo calls, two returned `needs_you`. The third reported success with the wrong date, so Hugo correctly withheld confirmation. None established a real reservation.

For routine verification, run these tests with mocked services.

```sh
node --import tsx --test tests/email-tables.test.ts tests/phone-tables.test.ts tests/reservation-directory.test.ts tests/venue-reply.test.ts
```

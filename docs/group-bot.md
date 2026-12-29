# Hugo in Instagram groups and DMs

**The current Hugo deployment is in the cloud.** Use the [cloud operator guide](hugo-cloud.md) for this account. The local setup instructions below apply to a separate new pilot.

Hugo uses a separate Instagram profile. Friends add it in Instagram. Only the person who operates that profile needs the dashboard. The bot processes new messages in individually approved groups. With private replies enabled, anyone who can message the dedicated bot can also ask it questions in a one-to-one DM. Unapproved groups stay off.

See [Hugo’s browser](hugo-computer-use.md) for chat examples, one-time site approvals, booking limits and test results.

## Connect on the configured Mac

1. Create the separate profile and complete verification [in Instagram](https://www.instagram.com/accounts/emailsignup/). A suggested bio is “AI meetup helper for friends. Tag me for food ideas or reminders. Two ❤️ reactions confirm a plan. Send stop to mute me.” The initial username in setup is a placeholder.
2. Check permission before signing in. [Instagram’s terms](https://srt.facebook.com/help/instagram/581066165581870) require express permission for automated access. The [official API](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api) excludes group messaging. This pilot relies on [Unipile](https://developer.unipile.com/v2.0/docs/instagram-send-messages). A successful login does not establish permission or guarantee delivery to an existing group.
3. Run `npm run bot:open` to open setup in Chrome. The dashboard is local to this Mac at [127.0.0.1:3375](http://127.0.0.1:3375). If needed, choose **Set up Hugo**. Check the bot’s exact username. It controls which mentions the bot answers and prefills the login form.
4. Choose **Connect Instagram**. On [Unipile’s hosted sign-in page](https://developer.unipile.com/v2.0/docs/authenticate-with-hosted-auth), verify the address is `https://auth.unipile.com` and the username belongs to the dedicated bot. Enter the bot’s Instagram password there and complete any Instagram verification. This gives Unipile account access. Hugo receives no password or verification code. Keep the same Chrome tab open as you return to the dashboard. If the link expires, start again from the dashboard.
5. Explain the data use below and get everyone's agreement. Have a friend add the profile to a test group in Instagram. Accept any pending invite in the app. Select **Choose a group** or **Approve another group** in the dashboard. If needed, send a new message in Instagram and refresh the picker. Open **Preview Hugo’s first message** to see the introduction before approving.

## First message in a group

First approval queues a single lowercase welcome. Friends can type `@hugo` as a chat shortcut or send `hugo stop` to mute Hugo for the whole group. Invite the actual Instagram username shown on the dashboard when adding the account. No group member needs to sign in or ask a question to trigger it. Hugo explains how to call it, suggests a dinner prompt, mentions private booking approval and tells people how to mute the group. A swipe reply to the introduction works like a reply to any other Hugo message.

Invitations awaiting operator approval, existing approved groups and DMs do not get the welcome. Restarting, reconnecting, unmuting and resuming never schedule another introduction. A pending stop takes priority. Stale introductions expire after five minutes and uncertain sends are never automatically retried.

## Model and conversation style

The dedicated account uses `gpt-6.3-astra` with low reasoning effort for chat, action extraction, web search and any model-assisted plan checks. The personal organizer has its own model setting. Voice notes use the existing transcription path before the conversation model reads the text.

Regular replies use sentence case. For a shared decision, Hugo considers the details people already gave, including changed plans, timing, budget and food preferences. Direct requests can use the last 20 messages within 24 hours from the same conversation. An automatic suggestion when a group is stuck uses up to 20 messages from the last 15 minutes ending at the unresolved question. A nearby venue search can include the neighbourhood, approved search terms and public business names from a local walking estimate. A list of nearby businesses can indicate the general area. The route calculation stays on the Mac. See the [evidence behind the writing choices](instinct-tech.md).

The private dashboard shows the active model and the day’s estimated total across recorded models. For account-wide credits and expiration dates, check [OpenAI billing](https://platform.openai.com/settings/organization/billing/overview). The bot has no access to your live account balance.

## Direct messages and voice notes

Use `IGBOT_DIRECT_MESSAGES=1` in the Mac’s private `.local/bot.env` to answer incoming private messages on the dedicated profile. Restart the group service to apply a change. Group approval remains separate. A new message must arrive after activation. Hugo checks the chat type and matches a recent message before answering a new DM. If Instagram holds a message as a request or hides the conversation, delivery can be delayed or unavailable.

Send “what’s a good game for three?” directly to @hugothedog.co without a mention. Private plans require one ❤️ from the requester on that DM’s prompt. A reminder in a group still requires two. Orders and ordinary booking searches provide handoff links. [Private forms](hugo-computer-use.md#private-forms) submit a specific request automatically when the operator has connected the destination and the last required detail arrives. A DM cannot charge the operator or send a request to the operator's dashboard. DM contents, contacts and plans stay off that dashboard. The account owner and Instagram can still see the bot’s inbox. Send “stop” to turn off replies in that thread. Changing the environment setting to 0 and restarting clears the bot’s active DM sessions while preserving opt-outs.

In a group, start a voice note with “hey Hugo” or reply to the bot. In a DM, speak normally. Hugo responds by text. It uses an existing transcript first. When Instagram exposes a supported voice attachment without a transcript, the server retrieves it through [Unipile](https://developer.unipile.com/v2.0/reference/getmessageattachment) and sends the audio to [OpenAI for transcription](https://developers.openai.com/api/docs/guides/speech-to-text). The worker limits audio to 4 MiB and rejects declared durations over two minutes. It keeps audio in memory only. The resulting transcript has the same context and privacy limits as text. No voice cloning or microphone monitoring is involved.

## One-time chat reminders

In an approved group, try “Hugo remind Ava tomorrow at 8am to send the slides”. Hugo replies “Got it, tmr at 8am I’ll remind Ava in this groupchat to send the slides.” At 8am Hugo addresses Ava by name in the same group. Hugo never looks up another account or opens a separate DM.

“Hugo remind me lunch at Metro at 9am” also works. Hugo keeps the place in the reminder. When the same person repeats a pending reminder for the same target, task and time in this chat, Hugo says “Already set” and keeps one delivery. A quick restatement such as “remind me Ava” keeps Ava as the target when the same sender’s preceding named request matches the task and time.

In a private DM, try “remind me in 10 minutes to stretch”. The timer starts at the time of the Instagram message. Clock times use the organizer’s timezone, currently Vancouver. If the time is missing, the same person can answer Hugo’s question with “tomorrow at 8am” within five minutes. In a busy chat, swipe to reply to that question.

The requester can say “Hugo cancel reminder” or reply to the specific confirmation with “cancel reminder”. If multiple reminders are pending, reply to the one to cancel. A reminder has one delivery, with no calendar entry, Meet link or heart reaction. Meetup plans and requests such as “remind us 45 minutes before dinner Friday at 7pm” retain the existing confirmation flow.

### Private reminders after 24 hours

In official Instagram DMs, Hugo asks how to deliver a reminder due 24 hours or more after the request. With email enabled, Hugo asks “Want a calendar alert and an email reminder?” Reply “yes” or “both” to choose both, “just email” or “calendar only” for one, or “no” to decline. A short answer applies to the specific question Hugo just sent for five minutes. A later “add to calendar” or “email reminder” also works. If several reminders are pending, swipe to reply to the one you mean.

Save the private calendar file on your device to set the alert. Hugo does not use a connected haircut calendar to write personal reminders. Canceling in chat revokes an unused download link. Delete any saved calendar copy on the device too.

When personal setup and the dedicated Resend sender are enabled, you can also ask “remind me by email in 48 hours to finish my project.” “In 3 days” uses the same local clock time three days later. Hugo sends a private setup link if you haven’t verified your receipt address. If you requested both channels, Hugo sends the calendar link first and asks whether you want the setup link separately. Finish verification, then reply “email reminder” to use the original task and time. Verification alone never schedules email. Each email reminder needs a separate request and an acknowledged reply in your private DM. Hugo uses your verified address, never the operator’s Gmail account or an address typed into the message.

“Cancel reminder” withdraws one reminder. “Stop email reminders” withdraws all pending email reminders in this DM and leaves ordinary DM reminders alone. Changing your verified address or removing its opt-in blocks pending mail. A failed or unconfirmed email delivery stays off Instagram. The normal DM window still applies.

The existing settings are `HUGO_PERSONAL_SETUP=1`, `HUGO_RECEIPT_EMAIL=resend`, `HUGO_RECEIPT_FROM`, and `HUGO_RESEND_API_KEY` on the active Meta worker. Email reminders share the customer receipt rate limits. The worker checks the saved instant and original time zone, the authorization and the pending delivery at dispatch. It suppresses a delivery five minutes or more late. A sent status means Resend accepted the message.

## First group test

Call Hugo by name, swipe to reply or tag @hugothedog.co. Lowercase `hugo` works on its own. Hugo replies “Yeah? What’s up?” and the caller can ask a question in the very next group message within two minutes. If someone else has spoken, call Hugo again or swipe to reply. The short follow-up is for conversation. Address tool requests directly.

Plain text accepts Hugo, IGbot, IG bot, Instabot, Insta bot and the username, ignoring capitalization. Set `IGBOT_NAME` in `.local/bot.env` and restart the bot to add another name. The `@hugo` shortcut works alongside the actual username. Hugo ignores unrelated tags and uses Vancouver time.

In approved groups, an open question about food, a time, a meeting place or an activity gives friends 45 seconds to reply. A short “idk”, “no idea” or 🤷 brings the wait down to about three seconds. A different message, an edit or a deletion cancels the suggestion. Hugo checks the live thread before posting. It skips stale questions and limits automatic suggestions to one per group every ten minutes. Voice note transcripts use the same rules. These English cues only invite advice. A suggestion cannot authorize a reminder, booking, purchase or pin. Direct calls and replies to the bot still work during the cooldown.

| Try this in Instagram | Expected result |
| --- | --- |
| Say “you can DM hugo” and then “right hugo”. | Hugo stays quiet for the statement and answers the second message using the first as context. |
| Ask “Hugo, what’s an easy game for four people?” | One short answer in that group. |
| Ask “@hugothedog.co find ramen”, then reply directly to its question with “Vancouver”. | Hugo asks for the area. Live search returns up to three options with source links or an explicit lookup failure. |
| Ask “what should we eat?” and have a friend say “idk”. | Hugo searches for nearby options or asks for a city or neighbourhood. Answer that question with a known area like “Kitsilano” within five minutes. Swipe to reply if the chat has moved on. |
| Ask “where should we meet?” and have a friend suggest a café. | Hugo leaves the conversation to the group. |
| Sam asks “Sushi Friday at 7?” and Jo says “I’m down”. | Hugo proposes the date and 7pm. Only Sam and Jo’s ❤️ reactions on that question count. A bystander or a typed heart cannot confirm it. |
| Ask “Hugo remind us about bowling Saturday at 7pm”. | The requester and one other person must react ❤️ on the same question. |
| Ask for a reminder 5 minutes before a meetup starting 10 minutes from now. Include the exact day and time. | With both hearts, one reminder replaces the defaults. Confirm receipt on both phones. |
| A participant replies to the plan with “move it to 8pm”. | The old reminders stop. React again to confirm the new time. |
| A participant replies to the plan with `/cancel`. | Only that plan’s pending reminders stop. If there are several, quote the right prompt or use a unique title such as `/cancel sushi`. |
| Anyone sends `stop`. | The group opts out, pending messages are cancelled and its plans and context are cleared. Operator unmute cannot undo this. Test this last. |

### Nearby places and links

Try “Hugo, we’re at Hollywood Theatre. Four of us, one vegetarian. No pizza. What should we eat?” Each verified option keeps the branch and source together. When available, Hugo puts the shorter walk first. On a venue list, reply “How far?” and share a public landmark when prompted. See [Vancouver walking estimates](hugo-routes.md) for coverage and data sources. A city or neighbourhood alone cannot give a door-to-door time.

Try “Hugo, where can we go bowling in Vancouver?” or “Hugo, send the official link for Vancouver Aquarium.” Search receives the area and activity or a short public subject. An individual web result can be wrong. Hugo restricts links to citations or approved destinations, treats the text on a page as untrusted and keeps it out of the approval process.

Hugo asks Unipile to show typing while handling direct requests. A client may display the reply without an indicator. There is no placeholder message.

### From a meal suggestion to a reservation

Ask “Hey Hugo, what food is good around downtown SF?” With no preference to go on, Hugo asks “What kinda food are u craving? If u want a random pick, lmk”. Reply with “sushi”, “something spicy” or “surprise me”. A random pick gives one sourced suggestion. Hugo keeps the area, uses the preferences you’ve shared and asks the search model to explain unfamiliar dishes in everyday language.

In a group, a short food reply immediately after Hugo’s question works without a second mention for five minutes. If someone else has spoken or you want to give a more detailed answer, swipe to reply to Hugo. A specific food request, a preference already in the chat or a request for Hugo to choose goes straight to recommendations. If the area is missing, Hugo asks where to look first.

Try “Hugo, we’re in Kitsilano, Vancouver. Four of us, one vegetarian. We’ve got 25 minutes before the movie. No pizza. What should we eat?” Expect up to two nearby restaurants by default, menu suggestions and a link for each. Request one or three places explicitly to change the count. The bot has no GPS access. It can use a known area shared within 15 minutes by the requester or as the group’s location. Check pickup timing, availability and allergy needs with the venue.

For supported Vancouver neighbourhoods, Hugo cross-checks suggestions against the [City of Vancouver business licence data](https://opendata.vancouver.ca/explore/assets/business-licences/) when available. Only the public area name and fixed licence filters go to the city. A licence cannot guarantee opening hours, current menu or reservation availability. Other areas use cited web results.

Contains information licensed under the [Open Government Licence – Vancouver](https://opendata.vancouver.ca/pages/licence/).

Swipe to reply to the list with “Book the second one for four this Friday at 7pm.” If the listing is ambiguous, supply the restaurant and area. Connected, eligible venues require private review with the exact branch and terms. The [browser booking option](browser-tables.md) requires a compatible restaurant. A search result alone cannot authorize browser actions.

Other venues get a search link. In an approved group with Gmail connected, the requester can swipe on that link and say “Draft the reservation email” within 20 minutes. The operator enters the address privately and approves saving the draft in Gmail. It stays unsent. DMs only receive a link to finish booking.

For a longer test, schedule an ordinary meetup several days ahead. Check for reminders 24 hours and 2 hours before the meetup, including after a quiet day. Past deadlines are skipped. A failed provider check or ambiguous send can suppress delivery. Check the actual thread before sending anything manually. A sleeping or offline Mac cannot send on time.

## Booked appointments in a group

Hugo can piece together a plan across recent messages in an approved group. Try “Earls?” → “Friday at 7pm?” → “sounds good” or “we’re booked at Earls” → “what time?” → “Friday at 7pm”. Hugo needs one clear future date and time in the group time zone. The venue can come later. There is no need to tag Hugo. An unanswered suggestion, a waitlist entry, a pending request or a private DM receipt cannot start the appointment flow.

> So just to confirm:
>
> Reservation on Friday, Jan 8 at 7pm · Earls?
>
> ❤️ to confirm (you + one friend)  
> I’ll ping you 24h before

A verified scheduled reservation or appointment from a connected group form uses the original receipt as the heart prompt. The form’s venue time zone determines the deadline. Confirmed table requests from the private review flow support Vancouver venues with a verified local time. Hugo keeps contact details and private reference codes out of the group. If a booking matches an existing meetup, Hugo replaces its reminder schedule and asks for fresh hearts.

Hugo tries to pin its own prompt in the group. [Instagram group permissions](https://developer.unipile.com/v2.0/docs/instagram-pin-messages) can prevent pinning. The vote and reminder still work if that happens. The person who reported the booking and one friend react ❤️ on that same message. An existing two-person meetup keeps its two participants. Hugo sends “Locked in!” after both votes and schedules one check-in exactly 24 hours before the start. If that deadline has passed, Hugo skips it. The worker rechecks both hearts before sending and asks for fresh hearts on the reminder.

Reply to the prompt with “move it to 8pm” to replace the reminder, or `/cancel` to stop it. Hugo tries to remove its own previous pin when sending a replacement or cancellation. Changing the reminder leaves the reservation itself unchanged. Contact the venue to move or cancel the actual booking.

## Pins and requests

Reply to a message with `/pin`, “pin this” or `/unpin`. Hugo uses the quoted message in the current group. Both messages need to be among the last 20 in the last day, after approval. If Instagram refuses the change, check the pin in the app. Automatic pinning applies to Hugo’s own appointment and two-person group plan prompts.

Try “@hugothedog.co book a table for four at Botanist in Vancouver this Friday at 7pm”. Hugo asks for the missing essentials together for restaurant, flight, stay and purchase requests. Reply within 20 minutes. For connected forms, see [required details and submission checks](hugo-computer-use.md). Mention the bot with “cancel my request” to drop your latest unsubmitted draft. Reservations, flights, stays and orders appear privately under **Bookings & purchases**. Without a connected provider, the group gets a link to finish online. Check dates, price and constraints there. No money moves through a reaction or a chat message.

The operator can review requests for a day. Getting a quote shares the request with the provider. Submitted requests and receipts are encrypted and retained for seven days after the latest update, even if the group stops the bot. A stop cancels drafts and replies. Existing orders must be handled with the provider. See [provider setup and approval](action-providers.md).

Hugo starts the final Instagram checks as soon as a direct reply is ready. The bot worker checks for queued work every 100 ms when idle. Automatic suggestions still give friends a chance to answer. Delivery includes webhook processing, account and thread verification, the model call when needed, and Instagram transport. See the [live timing and cost report](connected-pilot.md).

## Booking and abuse controls

“Book Big Way” asks for one branch. “778 Robson” selects the [live waitlist](https://gosnappy.io/lineup/?force=true&storeId=9043). Snappy asks for party size, a name and a mobile number. Joining includes promotional texts. By default the person joining completes the form on Snappy. For a connected branch, ask “join Big Way Coquitlam waitlist for two” in a DM. Hugo includes the terms and promotional text notice with the combined question. Sending the last required detail after that notice starts signup immediately. Keep contact details out of groups. See the [Canadian directory](https://www.bigwayhotpot.com/canada-locations) and [Snappy service restrictions](https://gosnappy.io/terms-of-service.html).

These rolling ceilings apply across worker restarts. Strict limits fit a single private operator and a shared diner account.

| Operation | Per person | Per chat | Entire pilot |
| --- | --- | --- | --- |
| Addressed requests and eligible AI turns | 12/min, 40/hour | 30/min, 120/hour | [Provider and worker capacity](hugo-capacity/launch.md) |
| [Browser and search jobs](hugo-computer-use.md) | 5/hour | 10/hour | `HUGO_WEB_HOURLY_LIMIT` (default 20/hour) |
| New table requests including manual handoffs | 5/hour | 8/hour | 12/hour |
| Open table requests | 1 | 1 | 3 |
| Table quote attempts | 5/hour | 8/hour | 10/hour |
| Table submissions, including failed attempts | 1/24 hours | 1/24 hours | 1/hour, 3/24 hours |

A public directory link uses the ordinary chat budget. It never starts a booking. Each provider submission requires a fresh private review, one venue and up to eight diners. A second quote for the same request needs a one-minute gap. Submissions within two hours of another requested dining time are blocked in the daily window. Unresolved attempts stop new submissions while the outcome is retained. Verify directly with the restaurant before retrying after any uncertain result. The limits cannot govern steps someone takes independently on another site.

The budget retains keyed identifiers for an hour. The table ledger keeps keyed identifiers and encrypted submitted times for 24 hours, with an extension while an unresolved submission remains in the seven-day action log. The server rejects common attempts to bypass rules, expose secrets or batch bookings before an AI or tool call. A text filter can miss attacks. The controls that limit real effects are the provider allowlist, source recheck, exact signed quote, operator approval and durable submission claim. Voice messages follow the same controls after transcription.

For the research behind the integrations see [How Instinct connects services](hugo-instinct-research.md). For hosted browsers see [the Browserbase configuration](browser-tables.md). Use `node --import tsx scripts/simulate-hugo.ts` to replay the offline conversation matrix. `node --env-file=.env.local --import tsx scripts/check-hugo.ts` is a separate billable test using synthetic requests and real web results.

## Group tools

Open **Connected services & usage** on the private dashboard to see which accounts are configured and today’s estimated AI charges. [Connect Google services with Composio](tool-connectors.md) or [configure another app command](catalog-tools.md). Only the operator can review group requests for these accounts. Never put credentials, payment details or recipients into group messages.

| Try this | What happens |
| --- | --- |
| Hugo, add a task to bring ice | Adds a checklist item to this chat for 24 hours. Ask “Hugo, show tasks” and use “Hugo, done #1” with your item number. |
| Hugo, create a Google task to bring ice | The operator reviews the title before saving it to the connected Google account. |
| Hugo, add dinner Friday at 7pm to my calendar | Review a private event on the connected primary calendar. Vancouver time applies. The default duration is one hour. No guests are invited. |
| Hugo, draft an email saying I’ll be there at 7 | The operator adds the recipient privately before saving an unsent Gmail draft. |
| Hugo, /app | Lists additional commands configured for this pilot. |

Ask “what should we eat?” for food ideas. For nearby places, the bot can use a recently shared area like “we’re in Kitsilano” or the requester’s own area. It recognizes a limited list of locations and only uses the past 15 minutes in this conversation. Say “forget my location” to stop using earlier hints. It asks for a city or neighbourhood if needed. A chat message does not provide GPS.

## What leaves the group

Unipile handles login and may receive events across the dedicated account. The app discards unapproved group messages. With DMs on, unknown conversation events leave only short-lived IDs, a timestamp and a keyed digest until the worker verifies eligibility. Matching alternate chat IDs can require checking recent messages from approved groups. The app encrypts recent context locally and uses up to 20 messages from the last 24 hours from the same group. OpenAI can receive those excerpts, including text supplied by friends. Provider IDs are replaced with temporary labels. The app requests `store: false`. Restaurant search uses the requested area, dining preferences and, when available, aggregate diner counts and a time constraint such as “25 minutes before a movie”, with links from [OpenAI web search](https://developers.openai.com/api/docs/guides/tools-web-search). Avoid posting sensitive details. The operator sees plans and group names. Confirmed times, titles and any named venues persist in PostgreSQL until cleanup, normally seven days after the event. Disconnecting removes local conversation data. Sent Instagram messages remain in Instagram.

## Restart and checks

The personal pilot and group bot share one signed webhook and service keys. The public organizer server forwards only matching bot account events or a pending sign-in event to loopback. The group service verifies the signature again. The browser returns to `http://127.0.0.1:3375/api/callback`. Only the original dashboard session can complete the connection after a matching signed event and provider account check. The bot uses a separate database named `igbot_groups`, separate worker and a private `.local/bot.env`. Never copy the organizer’s secrets or grant into the bot dashboard. Keep both services running and the Mac awake.

- `npm run check:pilot` checks the original deployment.
- `npm run check:bot` verifies the group worker, Unipile configuration and a synthetic signed account event on the shared local web server. Add `-- --tunnel` to test through the public HTTPS endpoint. Neither check sends an Instagram message.
- `npm run check:bot-ai` tests general chat, detection and live restaurant search with synthetic messages. It uses billable OpenAI calls.
- `npm run check:bot-actions` checks booking and order drafts with fictional messages and billable OpenAI calls. It never contacts a merchant.
- `npm run bot:open` reopens the private dashboard.

On a fresh restart of the configured Mac, use a current production build of the organizer with the relay support in this checkout. Run `npm run build` with the organizer web server stopped if its build is stale. Run `npm run pilot:mac` for the organizer, PostgreSQL and tunnel. In another terminal run `npm run bot:mac` for the group dashboard and worker. To update the group pilot with its services stopped, run `npm run bot:setup` and `npm run bot:build` before starting it. The first installation needs a restart of the organizer web service for the relay. Do not rebuild either running service in place.

For a separate HTTPS deployment, use the standard README provisioning steps with a separate database, webhook, private invite and Instagram account. Set `APPROVED_SCOPE=bot`, `BOT_HANDLE` and the OpenAI key on that deployment. Leave all relay variables unset. Avoid switching an existing personal inbox deployment into bot mode.

## Capacity and uptime

Hugo talks to [Unipile’s Instagram API](https://www.unipile.com/instagram-api-messages/) through a linked Instagram session. Incoming events use a signed webhook. The model still gets up to 20 messages from the last day of a single approved conversation. A burst of first-time DMs can share one discovery read. Each message must independently match its sender, original text, ID and timestamp. Before sending, Hugo still verifies recent messages for missed withdrawals or edits. Instagram rejected the provider’s date filter during the pilot, so Hugo filters the most recent 20 messages locally.

Open **Connected services & usage** to see the latest reported history allowance and reset time. Hugo uses headers on successful history reads, so opening the panel consumes no additional history requests. Cached responses and expired counters do not refresh the figures. A counter describes one window for that method and account. The minute window and Instagram’s own restrictions still apply. See [Unipile’s rate limits](https://developer.unipile.com/v2.0/docs/rate-limits) and [handling a pause](venue-requests.md#if-instagram-pauses-replies).

On the pilot Mac, the foreground launcher supervises the dashboard and worker together. It checks which process owns port 3375 before starting the worker and waits for both children to exit before restarting after a crash. Repeated failures stop the launcher. Explicit shutdown stays off. Sleep, a lost tunnel, the organizer relay going offline, a stopped database or a terminated launcher still interrupt service.

For continuous service, use an always-on host for the dashboard, worker and private database. Configure a [signed webhook restricted to the Hugo account](https://developer.unipile.com/v2.0/docs/configure-a-webhook). Preserve existing opt-outs, approval history and delivery records. Stop the Mac worker, drain pending work and transfer the current state before enabling a single production worker. Keep the personal organizer on its own endpoint. Verify a signed test event, check that the worker heartbeat is current and confirm one reply to a consenting group. Monitor provider limits, billing, webhook errors and worker health.

# IGbot

**Hugo is live in the cloud.** See the [operator guide](docs/hugo-cloud.md) for the dashboard, availability checks, rollout and recovery.

**Want friends to add a dedicated AI account to their group?** Open the [private group bot guide](docs/group-bot.md). On the configured Mac, `npm run bot:open` opens its private dashboard. Each group starts off. The sign-in and inbox defaults below apply to the original personal assistant.

See [booking and purchase setup](docs/action-providers.md) for available providers, test mode and approval limits. The [conversation design notes](docs/instinct-research.md) explain the group bot’s tone and how to test it.

See [website navigation and Live View](docs/hugo-web-agent.md), [browser booking tests](docs/hugo-booking-tests.md) for the 100,000-case audit and [booking platform access](docs/hugo-booking-access.md) for provider priorities.

See the [connected services guide](docs/tool-connectors.md), [additional app commands](docs/catalog-tools.md), [Astra tests](docs/astra-pilot.md) and [Google integration tests](docs/connected-pilot.md) for the dedicated bot.

## Personal assistant

IGbot helps one organizer confirm plans in Instagram DMs and group chats. Connecting the personal inbox automatically enables new activity in all eligible existing and future chats. The website manages plans and exclusions. Friends stay in Instagram. The assistant sends signed messages from the organizer’s account.

When a friend agrees to a proposed time, IGbot asks everyone to **react ❤️ to the assistant’s message**. Long-press the message and select the red heart. A conversational “yea” can trigger the invitation. A typed “yes”, a heart sent as a message, and reactions on other messages don’t count toward confirmation. Once everyone has reacted, the assistant posts **locked in!** For plans confirmed at least 24 hours ahead, it checks in the day before. Fresh hearts on that message produce **all set!**

Open **Your plans → Message style** to preview five invitation formats. Saving changes future invitations and sends nothing. The default for an organizer named Matthew looks like this.

```text
so just to confirm:

lunch on friday, jan 8 at 3pm?

❤️ to confirm
- matthew's personal assistant
```

A place is optional. The invitation goes out as soon as the participants agree on an activity, day and time. If they decide on a venue later, “let’s meet at The Keg” updates the same plan. A suggestion such as “how about Earls?” waits for an affirmative reply from another participant. Asking “where should we meet?” or chatting about a store leaves the plan alone. A new confirmation includes the venue and starts with zero hearts.

### Changing a plan in Instagram

See [the full message examples](docs/instagram-plan-messages.md) for the original invitation, a later venue update, cancellations and revised plans.

- **“nah i actually have to cancel”** pauses the old reminder. The assistant asks “oh ok, are we gonna reschedule or just cancel?” Repeating the request does not send a second question. “just cancel” ends the plan and sends a cancellation receipt.
- **“reschedule”** or **“nah I actually have to reschedule”** asks for a new day and time. An explicit request to change the location without naming a replacement asks where to meet.
- **“Saturday at 4pm instead?”** or **“change the location to Metrotown”** keeps the other details. The assistant shows the revision to the organizer for approval. A new proposal replaces any previous approval request.
- **The organizer replies “ok”** to release the revised confirmation. Reply directly to the latest approval question if the subject has changed, more than 30 minutes have passed or several plans are open. Only fresh ❤️ reactions to that confirmation count. A previous confirmation, reminder or calendar entry is retired while the participants decide.

Participants can send `/cancel` to call off a plan and stop pending messages. If several plans are open, use a unique title such as `/cancel lunch` or reply directly to the relevant question or receipt with `/cancel`. Ambiguous commands leave plans unchanged.

See [automatic testing](docs/automated-testing.md) for the local report, recurring checks and regression workflow.

The automated tests use synthetic messages and a simulated provider. Verify actual Instagram delivery using the two-phone checklist below. A connected account alone cannot prove group delivery or reminders after a long silence.

[Meta’s messaging API](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api) serves professional accounts, excludes groups and generally gives a 24-hour reply window. This pilot uses [Unipile v2](https://developer.unipile.com/v2.0/docs/instagram) separately. [Instagram’s terms](https://srt.facebook.com/help/instagram/581066165581870) require express permission for automated access. Before enabling a live account, verify that your arrangement covers Unipile, the intended conversations, automatic sends and any AI processing. Confirm that participants agree to the pilot.

## Connecting the personal assistant

**Experimental iPhone and iPad approval** requires a signed private build of [IGbot Approval](ios/README.md) for iOS or iPadOS 17 or later. It includes Unipile’s unchanged UniLogin Safari extension. The [Safari steps](docs/instagram-connection.md#iphone-and-ipad-approval) are designed for approval on the same device after installation. We haven’t verified the flow on a physical iPhone or iPad or confirmed vendor support for either platform. There’s no verified App Store listing or production release. Do not redistribute.

Review the extension’s sensitive permissions and avoid granting access to unrelated sites. Enable UniLogin under **Settings → Apps → Safari → Extensions**. On iOS or iPadOS 17, skip **Apps**. On iOS or iPadOS 26.2 or later, IGbot Approval can open extension settings and show whether UniLogin is enabled. Sign in at [Instagram.com](https://www.instagram.com/) in a regular Safari tab. IGbot never handles Instagram passwords or cookies. The native app’s login alone cannot authorize personal inbox access.

For computer approval, use [UniLogin for Chrome or Edge](https://chromewebstore.google.com/detail/unilogin/kmmoommiihbcemaebamojhchnnjhbkkl) or [UniLogin for Firefox](https://addons.mozilla.org/en-US/firefox/addon/unilogin/) in a browser signed in to Instagram.com.

1. Open your private invite to sign in to IGbot. Tap **Connect Instagram** once to display a one-time code on the same page. Keep the tab open.
2. With the private iPhone or iPad build, tap **Copy code** in that same Safari profile. Open **Page Menu → UniLogin → Link a profile** and paste the code. Otherwise, enter the code in **UniLogin → Link a profile** on your own computer. Approval in Firefox for Android is experimental. Verify the Instagram username before approving account access for Unipile.
3. Return to the original IGbot tab. **Your plans** opens automatically without a chat picker. Tap **Open Instagram DMs** to [open your inbox](https://www.instagram.com/direct/inbox/) in the app on supported devices or in a browser.

**Reconnect Instagram** restores an interrupted connection on the same page if Unipile confirms active access for the same account. Expired or revoked access requires approval again. See the [connection guide](docs/instagram-connection.md).

To change coverage later, go to **Conversations**. Turning a conversation off removes its plans and pending reminders. Turning it on starts fresh. A participant can send “stop” to opt out for the whole chat. The website cannot reverse that choice.

## First-time setup

Use Node.js 22.15 or newer, npm and PostgreSQL. From a fresh checkout, install dependencies and create a local configuration only if one does not already exist.

```sh
npm ci
test -f .env.local || cp .env.example .env.local
```

With `APPROVED_SCOPE=off`, run `npm run dev` and open [localhost:3000](http://localhost:3000) to inspect the landing page and setup guide. Live connections stay disabled.

For live use, deploy one Next.js service and one always-running worker for the same organizer. Give both the same server environment and dedicated database. Keep secrets out of source control and browser bundles.

| Variable | Setting |
| --- | --- |
| `APP_ORIGIN` | Public HTTPS origin, e.g. `https://plans.example.com`, with no path. Use this exact host on the phone. |
| `DATABASE_URL` | Existing PostgreSQL database. The setup role needs permission to create tables and indexes. |
| `APP_SECRET` | Stable random secret for encrypted chat context and signed sessions. Generate once with `openssl rand -hex 32`. |
| `PILOT_INVITE` | Generate another independent value with the same command. Anyone with it can control the organizer’s account through IGbot. |
| `APPROVED_SCOPE` | `off` disables automation. Set `inbox` for the personal assistant. Existing limited accounts can expand via **Enable all eligible conversations**. |
| `UNIPILE_API_KEY` | Server API key for a dedicated [Unipile v2 application](https://dashboardv2.unipile.com/). |
| `UNIPILE_WEBHOOK_SECRET` | Signing secret for the endpoint registered below. |
| `OPENAI_API_KEY` | Optional server key restricted to Responses write access. Leave empty for local English rules. Enable only with permission to process masked excerpts. |
| `OPENAI_MODEL` | The original organizer defaults to `gpt-6-luna`. |
| `IGBOT_MODEL` | The dedicated Instagram assistant defaults to `gpt-6.3-astra`. The Mac reads this override from its private profile at restart. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional Google OAuth web client credentials for direct calendar sync. Subscriptions work without them. |
| `TEST_DATABASE_URL` | Separate PostgreSQL database ending in `_test`. Tests create and drop isolated schemas. |

## Connect Unipile

1. Configure the public HTTPS host to forward requests to Next.js. Preserve the original webhook body and `unipile-signature` header. Keep server clocks synchronized.
2. Register **POST** `https://plans.example.com/api/webhook` in [Unipile Webhooks](https://developer.unipile.com/v2.0/docs/configure-a-webhook), substituting your host. Include newly linked accounts so the first connection event arrives. Save the endpoint secret on the server.
3. Subscribe to these [event types](https://developer.unipile.com/v2.0/reference/webhooks-realtime-event-types).

```text
account.add            account.reconnect           account.remove
account.unlocked
account.locked         account.status.running      account.status.partial
account.status.errored account.status.disconnected account.status.degraded
message.new            message.update              message.delete
message.reaction.new   message.reaction.delete
```

4. Personal setup uses [UniLogin auth intents](https://developer.unipile.com/v2.0/reference/startauthintent) on every device. No redirect URL is needed. IGbot requires a matching signed account event and a fresh provider account check in the original signed-in session.
5. Set the approved scope, initialize the database, check readiness and build the web service.

```sh
npm run db:setup
npm run check:pilot
npm run build
npm run start
```

Run `npm run worker` as a second supervised process. Restart both services after configuration changes. A static deployment or a sleeping worker cannot deliver scheduled check-ins reliably.

Enable both reaction events where available. [Unipile lists Instagram reaction removals as unsupported](https://developer.unipile.com/v2.0/docs/list-provider-features). IGbot rechecks heart reactions before sending a reminder. Replacing a heart with another reaction withdraws that vote when the update arrives. Use `/cancel` for a definite cancellation.

## Optional calendars

Choose one method per calendar app to avoid duplicate one-hour events. The subscription works independently of Google OAuth. The direct API integration has been tested with simulated Google responses.

**Direct Google Calendar sync**

1. [Enable the Google Calendar API](https://developers.google.com/workspace/guides/enable-apis), [configure consent](https://developers.google.com/workspace/guides/configure-oauth-consent) and add the organizer as a test user if required. Create a web application OAuth client with the exact redirect URI `https://plans.example.com/api/google/callback`, substituting your host.
2. Set the two Google variables on both services, run `npm run db:setup` and restart the services. Open **Private calendar → Connect Google Calendar** in the organizer’s browser. The [calendar.app.created scope](https://developers.google.com/workspace/calendar/api/auth) limits access to calendars created by the app.
3. The worker uses encrypted OAuth tokens to sync confirmed plans to a separate **IGbot** calendar. Private events contain the activity and time. No venue, chat text or guest list is sent to Google. Cancellations remove upcoming events and rescheduling replaces them after fresh confirmation. Deleting an event manually leaves it deleted for that plan revision. Disconnecting revokes local access and leaves existing events in Google.

**Read-only subscription**

Open **Private calendar → Create private link**. Use **Subscribe in Calendar** for a private feed with a backup alert and copyable check-in when eligible. For Google, choose **Copy Google Calendar link** and paste it into [Other calendars → From URL](https://support.google.com/calendar/answer/37100) on a computer. That feed shares only titles and times. Leave public access off. Anyone with either URL can read it. **Revoke links** disables both. Refresh and alerts depend on the calendar app.

**Time zones.** IGbot uses the organizer’s time zone from setup. Check-ins follow the previous local calendar day, including daylight saving changes. Older devices and Node versions may still predict a winter clock change in Vancouver. IGbot applies [B.C.’s UTC−7 change](https://news.gov.bc.ca/releases/2026AG0013-000209) for `America/Vancouver` where needed. Keep calendar apps updated so they display the same local time.

## Restart the configured Mac pilot

The local pilot runs a production build on loopback port 3374 with a dedicated PostgreSQL cluster under the private `.local` directory. An ngrok HTTPS tunnel with request inspection disabled connects the registered webhook. The Mac must be awake and online for this deployment.

* Use `npm run check:pilot` to see account, sync, worker and delivery status without printing chat contents or keys.
* After a restart, run `npm run pilot:mac` from this checkout and keep that terminal open. It requires the configured `.env.local`, the existing cluster, the registered ngrok domain and an existing build. If the pilot is already running, it leaves it alone.
* Use `npm run open:pilot` to reopen the private link in Chrome if the session expires. Do not run this while a sign-in is pending. That sign-in must finish in the original session.
* Stop the launcher with Control-C. To stop the private database afterward, use `pg_ctl -D "$PWD/.local/postgres" stop`. Do not delete the directory while PostgreSQL is running. Disconnect from the dashboard when finished testing. Stop the tunnel when it is no longer needed and remove the endpoint in Unipile before giving up the domain.

## Two-phone acceptance test

- [ ] With `APPROVED_SCOPE=inbox`, open `APP_ORIGIN/#invite=PILOT_INVITE` on the organizer’s phone with both placeholders replaced. Keep the link private. Tap **Connect Instagram** once. Verify the code appears on the same page, enter it in UniLogin on your own signed-in computer and check the Instagram profile before approving. Check that **Your plans** opens on the original phone without a chat picker. Tap **Open Instagram DMs** and verify the inbox opens.
- [ ] Open **Conversations** and verify that eligible chats start enabled. Turn off a test conversation without plans, check **Turned off**, then turn it back on. Verify old messages do not trigger any automatic replies.
- [ ] In Instagram on phone one, propose lunch at a clear future time more than a day away, e.g. “Lunch Friday at 3 pm?” On phone two, reply “Yeah I’m down.” Check for exactly one signed confirmation in that thread. Target five seconds from agreement.
- [ ] React ❤️ to the question from one phone. Verify one vote. Type “yes” from the other phone and verify the plan stays open. React ❤️ to the question from the other phone and expect exactly one **locked in!** receipt. Close the website.
- [ ] Verify one check-in at the same local time the day before lunch. Reactions on the old prompt, receipts and unrelated messages must not count. React ❤️ to the new question on both phones and verify one **all set!** receipt. Short-notice plans skip this round.
- [ ] Add “let’s meet at The Keg” to a plan without a place. Verify one updated question with the same date and time, the venue and zero hearts. Repeat the venue and check that it stays quiet.
- [ ] Send “nah i actually have to cancel” and check for one question. Choose “reschedule” and propose “Saturday at 4pm”. Check that a friend’s “ok” does nothing and the organizer’s “ok” starts a fresh heart round. Try another cancellation with “just cancel” and check the receipt.
- [ ] Reschedule a separate plan and confirm the replacement. With two active plans, verify a bare `/cancel` leaves both intact. Quote the correct receipt with `/cancel` and verify only that plan and its pending reminder disappear. Test “stop” last because it mutes the entire chat until disconnect.
- [ ] If using a calendar, verify one event at the correct local time, a replacement after rescheduling and removal after cancellation. For direct Google sync, confirm the event is private with no guests. For subscriptions, revoke both links and verify subsequent requests return HTTP 404.
- [ ] With a consenting group, repeat the flow in an [existing group chat](https://developer.unipile.com/v2.0/docs/instagram-send-messages). Confirm that replies and heart reactions stay in that exact group. Also test a newly created conversation.

## Operations and privacy

- **Connection problems.** Check the worker indicator, account webhook and signing secret. Use the on-screen countdown. Pairing codes in the pilot expired after five minutes. Request a fresh code in the original browser if needed. Temporary outages suspend sends. Expired access needs fresh approval. Resuming or reconnecting after a gap clears stale plans. Detection resumes with new messages.
- **No prompt after agreement.** Run `npm run check:pilot`. Inbox mode discovers chats on new activity without scanning past conversations. If notification and inbox IDs differ, the worker needs a unique candidate and proof from the same message before sending. Unverified chats stay unlinked. Recovery checks up to 20 recent messages in the active conversation. When Instagram rejects the date filter with HTTP 501, the worker requests the same bounded window and enforces the activation time locally. Older messages do not enter the planner. Agreements over five minutes late appear as private suggestions.
- **Delivery unverified.** Check the actual DM before copying the prepared message. The worker avoids automatic retries after an ambiguous send. Missed webhooks can delay detection or hide changes.
- **Data.** Unipile handles sign-in and may deliver events for the entire connected account. IGbot ignores known exclusions. Unknown destinations can be queued in encrypted form while the worker checks their identity. The plan record can include a venue or address visible in the dashboard and signed DMs. The worker clears processed payloads, expires encrypted context after 24 hours, prunes plans seven days after their start and clears completed delivery records after 30 days. Keep the worker running for cleanup.
- **AI.** With a server key, OpenAI checks whether a proposed plan received an unconditional agreement. The request contains two masked fragments of up to 160 characters each with response storage disabled. Timing, participants and sending remain local. A failed check does not approve a plan. Review [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) and [Unipile retention](https://www.unipile.com/privacy-policy/) separately.
- **Stop access.** Pause to suspend processing or mute a conversation to remove its plans. **Disconnect and delete** removes the Unipile connection, local chat data and calendar access. Previously sent Instagram messages remain. Rotate `PILOT_INVITE` to invalidate old setup links and sessions.

## Automated checks

Run `npm run test:100k` to replay 100,000 distinct synthetic conversations locally, then `npm run verify:100k` to audit the saved results. These commands make no model calls and send no Instagram messages. See [automatic testing](docs/automated-testing.md) for the offline reports and recurring checks.

Run the database tests against a dedicated test database. The browser tests start their own server on port 3174 with live automation disabled.

```sh
npm run typecheck
npm test
npm run test:db
npm run build
CHROME_CHANNEL=chrome npm run test:web
```

Use `npm run eval:planner` to evaluate local detection with synthetic conversations. Adding `-- --with-model` compares the configured model using billable API calls. The evaluation never reads Instagram or sends messages.

For Playwright’s bundled Chromium, run `npx playwright install chromium` once and use `npm run test:web` without the channel setting.

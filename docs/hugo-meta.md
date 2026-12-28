# Hugo private messages through Meta

Use Meta’s Instagram API for the dedicated **@hugothedog.co** professional account. A person can DM Hugo in Instagram without connecting their own inbox. The operator connects Hugo once. Group conversations stay on the separately configured Unipile pilot. Meta’s [messaging API](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api) supports one customer per conversation. Meta approval for private DMs does not authorize the separate group integration.

## Access and publication

The December 28 follow-up check found an incomplete connected business portfolio verification. The [Meta submission](https://developers.facebook.com/apps/4916919371861166/app-review/submissions/) now has a draft containing only `instagram_basic` and `instagram_manage_messages`. Submission was disabled. Standard Access remains active. See the [review checklist](hugo-verification.md#private-typing-and-concurrent-arrivals) before proceeding.

The running app keeps a local ceiling of 100 text sends per second including ten reserved for reminders. Use the [capacity report](hugo-capacity/launch.md) before changing `META_TEXT_SEND_RPS`. Confirm the account and endpoint qualify for the higher allowance first.

The dedicated Hugo app is live with Standard Access for its own professional inbox. See the [launch checks](hugo-verification.md#december-28--public-launch-with-standard-access). The operator handles privacy requests in Instagram. Keep the [policy](https://hugo-instagram.vercel.app/privacy-policy) and [data deletion instructions](https://hugo-instagram.vercel.app/data-deletion) publicly accessible. Build the dedicated site with `HUGO_DASHBOARD=1` and run `HUGO_DASHBOARD=1 CHROME_CHANNEL=chrome npm run test:web -- tests/bot-web.spec.ts -g 'Hugo privacy|dedicated profile connects'` after the build to verify them.

Send Meta DMs as plain text. The live send endpoint rejected a quoted reply with Graph error `100/2534002`. Retain the source ID internally. If delivery fails, check the numeric server diagnostic, provider receipt and browser before taking action. Never automatically replay an ambiguous send.

Private typing uses Meta [sender actions](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/sender-actions). Each action goes to the same account and recipient as the reply, with no DM text. The worker starts after 180 ms of eligible processing, refreshes at most three times at eight-second intervals, and stops when preparation ends. Short local responses can skip the indicator. Actions yield when half the ordinary send budget is used. The ledger lists them separately as `Meta POST /{account_id}/messages (typing)`. Set `META_TYPING_ENABLED=0` to disable them. [Unipile's Instagram support matrix](https://developer.unipile.com/v2.0/docs/list-provider-features) lists presence only, so group users should not rely on a typing animation.

### New app with Unified Login

Use `META_LOGIN=unified` for Hugo’s new app. [Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started) uses Facebook Login for Business and works without a Facebook Page. It requires an app owned by a business portfolio and a professional Instagram account. Choose only Hugo’s account.

1. In [Meta for Developers](https://developers.facebook.com/apps/), open Hugo’s app and choose **Use cases → Manage messaging & content on Instagram → Customize → API setup with Unified login**. If the tab is missing, check [eligibility](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/eligibility-and-troubleshooting).
2. Choose **Create new configuration → Edit permissions**. Retain only `instagram_basic` and `instagram_manage_messages`. Remove ads, publishing and comment management from the defaults. Choose **Use this configuration** and note the selected token expiry. Enable **Allow access to messages** for Hugo. See [Unified permissions](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions).
3. During development, **Generate access tokens → Add account** invites a professional account as an Instagram Tester. Accept on Instagram web under **Settings → Website permissions → Apps and websites → Tester Invites**. Use **Generate token** and confirm the credential type with the read-only check below.
4. Register `https://hugo-instagram.vercel.app/api/meta/login` as the Unified Login redirect. The separate webhook address ends in `/api/meta`. Use the [operator pairing flow](#operator-pairing) to exchange a grant on Hugo’s server through [Meta Business Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication). The resulting Business Integration System User token is for this specific configuration.
5. Look up the assigned account with an authenticated server-side `GET /me/assigned_instagram_accounts?fields=id,username` on `graph.facebook.com`. Choose the `id` for **@hugothedog.co**. With this token, `/me` alone identifies the system user. For notifications, configure the **Instagram** object on the Meta app. See [Meta’s account and webhook reference](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/migration-guide).

### Operator pairing

Use this flow for the initial connection of the dedicated account. The operator needs access to the dedicated worker database and its matching `APP_SECRET`. The browser only receives a one-time link and then the normal Meta authorization page. Keep the login URL and OAuth callback query out of application logs.

1. Apply the grant table migration from `scripts/schema.sql`. Deploy in `verify` mode with the app secret, verification token, account ID, app ID and `META_CONFIG_ID`. Identify the professional ID from the accepted tester row for **@hugothedog.co**. The app ID, configuration ID and account ID are different values.
2. From a trusted operator process call `beginMetaPairing(worker)` in `scripts/meta-pair.ts`. Open the returned URL directly in the operator's local browser. Avoid printing it or sharing it. A single-use state value, a secure browser cookie and a ten-minute expiry bind the session. Only select Hugo and the Instagram profile and messaging permissions. Give no access to ad accounts.
3. The callback exchanges the code server-side, checks the assigned account ID and exact username, and temporarily stores the encrypted credential. Use `finishMetaPairing(worker, link, save)` in the operator process. Pass a server-only secret writer as `save`. It receives the credential after a second identity check, and the database grant is removed after successful collection. An expired or denied flow requires a fresh link. The login result page by itself cannot verify success.
4. Run the authenticated checks below. Verify a real signed DM and production eligibility before switching. Meta test events or an operator browser session alone are insufficient proof.

### Existing app with Instagram Login

The default `META_LOGIN=instagram` supports apps with **API setup with Instagram login**. Request `instagram_business_basic` and `instagram_business_manage_messages`, allow access to messages and use the account’s Instagram User access token from **Generate token** or [Business Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login). Use `graph.instagram.com` and the `user_id` from [the profile lookup](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started). Keep this configuration separate from Unified Login and the Page-based Facebook Login option.

### Review and messaging policy

Unified Login Standard Access allows testing with app roles. Advanced Access and Live mode are required to connect outside clients. For the older Instagram Login, owned or managed accounts can use Standard Access in the dashboard, while [webhook setup](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup) lists Advanced Access for notifications. Both setups require business verification for production. Verify the selected app’s actual access and production eligibility before switching public traffic.

1. For [Advanced Access](https://developers.facebook.com/documentation/instagram-platform/app-review), open **Complete app review**, continue to **App Review → Requests** and choose **Edit**. Supply the app icon, category, contact email, live privacy policy, deletion instructions, business verification and any successful test API calls the dashboard requests. Explain each permission and include reproducible reviewer steps and an end-to-end recording of each requested capability. Show only test data. For a login-based submission, demonstrate the real branded login and consent flow. Submit through Meta and record the actual decision. A token or successful subscription cannot grant Advanced Access.
2. Explain the automated experience, provide a clear human escalation route and honor stops. The normal messaging window lasts 24 hours after most qualifying interactions. A delayed reminder does not extend it. Keep user-approved calendar alerts available for later reminders and avoid using a human-agent exception for automation. See [Meta’s messaging policy](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy).

## Server settings

Keep registration and credentials on the dedicated Hugo server. Use a secret manager or a local, ignored `.local/cloud/meta.env` readable only by the operator. On the **hugo-instagram** Vercel project, save `META_IG_ACCESS_TOKEN`, `META_APP_SECRET` and `META_VERIFY_TOKEN` as [Secret environment variables](https://vercel.com/docs/environment-variables/sensitive-environment-variables) scoped to Production. Use separate credentials for tests. Keep credentials out of frontend variables, URLs shared with others, terminal history, screenshots, source control and logs.

| Setting | Value |
| --- | --- |
| `META_LOGIN` | Set `unified` for the new business portfolio setup. Omitted or `instagram` uses Instagram Login. |
| `META_DM_MODE` | Start with `verify`. Use `active` only after checking a signed test DM. |
| `META_CONFIG_ID` | Selected Unified Login configuration ID for the one-time operator flow. |
| `META_IG_APP_ID` | For Unified Login use the Meta app ID. For Instagram Login use the Instagram app ID. Keep this distinct from the configuration ID. |
| `META_IG_ACCOUNT_ID` | Hugo’s professional account ID as a digit string. Use Unified Login assigned account `id` or Instagram Login profile `user_id`. Avoid app-scoped IDs, sender IDs and Unipile IDs. |
| `META_IG_ACCESS_TOKEN` | Business Integration System User token for Unified Login, or Instagram User token for Instagram Login. The two credentials are incompatible. |
| `META_APP_SECRET` | Meta app secret used to verify the signature of incoming webhook bodies. Keep Hugo’s existing `APP_SECRET` unchanged. |
| `META_VERIFY_TOKEN` | Generate an independent random token of at least 32 characters and enter the same value in the webhook configuration. |
| `META_GRAPH_VERSION` | Optional supported version such as `v27.0`. |

## Connect and verify

Run these commands from the repository root. Omit `--env-file=.local/cloud/meta.env` if your secure runner already injects these server variables.

1. Run the offline settings check. It makes no requests and prints only setting names, the public callback URL and a result.

   ```sh
   node --env-file=.local/cloud/meta.env --import tsx scripts/meta-setup.ts
   ```

2. Deploy the server and matching database migration with `META_DM_MODE=verify`. Keep the existing Unipile connection, verified group allowlist and webhook intact. In Meta’s Instagram webhook settings enter `https://hugo-instagram.vercel.app/api/meta` and the verify token. Choose **Verify and save**. Subscribe the app to `messages` and `message_reactions` per the [webhook field matrix](https://developers.facebook.com/documentation/instagram-platform/webhooks/fields). A successful GET challenge tests the callback, while POST delivery separately requires a valid app signature.
3. Check the account identity and its existing webhook subscription. This read-only check does not send a message.

   ```sh
   node --env-file=.local/cloud/meta.env --import tsx scripts/meta-setup.ts --verify
   ```

4. If the two fields are missing and the app and callback are correct, register this app on Hugo’s professional account. The tool verifies the username and user ID, merges existing fields, performs the subscription only if necessary, and reads it back. A failed or uncertain result requires a fresh read before any retry. This command leaves the routing mode unchanged.

   ```sh
   node --env-file=.local/cloud/meta.env --import tsx scripts/meta-setup.ts --subscribe
   node --env-file=.local/cloud/meta.env --import tsx scripts/meta-setup.ts --verify
   ```

5. Leave Hugo active with direct messaging enabled. Open the operator dashboard with `npm run bot:open` on the configured Mac. In a separate Instagram tab, check the sender and recipient, then send one harmless private test question to **@hugothedog.co**. Verify one reply. In **Private DMs**, look for a fresh signed message timestamp. Verification records the time and account binding for an inbound message under five minutes old. Unipile continues to handle the conversation. A reaction or an echo cannot establish delivery.
6. Within 24 hours of that verification and after confirming production access, deploy `META_DM_MODE=active`. The scheduled worker checks Hugo’s identity, the app’s subscription and pending private work. Wait for **Meta for private DMs · Unipile for groups**, an account check time and **On**. Until the first successful switch, Unipile remains the private route. If the timestamp expires first, go back to `verify` and receive another fresh test DM.
7. If the dashboard says the switch is on hold, resolve pending private messages, deliveries, actions or conversation checks. Existing stopped or muted private threads also block the switch. Preserve those choices and arrange a verified identity migration before enabling the new route. Never match accounts by display name or discard stops to clear the check.
8. Run the [cloud health checks](hugo-cloud.md). In **Connected services & usage → Instagram API usage by endpoint**, note the Meta and Unipile send counts. Check one new private question and a follow-up requiring that question’s context, recording each reply, latency, provider and model counts. Verify one reply per turn and no duplicate Unipile delivery. Use group fixtures only. The usage panel covers runtime API calls over the past minute and 24 hours, excluding standalone setup commands. Other concurrent traffic can increase the counts.

## Token renewal and recovery

**Unified Login** follows the expiry selected in the configuration. Reconnect before it expires, or use Meta’s [token management API](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business#bisu-token-api) with the additional `business_management` permission only if using that API. Hugo’s two-permission setup uses reconnection. If the portfolio changes or authorization is revoked, stop retries and reconnect. Verify the same account, rotate the production secret, redeploy and check the route.

**Instagram Login** dashboard Instagram User tokens normally last 60 days. Business Login initially produces a short-lived token. Follow [Meta’s server-side exchange and refresh instructions](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login) and track the returned expiry. For an unexpired long-lived token at least 24 hours old with the basic permission, use the official `graph.instagram.com/refresh_access_token` endpoint and `ig_refresh_token` grant through a secret-aware server process with URL and response logging disabled. Refresh before expiry and verify the replacement against the same account. Rotate the production secret, redeploy, and repeat the read-only subscription and signed delivery checks. Reauthorize through Instagram if expired or revoked.

After the switch the worker rechecks the account hourly and whenever the token changes. Private delivery requires a successful check within two hours, a valid credential and an eligible customer DM less than 24 hours old. A reaction, edit or echo cannot restart that window. Check the operator dashboard after rotation.

The first successful switch persists in the database. Changing the setting to `verify` or disabling it afterwards stops Meta delivery without restoring Unipile private sends. Never retry an uncertain Meta send via Unipile. During an outage, pause automation, inspect provider restrictions and reconcile pending work and opt-outs before any manual migration. Preserve both providers’ independent identifiers. Keep enforcement holds in place until resolved.

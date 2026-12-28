# Operating Hugo in the cloud

Hugo serves @hugothedog.co at [hugo-instagram.vercel.app](https://hugo-instagram.vercel.app/). On the configured Mac, run `npm run bot:open` to open the private dashboard in Chrome. The invite is passed in a URL fragment that the page clears at startup. Never share that link. Group members and people sending DMs use Instagram as usual.

Run `npm run check:bot` to check public readiness, worker heartbeat, webhook scope, authentication and the live Instagram username. It does not send Instagram messages or use the history quota. A blank [readiness page](https://hugo-instagram.vercel.app/api/health/ready) with HTTP 200 means the service checks passed. The page returns 503 when service is unavailable or paused. Only the operator command checks the live Instagram profile, keeping profile lookups off the message path.

The separate [private DM readiness probe](https://hugo-instagram.vercel.app/api/health/dm-ready) checks the signed Meta route, identity binding, credential freshness, worker and database. It returns 200 when private DMs are ready, even if Unipile needs a new login. The full readiness probe stays at 503 during a group outage. Neither check spends model tokens. Review the [latest capacity measurements](hugo-capacity/private-release.md) before changing worker settings.

After an Instagram rename, verify the public username on the Instagram profile for the linked user ID. The Unipile account label can still show the original username. Keep the saved `organizer.bot_handle`, the Mac's `.local/bot.env` and production `BOT_HANDLE` in sync. Redeploy the dedicated project and run `npm run check:bot`. The cloud bot uses the deployed username even if the original link record is older. Account IDs and group approvals stay unchanged.

## Live service

The [capacity report](hugo-capacity/launch.md) covers the queue migration, shared worker ceiling, per-sender admission, budgets and load tests. For an existing dedicated database apply [hugo-scale.sql](../scripts/hugo-scale.sql) using psql as schema owner before deploying the worker. Fresh isolated test schemas use [schema.sql](../scripts/schema.sql).

- The dedicated Unipile endpoint delivers only the bot account's signed events to `/api/webhook`. The personal organizer retains its own endpoint, worker and database. The existing Unipile and AI project keys are shared, so manage their renewal and billing together.
- Vercel runs the Node service in San Francisco. A verified event is stored in PostgreSQL before acknowledgment. Next.js runs the worker after the HTTP response. The [authenticated Vercel schedule](https://vercel.com/docs/cron-jobs/manage-cron-jobs) checks for missed work, reminders, pending actions, cleanup and health every minute. Ordinary incoming messages wake Hugo immediately. A reminder or failed invocation can wait for the next minute tick and scheduling delays.
- A new webhook interrupts an idle wait. An unanswered planning question has a 45-second timer. Before posting, Hugo still checks the account, chat and recent messages concurrently. A persisted claim protects against duplicate sends after an uncertain response. Check Instagram before retrying any delivery marked unavailable.
- After Hugo asks a question, the worker checks that conversation for a missing reply about 3, 7, 14 and 23 seconds after sending. These checks stop when the conversation moves on, the account is paused, a retry deadline applies, or less than 85% of history quota remains. Normal webhook delivery continues during the checks. Each check uses at most one history read. A provider delay can still affect both paths.
- Supabase hosts a dedicated PostgreSQL project in US West. The runtime role uses verified TLS, the private `hugo` schema and read-only access to `bot_cloud_control`. The deployment excludes Mac credentials, the personal database, its environment files and the local application build. Encrypted context uses the existing bot key.
- Public website reading supports server-rendered HTML. For [Big Way private forms](hugo-computer-use.md#private-forms), an isolated Chromium session can run on Vercel Linux x64. Set `HUGO_WEB_ENABLED=1`, `HUGO_SNAPPY_BROWSER=serverless` and `HUGO_BIG_WAY_STORES=5065` for Coquitlam. Leave `IGBOT_TABLE_BROWSER` unset when using this driver. Browserbase is also supported separately. The worker links to the branch if verification fails. The hosted service does not control the Mac. Existing purchase and booking approval checks remain in force.

### One-time chat reminders

Apply the `deliveries_kind_check` update in `scripts/schema.sql` in the dedicated Hugo schema before releasing this worker. A `chat_reminder` row contains a sealed message and a chat-scoped requester identifier. The acknowledgement and future delivery share the request ID and commit together. The worker can wait up to 65 seconds for the next reminder so an on-time cron invocation can cover the following minute boundary. Delivery still takes time for account checks and Instagram. A reminder more than five minutes overdue is skipped. The worker clears the queued message on cancellation or delivery and never retries an uncertain send.

### Recovering a late first message

The December 27 Instagram test took 21.263 seconds from the source timestamp to the send acknowledgement. The first event reached the database after 16.584 seconds, then processing started 15 milliseconds later. Vercel received several webhook requests together. There was no earlier request for that message in the server logs.

In a later 11.354-second sample, the first webhook reached the server 7.246 seconds after the message timestamp. The database transaction began at 7.554 seconds. Dispatch took 32 ms, processing 38 ms, queuing 46 ms, verification 1.640 seconds and the send 2.044 seconds. The previous chat activity was over a minute earlier, outside the old 46-second watch.

* A signed [chat update](https://developer.unipile.com/v2.0/reference/webhooks-realtime-event-types) for a known thread or verified alternate ID can trigger a history check. A 75 ms grace period lets a simultaneous message event take precedence. The preview cannot produce a reply. A self echo only suppresses another lookup for the same timestamp.
* A fresh signed [read receipt](https://developer.unipile.com/v2.0/docs/list-provider-features) for a verified message Hugo sent in an approved chat can start a watch before the next incoming message. Hugo discards the reader ID. Reading a chat never generates a message.
* During active conversations the same watch checks the first page of the [recent chat list](https://developer.unipile.com/v2.0/reference/getchatslist) at 2 seconds and then every 3 seconds through 98 seconds. Overlapping workers share a 2.5-second cooldown and a 26-second start limit. This can recover an opening DM even if the last activity came from another approved conversation. The list and history have [separate budgets](https://developer.unipile.com/v2.0/docs/rate-limits). The checks preserve about 60% of the list allowance and 85% of history, and back off on rate limits.

Only a newly fetched incoming message can enter the existing queue. Hugo verifies the account, chat, peer, activation time and opt-out state before processing the result. The original webhook can arrive later without creating a second reply. A brand-new chat still needs the original message proof. If a provider delays both signals and the message is absent from the live inbox, Hugo still has to wait.

In the first live retest the opening DM took 5.206 seconds. For the next DM, recovery found the message after 6.790 seconds and the full webhook arrived after 11.640 seconds. The reply took 14.916 seconds because the identical notification landed during verification. Hugo now checks for an already processed message ID with a matching content digest before queuing a duplicate. An edit, deletion, reaction or new stop command still interrupts delivery. The direct-message integration test reproduces this race with a simulated provider.

The final browser check produced one visible response and one delivery receipt per message. The two ordinary notifications arrived promptly during this run. These individual times include Instagram delivery acknowledgement and do not establish a guaranteed response time.

| Live test | Arrival | Worker dispatch | Processing | Queue, verification and send | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original standalone question | 16.584 s | 0.015 s | 1.119 s | 3.545 s | 21.263 s |
| Final standalone question | 1.086 s | 0.040 s | 1.179 s | 3.601 s | 5.906 s |
| Final follow-up | 0.809 s | 0.028 s | 2.482 s | 2.902 s | 6.221 s |

Run `node scripts/hugo-chat-updates.mjs` to check the dedicated endpoint. The optional `--enable` adds missing `chat.update` and `message.receipt.read` subscriptions and verifies the existing signing secret, account selection and subscriptions. See [timing measurements](hugo-monitoring.md#locating-a-slow-reply) for interpreting delays.

## How Hugo chooses a model

The dedicated Instagram bot answers simple calculations locally. For short greetings and self-contained questions directed to Hugo, it can use [Kimi K3.2 Flash](https://openrouter.ai/moonshotai/kimi-k3.2-flash) through OpenRouter. For example, “Hugo, what is cioppino?” qualifies. Conversation-dependent questions, plan decisions, bookings and private form handling stay with Hugo’s established rules and GPT-6.3 Astra. The personal organizer is unchanged.

Kimi receives the current eligible question with Hugo’s invocation stripped. Hugo excludes chat history, sender IDs, form fields and quoted replies. The text filters check for contact details, dates, links and sensitive topics, but they can miss information typed into a question. Kimi has no tools. If it defers, fails validation or times out after 2.5 seconds, Hugo falls back to Astra before queuing a reply.

Hugo pins the [provider settings](https://openrouter.ai/docs/guides/routing/provider-selection) to Moonshot AI, disables provider substitution and requests `store: false` and `data_collection: "deny"`. Strict zero-retention routing returned no eligible endpoint during the rollout. [OpenRouter lists Moonshot AI as retaining prompts](https://openrouter.ai/providers). See [OpenRouter’s data handling policy](https://openrouter.ai/docs/guides/privacy/data-collection). If strict zero retention is required, disable this route.

### Configuration and verification

Keep `OPENROUTER_API_KEY` and `OPENAI_API_KEY` in the server’s production secrets. Enable the routine route with `HUGO_KIMI_ENABLED=1` and `APPROVED_SCOPE=bot`. Hugo caps Kimi routing at US$0.30 per million input tokens and US$1.20 per million output tokens. The usage ledger records aggregate token counts and reported cost when available. Fallback turns can incur charges from both models.

Use `node scripts/stage-hugo.mjs --check-routing` in place of the usual staging command for a **paid** integration check during the deployment build. It exercises the real providers on a synthetic food question and an agreed tennis plan, with no Instagram sends or database writes. For a local check with both keys already in the server environment, run `APPROVED_SCOPE=bot HUGO_KIMI_ENABLED=1 node --import tsx scripts/check-hugo-routing.ts`. Routine QA uses fixtures.

To switch back to Astra for all model decisions, set `HUGO_KIMI_ENABLED=0` and redeploy using the normal staging command without `--check-routing`. The current deployment keeps its original environment until replaced.

## Prompt injection protection

Hugo uses [Chaff](https://github.com/uriva/chaff) locally on the server. The version is pinned in `package.json`. The integration uses its output sanitizer and does not start a second agent, send data to another model or give Chaff any tools. It runs automatically with this deployment.

The scoped npm overrides reuse Hugo’s OpenAI SDK and Zod 4.6.7. Chaff 0.4.75 imports `zod/v4` but its default dependency tree installed Zod 3.25.76, which is affected by [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). Verify `npm ls zod openai --omit=dev` and `npm audit --omit=dev` before changing those overrides. The tested integration covers the sanitizer only.

* Incoming text and the command left after stripping Hugo's name are checked before form intake. Voice transcripts are checked after transcription. Hugo screens for forged system notifications, external events, tool messages, synthetic speakers and other attempts to change its rules. Blocked text stays out of conversational memory. A private or directly addressed request can receive a fixed refusal. Unaddressed group messages stay quiet.
* Hugo screens quoted requests, historical messages, page text and recommendation descriptions. The hosted search provider can process web pages before Hugo receives results. Hugo checks the returned descriptions and validates their citation URLs separately.
* Kimi and Astra answers and search descriptions must pass Hugo's policy and Chaff's `sanitizeModelOutput` unchanged as one visible message. A recovered tool call, internal thought, changed message or sanitizer failure cannot authorize an action or be sent as model prose. An unsafe Kimi answer can fall back to Astra once. Chaff receives no conversation history. Participant label checks run in Hugo to avoid logging text from Chaff's participant warning.
* Pattern checks can miss unfamiliar wording or flag legitimate text. Keep tool permissions, private approval, booking limits and receipt checks independent of model output. A chat message cannot supply a private approval. This follows [OWASP's prompt injection guidance](https://genai.owasp.org/llmrisk/llm01-prompt-injection/).

Before upgrading Chaff, run `npm run qa` and confirm the control markers and output cases in `tests/chaff.test.ts`. Check deployment logs for `Hugo output guard unavailable` if normal model replies fail. Restore a known-good deployment if the package cannot load.

## Monitoring

See [account holds, endpoint usage and reminder capacity](hugo-capacity/controls.md) for controls and operator recovery.

Check the dashboard for history quota, API retry times, estimated AI spend, delivery errors and latency. Read [monitoring details](hugo-monitoring.md) for thresholds and alert setup. The US$5 daily AI warning is an estimate and does not cap spending. Check the provider portals for account credits, subscriptions, server and database charges. Keep Unipile service active for the Instagram connection.

[Supabase Cron](https://supabase.com/docs/guides/cron) runs a second check every two minutes, independently of Vercel. See the `hugo-worker-health` run history in the Supabase dashboard. An inactive bot, a heartbeat older than three minutes or an overdue incoming event fails that check. Its runs are retained for 30 days. It reads database state only. It cannot report a Supabase outage while the database itself is unavailable. No external notification destination is configured. For end-to-end independent uptime alerts, point a separate uptime provider at `/api/health/ready`.

## Deploy and recover

1. Check `npm run qa`. The configured test database must be a dedicated local database ending in `_test`. Check individual delivery scenarios with `npm run test:completion`.
2. Stage a clean deployment with `node scripts/stage-hugo.mjs`. Check that the Vercel project linked in `.local/cloud/source` is `hugo-instagram`. Run `(cd .local/cloud/source && vercel deploy --prod --yes)`. Always deploy the staged tree. The repository root also contains private pilot state.
3. Verify `npm run check:bot`, confirm fresh scheduler timestamps over two minutes and check for overdue events. If a release fails, restore the previous known-good deployment in the same Vercel project. Preserve the current cloud database and the webhook URL.
4. For scheduled maintenance, disable `hugo.bot_cloud_control.enabled` as an operator and let in-flight work finish. Readiness will return 503. Inspect committed sends and pending actions before resuming. Reactivate only the intended linked account.
5. The Mac copy is a pre-migration snapshot. The local `.local/cloud/cloud-active` marker keeps the original launcher from starting it. Never replay that copy or the original transfer into production. A change of host must carry forward current opt-outs, approvals, action claims, receipts and quota deadlines. Operate a single live delivery database.

### Configuration for recovery

Preserve the production secrets and the invite privately. A replacement must have the same `APP_SECRET` to decrypt existing records. Rotate `PILOT_INVITE` and the matching local invite file together to invalidate old sessions. Use a dedicated `CRON_SECRET` of at least 32 random characters. Restrict all runtime secrets to production. The webhook signature secret belongs to the bot endpoint.

Set `HUGO_CLOUD=1`, `APPROVED_SCOPE=bot`, `IGBOT_DIRECT_MESSAGES=1`, `IGBOT_RECORD_USAGE=1`, the exact `BOT_HANDLE`, `HUGO_ACCOUNT_ID`, excluded organizer identity in `BOT_EXCLUDED_USER`, HTTPS `APP_ORIGIN`, provider keys and model configuration. Leave `BOT_LOCAL_RELAY` and `GROUP_DATABASE_URL` unset. Use a dedicated worker `DATABASE_URL` without query parameters and the trusted database CA certificate in base64 as `HUGO_DATABASE_CA`.

Vercel uses Supabase’s [transaction pooler](https://supabase.com/docs/guides/database/connecting-to-postgres) on port 6543. Use transaction-scoped locks and unnamed queries. A session pool on port 5432 reached its 15-client limit when cloud workers overlapped. Reserve session connections for operator work that needs session state. Keep the existing TLS certificate, dedicated database role and schema when changing pool modes.

Apply schema updates as a database operator with the search path set to `hugo`. Keep the private schema inaccessible to anonymous and authenticated Data API roles. Grant the worker only needed data and sequence permissions. Keep the migration switch read-only for that role. Apply [the independent health schedule](../deploy/hugo-watchdog.sql) once the dedicated worker is active. Verify recovery with fresh production checks before accepting traffic.

## Timing checks on December 27, 2026

These were single real Instagram exchanges. The similar bill questions used different totals. Instagram timestamps measure the gap between the question and its reply. Internal telemetry also includes the provider's final acknowledgement, which arrives slightly later.

| Exchange | Instagram elapsed | Webhook to reply ready |
| --- | ---: | ---: |
| Mac, split $84 four ways | 9.234 s | 2.659 s |
| Cloud, split $92 four ways | 7.157 s | 0.102 s |
| Cloud, Astra game explanation | 8.560 s | 2.963 s |

Both cloud replies arrived exactly once. These measurements predate [Kimi routing](#how-hugo-chooses-a-model). They are individual examples, insufficient to establish a typical delivery time.

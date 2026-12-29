# Hugo launch capacity · December 28, 2026

> [Latest worker recovery, AI capacity and group limits](recovery.md) · This page records an earlier configuration.

> **Capacity update** · [See the current limits and deployed recovery tests](expansion.md). Earlier measurements below describe the previous configuration.

> **December 28, 21:56 UTC.** [Private DM fix and live throughput](private-release.md) and [10,000 delivery results](evidence/full-delivery.md). Twelve workers delivered 990 of 10,000 messages at simulated provider delays of 2.116 and 1.414 seconds. Unipile group delivery is offline. Keep the public rollout limited.
>
> **Earlier check, 17:48 UTC.** See [10,000 simultaneous arrivals](evidence/simultaneous-method.md) and [live release verification](../hugo-verification.md#private-typing-and-concurrent-arrivals). Both fresh and returning users reached the local queue. The six-worker service could answer only about 500 ordinary questions before the five-minute age limit at the tested pace. Keep the rollout small. Figures below describe the earlier capacity release.

**Keep the public DM rollout gradual.** The current release removes the shared 300-turn hourly cutoff. At a simulated peak of 12 arrivals per second, the slowest 5% of replies took about a minute. The queue protects admitted work, but a sustained backlog can exceed the five-minute freshness window for ordinary replies.

## Earlier capacity release

The release at [hugo-instagram.vercel.app](https://hugo-instagram.vercel.app/) serves @hugothedog.co. Standard Access covers Hugo's own configured inbox. Private messages use Meta. The two approved group chats remain on the Unipile pilot. No Advanced Access request, group additions, new subscription or plan upgrade was made for this release.

| Control | Setting |
| --- | --- |
| Sender | 12 accepted turns per rolling minute and 40 per rolling hour per provider identity |
| Conversation | 30 per rolling minute and 120 per rolling hour |
| Meta private text | 90 ordinary sends per second and 10 held for reminders, 100 total. Conversation lookups have a separate two-call-per-second limit. |
| Workers | Up to four concurrent lanes per serverless instance and six across instances. Post-response wakes and the minute recovery job share slots. |
| Unipile | Manual group approval, checks at dispatch, 50 requests per minute and 3,000 per day per route for this account, with lower provider limits honored. See [group controls](controls.md). |

Meta publishes [separate limits](https://developers.facebook.com/docs/graph-api/overview/rate-limiting) for the Instagram API at 100 text sends per second and Messenger API for Instagram at 300 per Instagram professional account. The [messaging changelog](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/changelog/) records the increase. Hugo's Unified Login uses graph.facebook.com. Its precise allowance was not confirmed. `META_TEXT_SEND_RPS=300` is supported for that login after confirmation. At 300 the ordinary allowance is 270 and reminders can consume the final 30. No live limit was probed by flooding the account.

Meta [excludes group messaging](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api). A [Unipile quota](https://developer.unipile.com/v2.0/docs/rate-limits) cannot establish platform authorization. New group approvals remain manual. The optional `HUGO_UNIPILE_GROUP_LIMIT` can freeze additions at zero or cap future approvals. It is unset in this release. A Unipile API 429 places its routes on cooldown for the affected account. A provider enforcement warning pauses automation for review. A restriction on the shared identity could disrupt both routes. Keep groups at pilot volume until authorization, quota and enforcement procedures have been confirmed.

## Queue operation and recovery

On an existing managed instance run [the migration](../../scripts/hugo-scale.sql) with psql as schema owner before deploying. It checks the target, adds indexes, a keyed turn identifier and 128 possible lease rows, and grants the runtime role read and update rights on those rows. Running the migration twice against an isolated pre-release schema succeeded. The live worker could read all rows and had update rights. Only the first `HUGO_MAX_WORKERS` slots are available, with six by default.

1. Hugo verifies the webhook signature, stores the event in PostgreSQL and then acknowledges receipt. The webhook wakes the worker after the HTTP response. The scheduled job recovers queued work after a missed wake.
2. Workers request slots according to the number of distinct ready chats sampled from the queue. SQL locks serialize work in a conversation and skip busy threads. The actor and chat share a single admission transaction. Retrying the same message reuses its keyed admission. Verified stops and eligible cancellations can take effect when the ordinary budget is exhausted.
3. A lease lasts 75 seconds and renews between work stages. Only one slot waits for timers. Expired workers cannot release a replacement worker's slot. A slow in-flight call may still finish. Database claims protect individual jobs.
4. A preparation failure rolls back its drafts and retries after 1, 4 and 16 seconds. A fourth failure clears the payload and flags the event for monitoring. A verified stop can pass a deferred event. Inspect `inbox_failed`, `inbox_backlog` and `delivery_backlog` in monitoring before increasing traffic.
5. Delivery uses a committed claim before the external call. Verify ambiguous sends against provider records before manual action. Automatic replay could duplicate a message. The five-minute age guard, opt-outs and Meta's reply window can also prevent delivery.

## What was verified

Type checking, the production build, 427 database tests and 559 unit tests passed. The production health, privacy and deletion endpoints returned HTTP 200. The bot identity, subscription and webhook checks passed. In a signed-in Chrome tab, a test account sent a private question and then a follow-up about the same subject. The browser showed one correct answer to each. Meta recorded two successful sends. Unipile sends stayed flat. The live audit found two distinct turn reservations, zero due jobs and zero enforcement holds.

| Private turn | Route | Ingress | Processing | Queue | Send | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Standalone | Kimi | 993 ms | 2,322 ms | 61 ms | 1,015 ms | 4,446 ms |
| Contextual follow-up | Astra | 909 ms | 3,183 ms | 41 ms | 811 ms | 5,051 ms |

Totals are measured through provider acceptance and include dispatch and verification. Browser rendering was checked separately.

| Local exercise | Result |
| --- | --- |
| [100,000 one-turn private chats](evidence/launch-100k.jsonl) | 100,000 matching receipts, 1,000 duplicate webhook replays, zero duplicate replies. 171.4 turns/s with 5 ms simulated AI and 2 ms simulated Graph. |
| [Revised storage and admission](evidence/launch-final-storage.jsonl) | 1,000 distinct actors, chats, turns and receipts. About 395 MiB of table and index growth per 100,000 similar hot records by linear projection. Generated WAL projects to 880 MiB and has a separate retention lifecycle. |
| [Abrupt database restart](evidence/launch-final-restart.jsonl) | 120/120 persisted messages recovered before dispatch. All 242 additional replay requests produced zero extra replies. |
| [Longer provider waits](evidence/launch-final-delay.jsonl) | Six loops handled 36 messages in 21.8 s, or 1.65/s with 3.53 s combined provider delays. |
| [Ten-second peak](evidence/launch-peak.jsonl) | At 12 new users/s, 102 of 120 replies took longer than ten seconds. Median 31.39 s, p95 59.03 s. All 120 were delivered in simulation. |

The [method and reproduction guide](evidence/launch-method.md) explains the differences. The large fixture used direct worker loops and preceded final retry accounting. Smaller runs verified the revised code. The simulation clears completed conversation rows each 1,000 users and keeps the usage ledgers. It does not demonstrate 100,000 concurrent connections, live provider performance or sustained serverless scaling.

## Throughput and spend

At one turn per daily user, 100,000 users average 1.16 turns/s. A 10× peak requires 11.57/s. At 3.53 seconds of service time that requires at least 41 busy slots before database overhead, other actions and headroom. A single instance cannot fill all six deployment slots. The 20-connection worker role and 60-connection database currently limit expansion. A worker can hold a database transaction while awaiting AI, and ingress and independent control transactions also need connections. The runtime uses transaction pooling. Slot count alone cannot bound open connections.

On the live service, the database held 14.13 MB including 2.08 MiB for Hugo. A read-only sample showed 14 open connections across the database. Two concurrent clients made 28 lightweight reads from the Mac with a 46 ms median and 49 ms p95. This checks connectivity and round-trip time. Sustained production write capacity and retained data growth need a production-sized staging database.

The release check used two parallel pairs of synthetic prompts and no user DMs. Kimi ran in 1.56 and 1.69 s. Astra ran in 2.91 and 2.85 s. Four successful calls took 4.56 s overall and cost an estimated $0.028625. Astra returned [rate-limit headers](https://developers.openai.com/api/docs/guides/rate-limits) of 5,000 requests and 1,000,000 tokens. Kimi returned no numeric quota headers. The headers alone cannot establish sustained capacity or an exclusive allowance for Hugo.

The December 28 chat ledger after the browser check gives this sensitivity estimate in USD. It includes no searches. A turn can use zero, one or several model calls.

| Workload | Sample | Model spend | Projected per 100,000 similar calls |
| --- | ---: | ---: | ---: |
| Kimi | 6 | $0.0011727 | $19.55 |
| Astra | 8 | $0.143766 | $1,797.08 |
| Observed mix | 14 | $0.1449387 | $1,035.28 |

The [Vercel usage report](https://vercel.com/docs/functions/usage-and-pricing) for the Hugo project from December 22 through the check on December 28 showed $0.477 in metered usage, including $0.406 for builds. Provider billing can lag. [Unipile](https://www.unipile.com/pricing-api/) lists a $55 monthly minimum for up to ten linked accounts after trial. [Supabase pricing](https://supabase.com/pricing) varies with plan, compute, storage and transfer. The connected accounts may share subscriptions. These figures exclude credits, tools, other projects and future upgrades. No all-in invoice or price guarantee is implied.

## Conditions for expansion

Before a large campaign, benchmark against a full retained database and validate sustained capacity after the [private DM update](private-release.md). Confirm both AI providers' sustained quotas and spending controls. Rehearse serverless scaling in staging with a realistic mix of requests, reminders, stops and retries. A useful initial target is 12 arrivals/s for 30 minutes with p95 reply time under ten seconds, no growing backlog, zero duplicate sends and no missed opt-outs. Roll out incrementally and pause expansion on rising latency, holds or errors. Validate group authorization separately.

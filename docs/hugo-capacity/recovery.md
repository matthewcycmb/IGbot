# Hugo launch check · December 28, 2026

**Keep the rollout limited.** The deployed service recovered a lost worker much faster, and the tested models sustained 12 requests per second for two minutes. A 10,000-person simultaneous launch still exceeds the verified capacity. The earlier [burst test](readiness.md) and [capacity expansion](expansion.md) describe different settings. See the [new test evidence](evidence/recovery.json).

## Recovery in a deployed worker

A failed worker previously kept an AI reservation and a worker slot for 75 seconds. Shortening only the reservation could have started a second inference while the first worker was still healthy. Hugo now renews each eight-second reservation every two seconds with a conditional write. A stale owner cannot renew an expired lease, release the replacement's lease or finalize a superseded answer. The supervisor checks for an abandoned turn even when there is spare worker capacity. An interrupted worker can trigger one additional recovery pass.

The signed event test reused the 30-slot configuration, three explicitly invoked workers, one handoff and the same injected 1,200 ms model and 850 ms send delays as the previous test. The new test also reserved and settled a simulated charge for each turn. A separate role isolated the synthetic schema from real conversations on the deployed database service. A deliberate transaction failure left an AI claim behind. The test used replacement invocations rather than terminating production processes.

| Measurement | Prior release | New release |
|---|---:|---:|
| Matched synthetic receipts | 1,237 / 1,237 | 1,237 / 1,237 |
| Slowest reply, including recovery | 77.781 s | 10.376 s |
| Mean | 3.074 s | 3.335 s |
| Median | 2.948 s | 3.194 s |
| p95 | 4.022 s | 4.639 s |

All 1,237 recipients matched. The interrupted turn took 10.186 seconds from the recorded loss to the simulated send receipt. The decrease in worst-case time came with a higher mean in this run. There were 97 held typing actions, zero held texts, zero duplicate receipts and zero pending or expired turns. All simulated charges reconciled. If every invocation dies, the next scheduled wake can still be up to a minute away. No automatic retry is allowed when an external send or booking may already have happened.

## Live model throughput

The two bounded runs used deployed credentials and synthetic prompts in a protected build. They did not include real user data, Instagram, web lookups, booking tools or database time. The first sent 1,438 of 1,440 planned requests. Two scheduling slips exceeded 165 ms and the original test skipped them. The updated driver keeps late requests for up to one second, counts them separately, and fails on any skipped request.

The second run sent 1,440 requests over 120 seconds. All matched the expected fact or plan. Three began more than 165 ms late, with a maximum scheduling delay of 322 ms. The model path took 823 ms at the median and 1,364 ms at p95. The longest took 5,249 ms. No rate limit was reported.

| Model | Attempts | Successful calls | Estimated charges | p95 on successful calls |
|---|---:|---:|---:|---:|
| Kimi | 1,176 | 1,168 | $0.155267 | 1,242 ms |
| Luna | 240 | 240 | $0.007533 | 941 ms |
| Astra | 33 | 33 | $0.465240 | 2,404 ms |

The mix included 1,176 short questions, 240 immediate factual follow-ups and 24 planning decisions. Astra covered nine additional calls, including eight Kimi timeouts. These simple prompts repeated, so the results cannot establish general conversational accuracy. Luna is restricted to clear linked factual follow-ups in private messages, with the answer-only format and existing output checks. Only the latest eligible standalone text goes to Kimi. Astra still handles planning, ambiguity and complex actions.

### Budget behavior

Hugo reserves an estimated charge atomically across workers before a paid request. After a priced response the estimate is reconciled. Unknown or timed-out charges retain the reserve. The monitor reports high spending at 80% and detects provider cooldowns. An explicit limit response or three successive transport failures in a short interval can temporarily stop further calls to the affected provider. Local reminders, opt-outs and cancellation processing do not require this reservation. Estimates can differ from bills, and external key usage is not automatically imported.

Both live probes together recorded about $1.21. The successful sample projects to $4.36 for 10,000 turns at the same mix, excluding hosting, provider subscriptions, searches, unreported charges and tools. Costs depend on the mix. The earlier Astra-only sample averaged about $14.55 for 1,000 plan decisions.

For a fresh deployment, apply the `bot_ai_capacity` table from `scripts/schema.sql` before release. Grant the dedicated worker only SELECT, INSERT and UPDATE on the table. Set `HUGO_OPENAI_MONTH_USD` and `HUGO_KIMI_MONTH_USD` to positive, independently funded ceilings. A missing or empty variable disables that provider's application guard. Seed the current UTC month with a conservative allowance for earlier key charges. The lower persisted ceiling wins across overlapping releases. Check the actual provider dashboard before raising any ceiling. The regular daily usage report uses Vancouver time. The paired provider caps remain separate.

## Group delivery

The signed-in dashboard showed 50 requests per minute and 3,000 per day on each Instagram method. A different, tighter limit applies to starting a chat. Hugo responds inside existing groups. With the ordinary 10% reminder reserve, the send route can admit at most 45 ordinary replies per minute and 2,700 per day, often fewer. [Unipile explains the counters](https://developer.unipile.com/v2.0/docs/rate-limits). Meta's [Instagram Send API](https://www.postman.com/meta/instagram/documentation/6yqw8pt/instagram-api?entity=request-23987686-e2cfad80-45dd-4111-9ac4-9ae96b9d7ed0) has no direct group messaging support.

After a [documented pre-dispatch rate rejection](https://developer.unipile.com/v2.0/reference/error-responses), the group queue can defer an eligible delivery once using the longest applicable cooldown. The worker waits for enough capacity to return, checks cancellation and opt-out state again, and does not regenerate the answer. Ambiguous sends do not retry. Provider enforcement still pauses automation.

All eight timed local scenarios passed against PostgreSQL with intercepted transports. The burst produced 48 ordered replies across 24 chats despite 48 replays. P95 was 15.909 seconds from burst start. Twelve of 16 scheduled reminders were eligible and all twelve arrived. Four cancellations or opt-outs suppressed the other four. The reservation test protected five group and one private reminder. It released the ordinary reply once. No live group messages were sent.

## Release checks

The regression run passed 131 conversation checks, 442 unit tests, 100,000 unique conversation replays covering 354,000 turns, 507 database and delivery tests, the production build and type checks, and 49 mobile and desktop browser tests. The replay corpus checks deterministic scenarios. It does not measure simultaneous traffic.

After promotion, Hugo's three health checks returned 200. The worker rejected missing credentials and a stale deployment ID with 401 and accepted the current authenticated request with 202. The load-test route was inaccessible. The bot check verified the Instagram identity, database, heartbeat and webhook configuration.

In a private Instagram browser exchange, the standalone question, linked follow-up and thanks each got one visible reply. Three unique send receipts matched. The follow-up used the correct subject, the model counters rose once each for Kimi and Luna, and the thanks used no model. The shared ledger advanced for both paid calls. The queue was empty at the end.

| Private DM | Model | Ingress | Processing | Send | Total |
|---|---|---:|---:|---:|---:|
| Short definition | Kimi | 832 ms | 1,950 ms | 693 ms | 3,678 ms |
| Linked follow-up | Luna | 821 ms | 2,726 ms | 659 ms | 4,347 ms |
| Thanks | Local | 645 ms | 42 ms | 754 ms | 1,621 ms |

Totals use the Instagram event timestamp through the send receipt and include verification, queue and dispatch. Phone display time is excluded. The mean was **3.215 seconds** for the three replies and **4.013 seconds** for the two model replies. This small sample is a smoke test. It cannot establish sustained latency.

## Simultaneous private DMs

Both local runs admitted and verified the encrypted payloads of all 10,000 signed events. Each run replayed 100 events before processing and checked the recipient, source and provider receipt of every send. The harness used a private PostgreSQL cluster, three simulated warm instances and the actual worker loop. It injected 1,200 ms of inference and 850 ms of Instagram delay, with no live model, paid-call admission, cloud autoscaling or Instagram traffic. The production worker ceiling is 30 with up to 12 on each instance. The harness split these workers evenly across instances.

| Local workers | Matched replies | Expired | Median reply | p95 reply | Last reply |
|---|---:|---:|---:|---:|---:|
| 30 (3 × 10) | 7,204 | 2,796 | 151.745 s | 286.374 s | 301.436 s |
| 48 (3 × 16) | 10,000 | 0 | 133.618 s | 248.370 s | 261.905 s |

At 30 workers, 2,766 requests expired before processing and another 30 expired during inference. The age check happens before sending, so a receipt can arrive after five minutes. Latencies cover answered requests only. Neither run produced duplicate receipts, failed provider calls or held text sends. The 48-worker run suppressed 9,959 typing actions to preserve reply capacity.

The 48-worker run processed about 38 turns per second overall. It still left half the users waiting over two minutes, and the live model test only demonstrated 12 turns per second. Keep production at 30 until a protected deployed test verifies the higher throughput and database connection budget. To reproduce, run `node --import tsx scripts/hugo-load.mjs 10000 30 1200 850 --worker-overload` and repeat with 48 in place of 30. This command reports missing replies as an overload measurement. Inspect the count of matched receipts even if the process exits successfully.

## Launch criteria

For 10,000 simultaneous requests needing one inference each, the five-minute age limit requires **more than 33.3 completed turns per second** with room for ingress, retries and final delivery. Twelve per second would take about 13 minutes 53 seconds. A response time near three seconds under steady traffic is a separate target. The worker recovery test averaged 3.335 seconds, and it used fixed downstream delays.

The limiting factor changes with traffic. Ten thousand plan decisions at the earlier measured price would cost about $145.50 in model charges alone. With the tested mixed prompts the estimate is $4.36. Neither figure covers ongoing daily usage. Use each provider's actual remaining balance, daily token quota and configured application ceiling to size a rollout. Do not pool balances between providers.

The [draft capacity request](provider-request.md) is ready for review and has not been sent. Keep group volume within the lower of the dashboard limits and actual observed capacity. Confirm continuous service beyond the trial and obtain provider guidance on supported volume first. A higher dashboard setting alone cannot establish Instagram permission or capacity. For the 10,000 simultaneous target, demonstrate the full burst with the deployed settings, including automatically started workers, representative real-model demand and actual provider budgets. Stop expansion on duplicate or lost deliveries, enforcement alerts, expired requests or increasing queue age.

Use `npm run qa` for the regression suite. Set a dedicated local `TEST_DATABASE_URL` ending in `_test` for `HUGO_PRESSURE_REALTIME=1 node --env-file-if-exists=.env.local --import tsx --test tests/worker-pressure.db.ts`. The paid staging option is `--paid-synthetic --sustained --mixed`. It is operator-only, separate from QA. Never promote a model probe or disposable load deployment.

# Private DM burst through stored reply receipts

**With 2,116 ms of model delay and 1,414 ms of send delay, 990 of 10,000 private questions received a reply.** All 10,000 signed requests were acknowledged and persisted in the [real-time overload test](full-10000-overload.jsonl). The p95 webhook response time was 1.93 seconds. Fast acknowledgement did not guarantee a reply.

## What happened at five minutes

| Outcome | Count |
| --- | ---: |
| Matching stored reply receipts | 990 |
| Consumed after the five-minute age limit, without an answer | 9,004 |
| Inference in progress at the cutoff, consumed without a reply | 6 |
| Still queued at the end | 0 |

The [per-second database snapshots](full-10000-overload-boundary.jsonl) show 984 stored replies, six sends underway and six model calls in progress at 300.02 seconds. At 302 seconds the six sends had completed, and the six late model calls had left the queue without a delivery or processing mark. Those six distinct events had been claimed in the last three seconds before the cutoff, consistent with the final age check in [message processing](../../../src/server/process.ts). The log records these separately as `other_consumed` because they lack the processing mark needed to classify them as expired before model work.

The test used twelve workers and took 320.21 seconds including cleanup of aged messages in the queue. It recorded 996 model calls, a peak of 12 simulated sends in a rolling second, zero local provider holds or provider errors, and zero event retries. Among the 990 answered questions, median latency was 154.56 seconds and p95 was 286.65 seconds. **9,010 questions went unanswered.** Increasing the send ceiling alone would not resolve this backlog.

## Integrity checks with fast providers

With simulated provider delays of just 5 ms and 2 ms, all 10,000 distinct private DMs received a matching stored reply in each run. The benchmark recorded 100 intentional replays before processing and another 100 afterwards in each run, without duplicate model or send calls. All runs used 12 workers, and all measured peaks stayed within 90 ordinary sends per rolling second.

| Application test | Stored receipts | Total elapsed | Median / p95 to simulated receipt | Reply service rate |
| --- | ---: | ---: | ---: | ---: |
| [Initial run](full-10000.jsonl) | 10,000 | 164.43 s | 94.04 s / 158.51 s | 61.69/s |
| [Revised query with concurrent QA](full-10000-indexed.jsonl) | 10,000 | 158.90 s | 98.06 s / 152.40 s | 68.64/s |
| [Revised query repeat](full-10000-repeat.jsonl) | 10,000 | 123.84 s | 59.76 s / 117.77 s | 82.84/s |

Webhooks in the final repeat were all initiated within 269 ms. All 10,000 were acknowledged, and the p95 webhook response time was 2.29 seconds. Competing activity on the shared host affected timings, so the observed throughput differences cannot be attributed solely to the database change.

## Queue checks

Before sending, Hugo checks for unprocessed messages and potential opt-outs. In a fresh PostgreSQL database, the earlier combined condition could cause a complete scan of the pending events table. By 7,152 sends, PostgreSQL reported [397,460,000 tuples read by sequential scans](full-10000-scans-before.jsonl) across queries on the events table. This statistic counts repeat visits to rows. The [revised query](../../../src/server/reconcile.ts) separates direct messages, identified stop candidates and recent unverified stops so PostgreSQL can look each one up using existing indexes. On the next run the same counter showed [30,000 tuples after 8,063 sends](full-10000-scans-after.jsonl) and stayed at 30,000 through completion. All 62 queue tests passed, including a regression test for both forms of the check.

## How provider delays change the result

With 2,116 ms of model delay and 1,414 ms of send delay, [all 60 requests](full-60-indexed.jsonl) completed in 18.40 seconds. The service delivered 3.27 replies per second, with a median of 11.21 seconds and p95 of 18.38 seconds. The [earlier sample](full-60-pre.jsonl) produced 60 replies in 18.06 seconds. These short runs let us estimate what twelve workers can sustain when provider calls take seconds. At 3.27 replies per second, 10,000 turns would require around 51 minutes if every turn stayed eligible. Only about 980 replies fit in five minutes at that pace. The [age probe](simultaneous-method.md) explains the existing five-minute cutoff for ordinary questions.

## Reproduce

Use Node 24 with project dependencies and PostgreSQL 17 tools on the path. Run from the repo root as a non-root user with free space in `/tmp`. Allow at least 400 MiB for the temporary cluster and system activity.

```sh
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 10000 12 5 2 --full
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 60 12 2116 1414 --full
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 10000 12 2116 1414 --overload
```

The [harness](../../../scripts/hugo-load.mjs) creates an isolated PostgreSQL instance on a private local socket. It uses synthetic account credentials, four rotating short questions, fixed responses at the `BotAI.decide` boundary, and a simulated Meta Graph endpoint. The numbers specify distinct users, worker lanes, model delay in milliseconds and Graph delay in milliseconds. No live messages, remote model requests or paid provider calls occur. Typing indicators are disabled.

## What the checks cover

1. The [burst generator](../../../scripts/hugo-simultaneous.mjs) starts every signed webhook in one JavaScript turn, before any response can complete. Each new private conversation has a distinct sender, message ID and identical timestamp. The real webhook handler persists the input before acknowledging it. The test checks every encrypted payload, message ID, timestamp, chat and recipient.
2. The [delivery runner](../../../scripts/hugo-full-delivery.mjs) replays 1% of the webhooks before processing, rounded up. In `--full` mode it replays the same sample again after delivery. It claims twelve database worker leases in three groups of four. Each group uses the application's normal six-connection data pool and independent three-connection control pool. The groups run in one process and renew leases every 30 seconds. Workers call the real preparation, admission and delivery functions.
3. The `--full` benchmark paces dispatches only. It counts in-flight sends plus the preceding second of completed sends against the 90 ordinary sends per second limit, leaving ten slots reserved for reminders. The `--overload` test runs without this extra pacing. Both modes keep the application’s 100 total and 90 ordinary limits enabled. A second check calculates the highest rolling one-second count from database timestamps. No virtual clock or time skip is used.
4. Each simulated send validates the destination and answer. The final database audit checks that every original message matches a unique stored receipt and its intended chat, with cleared reply contents and an empty queue. It checks for duplicate model or provider calls, repeated admissions, retries, rate holds, failed sends and residual leases. The database is removed after verification.

Latency starts when each signed webhook is constructed and ends when the simulated provider returns its send response. Total elapsed time includes ingress, the encrypted payload audit, replays before processing and delivery through worker release. The second replay and the final database audit happen afterwards.

In the JSON logs, `idleClaims` counts empty queue polls. A worker may briefly find no unlocked row while others are finishing. Polling again does not issue a provider request. The `remaining.retried` count tracks events that needed another preparation attempt. `rate.holds` counts local provider admission holds. `replayedBefore` and `replayedAfter` are intentionally repeated signed inputs.

The overload mode samples the queue approximately every 30 seconds and stops claiming new work after 344 seconds, allowing in-flight work to settle. During a sample, `providerCalls` counts requests started and `sent` counts committed receipts. `other_delivery` includes in-flight jobs. A consumed message counts as expired only if it has no delivery and its processing mark is more than five minutes after the message timestamp. The log separately tracks unanswered messages with earlier or missing marks, deliveries without a sent receipt, and unprocessed messages already past the age limit. An overload run can finish its audit with unanswered messages.

These runs test local application correctness, persistence and sustained delivery under specified fixture delays. They exclude production networking, cloud instance startup and autoscaling, live typing, model quality, live model throughput, provider quotas, existing threads, group chats, reminders and external actions. Production workers do not receive the benchmark’s extra dispatch pacing.

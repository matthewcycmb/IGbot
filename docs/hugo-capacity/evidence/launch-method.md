# Hugo private DM load tests

These runs measure the local application and PostgreSQL. Each user starts one new private conversation with a signed Meta webhook. The test calls Hugo’s route handler, processes the queued event, checks the outbound request and verifies that the send receipt is stored against the original message. It uses synthetic accounts, four rotating prompts, a deterministic model at the `BotAI.decide` boundary and an in-process Graph API simulation. Any attempted Unipile call or unexpected fetch fails the test.

## How to reproduce

Run from the repository root with Node 24, project dependencies and PostgreSQL 17 tools (`initdb`, `createdb`, `pg_ctl`) on the path. Use a non-root account. The [harness](../../../scripts/hugo-load.mjs) creates a private Unix socket and temporary database under `/tmp`, verifies the database identity before applying the schema and removes the cluster when finished. No service credentials or environment files are needed. The four numbers specify distinct users, concurrent loops, model delay in milliseconds and send delay in milliseconds.

```sh
node --import tsx scripts/hugo-load.mjs 100000 6 5 2
node --import tsx scripts/hugo-load.mjs 36 6 2116 1414
node --import tsx scripts/hugo-load.mjs 120 6 5 2 --restart
node --import tsx scripts/hugo-load.mjs 1000 6 5 2 --storage
node --import tsx scripts/hugo-load.mjs 120 6 2116 1414 --peak
```

## Initial runs

The initial runs used per-actor and per-chat admission, before the additional per-message `turn_key` check. The main run spans 100,000 unique senders and a single synthetic account.

| Run | Observation |
| --- | --- |
| [One turn per new user](launch-100k.jsonl) | 100,000 of 100,000 distinct senders matched, with exactly 100,000 model decisions and 100,000 stored mock receipts after 1,000 extra webhook replays. Six concurrent loops with 5 ms and 2 ms fixture delays finished in 583.31 seconds, or 171.4 users per second. Median latency was 31 ms, p95 was 70 ms and p99 was 136 ms. |
| [Slower providers](launch-delay.jsonl) | 36 of 36 matched in 21.90 seconds with 2,116 ms and 1,414 ms of injected delay. The median response took 3.60 seconds and p95 took 3.75 seconds. |
| [Crash recovery](launch-restart.jsonl) | PostgreSQL was stopped immediately after acknowledging 120 signed events and before processing any of them. All 120 recovered with synchronous commits and fsync enabled. An additional 242 webhook deliveries before and after processing produced zero duplicate model calls or sends. |
| [Storage sample](launch-storage.jsonl) | 1,000 new conversations added 4,014,080 bytes across seven measured relations including indexes, and generated 8,990,704 bytes of write-ahead log. At the same average per turn, 100,000 turns would add about 383 MiB and generate about 857 MiB of WAL. Generated WAL and retained storage are different quantities. |

Latency starts immediately before the signed request is constructed and ends when the synthetic Graph endpoint returns. Overall throughput includes verification and batch cleanup. Each batch verifies one distinct, correctly addressed response and matching receipt per user, cleared reply contents, an empty processing queue and no repeated model decisions. One in every 100 events is replayed. The script clears verified conversation records every 1,000 users to bound disk usage. The admission and provider ledgers remain in the same database across all batches.

Traffic is closed-loop. A loop waits for work and delivery before issuing another request, with a combined ceiling of 255 new users per second. The synthetic account uses the unified login setting with a configured ceiling of 300 text sends per second and 30 reserved for reminders. This is a test configuration. It does not establish an account entitlement. The run uses real time and keeps the application rate checks enabled.

## Follow-up after adding per-message admission

The current harness also counts distinct `turn_key`, actor and chat values and verifies exactly one admission per message. Three smaller runs repeated the checks on the revised code. The 100,000-user figures above come from the initial version.

- The [storage rerun](launch-final-storage.jsonl) verified 1,000 unique turns in 7.36 seconds. Relation growth was 4,136,960 bytes and generated WAL was 9,223,472 bytes. At that rate, 100,000 turns would add about 395 MiB and generate about 880 MiB of WAL.
- The [restart rerun](launch-final-restart.jsonl) recovered 120 of 120 acknowledged events with 242 additional replays. There were exactly 120 admissions, model decisions and receipts.
- The [slower-provider rerun](launch-final-delay.jsonl) verified 36 of 36 turns in 21.80 seconds, or 1.65 turns per second. The median response took 3.61 seconds and p95 took 3.65 seconds.

## Peak traffic

The [peak run](launch-peak.jsonl) used the revised per-message checks, the 100/s application ceiling and six worker loops. In this mode new signed requests arrive independently at 12/s over ten seconds. The transport includes two replays. All 120 users got a matching receipt. At simulated waits of 2.116 seconds for AI and 1.414 seconds for Graph, 102 responses took over ten seconds, the median was 31.39 seconds, p95 was 59.03 seconds and the last receipt arrived about 72 seconds after the test started. These include queueing.

The webhook acknowledgement p95 of 1.78 seconds reflects a single local six-connection application pool shared by six worker loops and ingress. Production limits each instance to four processing slots, with a separate control pool and a shared deployment ceiling of six. Do not use that acknowledgement figure as a prediction of production webhook latency.

## How to interpret the results

These measurements cover one-turn conversations and direct worker calls on a single host. They exclude the public network, serverless worker scheduling, live model performance and costs, provider authorization and throttling, group chats, sustained data retention and 100,000 simultaneous connections. The recovery run covers failure before dispatch. It cannot resolve an interrupted send where the provider may already have accepted the message.

At one turn per person per day, 100,000 daily users average 1.16 turns per second. A 10× peak needs 11.57 turns per second. With 3.53 seconds of combined provider waits, the service would need at least 41 concurrent slots at that peak, before database work, additional calls or headroom. The slower-provider run shows why the fast fixture throughput alone is insufficient to approve a launch.

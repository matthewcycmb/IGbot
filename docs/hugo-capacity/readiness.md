# Can Hugo serve 10,000 simultaneous questions?

> [Latest worker recovery, AI capacity and group limits](recovery.md) · This page records an earlier configuration.

> **Capacity update** · [See the current limits and deployed recovery tests](expansion.md). Earlier measurements below describe the previous configuration.

**Keep the rollout small.** With the deployed worker limits, Hugo stored all 10,000 simulated questions but replied to only 1,624. A signed webhook can reach the queue in seconds and still wait minutes for a reply. The current deployment uses 12 shared leases, four per instance. Live model capacity, the cloud database under write load and the lifetime of those workers remain launch constraints. The group provider needs its own qualification.

## What changed

- An Instagram text reply can release the database connection as soon as the HTTP request starts. The committed sending state protects that conversation while Hugo awaits the receipt. A verified stop still takes effect immediately. Losing a receipt never triggers another send.
- Each lease can prepare the next independent answer while delivering an earlier one. Simple greetings at the start of a private conversation and clear thank-yous after an answer skip both models. Contextual questions and active tasks retain their existing routing.
- A short local capacity hold on an ordinary private reply keeps its original due time and rechecks eligibility. This avoids competing for the much smaller history quota. Provider cooldowns, ambiguous sends and external actions retain separate safeguards.
- The monitor counts expired questions even when their event rows have left the queue. See [monitoring](../hugo-monitoring.md).
- Higher density is opt-in through `HUGO_INSTANCE_WORKERS` (default 4, maximum 48). It shares the same six data connections and three control connections per process. `HUGO_MAX_WORKERS` still limits all active leases globally. Larger settings require prior quota, pool and cost checks.

## Delivery experiment

All distinct senders arrive together. Each one sends one of four rotating text questions. The synthetic model takes 2,116 ms and the synthetic Graph call takes 1,414 ms. The local PostgreSQL cluster, signed webhook, encryption, worker claims, quota ledger and receipt checks are real application code. Each run verifies the recipient, reply and unique provider receipt for delivered messages. The harness replays 1% of requests before processing and, for full-delivery runs, again after processing.

**At the deployed 12-slot setting**, [the overload test](evidence/live-settings-10000.jsonl) acknowledged 95% of incoming webhooks within 1.96 seconds. It delivered 1,624 replies, an improvement over the [earlier 990](evidence/full-delivery.md). The other 8,376 requests reached the five-minute cutoff. The new counters recorded 8,364 expiring before processing and 12 during inference. No text send was held by the rate limiter. The final receipt arrived just past five minutes because the cutoff applies before dispatch. Latencies in the table cover answered requests only.

| Scenario | Matched receipts | Median | p95 | Last receipt |
| --- | ---: | ---: | ---: | ---: |
| [Original 12-slot loop](evidence/serial-60.jsonl) | 60/60 | 10.93 s | 18.11 s | 18.11 s |
| [Overlapping stages, 12 slots](evidence/parallel-60.jsonl) | 60/60 | 7.99 s | 12.28 s | 12.28 s |
| [Production worker limits, 12 slots](evidence/live-settings-10000.jsonl) | 1,624/10,000 | 153.53 s | 286.71 s | 300.51 s |
| [Serial stages, 128 slots](evidence/sustained-10000.jsonl) | 10,000/10,000 | 146.45 s | 273.79 s | 286.96 s |
| [Overlapping stages, 96 slots](evidence/parallel-10000.jsonl) | 10,000/10,000 | 118.22 s | 221.61 s | 231.47 s |
| [Final repeat, 96 slots](evidence/parallel-10000-final.jsonl) | 10,000/10,000 | 117.29 s | 218.10 s | 229.35 s |

The 60-question baseline used the original paced harness with typing off. Later runs enable typing and use application rate controls only. The service sheds typing actions before dropping text capacity. In the first 10,000-user attempt the harness stopped on an unexpected history read under contention. After the fix, 22 local send holds in the serial run resolved with no duplicate sends, and peak traffic stayed at 90 operations in a rolling second.

In the final repeat, 95% of the signed webhooks were acknowledged within 1.75 seconds. Half the senders still waited almost two minutes for the actual answer. The run shed 9,811 typing actions. Both 96-slot runs completed all 10,000 sends with exactly one model call per user. An intervening attempt ran out of space on the local scratch disk and was discarded. The final repeat includes fixes for consecutive capacity holds and a failed transaction commit after dispatch.

The large runs use three simulated warm instances in one Node process. They assume continuously available leases. A webhook wake currently runs up to 100 seconds, and the minute recovery job can only start a limited number of replacement workers. These tests exclude serverless scheduling gaps, cold starts, production database latency, live provider quotas, model variability, group traffic and concurrent reminders. Do not set production concurrency from these results alone.

**Why 12 slots are insufficient for this burst.** Each worker can overlap a send with one inference. At the fixture delay of 2.116 seconds, even with no other overhead, 12 workers can finish at most 1,692 inferences in five minutes. At the configured allowance of 90 ordinary operations per second, even instantaneous inference would take about 111 seconds to send 10,000 texts. Both are workload estimates. Neither is a measurement of real Instagram throughput.

## Reliability and answer checks

The final QA run passed all 131 conversation tests, 433 unit tests, 489 delivery and database tests, 49 phone and desktop browser checks, the planner replay, the production build and type checks. The replay validated the saved corpus and its checksums. It uses the same 100,000 planner cases counted below.

The offline run covered 1,060,584 scenarios across six suites. These are generated cases with overlapping patterns and simulated providers. They test behavior and invariants, including when to stay quiet, clarify a request or withhold a booking confirmation. They do not measure how often a live model gives a good answer.

| Suite | Scenarios |
| --- | ---: |
| Hugo routing, corrections and safety | 616,184 |
| Private messages and related routing | 120,000 |
| Dining | 113,400 |
| Group conversations | 110,000 |
| Planner | 100,000 |
| Merchant actions | 1,000 |

Additional checks covered 248,000 group cues, 512,000 computer-use decisions and 1,000 simulated site visits. Headless Chrome exercised navigation and table selection against fixtures. The direct-message simulator initially failed on outdated booking database mocks, elapsed test dates and a changed clarification flow. The revised checks validate the booking write sequence, expected dates, exact handoff links and questions.

The [database recovery test](evidence/restart-100.jsonl) terminated PostgreSQL after 100 acknowledgements, restarted it and verified all 100 replies despite 201 replays. This checks persistence across an interruption before dispatch. A lost receipt after dispatch remains an uncertain delivery and must never trigger a blind resend.

All 400 repeated database checks passed. Each of the four cases ran 100 times. They covered independent chats overlapping, loss of a receipt, ordered follow-ups and a stop while waiting for a send to finish.

In a live private Instagram conversation, Hugo answered a standalone animal question, kept context on a one-sentence follow-up and replied “Anytime!” to thanks. The three unique receipts took 4.75, 5.72 and 2.20 seconds from incoming timestamp to provider receipt. The last reply used no model call and took 32 ms to prepare. The rest included ingress, queueing and delivery. These timings exclude device rendering.

After the final release, a second signed-in browser check returned three visible replies, each exactly once. Hugo answered in one line, identified the animal in the next question without its name, and acknowledged a short thank-you. Both model answers used Astra. Only these private checks used real Instagram messages. The group connection passed the health and webhook checks, with group conversations tested offline.

| Live private turn | Ingress | Dispatch | Processing | Queue and checks | Send | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Standalone question | 930 ms | 112 ms | 3,710 ms | 59 ms | 820 ms | 5.631 s |
| Follow-up | 1,015 ms | 41 ms | 1,845 ms | 51 ms | 820 ms | 3.772 s |
| Thank-you | 969 ms | 71 ms | 33 ms | 47 ms | 1,088 ms | 2.208 s |

## Live model check

The [one-minute probe](evidence/parallel-ai.json) used four fixed fact questions and three variants of an agreed sports plan. Kimi passed 120/120 with p95 1.199 seconds. Astra passed 60/60 with p95 2.139 seconds. Neither returned a throttle. Combined estimated usage was $0.89. The criteria check relevant facts and structured plan fields. They cannot establish tone or correctness on arbitrary inputs.

The probe averaged 2.95 calls per second. Staying within a five-minute cutoff for 10,000 one-call questions requires over 33.3 calls per second. At this probe's mix and token sizes, 10,000 requests would cost roughly $49.44, including $48.51 of Astra usage. Check the monthly key cap against projected traffic before expanding. Real traffic, tools and context length will change the cost.

## Before expanding access

1. Agree on a reply-time goal and size the rollout by messages per second. Ten thousand people asking one question each over an hour average 2.78 questions per second. The same people sending them in one minute average 166.7 per second. Peak demand and follow-ups matter more than account count.
2. Verify sustained model capacity for the projected mix, including multi-step tasks, before increasing worker counts. Price a representative sample within the existing budget. Model-free greetings only help when those turns occur.
3. Run a staged test on the deployed database tier with synthetic accounts, simulated sends and actual serverless lifetimes. The live application role allows 30 PostgreSQL connections out of 60 server-wide. Three fully allocated worker processes alone could use 27 connections, before extra webhook instances, scheduled jobs and other traffic. Check pool wait, connection errors, age at dispatch and lease replacement across cold starts.
4. Include group traffic, opt-outs and scheduled reminders under load. Verify provider authorization and capacity separately. Pause expansion on any lost, duplicate or misdirected replies, enforcement alerts or sustained increases in queue age.

## Reproducing the local checks

Use Node 24, project dependencies, PostgreSQL tools and an isolated test database. Run the load tests one at a time with at least 400 MiB free. The load script creates and removes a private local cluster. It never loads deployed keys.

```sh
npm run qa
npm run test:dm-races
node --import tsx scripts/simulate-hugo.ts
node --import tsx scripts/simulate-direct.ts 10000
node --import tsx scripts/simulate-group-cues.ts
npm run test:dining
npm run test:completion
npm run test:bot-scale
npm run verify:bot-scale
npm run verify:100k
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 100 6 5 2 --restart
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 60 12 2116 1414 --worker-loop
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 10000 12 2116 1414 --worker-overload
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 10000 128 2116 1414 --sustained
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 10000 96 2116 1414 --worker-loop
```

Use the final receipt audit to judge delivery. Both `--overload` and `--worker-overload` measure expiry and can exit successfully with unanswered messages. Both `--sustained` and `--worker-loop` require a receipt per user. The two worker modes use the same drain function as the cloud service with injected providers. The 12-slot overload experiment uses smaller PostgreSQL write-ahead log segments and a lower checkpoint target to fit the local disk. The model check is separate and incurs paid usage.

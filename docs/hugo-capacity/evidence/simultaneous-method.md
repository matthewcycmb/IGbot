# Can 10,000 people message Hugo at once?

**Hugo accepted and persisted 10,000 messages in each of two local bursts.** Six workers handled 1.65–1.67 ordinary questions per second with 3.53 seconds of simulated provider delays. The queue lets Hugo accept messages while workers are busy. The five-minute age check limits how long these questions remain eligible for a reply.

## Results with batching for new and existing DMs

| Measurement | [New private threads](simultaneous-10000-new-batched.jsonl) | [Existing private threads](simultaneous-10000-returning-batched.jsonl) |
| --- | ---: | ---: |
| Time to initiate all 10,000 requests | 252 ms | 255 ms |
| HTTP 200 with verified persisted payload | 10,000 | 10,000 |
| HTTP 503 or pool timeouts | 0 | 0 |
| Webhook response latency, median / p95 | 1.45 s / 2.03 s | 2.30 s / 4.01 s |
| Time to process and deliver 36 mock replies | 21.86 s | 21.57 s |
| Outstanding requests after 36 sampled replies | 9,964 | 9,964 |

Before adding existing threads to the batch path, the [returning-user run](simultaneous-10000-returning.jsonl) accepted 9,726 and returned 274 HTTP 503s. Its median webhook response time was 8.76 seconds and p95 was 15.47 seconds. This scenario used the weighted buffer with a 15-second wait limit but processed existing conversations individually.

## Reproduce a private DM burst

Use Node 24, project dependencies and PostgreSQL 17 command-line tools from the repository root. Allow at least 350 MiB free under `/tmp`.

```sh
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 10000 6 2116 1414 --simultaneous
node --max-old-space-size=600 --import tsx scripts/hugo-load.mjs 10000 6 2116 1414 --returning
```

The [load harness](../../../scripts/hugo-load.mjs) creates a temporary PostgreSQL cluster accessible only through a private local socket. The [simultaneous scenario](../../../scripts/hugo-simultaneous.mjs) submits 10,000 individually signed messages with the same timestamp for distinct private accounts. It starts all requests in one JavaScript turn before any response completes. There is no pacing, retry or replay. The first command simulates brand-new users. The second seeds 10,000 existing approved private threads and inbound windows without retained message history.

1. **Ingress.** One Node process calls the Meta webhook route directly. Six application database connections use the app’s four-second checkout timeout. The test counts pool failures at checkout, measures per-request latency from construction to response and compares every accepted chat with the persisted queue. A 503 indicates the request failed on this attempt. External redelivery is outside the test.
2. **Service sample.** After taking a queue snapshot, two allocations claim four and two worker leases. The test processes 36 ordinary private questions using the application’s processing and delivery code. The deterministic answer takes 2,116 ms and the simulated Graph response takes 1,414 ms. The harness checks distinct admissions, recipient, content, receipt and remaining backlog. The sample includes six waves of work. No live providers, typing calls or usage charges are involved.
3. **Message age.** After finishing real-time measurements, the test sets the JavaScript clock to 301 seconds after the original message timestamp. It processes one more queued question, verifies exactly one event leaves the queue, and checks for a new model decision or delivery. It restores the clock and removes the temporary database.

## Baseline before ingress batching

| Measurement | [Run 1](simultaneous-10000.jsonl) | [Run 2](simultaneous-10000-repeat.jsonl) |
| --- | ---: | ---: |
| Time to initiate all 10,000 requests | 264 ms | 261 ms |
| HTTP 200 and confirmed queued | 6,183 | 2,965 |
| HTTP 503 | 3,817 | 7,035 |
| Pool checkout timeouts | 3,817 | 7,035 |
| Latency over all responses, median / p95 | 4.34 s / 5.00 s | 4.94 s / 5.22 s |
| Latency over accepted responses, median / p95 | 3.38 s / 4.83 s | 3.82 s / 4.96 s |
| Time to process and deliver 36 mock replies | 21.55 s | 21.56 s |
| Pending after service sample | 6,147 | 2,929 |
| Extra replies for the question aged 301 seconds | 0 | 0 |

Both runs used a shared development machine with competing processes. Local query throughput varied considerably. The number of pool checkout failures exactly matched each run’s 503 count. Every HTTP 200 had a unique matching event in the durable queue. The timeouts can exceed four seconds as observed by a caller because a request performs other work and can check out a connection more than once.

## New conversations after batching

The [ingress handler](../../../src/server/meta-ingress.ts) batches distinct new conversations before awaiting a database checkout. It acknowledges accepted requests after persistence. The harness now decrypts every queued test message to check its sender, recipient, chat, message ID, text and timestamp.

| First-message burst | [Batched](simultaneous-10000-batched.jsonl) | [Repeat](simultaneous-10000-batched-repeat.jsonl) | [With weighted buffer and timeout](simultaneous-10000-final.jsonl) |
| --- | ---: | ---: | ---: |
| HTTP 200, persisted and verified | 10,000 | 10,000 | 10,000 |
| HTTP 503 or pool timeouts | 0 | 0 | 0 |
| Latency over all responses, median / p95 | 1.50 s / 2.01 s | 1.17 s / 1.57 s | 1.20 s / 1.59 s |
| Time to process and deliver 36 mock replies | 21.52 s | 21.48 s | 21.50 s |
| Pending after service sample | 9,964 | 9,964 | 9,964 |
| Extra replies for the question aged 301 seconds | 0 | 0 | 0 |

## Implications

At 1.67 turns per second, processing 10,000 would take about 100 minutes **if** all were accepted and stayed eligible. Even with perfect admission, the sample implies only about 500 replies in five minutes at this service rate. The age probe confirmed the [ordinary message handling](../../../src/server/process.ts) consumed the older question without a model call or reply. A five-minute target across the full burst requires at least 33.34 turns per second. At 3.53 seconds in provider waits per turn, this means at least 118 concurrent processing slots before database work, overhead and headroom.

These results measure a local stress scenario. The test holds workers until all arrivals finish to isolate ingress and verify the backlog. It excludes hosted routing, cloud autoscaling, TLS, retries, real provider speed and quotas, typing indicators, group conversations and scheduled jobs. Live typing adds provider requests. Treat the service estimate as a sizing exercise and the 36 sampled replies as the only measured deliveries per run.

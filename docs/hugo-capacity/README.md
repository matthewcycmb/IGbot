# Hugo launch review, December 28, 2026

> [Latest worker recovery, AI capacity and group limits](recovery.md) · This page records an earlier configuration.

> **Capacity update** · [See the current limits and deployed recovery tests](expansion.md). Earlier measurements below describe the previous configuration.

> **Current release** · See [launch capacity and costs](launch.md), [100,000 simulated users](evidence/launch-method.md) and [group controls](controls.md). The interactive assessment, PDF and original tests below describe an earlier pilot with a shared 300-turn hourly cap. That cap has been removed.

Open [the interactive assessment](index.html) offline or read [the four-page PDF](Hugo-launch-review.pdf). The default scenario uses 100,000 returning users each creating one daily reminder. Adjust the activity and reminder shares to estimate other workloads.

## Evidence and scope

All stress runs used local PostgreSQL and synthetic callers. Fetch was disabled. No Instagram load, bookings, model requests or external messaging were used. The account figures came from a separate read-only inspection of the Unipile dashboard and aggregate production counters at 15:15 UTC. We did not change Instagram, Unipile, billing, database settings or deployed code.

| Result | Test |
| --- | --- |
| [Hourly admission](evidence/admission-results.jsonl) | The actual SQL guard for 100,000 unique actors and chat keys in one transaction. Only the admission stage is exercised. |
| [Worker and throughput](evidence/worker-results.jsonl) | 100,000 empty approved chats in the database. Each 1,000-person burst uses independent chats, immediate provider mocks, and a fresh admission ledger. The 300 reminders are future jobs created, not delivered reminders. |
| [Window boundaries](evidence/worker-caps.jsonl) | Tests admission and expiry for each guard. Also measures the provider calls consumed by new chats at saturation. |
| [Cancellation](evidence/cancel-results.jsonl) | One real reminder request followed by 299 synthetic admissions. The targeted cancellation leaves the reminder pending. A stop still works. The [follow-up test](evidence/controls-cancellations.jsonl) verifies the fix. |
| [Simultaneous reminders](evidence/burst-results.jsonl) | 1,000 seeded jobs due at once. One worker with 3,721 ms of virtual elapsed time per successful send, based on the preceding group sample. Other overhead and provider throttling are omitted. The current five-minute age guard runs unchanged. |

Repeat each scenario in a fresh process from the repo root with Node 24, project dependencies and a local PostgreSQL test database. The script verifies a local project socket and a database name ending in `_test` from `TEST_DATABASE_URL`. It uses a unique empty schema and drops only that schema on exit. Output is JSON Lines. Exact elapsed times vary.

```sh
for mode in caps admissions worker burst cancel-check; do
  node --import tsx docs/hugo-capacity/worker-bench.mjs "--$mode" || exit 1
done
```

To reproduce the targeted 361-test run with a local test configuration, keep the test database isolated. The tests use synthetic providers.

```sh
TZ=America/Vancouver node --env-file=.env.local --import tsx --test --test-concurrency=3 \
  tests/provider.test.ts tests/cloud.test.ts tests/hugo-monitor.test.ts tests/chat-reminder-request.test.ts \
  tests/ai-usage.test.ts tests/direct.db.ts tests/bot.db.ts tests/computer-budget.db.ts \
  tests/hugo-monitor.db.ts tests/recover.db.ts tests/queue.db.ts
```

## Implementation map

- [Request limits](../../src/server/hugo-safety.ts), [early rejection](../../src/server/process.ts), [browser limits](../../src/server/computer-use.ts) and [reviewed restaurant actions](../../src/server/booking-limits.ts).
- [DM discovery](../../src/server/direct.ts) and [recovery scans](../../src/server/inbox-recovery.ts) can cost extra provider reads.
- [Claim, verification, expiry and send](../../src/server/deliver.ts) use [the shared organizer lock](../../src/server/db.ts). The example delays are 637 ms for the account, 1,460 ms for the chat, 1,840 ms for history and 1,881 ms for the send. The first three overlap.
- [Provider errors and account events](../../src/provider/index.ts) and [automatic reconnection](../../src/server/recover.ts) need separate handling for enforcement and downtime. [Usage tracking](../../src/server/instagram.ts) records history and list counters only.

## Release checks

1. Confirm in writing which workflows and account types the platform permits. The linked primary sources in the report explain the public limits. Verify any special grant directly with Meta.
2. Require every accepted reminder to have a recorded outcome. Provide an explicit fallback or rejection before promising delivery. Reserve capacity for cancellations and suppress outbound work on stop, revocation and restrictions.
3. Test a full reminder lifecycle, retries, provider rate-limit windows and account locks on the authorized transport. For one request per day per user, test an illustrative tenfold peak of 12 incoming requests per second and 24 outgoing sends per second for 100,000 daily users, plus a separate synchronized 10,000-reminder minute. These targets model workload demand. They do not authorize sending live traffic.
4. Validate deletion, human handoff, operating cost controls and a rollback procedure. Verify per-route limits and AI project limits from the approved production environment before increasing traffic.

This review does not establish public permission, a guaranteed safe volume, available model throughput, a subscription purchase, or a Vercel and Supabase capacity guarantee. The app and provider constraints already prevent the proposed launch.

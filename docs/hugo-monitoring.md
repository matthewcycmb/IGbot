# Monitoring Hugo

## Public health probes

Use `GET /api/health/live` to check the web process. It returns 200 without checking dependencies.

Poll `GET /api/health/ready` independently of the worker. It returns 200 when the dedicated bot has its required configuration, PostgreSQL responds with the expected schema, the bot account is linked, active, enabled and unpaused, and the worker has a fresh heartbeat. It returns 503 otherwise. The heartbeat must be younger than 60 seconds by default. With `HUGO_CLOUD=1` it can be up to 180 seconds old to allow for scheduling delays on a one-minute cron. Both endpoints return empty, uncached responses.

A 503 can be intentional during setup, a pause or a reconnect. Keep the dashboard, authentication callbacks and webhooks available so the operator can restore service. Use liveness for process restart decisions. The readiness probe reads stored provider state. It never sends a message, calls a model or consumes Instagram history requests. An external uptime check is necessary to detect an outage that stops the scheduler itself.

## Private checks

Apply `scripts/schema.sql` in the dedicated bot database. The monitor expects the `bot_monitor_alerts` table for cross-instance warning suppression. It reads `bot_latency` when available.

Call `await runMonitor()` from `src/server/hugo-monitor.ts` in the private worker or authenticated scheduled job, preferably once per minute. Keep it outside the user reply path. The function returns a snapshot and logs warnings. `await monitorSnapshot()` reads the same data without sending or logging alerts. Only serve that view to an authenticated operator.

A trusted scheduler with the bot environment can also run the one-shot command below.

```sh
node --import tsx scripts/monitor.ts
```

The command does not load local environment files. It prints readiness and the warning count and exits nonzero on failed readiness or a monitor error. Operational warnings alone leave readiness unchanged. A worker can check its own queues, but only an independent probe can detect a completely stopped worker.

## Warning signals

| Warning                                          | What to check                                                                                                                                            |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `configuration`, `database_or_schema`            | Bot scope, required secrets, origin, database connectivity and migrations                                                                                |
| `worker_stale`                                   | Worker heartbeat and scheduled job execution                                                                                                             |
| `bot_unlinked`, `bot_disconnected`, `bot_paused` | Dedicated account selection, authorization and pause setting                                                                                             |
| `history_low`                                    | At most `HUGO_HISTORY_WARN_PERCENT` of Unipile history allowance remains, default 10%                                                                    |
| `history_blocked`                                | No history calls remain in the current window, or a provider retry deadline is active                                                                    |
| `spend_high`                                     | Vancouver calendar-day estimated AI usage reached `HUGO_AI_WARN_USD`, default 5 USD                                                                      |
| `spend_incomplete`                               | Usage recording is off or some calls have unknown prices                                                                                                 |
| `delivery_failures`                              | At least two unavailable deliveries in the past hour, accounting for at least `HUGO_FAILURE_WARN_PERCENT` of sent plus unavailable attempts, default 20% |
| `delivery_backlog`                               | A pending or sending delivery is more than 90 seconds past both its due date and any deferral                                                            |
| `inbox_expired` | An addressed question passed the five-minute limit before preparation in the past hour. Check the queue, leases and upstream delay. |
| `inference_expired` | A question reached the cutoff while the model was answering in the past hour. Check dispatch age and model latency. |
| `task_failures` | At least one task report arrived in the past hour. Open Task reports on the private operator dashboard. |
| `slow_replies`                                   | At least five reply samples in the past 15 minutes, with p95 at or above `HUGO_REPLY_WARN_MS`, default 8000 ms                                           |
| `metrics_unavailable`                            | The private aggregate query failed                                                                                                                       |
| `notification_failed`                            | The optional HTTPS notification endpoint is misconfigured or failed                                                                                      |

Delivery counts cover selected, approved, active chats since activation. Reply latency measures source timestamp to successful Instagram send response. A missing sample or expired history window means the corresponding figure is unknown. Enable `IGBOT_RECORD_USAGE=1` for aggregate cost estimates. Check the provider billing dashboard for actual charges or credits. These thresholds only notify the operator and do not enforce a spending cap.

## Locating a slow reply

Group the anonymous `bot_latency` samples by `recorded_at` to inspect one send. Each row contains milliseconds. The total `reply` includes `preparation`, `queue`, `verification` and `send`. It ends when the provider acknowledges the send. Rendering and push notifications on the recipient’s phone can take longer.

Three concurrent lookups contribute to `verification`. Compare `verify_account`, `verify_chat` and `verify_history` using the largest value. Their clocks start together, and each stops when the corresponding read completes. The remaining verification time includes local reconciliation and the final checks before sending.

The following three values break down `preparation`. Avoid adding them to the total again.

| Stage | Measurement |
| --- | --- |
| `ingress` | Instagram message timestamp to the earliest matching event receipt, including upstream delivery and server intake |
| `dispatch` | Event receipt to the start of the worker transaction |
| `processing` | Worker transaction start to the reply entering the delivery queue, including model work |

Unavailable or inconsistent boundaries are omitted. Compare a long ingress with the request timestamps for `/api/webhook` before blaming a model or changing its timeout. A normal webhook and the inbox recovery path can see the same message. Verify one successful delivery per source and check the visible chat before attempting any retry.

## Task reports

The signed-in operator can open **Task reports** to see up to 50 recent failures. Each entry gives the time, channel, failure category, suggested next step and an opaque reference. Start by checking the channel or provider at that time. Reconcile uncertain receipts and cancellations with the merchant before considering another submission.

Hugo records each failure under a `task.v1.` key in `bot_monitor_alerts`. Replays of the same operation and failure share one reference. The dashboard derives all text from fixed categories. Reports omit messages, usernames, chat IDs, URLs, provider errors and payment details. Maintenance clears reports after seven days.

Hugo only mentions reporting after PostgreSQL acknowledges an independent write. If reporting fails, the original recovery instructions remain intact. Failed sends can still appear in the dashboard even if the customer never receives a reply. The optional alert endpoint receives only the aggregate code `task_failures`.

## Optional alert delivery

Structured warning logs work without any external endpoint. Each record contains only the service name, severity and a fixed code. The shared database holds the code and its last logging time. The default repeat interval is 60 minutes per code, configurable with `HUGO_ALERT_REPEAT_MINUTES` up to 1440 minutes. If the database is unavailable, suppression lasts within each running process.

To opt in, set `HUGO_ALERT_WEBHOOK_URL` to a trusted HTTPS endpoint without embedded credentials, query string or fragment and set `HUGO_ALERT_WEBHOOK_TOKEN` to a dedicated server-side token of at least 32 characters. Validate the bearer token at the receiver. One JSON POST batches the new warning codes. The request has a two-second timeout and rejects redirects. Notification failures leave the local warnings intact and do not trigger immediate retries.

```json
{ "service": "hugo", "level": "warn", "codes": ["history_low", "slow_replies"] }
```

## Local verification

Run `node --import tsx --test tests/hugo-monitor.test.ts` for the isolated checks. With a dedicated local `TEST_DATABASE_URL` ending in `_test`, run `node --import tsx --test tests/hugo-monitor.db.ts` for real PostgreSQL checks. These tests create and drop a disposable schema, isolate the environment and mock all notifications.

# Hugo private DM and capacity verification

> [Latest worker recovery, AI capacity and group limits](recovery.md) · This page records an earlier configuration.

> **Capacity update** · [See the current limits and deployed recovery tests](expansion.md). Earlier measurements below describe the previous configuration.

December 28, 2026, 21:56 UTC

**Keep the rollout limited.** The official private DM route worked in Chrome. The Unipile group account reported disconnected. The [10,000-message test](evidence/full-delivery.md) exposed a five-minute response deadline that the deployed worker count cannot meet under a simultaneous burst.

## Incident and release

A signed branch selection produced a draft question. The Meta conversation lookup returned two rows for a single user filter, so the previous single-row parser stopped the send. Another message or a reminder could then leave the form waiting for an answer to a question nobody saw. Separately, a Unipile disconnection marked the shared organizer inactive.

- An ordinary Meta question for missing fields checks the authenticated peer, current draft, exact text and source marks locally. A submission still requires a fresh conversation read. Unified Login matches exactly one participant pair before fetching messages. No match or ambiguous matches prevent submission. A failed history check before dispatch clears the matching attempt and explains what happened.
- A check-in repeats the missing details without treating the message as a guest name. A simple check-in outside a form gets an immediate response. The ordinary per-user limit permits a bounded cooldown notice. A missing model answer triggers a short fallback.
- Only a verified, independently bound Meta channel can continue through a recorded Unipile outage. Account removal, enforcement, pauses, revoked credentials, peer changes and opt-outs still block replies. Recovery only clears the data for the channel that missed traffic. The full readiness check continues to report degraded service.
- For typed Meta DMs and approved groups, a short transaction claims encrypted work with a 75-second expiry. The model and restaurant search run after commit. A second short transaction checks claim ownership, the participant, current authorization, edits, opt-outs and thread state before queuing a result. Stale workers cannot overwrite a replacement. Voice, form, external action and provider send paths retain their separate checks and may still hold a transaction during I/O.

## Verification

The released version passed 560 unit and 469 database tests with no skips. The database tests simulated the Big Way booking flow, the failed prompt, both check-ins, an intervening reminder, submission checks and opt-out races. No real signup or booking took place.

A signed-in browser sent five private messages to the dedicated Hugo account. The browser showed one reply to each. The delivery ledger recorded five HTTP 200 sends and four successful typing actions. Durations run from the incoming Instagram timestamp to provider acceptance. The browser render time was not instrumented.

| Turn | Outcome | Seconds |
| --- | --- | ---: |
| Big Way address request | Asked for the branch | 2.491 |
| Coquitlam | Returned 2929 Barnet Hwy | 2.870 |
| Presence check | Answered immediately through local rules | 1.688 |
| Standalone question | Kimi answered | 3.685 |
| Follow-up with a pronoun | Astra used the previous subject | 6.167 |

Model counters rose by one each. The slowest turn included 0.724 s to ingress, 0.077 s to dispatch, 4.759 s in processing, 0.041 s waiting to send, 0.009 s in verification and 0.555 s in provider delivery. These samples do not establish a latency guarantee.

## Capacity and costs

Production now has 12 shared worker slots, up from six, with up to four per instance. The dedicated database role allows 30 connections, up from 20, on a 60-connection server. The database was about 14.2 MB during the check. Twelve concurrent TLS clients each completed one warm-up and five read-only checks via the transaction pooler. The 60 warm reads had a median of 48 ms and p95 of 53 ms. This checks connectivity and read latency only. No compute tier was purchased or write load applied to production.

The [synthetic provider results](evidence/model-retest.json) used the deployment settings and fixed prompts. On the first run three Astra requests returned 429 and that route stopped. A separate one-call check identified the key's spend ceiling. The original run's quota counter recognized only one provider error code. The revised script also checks the error type and key-specific spend code.

After the approved monthly hard limit change, 120 Kimi responses and 60 Astra decisions passed in 60.907 seconds. Peak concurrency was six. Kimi p95 was 1.164 seconds and Astra p95 was 3.468 seconds. Estimated spend was $0.861 for the repeat. At the same two-to-one mix, 10,000 such calls would cost about $47.82 before other tools and retries. The probe measured about three calls per second over one minute. It does not establish the maximum rate, a long-duration guarantee or production spending for all turn types.

To reproduce the paid probe, use the configured operator environment and run `node --import tsx scripts/hugo-throughput.ts --paid-synthetic`. It sends at most 180 fixed prompts with no Instagram traffic. The ordinary build skips the probe. A failing probe returns a nonzero exit status.

## Burst limit

The fast fixture delivered 10,000 of 10,000 with no duplicates in 123.84 seconds. Its simulated waits were 5 ms for AI and 2 ms for sending. With 2,116 ms and 1,414 ms waits all 10,000 signed messages entered the local database in 2.31 seconds. Only 990 received replies. Of the remainder, 9,004 expired before processing and six expired during inference. No provider throttles or duplicate sends occurred. The slow run used a real five-minute clock and had no pending jobs at cleanup.

At those waits a burst needs at least 34 completed replies per second and about 118 concurrent turns to finish in five minutes, even before accounting for database overhead. Increasing the send limit alone cannot close this gap. Test a separate send pool with bounded parallel model work, measure simultaneous writes on a staging database and rehearse overload handling before admitting a burst this large. Test groups independently after restoring the Unipile session.

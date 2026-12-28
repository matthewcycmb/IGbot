# Automatic IGbot tests

Open [the latest local report](../.local/qa/latest.html) on the Mac to see the test suites and hand-written scenarios. Open the [100,000-conversation report](../.local/qa/scale.html) to inspect any generated case by number, ID or phrase. Expand a row to see the expected and actual action on each turn, checked plan fields, and any reply the assistant produced. Both reports work offline.

## How the large replay works

The generators in `tests/scale` combine phrasings, dates, time zones, activities, locations, speakers, replies and reactions. They cover 25,000 invitations, 20,000 venue discussions, 20,000 changes, 20,000 conversations requiring silence and 15,000 group and reaction cases. Many examples share the same underlying behavior. These are synthetic examples with explicit expected outcomes. They do not provide an accuracy estimate for incoming DMs.

Each turn goes through the local planner or its shared reaction logic. Model decisions are disabled or simulated. Up to four processes run ordered batches of 250 with no API keys, database or network services. The runner compresses results to [one JSON record per conversation](../.local/qa/conversations.jsonl.gz) and reads them back against the test specifications. The audit checks IDs, turn order, actors, human text, quoted targets, reaction types, actions, reply counts and the specified plan fields. The uniqueness check ignores speaker labels, message boundaries, punctuation, emoji, case and spacing. Any duplicate transcript or failed expectation fails the run.

When the app changes, QA reuses a passing replay only if the planner, test code, dependency lockfile and Node version still match and both saved file hashes agree. Run `npm run test:100k` to force a fresh replay. The [summary](../.local/qa/scale.json) records the source version, file hashes, timing and results by group. The watcher marks checks it defers for low disk space as failed and retries once 350 MiB is available.

## Group conversation checks

Run `node --import tsx scripts/simulate-group-cues.ts` for a separate offline check of names, tags and planning questions. It varies food, time, place and activity questions across 8,000 exchanges. It checks what happens if the group stays quiet, somebody says “idk”, the question changes or an answer appears only in the provider’s live message list. The 248,000 checks reuse those exchanges. They measure routing behavior, not the quality of generated suggestions.

The integration tests in `tests/bot.db.ts` use a separate test database. They check the scheduled times, swipe replies, concurrent workers, cancellation while waiting for the model, the per-group cooldown and the final check before sending. Run them with `npm run test:db`.

## What runs automatically

The macOS login agent `local.igbot.qa` checks for source changes once a minute while you are logged in. It includes the app, planner, worker, scripts, tests, public assets, package manifests, and build configuration. It also sees uncommitted changes. A run takes a snapshot of the checkout. Changes during the run are picked up on the next check. When there are no changes it skips the suite. A sleeping Mac catches up when awake.

An hourly Codex task checks the report, investigates regressions, and can make local repairs and add coverage. Those repairs need a passing rerun. The task leaves live services and deployments alone. It needs access to this workspace. The recurring suite uses synthetic messages, test database schemas, and simulated Instagram, Google and model responses. It makes no paid model requests.

## What the results mean

- **Conversation scenarios** replay each message through the planner. They check invitations, dates, time zones, ambiguous answers, individual and group chats, cancellation, rescheduling, approval, and meeting places. Silent turns must stay silent without changing stored plans. The coverage test rejects duplicate conversations and fewer than 100 cases.
- **Unit and database tests** exercise the model response parser, webhook handling, participant identity, actual reaction state transitions, retries, reminders, and calendar updates. The real test database name must end in `_test`. Each suite uses a new schema. The database server has to be running.
- **Build and browser tests** compile a fresh temporary copy of the app and open it in headless Chromium with mobile and desktop screen sizes. The test site binds to port 3176. The live sites keep their build folders.
- **Limits** include upstream service changes, phone notifications, Instagram account challenges, and what the native app actually renders. Test failures and stale reports are visible in `.local/qa/latest.json` and `.local/qa/watch.log`. A passing run describes the tested source version, not a guarantee about every possible DM or a deployment receipt.

## Controls

| Command | Effect |
| --- | --- |
| `npm run test:100k` | Generate, run and audit all 100,000 cases and rebuild the offline report. |
| `npm run verify:100k` | Recheck the stored transcripts against current expectations and reject stale or damaged reports. |
| `npm run test:sim` | Replay just the synthetic conversations in the terminal. |
| `npm run qa` | Run all checks immediately and rebuild the local report. |
| `npm run qa:changed` | Run only if the source version changed. |
| `npm run qa:watch` | Install or reload the local login agent on this Mac. |
| `npm run qa:unwatch` | Stop and remove the local login agent. The hourly Codex task has separate controls. |

Use `tests/sim/catalog.ts` to register a new suite. A scenario names the user intent and supplies expected behavior independently of the implementation. Add a regression that reproduces the issue before changing code. Preserve cases where the assistant must stay quiet. If an intended feature changes, update the documented expectation alongside the feature.

## Comparing AI costs

The optional command `node --env-file=.env.local --import tsx scripts/compare-detection.ts --with-model` makes billable API calls using fictional conversations only. It compares an initial confirmation decision from the hybrid planner with an AI decision after every turn. Add `--hybrid-only` to evaluate just the planner after a change. Outputs are in `.local/qa/comparison.json` and `.local/qa/hybrid-retest.json`. The answers are scored against human-readable labels. Cost comparisons use the API's reported tokens, and exclude Instagram provider charges. Keep fresh examples separate from cases used to tune the system.


## Dedicated Instagram assistant

- `npm run test:bot-scale` replays 110,000 additional synthetic group scenarios, including 25,000 invitations each with four different outcomes. The last 10,000 scenarios check quoted pin requests, destination links, missing fields, privacy and timing. These are local rule checks. The script uses fixed parsed fields for travel and shopping, with no model, social network or merchant requests. It writes compressed transcripts under `.local/qa/bot/`. A transcript preserves the sequence of texts and reactions, with the scenario number identifying the generator case.
- `npm run verify:bot-scale` reopens the archive and checks case uniqueness, reminder output, the absence of em dashes and turn totals. The separate `test:100k` suite tests the existing planner.
- `node --import tsx scripts/simulate-direct.ts` exercises private conversations offline with fixed model outputs. The PostgreSQL integration tests cover membership, timestamp checks, duplicate webhooks and changes to a conversation.
- `npm run check:chat-voice` and `npm run check:chat-voice -- --extra` use synthetic chat prompts. The live model checks are billable. Some questions have deterministic answers. These tests calibrate behavior and catch regressions without updating any model weights.
- `npm run check:voice-notes` uses macOS speech synthesis and five short fictional clips to check real transcription. It uses local audio in place of the Unipile download. It does not record the microphone. The transcription requests are billable.

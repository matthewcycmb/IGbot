# IGbot connected services and live checks

December 27, 2026, Vancouver. This report covers the dedicated Instagram profile. The personal organizer kept its existing service and Google settings.

## What worked on Instagram

Five messages from the authorized tester in the approved group each received one initial reply. The Google task request also received one completion message after private approval. The times below come from Instagram provider timestamps. They include delivery.

| Test | First reply | Observed result |
| --- | ---: | --- |
| Food ideas | 6.975 s | Three alternatives, short reasons and a favorite |
| Add a checklist item | 3.705 s | Created one group item with a 24-hour lifetime |
| Complete that item | 4.296 s | Removed the test item |
| Regular rummy for three beginners | 5.281 s | Explained which pile to draw from, examples of matching cards, how to end a turn and how to win |
| Create a Google task | 4.707 s | Asked for private review. Confirmed the write after approval. |

Median time to the first reply was 4.707 seconds. Five messages provide a sample, not a service guarantee. The previous artificial pause is gone. For an unanswered group question, friends still get 45 seconds to reply or about three seconds after a clear “idk”.

## Real services

The scoped Composio project key and three private account references are in the Mac operator’s private profile. The bot checked the owner and active status of each account. Read-only checks through Composio succeeded for all three Google services. The operator dashboard picked up the new connections while running.

* **Google Tasks** had zero matching test tasks before private approval and exactly one afterward. The bot confirmed it in Instagram. The test task was removed and a second check found zero matches.
* **Google Calendar** accepted one private, one-minute test event with no guests. A read-back verified the event ID and privacy. The event was then deleted.
* **Gmail** saved one test draft addressed to a reserved invalid domain. A read-back verified the draft label and matching message ID. The draft was then deleted. No message was sent.

Calendar and Gmail used the live connector directly. Their Instagram approval flows used synthetic accounts and mocked network responses. The pilot supports operator-reviewed group proposals. A DM cannot use the operator's Google accounts. Managed Google permissions can be broader than the bot’s three commands. Review grants in Google and revoke any no longer needed.

[Composio’s catalog](https://docs.composio.dev/toolkits) includes many other services. The [additional app adapter](catalog-tools.md) needs a connected account, a specific allowed tool and a configured command. No extra aliases were enabled. [OpenTable on Composio](https://docs.composio.dev/toolkits/open_table) uses server-to-server OAuth. Booking still needs [partner credentials and verified restaurant settings](action-providers.md). Flight, shopping and stay checks verified request handling with synthetic data. No real reservation, flight, order or payment was made.

## Earlier Luna benchmark

The dedicated bot has since moved to GPT-6.3 Astra. See the [new model and live test results](astra-pilot.md).

The two live Instagram model calls used GPT-6 Luna. Estimated total was US$0.000326995, averaging about US$0.0001635 each. The checklist and Google task commands used local parsing. The dashboard counts usage by day, model and purpose without retaining the prompts in the usage table.

Eight synthetic decisions in the final run averaged US$0.0000557 with 8,166 cached input tokens across those calls. Median decision time was 797 ms. The final live search returned two cited restaurant options in 8.911 s and cost an estimated US$0.03233, including three web searches. An earlier lookup returned only one verifiable option and disclosed that shortage. Source coverage and timing vary.

Estimates use reported token counts, prompt caching and billable web search counts with the [model rates](https://developers.openai.com/api/docs/models/gpt-6-luna) and [tool rates](https://developers.openai.com/api/docs/pricing). They exclude transcription, Unipile, Composio and other fees. Compare with the provider invoices for billed amounts.

## Verification and limitations

* 489 tests passed, including 131 conversation checks, 189 unit tests and 169 database and delivery checks. The automated production build and all 41 browser checks passed. The staged dedicated build also passed its nine browser checks.
* 110,000 distinct offline conversation simulations covered 425,000 incoming turns. All replay assertions passed. Another 248,000 checks covered routing under silence, uncertainty, edits, competing replies, stale questions and explicit requests.
* 52 live-model voice checks and 11 assistant checks passed. The six action interpretations covered a table, a flight, a stay and its follow-up, a product request and an unrelated question.
* Earlier prompts repeated a food example and sometimes confused a time calculation with a confirmed action. The revised prompts favor concrete choices and separate provider confirmations. Calendar parsing now rejects past weekdays, conflicting dates and ambiguous numeric dates. Editing a Gmail recipient clears the review checkbox.
* These checks do not train model weights or establish perfect accuracy in unseen conversations. See [research on Instinct](instinct-tech.md) and [prior DM, voice and pin checks](bot-pilot-results.md).

To repeat the offline bot checks, run `npm run test:bot-scale`, `npm run verify:bot-scale` and `node --import tsx scripts/simulate-group-cues.ts`. The model benchmark `node --env-file=.env.local --import tsx scripts/check-assistant.ts` uses synthetic conversations and incurs API charges. Live Google and Instagram writes are excluded from these commands.

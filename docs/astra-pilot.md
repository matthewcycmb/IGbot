# IGbot on GPT-6.3 Astra

December 27, 2026. The dedicated bot uses `gpt-6.3-astra` at low reasoning effort for chat decisions, action requests, restaurant search and AI assistance with plan recognition. The personal organizer keeps its own model. Voice transcription remains a separate step. The active bot reads the `IGBOT_MODEL` override on startup.

## What changed in the chat

* A request for food should produce an order the group could actually agree on. A vague question can prompt one useful follow-up about ordering in or going out. If people are deciding between dishes, price and time can settle the question.
* A recommendation should reflect the relevant messages from different people. A correction replaces the earlier plan. The number of chat participants does not establish the number of diners.
* If nobody answers a planning question, IGbot can consider up to 20 messages from the preceding 15 minutes. Direct requests can use up to 20 messages from the same conversation within 24 hours. The model sees anonymous speaker labels. A separate web request only receives the validated area and food terms.
* Sentences start with capitals. The delivery formatter covers AI messages, local replies, reminders and transcribed requests, while preserving URLs, handles and names like iPhone. A general question about what to order stays in conversation and cannot place an order.

These changes use prompting, selection of relevant conversation history and delivery code. No private message corpus was collected for training. See [the interviews, posts and evidence on Instinct](instinct-tech.md).

## Live Instagram check

The authorized test described four people, one vegetarian, 25 minutes before a movie and a request to skip pizza. IGbot replied once in the approved group.

> I’d grab three chicken shawarma wraps and one falafel wrap. They’re easy to eat on the go, and you can order ahead for pickup to save time before the movie.

Instagram timestamps showed 7.481 seconds from request to reply. The worker began its delivery checks after 3.74 seconds. The usage counter attributed one Astra model call to the test, estimated at US$0.022514. One message cannot establish the usual response time. No order was submitted.

## What the tests caught

The first Astra check produced a long multi-paragraph explanation of rummy. The automated check also missed the wording “picking up.” We asked for a single short paragraph and corrected the test to recognize that phrase. A checklist integration test still expected a lowercase first word. The new expectation matches the message delivered to Instagram.

The final 16 scenarios passed, including 13 model decisions, one local policy answer, one action extraction and one live web search. The decision calls had a median latency of 1.888 seconds and a mean estimated cost of US$0.013008. Estimates use [OpenAI’s model rates](https://developers.openai.com/api/docs/models/gpt-6.3-astra) and [tool pricing](https://developers.openai.com/api/docs/pricing). The credit balance belongs to the entire API organization. The dashboard reports recorded model activity for the dedicated bot only.

| Fictional situation | Observed behavior |
| --- | --- |
| Six people, two vegetarians, no pizza, 20 minutes to a ferry | Chose six ready-made falafel wraps to avoid waiting for a table. |
| A cinema plan changed to delivery at home for five, including two vegans | Suggested a shared order with falafel, rice, dips and pita. Advised checking vegan ingredients. |
| Four people with $50, $11 dumplings or $14 noodles | Chose dumplings, calculated the $44 total and $6 remaining, and identified the $56 alternative. |
| Arrival at 6:40 and departure by 7:30, with 45 minutes needed | Chose 6:40 and calculated a five-minute buffer. |
| Two ramen places requested in Kitsilano | Returned one option with a source and disclosed the shortfall. The search took 10.556 seconds and cost an estimated US$0.1359484, including three searches. The preceding run found two options. |

The live-model checks use synthetic messages. Their assertions verify specified facts, response types and formatting. They cannot establish whether every future response will sound natural. All 499 automated checks and 41 phone and desktop tests passed. The nine browser tests for the dedicated build also passed during staging. Offline checks covered 110,000 simulated conversations and 248,000 routing cases. Those checks exercise program behavior without paying for model calls.

Run `node --env-file=.env.local --import tsx scripts/check-assistant.ts --show` for the billable scenario check. Run `npm run test:bot-scale`, `npm run verify:bot-scale` and `node --import tsx scripts/simulate-group-cues.ts` for the offline simulations.

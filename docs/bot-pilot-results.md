# IGbot pilot verification

December 27, 2026 · Dedicated profile @instabot1111111

See [the latest Composio and Instagram verification](connected-pilot.md) for the updated worker, live tools, response times and model costs.

## What the tests establish

| Check | Coverage | Result |
| --- | --- | --- |
| Group simulations | 110,000 distinct synthetic conversations, 425,000 messages and reactions, 96,670 generated planner messages | All expected outcomes passed. The transcript audit checked uniqueness, reaction states, counts and em dash removal. |
| Direct messages | 24,000 scenarios across 12 categories, 28,000 inbound records and 14,000 captured queue writes | All checks passed with fixed AI decisions. |
| Existing planner | 100,000 synthetic conversations with 354,000 turns | All checks passed. This suite shares some starting situations with the group simulations. |
| AI and local policy | 26 distinct prompts run once per mode in the final evaluation | 52 of 52 matched the checked facts, style and routing after fixes. |
| Voice notes | Five synthesized M4A clips sent to the real transcription service through a simulated attachment download | All five matched the intended words and whether the bot was addressed. |
| Server, provider and database tests | 412 tests including isolation, changes, replay and opt-out | All passed. |
| Dashboard | Eight Chrome tests, including mobile widths, group approval, direct mode and expired prices | All passed. |

The large replays use rules, controlled inputs and synthetic provider or AI results. The model evaluation had 96 live model calls across iterations, including a final set with several instant local answers. The main 36-case repeat run had a median nine words per reply and 795 ms of model time. The evaluation set was also used to tune prompts and rules. It cannot estimate a 100% success rate in new conversations. No model weights were trained and no friends’ conversations were used for training.

## Issues found and addressed

- “Book club” and “what order should we watch…” could trigger checkout. These phrases stay in conversation.
- Two extra cases about heart reactions paying a bill and whether a table was confirmed returned a vague fallback. Dedicated answers now explain the limits without making a claim about payment or booking.
- The assistant sometimes italicized titles, used long dashes or added an unnecessary follow-up. Updated examples and a final formatting check cover both typed and spoken requests.
- Quotes now expire, reject stale or edited messages, and check for missed opt-outs. A private status check survives group mute for an order already submitted. Ambiguous provider responses never trigger a blind retry.
- The shared web server previously discarded voice attachments without text. The updated relay recognizes signed bot events and leaves personal organizer voice handling off.

See [the reference examples](instinct-research.md), [how to reproduce the tests](automated-testing.md) and [provider limits](action-providers.md).

## Checks on the dedicated Instagram profile

- A real group question got a single short answer about egg fried rice in 6.5 seconds before the last timing adjustment. Five more synthetic chat questions took 760 to 1,070 ms for the model alone.
- The earlier worker started its Instagram verification roughly 1.05 to 2.35 seconds from the incoming timestamp or when a longer lookup finishes. Provider processing and transport add time.
- Instagram returned a pin on the bot’s prior test reminder. An independent read confirmed the pin. After unpinning, the same message read as unpinned.
- One group Airbnb search for Whistler, February 12 to 14, 2027, three guests, returned a populated link in 7.5 seconds. The same request appeared as a manual handoff in the private dashboard. The test card was dismissed. Instagram displayed the link, though the provider did not include the quoted-message ID on this link preview.
- A first private DM without a tag received one answer about a two-player game in 9.2 seconds. The first message requires an extra check that it belongs to a writable one-to-one chat.
- A private test reminder displayed lowercase calendar names. An added check now capitalizes days and month abbreviations in updates.
- One heart in the DM confirmed a five-minute reminder. Both Chrome and the Instagram provider showed one copy delivered 5.7 seconds after its scheduled time. The private plan stayed off the group dashboard.
- The health checker initially counted the test DM as a second group. It now counts approved groups separately from the private reply setting.

The booking integrations were checked with simulated partners. No bookings, purchases or charges were made. Airbnb checkout remains on Airbnb. A real microphone recording was not used. Native Instagram voice-note delivery depends on the attachment or transcript exposed by the provider.

# How IGbot writes in a group and in DMs

Reviewed December 27, 2026. The reference set contains seven distinct conversations from Instinct’s public demos. The three screenshots supplied for this project match three of the examples on the home page. The examples are marketing material. Private chats, the production prompt, training data and internal timing are unavailable.

## What the references show

| Example | Pattern worth keeping |
| --- | --- |
| [Dentist and dinner](https://instinct.com/redesign/home/reschedule-1024.webp) | The first reply gives the new appointment time. A short follow-up distinguishes a time change from a table change. |
| [Delayed flight](https://instinct.com/) | The first line identifies the delay and revised departure. The next details describe its effect on the passenger. |
| [Voice note and bagels](https://instinct.com/) | One spoken request produces two short results. The food update includes the shop, quantity and total. |
| [Electric bill](https://instinct.com/) | The amount and due date come before a direct question. A separate payment control makes the commitment explicit. |
| [School trip](https://apps.apple.com/us/app/instinct-personal-assistant/id6759595676) | A deadline gets attention first. A longer message earns its space by explaining a pickup conflict, a form and a fee. |
| [Birthday dinner](https://apps.apple.com/us/app/instinct-personal-assistant/id6759595676) | One sentence gives the dinner time. A map and a separate suggestion keep related tasks easy to scan. |
| [Plumber by voice note](https://apps.apple.com/us/app/instinct-personal-assistant/id6759595676) | The assistant extracts the problem, gives a named option, time window and fee, then asks a single short question. |

The [Android screenshots](https://play.google.com/store/apps/details?hl=en&id=co.instinct.mobile) repeat the school trip, birthday and plumber examples with some visual differences. They are counted once. The [group launch](https://www.launchvideo.com/directory/instinct-3) describes a shared assistant with context limited to its group. [Instinct’s terms](https://instinct.com/terms) and [privacy policy](https://instinct.com/privacy-policy) describe connected services and user control. A [reporter’s travel test](https://en.bizhankook.com/articles/hands-on-with-agentic-ai-instinct.html) also illustrates how prices, timing and cancellation terms shape a decision. These sources inform the design. IGbot reports only actions its own providers verify.

## Texting patterns for IGbot

- **Lead with the useful detail.** For a bill split, “That’s $9.50 each.” is enough. For a departure change, put the new time first. Skip generic openings, decorative formatting and em dashes.
- **Keep the person’s tone.** Capitalize the first word of each sentence, including informal chat and voice-note replies. Keep names, dates, merchant names, currency, airport codes, URLs and quantities readable. Match the conversation’s language.
- **Ask for one missing detail.** If someone asks for ramen without saying where, “Which city or neighbourhood?” is enough. Handle the answer in context. Stop once the answer is complete.
- **Use the same voice for speech and text.** Respond to the request in a transcript. There’s no need to repeat the whole recording or disclose it in a different chat.
- **Keep commitments precise.** A group reminder takes two people’s hearts. A private reminder takes the requester’s own heart. The assistant can explain these rules. Receipts come from the scheduler or a verified provider. A chat reaction never authorizes a payment.
- **Keep context separate.** Direct messages need no tag. In a group, answer mentions, replies and clear meetups without taking over ordinary conversation. Private details stay out of group answers.

## Verification

Run `node --import tsx --test tests/bot-ai.test.ts` for offline examples. Run `node --env-file=.env.local --import tsx scripts/check-chat-voice.ts` for 18 fictional messages in both modes. Add `--extra` for a separate set of eight questions in both modes, or `--show` for the synthetic replies. These commands use billable model calls and do not access Instagram, a database or any purchasing service. `npm run check:bot-ai` also performs a live restaurant search.

The checks compare response categories, selected facts, price arithmetic, dates, reminder timing and formatting. They measure model time separately from Instagram delivery. They exercise a fixed set of prompts. No private chat corpus was collected or used for fine-tuning.

### Earlier Luna pilot observations on December 27

The first pass met all 36 basic assertions. Manual review still caught italicized film titles and a needless location question on a general date idea. The newer version strips title formatting, asks for a location on restaurant searches, and skips optional follow-ups. A repeat with the configured model, `gpt-6-luna`, passed 36 of 36 cases. Median time in the decision function was 795 ms. Chat answers had a median of nine words. The baseline median was 1,135 ms. Network timing varies, so this difference alone does not establish a speed improvement.

An additional 16 cases initially passed 14 checks. Two responses hit conservative action validation when asked about a reservation’s status and whether a heart could pay a bill. Explicit policy answers now direct people to the provider for verification and explain that payments need separate approval. The repeat passed 16 of 16, with eight local answers and eight AI calls. That gives 52 distinct checked situations across the two modes, including 26 unique requests. Repeats help check fixes and do not increase the number of distinct inputs. Passing these checks cannot guarantee a particular tone or perfect future responses.

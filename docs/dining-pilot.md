# Restaurant and reservation checks

December 27, 2026. The dedicated Instagram account uses GPT-6.3 Astra. Only the bot worker and bot dashboard were restarted.

## What friends can do

Ask IGbot what to eat and give a neighbourhood, group size and constraints. In a DM, skip the name. The bot can use a recently shared group location. When the area is missing, it asks for one. No GPS or Instagram device coordinates are available to this workflow. A question about cooking or comparing options stays conversational.

The default search asks for two places and keeps only cited results. In supported Vancouver districts, it also checks restaurant names and addresses when the [city licence list](https://opendata.vancouver.ca/explore/assets/business-licences/) is available. This can omit new venues, trading names or addresses the city lists differently. In other areas and during city data outages, only web results are checked. Menus, pickup estimates and opening hours can change.

Swipe to reply to a suggestion with “Book the first one for four this Friday at 7pm.” The branch stays attached to the booking request. An ambiguous selection needs a name and area. If the restaurant is unavailable for direct booking, the bot sends a link to finish. In an approved group, the requester can reply to that link with “Draft the reservation email”. The account owner provides the recipient privately and reviews the text before saving a Gmail draft. A draft stays unsent.

## What was tested

| Check | Observed result |
| --- | --- |
| Approved Instagram group | One movie-night question, one matching provider receipt and one visible answer in Chrome. The reply took about 20 seconds and the model and search estimate was US$0.146. |
| Menu and address | The [menu for Donair Dude at 3209 West Broadway](https://order.online/en-CA/store/DonairDude-88483) listed both chicken donair and falafel pita wraps. A separate comparison rejected the other West Broadway address for Kitsilano. |
| Synthetic smoke check | 17 of 17 scenarios passed. The run made 12 model calls including two live restaurant lookups. Estimated total US$0.395. The model extracted the exact branch, date, time and headcount from a follow-up. No merchant submission. |
| Dining simulations | 112,920 cases, 113,760 messages. Offline search responses tested routing, bounded inputs, dietary constraints, location, citations and follow-ups. |
| Group and DM simulations | 110,000 simulated group conversations and 24,000 simulated DM cases passed. The DM run used mocked model decisions. |
| Automated tests | 520 unit, conversation and database checks passed. All 42 phone and desktop browser checks passed, including the ten bot dashboard tests. |
| Browser submission | A real isolated Chrome session used a simulated restaurant. Quotes submitted nothing. Changed terms, time, diner count, destination and additional payment fields blocked submission. A mismatched receipt stayed unconfirmed. |

One early test confused a corrected vegetarian count with the party size. The regression now keeps six diners, two vegetarian meals and the ferry deadline. Another test caught a stale DM test adapter reading the wrong SQL parameter. The corrected simulation checks the three actual queue parameters. These checks do not establish perfect accuracy on new conversations.

## What remains disconnected

The live dashboard reports no active table provider. [OpenTable](https://docs.opentable.com/) requires booking partner credentials, verified venues and consenting diner details. Alternatively, a restaurant can authorize a [compatible first-party form](browser-tables.md). The browser connector handles specified no-fee forms in Vancouver time. It has no access to a user's existing Chrome profile. A private review and matching merchant confirmation are required. The Instagram test made no reservation, order, payment or external email.

Contains information licensed under the [Open Government Licence – Vancouver](https://opendata.vancouver.ca/pages/licence/).

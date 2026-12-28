# What Instinct has disclosed and how to apply it to IGbot

Reviewed December 27, 2026. Product demonstrations illustrate the experience. The interviews describe design decisions. Neither establishes a success rate for live bookings.

## What the public evidence supports

| Question | Evidence | Implication for IGbot |
| --- | --- | --- |
| What did they train? | [Founder Noah Shinn, 52:11 to 53:40](https://www.youtube.com/watch?v=MfE0eOAo1CI&t=3131s) describes an in-house model trained to use its tools efficiently, respect user preferences and decide when an action is allowed. He discusses reducing unnecessary reasoning and repeated clarifications. The [privacy policy](https://instinct.com/privacy-policy) also identifies third-party model providers. | Test the decision to act separately from how the bot phrases its answer. Use code for routine checks. Measure model time, webhook delay and Instagram delivery separately. |
| How do they write? | [Shinn, 2:57 to 4:50](https://www.youtube.com/watch?v=nhFOmdl9X60&t=177s) describes organizing a reply around what someone sees first on a phone. A reference number or link may get its own message for easy copying. | Put the useful detail first. When explaining a game, lead with the goal. Give an example before introducing unfamiliar terms. Give a link its own line. |
| What can an assistant do? | [Instinct](https://instinct.com/) describes using a phone and computer. Its [privacy policy](https://instinct.com/privacy-policy) lists browser interactions and Google Workspace APIs for email and calendar. [Stripe](https://stripe.com/blog/helping-personal-agents-shop-more-intelligently-and-reliably-with-link) identifies Instinct as a Link wallet user. | Separate preparing a request, approving it and executing it. The service responsible for the action must confirm success. An uncertain result needs a status check before a retry. |
| What does the group know? | The [group launch](https://www.launchvideo.com/directory/instinct-3) describes a shared assistant with access to the conversation. The [founder’s announcement](https://x.com/noahrshinn/status/2107161132192690558) describes separate authorization for private accounts and renewed permission when membership changes. | Keep each conversation separate. A group question never gives its author access to another member’s email, calendar or payment method. |
| Where does location come from? | The [privacy policy](https://instinct.com/privacy-policy) describes IP-based estimates and optional device location in Instinct’s own apps. | An Instagram webhook arrives from a service. Its network address cannot locate the person texting. Prefer a recent city or neighbourhood volunteered in the same conversation. Ask when the area is unclear. |

Instinct’s [terms](https://instinct.com/terms) allow some material to be used for training, describe an opt-out and exclude Vault material. Its [Google Workspace disclosure](https://instinct.com/privacy-policy) excludes Workspace API data from model training and evaluation. The reviewed sources leave the base checkpoint, exact provider mix, training examples, optimization procedure, production prompt and internal benchmarks undisclosed. They do not establish how much of the writing style comes from training. IGbot can use original examples, instructions and tests. Replaying synthetic conversations measures behavior and leaves model weights unchanged.

## What the training claim means

When Alex Heath asks about fine-tuning, [Shinn confirms an Instinct model at 52:34](https://www.youtube.com/watch?v=MfE0eOAo1CI&t=3154s). He describes teaching it to work with the assistant’s tools and environment. A separate [interview with David Senra](https://www.davidsenra.com/episode/noah-shinn/) covers the writing decisions behind the first few words a person reads on a phone. Neither interview identifies a training method for making the prose clear.

In [Invest Like the Best, episode 493](https://bringnoise.com/s/invest-like-the-best-with-patrick-o-shau/e/invest-like-the-best-with-patrick-o-shau-493/transcript), Shinn describes higher-level objectives such as earning trust and catching things the user overlooked (26:35 to 27:30). He also describes a separate system for catching fabricated names before an action (59:37 to 1:00:05). These are design objectives and checks. He gives no numerical reward function or training data split.

Three posts by Shinn clarify the distinction. The links point to the original X posts. The text was available through indexed public copies.

* [Detecting hallucinations](https://x.com/noahrshinn/status/2102896837522804954). Shinn describes adversarial training for small models that flag unsupported claims and can interrupt a proposed action. He does not identify those models as the writers of chat replies.
* [Group conversations](https://x.com/noahrshinn/status/2115143830924341534). Each group has its own shared conversation. Requests involving a member’s personal account go to that person for approval. IGbot’s pilot supports a single operator’s connected accounts.
* [Group food orders](https://x.com/noahrshinn/status/2130037682730590613). Members can give their orders individually. Instinct combines them and checks the order, total and destination before submission. For IGbot, the useful lesson is to combine what different people have said into one workable suggestion. This example describes Instinct’s DoorDash integration.

Shinn’s earlier paper [Reflexion](https://arxiv.org/abs/2303.11366) describes storing verbal feedback to improve later attempts while leaving model weights unchanged. The public sources reviewed do not establish that Instinct uses Reflexion, trains a base model from scratch, or uses any particular fine-tuning algorithm for its conversational style.

## Examples to test

These are original examples for IGbot. The [seven reference conversations](instinct-research.md) include the three supplied screenshots. Their flight, voice-note and bill examples put the changed time, result or price first. The pilot uses sentence case for every reply. A useful test is to change one constraint in the conversation and check whether the recommendation changes with it.

| Message | Useful response |
| --- | --- |
| What should we eat? | I’d split a half Margherita, half pepperoni pizza and get garlic knots for the table. Are you ordering in or heading out? |
| We’re four. One vegetarian. Movie starts at the theatre in 30. What should we eat? | I’d grab burritos on the way. Black beans and guac for the veggie one, everyone else picks their filling. No waiting for a table. |
| Same group and timing, but the movie is at home. | I’d order two pizzas, one mushroom and one pepperoni. You can start the movie while you wait and nobody has to cook. |
| Any good ramen near us? | Which city or neighbourhood should I check? |
| We’re in Kitsilano. Where should we eat? | Use a live search for Kitsilano. Give two or three verified spots, a reason to pick each and a source. Skip the location question. |
| How do we play rummy with three? | First one out of cards wins the round. Deal 7 each, then flip one card face up beside the deck. On your turn, draw one from either pile, lay down a group if you can, then discard one. Three 8s or the 4, 5 and 6 of hearts both count. |
| Book a table at 7 on Friday. | Which restaurant, and how many people? |
| Is it booked? The provider timed out. | I couldn’t confirm the booking. Check with the restaurant before trying again so you don’t end up with two tables. |
| Did you send it? The provider saved a draft. | It’s saved as a draft. Nobody’s received it yet. |

The previous card-game answer combined a seven-card deal with a rule about knocking. [Bicycle’s regular rummy rules](https://bicyclecards.com/how-to-play/rummy-rum) recommend that game for three people. [Standard gin rummy](https://bicyclecards.com/how-to-play/gin-rummy) uses ten cards and includes knocking. Check the variant as well as the wording.

# Should every DM go to the model?

Use the hybrid planner for the personal assistant. Asking the model about every turn caught some agreements that the original local filter missed. It also accepted plans with no time or two possible days. A deterministic check is useful wherever the product has a firm rule, such as needing the organizer’s approval before rescheduling.

## One comparison on December 27, 2026

We wrote 20 fictional conversations with 43 total messages, including 10 clear agreements. The question after each message was whether to ask for the first heart confirmation. Both approaches used GPT-6 Luna. The hybrid planner checked likely candidates using masked fragments. The other approach classified the synthetic conversation up to each turn, including ordinary chatter. Neither approach contacted Instagram.

| Approach | Requests | Missed agreements | Unwanted prompts | Median time per turn | Estimated cost per 1,000 messages |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original hybrid | 8 | 3 | 1 | 0.10 ms | $0.0060 |
| AI on every message | 43 | 0 | 2 | 627 ms | $0.0222 |
| Revised hybrid on the same examples | 10 | 0 | 0 | 0.08 ms | $0.0075 |

The revised planner handled “wanna go rock climbing”, “that’s a hard yes from me” and “wouldn’t miss it”. It ignored a question about when concert tickets go on sale. The test suite also checks the two cases the all-AI version missed. A positive reply cannot fill in a missing time or choose between Saturday and Sunday.

The median includes turns that require no model call. On the ten actual agreement turns the median was 670 ms for the revised hybrid and 632 ms for all-AI. These times include the model request and exclude Instagram delivery. This was a small comparison of the first reply decision. It does not measure whether the model would extract complete plan details or handle rescheduling. We used the same examples to improve the hybrid, so the retest measures regressions. It cannot predict an error rate on unseen conversations.

Estimates use [OpenAI’s standard short-context rates](https://developers.openai.com/api/docs/pricing) of $0.10 per million input tokens and $0.50 per million output tokens. The original hybrid used 1,851 input and 144 output tokens. The all-AI approach used 6,754 input and 559 output tokens. The revised planner used 2,318 input and 180 output tokens. No tokens were cached. Estimates reflect just the measured mix of short synthetic messages and exclude provider fees. Longer histories and different volumes of planning chatter change the cost.

See [the test guide](automated-testing.md) for the opt-in comparison command. The recurring tests use simulated AI replies.

# MealMe pickup for a single operator

This is an optional live Grubhub path. [MealMe’s ordering guide](https://platform.mealme.ai/docs) and [v2 contract](https://platform.mealme.ai/openapi-v2.json) describe the funding model. **The MealMe workspace pays the restaurant receipt and the separate checkout fee.** Hugo does not charge or reimburse a customer's card through this path. Customer-funded purchases require a separate payment flow. Leave wallet orders disabled for general public DMs.

## Configuration

Use active private Meta DMs, with `HUGO_CONCIERGE=1`, `HUGO_WEB_ENABLED=1`, `HUGO_WEB_AGENT=1`, `HUGO_LINK_CHECKOUT=1` and `HUGO_MEALME_SEARCH=1`. Configure the following on the server only.

| Setting | Required value |
|---|---|
| `MEALME_API_KEY` | Key for a funded live workspace with order permission |
| `HUGO_MEALME_OPERATOR_ACTOR` | The authorized operator’s 43-character reservation actor key, obtained via the app’s existing `mac('reservation-actor', senderId)` for the verified DM participant |
| `HUGO_MEALME_ORDER_LIMIT_CENTS` | Integer 1–35000. Caps the combined USD receipt and platform fee per order |
| `HUGO_MEALME_ORDERS` | Set to `1` only when authorized to spend workspace funds. Unset or set to `0` to disable new orders |

Hugo checks the free lookup flag before search, menu and quote. MealMe lists free discovery through the first confirmed purchase. If the account switches to paid lookups, the path stops before the next lookup. This protects the existing discovery budget and limits this rollout to an operator pilot. A provider-side billing change between a check and request can still affect charges.

## Flow and limitations

In a private DM, ask “Hugo, get me 2 cheese pizzas from River Pizza in 98101 for pickup”. This example uses a fictional restaurant. Hugo requires one exact open restaurant at the US ZIP and one exact menu item without choice groups. It accepts one to five of the same item, pickup as soon as available, no customizations and zero tip. The location must include a complete US street address. The pickup quote uses this public store address for MealMe’s required address field. The contact name and US phone go to MealMe to prepare the quote. They are omitted from the saved quote and reply.

Hugo displays the location, quantity, item, subtotal, tax, service fee, tip and MealMe fee. Only the displayed command with the exact combined price advances the purchase. A separate delivery check revalidates the account, immutable quote, current conversation and durable claim. An expired, changed or unverified quote stops the order. The checkout uses one idempotency key and one POST with the approved receipt ceiling. If the response is lost, Hugo checks the key and order through read-only endpoints. It requires a matching confirmed receipt before reporting success. Resolve any unknown result in MealMe before attempting another purchase.

Run `node --import tsx --test tests/pickup.test.ts` for synthetic tests. These use intercepted API calls exclusively. The tests establish application behavior and do not establish live provider eligibility, availability at a specific restaurant or real-world fulfillment.

# How Instinct books restaurants and what Hugo needs

Reviewed December 27, 2026. Instinct has an OpenTable partnership, a browser and a calling service. Which one it uses for any particular reservation depends on details it has not published. A different browser alone cannot give Hugo the same access.

## What the evidence supports

| Question | Evidence |
| --- | --- |
| Can Instinct book directly? | [OpenTable names Instinct among its AI integrations](https://www.opentable.com/restaurant-solutions/resources/why-alinea-group-chose-opentable/). In the October 30 announcement, [founder Noah Shinn](https://x.com/noahrshinn/status/2116244379375694059) described finding, booking and moving reservations ([indexed post](https://nitter.cf/noahrshinn/status/2116244379375694059)). Neither source names the API version or commercial terms. |
| How does it choose? | [Instinct’s announcement](https://x.com/instinct/status/2116244011925315944) names food preferences, dietary needs and spending limits ([indexed post](https://teapaw.org/instinct/status/2116244011925315944)). [Shinn describes](https://x.com/noahrshinn/status/2116626173212123177) learned preferences, private integrations, permitted browser traffic and a distinction between comparing candidates and holding multiple tables ([indexed post](https://nitter.gq/noahrshinn/status/2116626173212123177)). His example describes a principle. It does not establish an actual search count, ranking formula or training procedure. |
| Does every site need a login? | [Instinct’s privacy policy](https://instinct.com/privacy-policy) explicitly describes using a browser for restaurant reservations on sites the user has never separately connected. Where a login is needed, [1Password documents approval for a specific account](https://support.1password.com/1password-instinct/). The site still controls whether automation is allowed. |
| What about restaurants that only take calls? | [TechCrunch reported](https://techcrunch.com/2026/09/17/rival-ai-agents-instinct-and-metas-muse-both-add-the-ability-to-make-calls/) that Instinct Concierge launched in early access for calls including those bookings. The report leaves the phone provider and level of human involvement unspecified. |
| Who approves? | [Instinct’s terms, section 3](https://instinct.com/terms) call for human oversight appropriate to the consequences. They do not promise a confirmation screen for every table. [Shinn’s description of group chats](https://x.com/noahrshinn/status/2107161132192690558) separates shared conversation from each member’s permissions and pauses personal replies when group membership changes ([indexed post](https://www.teapaw.org/noahrshinn/status/2107161132192690558)). |

The X posts were reviewed through indexed copies. Merchant documentation is the stronger source for what a new developer can access.

## The practical route to OpenTable

1. **Apply once as a booking partner.** The [partner application](https://www.opentable.com/restaurant-solutions/api-partners/become-a-partner/) asks for business details, the intended reservation experience and usage. Declare the actual pilot size and the AI-assisted Instagram workflow. Ask what Canadian inventory, usage limits, terms and pricing apply. A diner account cannot supply integration credentials. [OpenTable’s use restrictions](https://www.opentable.com/c/legal/terms-and-conditions/) explicitly cover browser-based AI assistants and require express authorization.
2. **Request the correct access.** According to [OpenTable’s onboarding and booking documentation](https://docs.opentable.com/), approved partners can request the Booking API in the Developer Portal. New online integrations use Consumer API v2 with visible terms for the diner. Sync provides restaurant data. The Voice AI API is a separate product for voice workflows. An incoming Instagram voice note can be transcribed into a request and still require the diner to review the online booking visually.
3. **Verify in the sandbox.** Configure the sandbox client ID, secret, verified restaurant IDs and a fictional diner privately using [Hugo’s provider guide](action-providers.md#opentable-restaurant-reservations). Keep live mode off. Test an exact time, unavailable table, changed policies, expired quote, duplicate approval and an interrupted reservation response. Compare the resulting reservation in the provider environment. A mock receipt cannot verify partner access.
4. **Go live within the granted scope.** OpenTable requires approvals and an agreement before production access. The [current connector](../src/server/opentable.ts) handles configured venues, standard indoor tables, quarter-hour slots and one configured diner. It declines deposits, fees and card requirements. For a consumer launch, bind the actual consenting diner and approval to each request. The operator’s saved details must never silently stand in for another customer’s identity.

### Draft description for the application

> Hugo is piloting an Instagram assistant for private groups in Vancouver. We want to help diners find restaurants, compare availability and reserve one selected table. The diner reviews the branch, local time, party size and terms privately before submission. We plan to start with standard tables that require no card or fee. The assistant will report success only after a verified provider response and keep booking references private. We request sandbox access to the Online Booking API and guidance on approved availability search, restaurant metadata, production eligibility and pricing.

This is an unsent draft. The operator must provide accurate business details and agree to any provider terms.

## How Hugo should decide

These are recommendations for Hugo. Instinct’s internal decision rules are private.

* **“Find us dinner.”** Ask for the area if missing. Treat dietary requirements, a maximum budget and an arrival deadline as constraints. Rank the remaining choices by the group’s preferences. Explain the best fit in a sentence. If availability is unknown, say so.
* **“Book the first one for four at seven.”** Resolve the exact branch and local date. Ask about missing or ambiguous details. Check availability through a permitted provider or [supported first-party form](browser-tables.md). If only 7:30 is available, offer it and wait for approval. Never silently substitute a different venue, time or cancellation policy.
* **“Book Big Way on Robson.”** [Big Way lists 778 Robson](https://www.bigwayhotpot.com/canada-locations) with a [Snappy waitlist](https://gosnappy.io/lineup/?force=true&storeId=9043). This supports a queue link. It provides no evidence of a reservable 7 pm table. Ask whether the group would prefer the waitlist or a nearby restaurant that accepts reservations.
* **“Did it work?”** Require a matching receipt before saying “All booked!” A submitted request, unanswered call, waitlist place or draft email has a different status. After an uncertain submission, check the original request before taking any further action. Never retry by another channel while a booking may exist.

## December 29 update for orders and payments

[Instinct describes browser automation](https://instinct.com/privacy-policy) and [customer-controlled payments](https://instinct.com/). [OpenTable lists Instinct as an integration](https://www.opentable.com/restaurant-solutions/resources/why-alinea-group-chose-opentable/). [TechCrunch reports its DoorDash partnership](https://techcrunch.com/2026/12/07/instinct-and-doordash-team-up-for-agent-led-deliveries/). [1Password describes the sign-in approval](https://support.1password.com/1password-instinct/), including cases where a site still requires verification. These sources support a combination of provider access, browser work and customer approvals. They leave Instinct’s internal routing logic and merchant contracts undisclosed.

Hugo uses a similar division of work. A table request can gather venue, date, time and party size, then check a compatible reservation page. An [operator pickup pilot](hugo-mealme-pickup.md) can use a funded MealMe workspace. Other takeout requests can get a verified public menu or checkout handoff. [Browserbase and Evervault](hugo-browser-payments.md) can submit a fixed-price order at a participating merchant after approval. Their tokenization protects the payment step. Merchant enrollment, availability, menu choices, login challenges and fulfillment remain separate checks.

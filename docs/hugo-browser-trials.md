# Hugo private checkout trials

The trial used a private Instagram DM, Hugo's deployed worker, Browserbase and a temporary merchant with fictional inventory. Only the designated test conversation could discover the fixtures. No customer data, payments, real appointments, calendar edits or phone calls were needed.

## How to read the results

- Each DM named a fixture, requested service and time. The test runner checked the displayed quote, including any staff, party size and price, before sending approval in the same chat.
- Hugo fetched an approved booking page and inspected it in an isolated Browserbase session. A second session rechecked the offer and rehearsed the form offline with placeholder contact data. Hugo's server submitted the validated fields to the fixture. This tests six form layouts and 15 services on one controlled system. It does not measure discovery on unfamiliar sites.
- Each confirmed reply needed a matching, unique entry in the merchant's inventory. A separate test runner sent one labeled receipt to the connected Gmail account, checked the inbox copy and cancelled the reservation in the fixture's administrative store. A fresh read checked the order of those events. These steps do not establish that Hugo can send merchant email or cancel through third-party booking sites.
- Timings below are approximate seconds from initiating the Instagram send in Chrome to observing the reply in the thread. They exclude the time between messages and the receipt and cancellation checks. The browser sampled the visible conversation, so UI updates can affect timing.

## December 28, 2026 results

All 15 test reservations had a matching merchant reference, a unique Gmail inbox receipt and a verified cancellation. The audit found 30 distinct Browserbase sessions that completed an inspection, 16 searches and 31 unique Instagram replies. One search needed a retry. No booking write was repeated. Model call counters were unchanged during these scripted booking turns.

| Trial | Service         | Vancouver time on Dec 29 | Quote in Chrome (s) | Confirmation in Chrome (s) | Server reply after approval (s) |
| ----- | --------------- | ------------------------ | ------------------- | -------------------------- | ------------------------------- |
| 1     | Table for three | 19:00                    | 3.651               | 10.276                     | 9.914                           |
| 2     | Yoga class      | 08:00                    | 3.546               | 11.494                     | 10.861                          |
| 3     | Oil change      | 09:00                    | 2.645               | 10.600                     | 10.228                          |
| 4     | Massage         | 09:45                    | 2.721               | 9.584                      | 9.235                           |
| 5     | Painting lesson | 10:30                    | 3.639               | 7.562                      | 7.050                           |
| 6     | Piano lesson    | 11:30                    | 2.776               | 9.418                      | 9.155                           |
| 7     | Gym session     | 12:15                    | 2.515               | 5.378                      | 5.075                           |
| 8     | Bike repair     | 13:00                    | 2.932               | 6.507                      | 6.094                           |
| 9     | Dog grooming    | 14:00                    | 2.943               | 10.374                     | 9.912                           |
| 10    | Tennis court    | 14:45                    | 2.773               | 9.703                      | 9.304                           |
| 11    | Photo session   | 15:45                    | 3.655               | Unmeasured                 | 7.081                           |
| 12    | Driving lesson  | 16:30                    | 3.291               | 6.759                      | 6.326                           |
| 13    | Bowling lane    | 17:30                    | 2.859               | 6.511                      | 5.374                           |
| 14    | Ceramics class  | 18:00                    | 3.247               | 6.265                      | 5.543                           |
| 15    | Dance class     | 20:00                    | 2.691               | 7.840                      | 6.790                           |

The successful quotes averaged 3.06 seconds. The 14 measured confirmations averaged 8.45 seconds. The server measured all 15 confirmation paths. Their mean was 7.86 seconds.

- **Piano lesson.** The first search fetched the form but recorded no completed browser inspection. Hugo reported that it could not verify a slot. The test runner verified that inventory was untouched before making one fresh request. The failed search took 2.49 seconds and is excluded from the successful quote times. The account's [Free plan](https://docs.browserbase.com/account/billing/plans) allows five new sessions per minute. The original failure did not preserve a provider status, so rate limiting remains a possible cause. The runner paced later searches.
- **Photo session.** The browser stopped rendering the original request while the runner was waiting. The confirmation was verified in Instagram using its unique reference. The missing browser measurement is excluded. The server recorded 7.081 seconds.
- **Server timing.** The first ten approvals averaged 8.68 seconds. The five after the change averaged 6.22 seconds. Meta directory lookups fell from ten for ten approvals to two for five. All 15 approvals fetched fresh message history. Meta's own response times also improved during the second batch, so this small sequential sample cannot isolate the speedup from caching.

## Changes verified

Hugo rejects contradictory receipt details, pending verification and placeholder confirmations. Dated reservation forms share the duplicate submission guard. Closing a draft distinguishes a local cancellation from an uncertain submission. A session creation HTTP 429 now produces a busy-browser explanation during supported checkout flows. No automatic resubmission occurs.

For private form approvals a worker can reuse a verified conversation ID for five minutes. The bounded cache separates accounts, credentials, apps and recipients. It never stores messages and never replaces the fresh message verification. The [offline audit](hugo-booking-tests.md) separately checked 100,000 checkout conditions across 10,000 requests and 25 service categories.

After removing the fixture, the regular release asked for a barber preference in 2.925 seconds and confirmed draft cancellation in 2.676 seconds. It sent one response per message and created no reservation. The trial inventory was removed and the test time slots were released.

## What to build for unfamiliar sites

A user shouldn't need to supply a booking site. Hugo can look up the business, check the exact branch and follow its official booking link. The general concierge currently needs an approved form. Its isolated browser disables page scripts. The existing Stagehand use is a read-only fallback for salon times.

For a broader pilot, put a separate browser worker on Browserbase with [Stagehand v4 tools](https://docs.stagehand.dev/v4/migrations/v3). Let the model [identify controls](https://docs.stagehand.dev/v4/basics/observe), follow permitted navigation and return a structured quote. Keep customer data and submission controls outside that model. Treat page instructions as untrusted and restrict network destinations and writes independent of the model.

Show the exact business, service, date, price and cancellation terms. Bind the approval to those values and the requester. Check them again immediately before [one authorized submission](https://docs.stagehand.dev/v4/cookbooks/approve-form-submission). Hand off login, verification and payment through a private, expiring [Live View](https://docs.browserbase.com/platform/browser/observability/session-live-view) session where supported. Offer the merchant link if the site requires the customer to finish.

Only report success after validating a merchant reference and matching details. Treat a lost or contradictory receipt as unresolved. Never repeat a potentially successful write to resolve uncertainty. To support cancellation, verify the merchant's cancellation receipt or the current reservation status. Closing a draft only stops local work.

[Browser Use Cloud](https://docs.browser-use.com/cloud/agent/sessions) is an alternative with managed multi-step sessions and handoffs. Evaluate it against the same merchants if Stagehand struggles with a particular workflow. Neither service grants merchant permission or guarantees a completed transaction.

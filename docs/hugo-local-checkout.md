# Hugo haircut verification

Checks ran on December 28, 2026, Vancouver time. All prices are CAD. Dates in the table are December 2026 or January 2027. Availability is a historical observation and must be checked again.

## What was verified

- Google Places matched 26 distinct operating locations to the expected municipality and website or scheduler host using the demo key. The test saved Place IDs and validation flags privately. The deployment has no Google Places credential.
- Public calendars showed a matching slot at 12 of those businesses. The other 14 rows have no verified time. A blank result does not imply the business is sold out. Four additional calendars were excluded because independent listing checks did not establish a match. A further public page request returned HTTP 429, so we stopped those lookups.
- The 15 named cases ran in local Chrome and 30 isolated Browserbase sessions. Each case used two fresh browser sessions, one for a quote and another for checkout. A second local run used the generic nearby request and a saved city. All three sets passed.
- Each sandbox case used a simulated merchant site with the named business as a label, synthetic contact details, a simulated approval, an isolated submission, receipt verification and a simulated private calendar response. The test varied times, prices, radio buttons, dropdowns, field names, navigation paths, form actions and appointment lengths. Sandbox staff, terms and inventory are test data.
- The separate slot replay used the observed local start, price and available staff label for each of the 12 matches in a local fixture. Each produced one test receipt and one test calendar event. The replay simulated the day before the opening. Three more replays covered an empty calendar, an inaccessible calendar and a link-only provider. Each returned the correct booking link without offering to submit. The booking form, service category, duration and receipt were fixtures.
- Square’s independent US sandbox returned 96 slots but rejected the single booking submission with HTTP 403. The merchant reported seller-level writes disabled. A separate booking list returned zero bookings for the selected day. One fictional sandbox customer was created. No cancellation was possible.
- The regression suite checked 100,000 cases across 25 services, built from 10,000 unique requests and ten outcomes per request. It matched 50,000 confirmations, 30,000 stops and 20,000 uncertain results. See [booking results](hugo-booking-results.json).

No real appointment was booked, no slot was held and no real calendar event was written. A passing sandbox case does not establish that a business accepts automated submissions. Only an authorized checkout with a verified receipt can produce a real booking confirmation.

## Production check

The production health endpoints and webhook authentication checks passed. In one signed-in private Instagram conversation Hugo asked which of two Rami’s Cut locations to use. It interpreted the next message as the branch choice, returned the Port Coquitlam address and its correct Booksy link, and said the time was unverified. The next message requested Live View. Three deliveries had distinct provider IDs. No chat model counter increased. Browser observations were about 2.4 seconds to the question, 3.6 seconds to the branch reply with its link preview, and 3.8 seconds to the invitation. These are single observations.

The hidden Instagram browser tab did not initiate the trusted click on the invitation page. A separate Chrome session at 390 × 844 opened the same one-use invitation. The handoff started in 2.26 seconds on ramiscut.ca with an interactive Browserbase viewer. Explicit release returned 204, removed the frame, and a second redemption returned 410. No form was submitted.

Live View now accepts 19 additional exact business website entry URLs alongside the previous five configured hosts. This check opened one of those new destinations. It does not certify the rendering of all 19 sites or downstream widgets.

## Local businesses

The named sandbox column covers the 15 distinct test businesses. The replay column uses observed price and time. A dash means that specific test did not run for this business.

| Business | Area | Published service | Public observation | Named sandbox | Slot replay |
|---|---|---|---|---|---|
| [100 Stars](https://100starsbarberampsalon.setmore.com/) | Coquitlam | Hair Cut | Dec 29, 3:00 p.m. · $25 · Alex | Passed | Passed |
| [Rami's Cut Barber Shop](https://ramiscut.ca/) | Coquitlam | Adult Haircut | Time unverified | Passed | — |
| [Alibaba Fade & Trends Co.](https://www.alibabafade.com/) | Coquitlam | Haircut | Time unverified | Passed | — |
| [Seol Hair](https://www.seolhair.ca/) | Coquitlam | Men’s Haircut + Style | Website only | Passed | — |
| [Prestigious Hair Studio](https://www.prestigioushairstudio.com/) | Coquitlam | Regular Haircut | Website only | Passed | — |
| [Gentlemen Box Barbershop](https://armanscut.com/) | Coquitlam | Men's Haircut | Website only | Passed | — |
| [Vancut Hair Salon](https://www.vancut.ca/) | Coquitlam | Gentlemen’s Premium Cut and Style | Time unverified | Passed | — |
| [Next Cut Barbershop](https://nextcutbarbershop.ca/) | Port Coquitlam | Haircut | Dec 29, 3:00 p.m. · $27 · Andy | Passed | Passed |
| [Junior's Barbershop](https://juniorsbarbers.com/barbershop/) | Port Coquitlam | Regular Cut | Website only | Passed | — |
| [Bleached Salon](https://bleachedsalon.ca/) | Port Coquitlam | The Basic | Time unverified | — | — |
| [JJ Barbershop](https://hairsalonportmoody.ca/) | Port Moody | Men’s Haircut | Website only | Passed | — |
| [Mint Hair Lounge](https://minthairlounge.ca/) | Port Moody | Barber Cut | Time unverified | — | — |
| [Mr. Mustache Barbershop](https://mrmustachebarbershop.com/burnaby/) | Burnaby | Men's Haircut | Calendar unavailable | Passed | — |
| [Blurred Barbershop](https://blurredbarbershop.com/) | Burnaby | Haircut | Dec 29, 3:00 p.m. · $30 · Harvey | Passed | Passed |
| [Diplex Studio](https://diplexstudio.com/) | Burnaby | Hair Cut & Styling | Dec 29, 3:00 p.m. · $35 | Passed | Passed |
| [Gold Star Fade](https://goldstarfade.ca/) | New Westminster | Skin fade & style (Detailed Cut) | Dec 29, 3:00 p.m. · $35 · Matin | Passed | Passed |
| [Tiger Grooming & Beauty Lounge](https://tigerhairlounge.com/) | New Westminster | Men's Haircut | Website only | — | — |
| [Man in the Mirror Barbers Lounge](https://mitmbarbers.com/) | New Westminster | Scissors only haircut. | No time shown for selected stylist | Passed | — |
| [Rami's Cut Barber Shop](https://ramiscut.ca/) | Port Coquitlam | Adult Haircut | Time unverified | — | — |
| [Blurry Fades Barbershop](https://blurryfades.setmore.com/) | New Westminster | Haircut Classic & Style | Dec 29, 3:00 p.m. · $33 · Dani | — | Passed |
| [Asmar Barbershop](https://asmarbarbershop.setmore.com/) | New Westminster | Regular haircut | Dec 29, 3:00 p.m. · $22 · Asmar | — | Passed |
| [Voss Barber Lounge](https://vossbarberlounge.setmore.com/) | Surrey | Detailed HairCut | Dec 29, 2:30 p.m. · $36 · Omar Alknakri | — | Passed |
| [New York Barbershop](https://newyorkbarbershop.ca/) | North Vancouver | Regular haircut | Dec 29, 3:00 p.m. · $45 · Rudy | — | Passed |
| [Barron Barber Co.](https://barronbarberco.setmore.com/) | Surrey | Haircut + Style | Jan 2, 3:00 p.m. · $65 · Barron | — | Passed |
| [Gorgeous Hair Cut](https://gorgeoushaircut.setmore.com/) | Surrey | Haircut | Dec 30, 3:00 p.m. · $30 · Johnny | — | Passed |
| [Blends&Co. Barbershop](https://blends-co-barbershop.myshopify.com/) | Port Moody | Regular Men’s Haircut / Fade | Dec 30, 1:00 p.m. · $42 · Jimmy | — | Passed |

## Repeat the checks

1. Run `npm run check:local-places` to verify the private audit. For a fresh read, supply `HUGO_PLACES_DEMO_KEY` to the local process and add `-- --refresh`. Keep that key out of production.
2. Run `npm run check:local-availability -- --public-read-only YYYY-MM-DD nextcut blurred` with a future date and up to 15 reviewed IDs. This manual probe opens local Chrome. It never selects a slot.
3. Run `npm run test:local-haircuts` and repeat with `-- --nearby` to test both named and nearby requests locally. The optional `-- --cloud` flag uses Browserbase sessions and requires its project ID and key. The fixture merchant and calendar stay isolated in both modes.
4. Run `npm run test:bookings -- all` and `npm run verify:bookings` after changing the form adapter. Run `npm run qa` with a dedicated test database before release.

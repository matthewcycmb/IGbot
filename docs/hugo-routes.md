# Walking estimates in Vancouver

Try “Hugo, we’re at Arbutus and 4th. Four of us, one vegetarian. What should we eat?” When a restaurant or landmark can be matched, Hugo adds a line such as “About 6 min on foot from Arbutus & W 4th.” The heading, source link and order of suggestions stay intact for follow-up bookings.

## Starting points

Hugo can use an explicit current location such as “I’m at Hollywood Theatre” from the requester or “We’re at Kits Beach” from the group. The last 20 messages and a 15-minute window limit this context. “Forget our location” prevents reuse. The bot has no GPS access. Another person’s individual location and a broad neighbourhood alone cannot supply a starting point.

The pilot recognises these public starting points and named destinations.

| Area                        | Examples                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Kitsilano                   | Kitsilano Beach, Hollywood Theatre, Vanier Park, W 4th at Arbutus, Burrard or Macdonald, Broadway at Burrard or Macdonald            |
| Fairview and Mount Pleasant | Fifth Avenue Cinemas, Broadway at Cambie or Main                                                                                     |
| Downtown                    | Rogers Arena, BC Place, Waterfront Station, Robson at Granville or Howe, Vogue Theatre, Scotiabank Theatre Vancouver, David Lam Park |
| West End and Marpole        | English Bay Beach, Sunset Beach Park, Denman at Davie, Marine Gateway Cineplex                                                       |

## Nearby dining suggestions

For a recognised public starting point, Hugo can shortlist up to ten public restaurant brands in the same district, within an estimated 15-minute walk. A city-wide Vancouver request uses the starting district. A different requested district disables this shortcut. A full-service licence gets a small preference of 35 metres over a limited-service licence. The filter skips duplicates, obvious snack outlets, unusual punctuation and instruction-like names.

Only the shortlisted brand names are passed to the caller as search hints. They may indirectly indicate the general vicinity. No street numbers, exact starting point, coordinates or walking distances are included in the hints. The search still needs to verify the menu and branch before recommending a place.

## How Hugo calculates minutes

The bot uses the City of Vancouver’s [park map destinations](https://opendata.vancouver.ca/explore/assets/parks/), [intersections](https://opendata.vancouver.ca/explore/assets/street-intersections/) and [business licence locations](https://opendata.vancouver.ca/explore/assets/business-licences/). It only estimates a walk to a restaurant when the name, neighbourhood and any specified street or number match a single map location. Multiple licences at one address can qualify.

For a Vancouver-wide search the cited heading must name a recognised city district. If a neighbourhood was requested, the heading must match it. A separate licence lookup can match public entertainment facilities, theatres, exhibition centres, venues and spectator halls by name, street number, road and district. For example, [Commodore Lanes](https://www.commodorelanes.ca/) at 838 Granville Street in Downtown Vancouver can receive a walking estimate. This lookup does not grant restaurant verification or permission to book.

The server downloads a common [public street map](https://opendata.vancouver.ca/explore/assets/public-streets/) at most once daily while healthy and caches the requested district’s licence records for six hours. City requests carry public filters only. No chat excerpts, names of individuals, exact origin, coordinates or destination are sent to the city. The graph calculation runs locally.

The estimate follows connected street centrelines and includes a short distance to each endpoint. It excludes mapped ramps, bridges, tunnels and highways. Hugo uses 80 metres per minute based on Vancouver’s [planning estimate of 400 metres in five minutes](https://vancouver.ca/docs/cambie-corridor/cambie-corridor-plan.pdf#page=12). It skips unclear origins, ambiguous storefronts, disconnected paths, missing data and walks longer than 45 minutes. A city data outage leaves the original recommendation and link available.

These are planning estimates. Street centrelines do not capture every sidewalk, crossing, slope, closure or accessible entrance. Time to order or prepare food is separate. Check directions and pickup timing when a deadline matters.

## Checks

Run `node --import tsx --test tests/hugo-routes.test.ts tests/vancouver-venues.test.ts` for synthetic checks without external requests. The fixtures cover ambiguity, location changes, consent withdrawal, origin age, route detours, an excluded viaduct, missing data, branch addresses, entertainment venues, walks of 32 and over 45 minutes, and source links.

Contains information licensed under the [Open Government Licence – Vancouver](https://opendata.vancouver.ca/pages/licence/).

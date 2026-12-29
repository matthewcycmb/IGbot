# Google Calendar for haircut appointments

Calendar access is optional. A private request to check availability uses the requester's primary Google calendar. A request to add the appointment requires a verified venue booking before the calendar write. A calendar failure leaves the reservation alone. The calendar connector cannot book the haircut.

## Configure the pilot

1. Use a dedicated [Composio project](https://docs.composio.dev/reference/authenticating-to-composio/project-api-key-permissions) for requester calendars. Keep the operator's [shared tools](tool-connectors.md) in their own project.
2. Configure an enabled Google Calendar OAuth2 integration. Review the Google consent screen. For both operations Google supports the scopes `https://www.googleapis.com/auth/calendar.freebusy` and `https://www.googleapis.com/auth/calendar.events.owned`. Managed OAuth may request more. See Google's [free/busy query](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query), [event creation](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) and [event lookup](https://developers.google.com/workspace/calendar/api/v3/reference/events/get).
3. Supply the settings below as private environment variables. The worker ignores the operator's settings file, project key, owner ID and account ID.

| Setting                                    | Where                 | Required access                                                      |
| ------------------------------------------ | --------------------- | -------------------------------------------------------------------- |
| `HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID` | Setup and worker      | The same Google Calendar OAuth2 configuration ID starting with `ac_` |
| `HUGO_SALON_COMPOSIO_API_KEY`              | Worker only           | Connected accounts read and proxy execute write                      |
| `HUGO_SALON_COMPOSIO_SETUP_KEY`            | Supervised setup only | Auth configs read and connected accounts read and write              |
| `HUGO_CALENDAR_LINK_KEY`                   | Private setup server  | Connected accounts read and write only                               |

## Self-service setup

Enable [private setup](hugo-onboarding.md) for a verified Meta sender. The page opens Google authorization through Composio in the same browser. The callback must match the one-time attempt, private session, provider account and owner. Automatic calendar entries are a separate opt-in. Disconnect in setup and review third-party access in your Google account. The worker never searches the supervised account namespace when self-service is enabled. Existing supervised users need to reconnect.

## Supervised setup with self-service off

This pilot supports pre-linked accounts. For supervised setup, verify the person's private Instagram conversation and obtain its server-generated `actor_key` from the corresponding authenticated reservation record. It is the 43-character result of `mac('reservation-actor', senderId)`. Never accept a handle, a key supplied in a chat or a guessed sender ID.

With that requester present, use a trusted Mac and a clean Chrome profile without an operator Google session. Pipe just the actor key from a private source to the setup command. For example, with a temporary file readable only by the service account, run

```sh
node --import tsx scripts/link-salon-calendar.mjs < /private/path/to/actor-key
```

The helper checks for an existing active account and opens a [Composio Connect Link](https://docs.composio.dev/reference/v3/api-reference/connected-accounts/postConnectedAccountsLink) directly in Chrome. The requester signs into their own Google account and reviews the grant. The helper verifies the owner and connection through Composio, then removes its temporary settings. Close the temporary browser profile, remove any temporary input file and clear the setup key afterward.

Keep authorization links out of chats and logs. Anyone who follows a forwarded link could attach their own Google account to another requester. The local helper does not use the web callback.

To disconnect, revoke the Google grant and remove the corresponding connection in Composio. Finish or abandon pending requests before changing the account. Rotating Hugo's app secret changes the requester key and requires a new binding.

## Verification

The worker [looks up](https://docs.composio.dev/reference/v3/api-reference/connected-accounts/getConnectedAccounts) one active private account using a purpose-specific hash of a random per-link owner key in self-service or the authenticated actor key for supervised setup. Ambiguous, disabled, mismatched and shared results stop the operation. Both the account ID and its owner are passed to each [proxy request](https://docs.composio.dev/reference/v3/api-reference/tools/postToolsExecuteProxy). Each calendar operation has one six-second deadline including the owner check.

Free/busy returns only time ranges. An error or incomplete result means unknown availability. Check the whole haircut duration and allow back-to-back appointments. For example, a 3pm haircut lasting 45 minutes conflicts with a 3:30pm event. An event beginning at 3:45pm is fine.

The event is private and contains a title and times. No contact details or attendees are sent. The same actor and booking token produce the same Google event ID. A duplicate response triggers one read to verify the existing event. The receipt must match its ID, title, visibility, confirmed status and both instants. A timeout may mean Google already created the entry. Check the calendar before retrying.

Run `node --import tsx --test tests/salon-calendar.test.ts` for simulated account isolation, OAuth setup, availability and duplicate-event checks. The tests replace network access and browser launch. No live grant, reservation or Google write is made.

# Google actions for the dedicated Instagram bot

The Mac operator can connect a Google account to the bot through Composio. In an approved group, a friend can ask for an action. The operator sees the details privately and must approve the action before Hugo writes to the account. This setup does not give strangers in DMs access to the operator’s services. Each connector is separate from ChatGPT’s own connections and the personal organizer’s Google Calendar sync.

| Group message | What the operator can approve |
| --- | --- |
| “Hugo, draft an email saying I’ll be there at 7” | Save a [Gmail draft](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/create). Enter the recipient privately. Sending remains a separate step in Gmail. |
| “Hugo, add dinner Friday at 7pm to my calendar” | Create one private [Google Calendar event](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) in the connected primary calendar, with no guests. Check the Vancouver date, time and duration. |
| “Hugo, create a Google task to pick up napkins” | Add one open [Google Task](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/insert) to the connected [default list](https://developers.google.com/workspace/tasks/reference/rest/v1/tasklists/get). |

## Connect on the Mac

1. Use a dedicated Composio project. The browser setup needs a [scoped project key](https://docs.composio.dev/reference/authenticating-to-composio/project-api-key-permissions) with **Auth configs** read and write, **Connected accounts** read and write and **Proxy execute (Legacy)** write for the approved Google operations. Keep the key, login codes and approval links out of chat.
2. Run `npm run bot:apps` from the project directory. Chrome opens a private setup page on this Mac for 30 minutes. Paste the key into the password field, choose Gmail drafts, Google Calendar or Google Tasks, and select **Connect selected services**. The helper checks project access with Composio before saving the key in `.local/bot.env`. It will not replace an existing key.
3. Choose the intended account in each Google authorization tab and check the scopes. Return to the setup page for each service’s status. A verified connection indicates that the provider reported an active grant. No test event, task or draft is created by setup.
4. Refresh the bot dashboard. The dedicated service reads new connections on the next request without a restart. To recheck existing grants, open setup again and select the services to verify. If setup expired, rerun `npm run bot:apps`.

For separate provisioning and runtime keys, place the runtime key in the private profile as `COMPOSIO_API_KEY`. Give it **Connected accounts** read and **Proxy execute (Legacy)** write. Run `node scripts/link-tools.mjs gmail googlecalendar googletasks` with a temporary provisioning key in the `COMPOSIO_API_KEY` environment variable. That command uses the environment key for setup only. It needs **Connected accounts** read and write plus **Auth configs** read and permission to create missing configurations. Omit a toolkit from the command to skip it.

Setup uses Composio’s [managed OAuth configurations](https://docs.composio.dev/docs/authentication/programmatic-auth-configs) when available. If there are several configurations or you need your own OAuth app, choose the desired enabled OAuth2 config by setting its `ac_` ID in the corresponding setup variable. Review Google’s consent screen carefully because managed scopes may include permissions beyond the operations above.

| Toolkit | Optional setup variable | Verified private connection saved in the file |
| --- | --- | --- |
| [Gmail](https://docs.composio.dev/toolkits/gmail) | `IGBOT_GMAIL_AUTH_CONFIG_ID` | `IGBOT_GMAIL_ACCOUNT_ID` |
| [Google Calendar](https://docs.composio.dev/toolkits/googlecalendar) | `IGBOT_GOOGLECALENDAR_AUTH_CONFIG_ID` | `IGBOT_GOOGLECALENDAR_ACCOUNT_ID` |
| [Google Tasks](https://docs.composio.dev/toolkits/googletasks) | `IGBOT_GOOGLETASKS_AUTH_CONFIG_ID` | `IGBOT_GOOGLETASKS_ACCOUNT_ID` |

The helper creates one private `IGBOT_COMPOSIO_USER_ID` for the operator unless one was configured. It requests [Connect Links](https://docs.composio.dev/reference/api-reference/connected-accounts/postConnectedAccountsLink), opens each link directly in Chrome and verifies the account ID, user ID, toolkit, configuration and active status through the API. Re-running the command rechecks existing connections. To switch accounts, revoke the previous connection in the project, clear just that toolkit’s account ID from the private file, run setup for that toolkit and refresh the dashboard.

## Live configuration

The Mac launcher sets `IGBOT_CONNECTOR_FILE` to the absolute path of `.local/bot.env`. The connector reads only Composio settings and Google connection IDs for each request. Keep the profile a regular file owned by the service user with mode `0600`, a single hard link and a maximum size of 128 KiB. The connector rejects symlinks, unsafe permissions and invalid encoding. If the profile goes missing or a connection ID is removed, the affected actions become unavailable. Old environment values do not restore access.

Rotating the project key or changing the owner, destination or connected account invalidates outstanding approvals for those actions. Review a fresh request before submitting it. The worker checks the binding again after the live provider check and before the write. To remove access permanently, also revoke the grant in Composio.

## Delivery and recovery

Composio receives the approved fields and authenticates the Google request. The server rechecks the [connected account](https://docs.composio.dev/reference/v3/api-reference/connected-accounts/getConnectedAccountsByNanoid) before issuing one [proxy request](https://docs.composio.dev/reference/v3/api-reference/tools/postToolsExecuteProxy) to a fixed Google endpoint. No URL, credential or arbitrary toolkit name comes from the chat. A changed account invalidates pending approvals. These three operations do not read existing inbox messages, event lists or other tasks.

Hugo reports completion after validating the provider’s success status and resource ID. A timeout or an incomplete response after dispatch can mean Google already made the change. Check the correct Google account before deciding whether to try again. The server does not automatically repeat the write.

Run `node --import tsx --test tests/composio-setup.test.ts tests/link-tools.test.ts tests/tool-connectors.test.ts tests/catalog-tools.test.ts tests/connector-config.test.ts` to exercise setup, account binding, payloads, rejection and receipt checks using simulated providers and temporary settings files. No real OAuth grant or Google write occurs in these tests.

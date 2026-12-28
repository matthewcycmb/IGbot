# Add an app command to Hugo

An operator can let an approved Instagram group propose a text entry in a connected app. Each alias maps to one specific tool version and account. Friends can ask “Hugo, use note: Friday dinner | bring napkins” or “Hugo, /app note Friday dinner | bring napkins”. The operator reviews every field in the private dashboard before submitting. The group receives a status only.

## Configure an alias

1. Connect a private account in your Composio project. Use the same operator ID as the [Google connectors](tool-connectors.md). Grant the runtime key permission to read tool metadata, read connected accounts and execute the approved tools. Keep the key private.
2. Pick a tool from the [Composio catalog](https://docs.composio.dev/toolkits/todoist). Check its [exact slug, pinned version and input schema](https://docs.composio.dev/reference/v3/api-reference/tools/getToolsByToolSlug). Use a destination where adding a text entry will have the intended effect. Check any automations attached to that destination.
3. In the private file `.local/bot.env`, set `COMPOSIO_API_KEY`, `IGBOT_COMPOSIO_USER_ID` and `IGBOT_COMPOSIO_ACTIONS`. Replace the account, date-based version and project ID in this illustrative example with verified values from the project. The alias and descriptions are visible to group members. Keep sensitive information out of them.

```dotenv
IGBOT_COMPOSIO_ACTIONS='{"note":{"toolkit":"todoist","account":"ca_EXAMPLE","slug":"TODOIST_CREATE_TASK","version":"20260901_00","args":[{"name":"content","description":"task title"},{"name":"description","description":"details"}],"fixed":{"project_id":"EXAMPLE"}}}'
```

4. The Mac bot loads changes on its next request. Ask “Hugo, /app” to see configured aliases. Ask “Hugo, /app note” for the field order. The example creates a Todoist task under the alias `note`. A listed alias means the local configuration parsed successfully. Hugo verifies the live connection when the operator approves a request.

## What can run

The adapter supports one to six ordered, plain-text fields on create or add operations for notes, tasks, to-dos, cards, list items, checklist items, issues and pages. Each value can contain up to 360 characters, with 800 characters total including separators. Keep destination IDs in the optional `fixed` object. The allowlists in [catalog-tools.ts](../src/server/catalog-tools.ts) specify supported names. Missing required fields, unsupported types, ambiguous tool versions, or conflicts with the remote schema stop the action. Invalid configuration disables the extra commands.

This path takes no endpoint, account, credentials, execution instructions, files, payment details or booking parameters from the group. An alias cannot give someone access to the operator’s inbox. The catalog can support other compatible toolkits without code changes. Each connection still needs its own active grant, compatible tool and operator configuration.

## Before and after a write

The approved request covers its alias, fields, destination, tool, version, account and owner. A change invalidates the approval. The bot checks the pinned schema and the [live account](https://docs.composio.dev/reference/v3/api-reference/connected-accounts/getConnectedAccountsByNanoid), then sends one [structured tool request](https://docs.composio.dev/reference/v3/api-reference/tools/postToolsExecuteByToolSlug). Only a successful response containing a resource ID at `data.id` counts as confirmed. An ambiguous result may mean the app already created the entry. Check the destination manually before starting a new request.

Run `node --import tsx --test tests/catalog-tools.test.ts` to check command parsing, account and schema checks, changed approvals, duplicate dispatch and ambiguous responses against simulated providers. These tests make no live writes.

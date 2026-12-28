# Hugo’s desktop adapter

Hugo includes [Vercel agent-desktop](https://github.com/vercel-labs/agent-desktop) 1.4.1. It reads a Chrome window’s accessibility tree, resolves a control and performs a semantic click. Hugo decides which operations exist. The CLI never receives a group member’s instructions as a terminal command.

## Where it runs

Reserve a disposable desktop for the worker. Use a separate VM with a graphical session, Google Chrome, a clean browser profile and only the network permissions required by the operator. Keep ordinary apps, personal profiles, credentials, mounted home folders and cloud dashboards away from that desktop. The operator flag `HUGO_ISOLATED_DESKTOP=1` declares that this environment has been prepared. The flag cannot create a VM or verify its isolation.

The native test ran on macOS with a dedicated offline Chrome process. The driver requires [macOS Accessibility](https://agent-browser.dev/desktop/platforms/macos) or a working [Linux accessibility bus](https://agent-browser.dev/desktop/platforms/linux). Linux support depends on the browser exposing the expected window and accessibility roles. No Windows driver is enabled here. Disable debug and tracing settings on the host. Hugo checks the packaged command’s version and status without requesting permissions.

From the installed checkout, inspect the nonidentifying readiness flags with this read-only check.

```sh
node --import tsx --input-type=module -e 'import {desktopStatus} from "./src/server/desktop-driver.ts"; console.log(await desktopStatus())'
```

`installed` means the pinned binary returned the expected status format. `accessibility` indicates an accessible window surface. `isolated` reports the operator opt-in with diagnostic logging disabled.

## What can be clicked

1. The worker starts a fresh, sandboxed Chrome process. Playwright supplies its process ID. The worker gives the document a fresh random review title.
2. Hugo filters the [Chrome window inventory](https://agent-browser.dev/desktop/commands/app-window) by that PID and checks the exact title, window identifier and process instance. It rejects ambiguous or inaccessible windows.
3. A [snapshot](https://agent-browser.dev/desktop/snapshots-and-refs) of that window supplies the only valid element references. Hugo requires a complete, bounded tree and a single matching button in the web content. The closed vocabulary is “Search”, “Check availability”, “Book table” and numbered “Open 1” through “Open 40” controls. Each workflow chooses its own label from this set.
4. Hugo checks the process instance, window ID, visibility and title again. If Chrome briefly reports a hidden window before dispatch, Hugo waits for one of up to three visibility observations and obtains a fresh snapshot. It stops for an unknown visibility state, a persistent obstruction, or a changed window. It issues a single [semantic click](https://agent-browser.dev/desktop/commands/interaction). There is no automatic repeat, coordinate fallback, global keyboard, clipboard or screenshot command. The caller must verify the observable result.
5. Each invocation uses a private temporary CLI state directory. Hugo removes it on exit and suppresses raw CLI output and diagnostics. The worker closes the browser at the end of the job. Dispose of the worker environment after a crash.

### Table requests

The [browser reservation contract](browser-tables.md) still applies. Set `IGBOT_TABLE_BROWSER=agent-desktop` on the explicitly isolated host to use this driver for an authorized restaurant. Keep the venue list and consenting guest details in server configuration. Agent-desktop and Browserbase are separate driver choices. Changing the choice invalidates outstanding signed offers.

The availability step checks the form without a desktop click. After the operator approves a matching signed offer, Hugo verifies the venue, terms and form again and targets only “Book table”. Guest name and email stay out of the browser. The server holds the intercepted form submission until the adapter reports successful semantic delivery, then sends the verified payload with the configured guest details. A matching provider receipt is required for confirmation. If the outcome is unclear, verify with the restaurant before taking another action.

### Verification

`node --import tsx --test tests/desktop-driver.test.ts tests/table-browser.test.ts` simulates the command boundary, checks failure handling and verifies that commands receive no inherited credentials.

On a prepared disposable desktop, `HUGO_ISOLATED_DESKTOP=1 node --import tsx scripts/check-browser-tables.ts --native` runs the installed CLI with throwaway Chrome windows. The fixture supplies synthetic diner details and intercepts DNS and merchant requests in memory. It checks that mismatched terms, switched drivers and changed forms cannot book, that a valid submission sends exactly one fixture POST, and that a mismatched receipt remains unconfirmed. No live reservation is made.

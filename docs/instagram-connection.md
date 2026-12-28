# Connecting your personal Instagram inbox

**One tap starts setup. You approve the Instagram profile once in UniLogin.** IGbot keeps the setup page open and never asks for your Instagram password. Friends keep using Instagram as usual.

Before connecting, check that you have [Instagram’s express permission for automated access](https://srt.facebook.com/help/instagram/581066165581870) and participants’ agreement to message processing, automatic replies and any AI use. Approving a profile gives Unipile access to that Instagram account. Instagram’s permission is separate.

## Connect once

### iPhone and iPad approval

**Private development prototype.** IGbot Approval targets iOS or iPadOS 17 or later. It requires a [signed private build](../ios/README.md) containing the unchanged UniLogin extension from [Unipile’s Safari ZIP](https://developer.unipile.com/docs/hosted-auth). The steps below are designed to run entirely on the device after installation. Unipile hasn’t confirmed support for either platform, and we haven’t verified this flow on a physical iPhone or iPad. There’s no verified App Store listing or production release. **Do not redistribute the build or extension.**

1. Review the third-party extension’s sensitive permissions before allowing access. UniLogin can share your approved Instagram session with Unipile. Avoid granting access to unrelated sites. IGbot handles neither Instagram passwords nor cookies.
2. Enable UniLogin in [Settings → Apps → Safari → Extensions](https://support.apple.com/guide/iphone/get-extensions-iphab0432bf6/ios). On iOS or iPadOS 17, start at **Settings → Safari**. On iOS or iPadOS 26.2 or later, IGbot Approval also offers a shortcut to extension settings and shows whether the extension is enabled.
3. In a regular Safari tab, sign in at [Instagram.com](https://www.instagram.com/). Open your private IGbot invite in the same Safari profile. Tap **Connect Instagram**, then **Copy code**. Keep this tab open.
4. Open Safari’s **Page Menu → UniLogin → Link a profile**. Paste the code, verify the Instagram username and approve only the intended account.
5. Return to the original IGbot tab. Wait for IGbot to verify the account, then tap **Open Instagram DMs**. The [inbox link](https://www.instagram.com/direct/inbox/) opens Instagram in the app on supported devices or in your browser.

Without the signed build, use the computer approval steps below. You can still start on your iPhone or iPad.

### Computer or Android approval

Use a browser where you’re signed in at [Instagram.com](https://www.instagram.com/). Install UniLogin in that same browser profile from the [Chrome Web Store for Chrome or Edge](https://chromewebstore.google.com/detail/unilogin/kmmoommiihbcemaebamojhchnnjhbkkl) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/unilogin/). Review its permissions first. The extension can share your approved browser session with Unipile.

| Where you open IGbot | Where you approve |
| --- | --- |
| iPhone or iPad without the private build | Use UniLogin on your own computer. |
| Android | Use your own computer. Firefox for Android also lists the add-on. Approval in the same mobile browser is experimental. |
| Computer | Open UniLogin in the same browser profile as Instagram.com. |

1. Open your private IGbot invite to sign in. Tap **Connect Instagram** once. Leave the page with the one-time code open.
2. In UniLogin, choose **Link a profile**, enter the code from IGbot, check the Instagram username and approve. If Instagram asks you to sign in, do so directly at Instagram.com.
3. Return to the original IGbot tab. **Your plans** opens automatically after verification. Tap **Open Instagram DMs**. The [Instagram inbox link](https://www.instagram.com/direct/inbox/) opens the native app on supported devices or Instagram in your browser.

### After approval on any device

All eligible current and future DMs and groups start enabled for **new activity**. You can close the site after connecting. To exclude a chat, reopen **Conversations**. Turning a chat off clears its plans and reminders. Turning it back on starts fresh. A participant’s “stop” stays in force.

## Making or changing a plan

1. Try “Lunch Friday at 3pm?” in an enabled Instagram chat. Once your friend agrees, check the activity, date and time in the assistant’s message. Each participant reacts ❤️ to that message. After everyone confirms, the assistant posts “locked in!” and checks in the day before if you confirmed more than a day ahead.
2. A meeting place is optional. Include it in the invitation or add it later. “I work at Metrotown” is casual conversation. “Let’s meet at Metrotown” names a meeting place. Adding the first place automatically sends a fresh confirmation for everyone to heart.
3. To change the day, time or an existing place, try “Can we move lunch to 4pm?” or “Let’s meet at Earls instead.” The assistant pauses the old reminder. The person who connected the Instagram account replies **ok** to the assistant’s latest proposal. Everyone reacts ❤️ to the new confirmation, even if they already reacted to the old one.
4. If someone says “I have to cancel,” the assistant asks whether to reschedule or just cancel. Reply **reschedule** and suggest a new day and time, or **just cancel** to call it off. Send **/cancel lunch** to cancel immediately.

## If you lose the code or access

- Keep your invite and code private. Only enter a code from your own IGbot page into UniLogin. The code is separate from any Instagram verification code. If you approve the wrong account, disconnect and review linked profiles in UniLogin.
- If the page reloads, it resumes waiting in the same session. IGbot doesn’t store the code. If it expires or disappears, request a new one there. A new request replaces the previous attempt. Closing the waiting panel cancels the pending request in IGbot.
- If your connection is interrupted, tap **Reconnect Instagram**. IGbot [checks with Unipile](https://developer.unipile.com/v2.0/docs/status-lifecycle) and restores active access on this page only if the account ID and Instagram user ID match your original connection. Expired or revoked access needs fresh approval. Sends pause during outages. After a gap, IGbot clears stale plans and waits for new messages.

## Why approval is required

Opening Instagram DMs cannot silently authorize inbox access. [Meta’s API login options](https://developers.facebook.com/documentation/instagram-platform/overview) cover professional accounts. [Unipile’s feature matrix](https://developer.unipile.com/v2.0/docs/list-provider-features) lists no Instagram OAuth or native QR pairing. Being signed in to the Instagram app alone doesn’t sign you in to Instagram.com in a browser.

IGbot creates a [UniLogin auth intent](https://developer.unipile.com/v2.0/reference/startauthintent) and waits for a matching signed [account event](https://developer.unipile.com/v2.0/reference/webhooks-realtime-event-types). The server verifies the account with Unipile before completing the request in the original IGbot session.

A pilot check obtained a code valid for five minutes without connecting an Instagram account. Use the countdown on the page. Issuing a code alone doesn’t verify approval, identity or message delivery. See the [two-phone acceptance test](../README.md#two-phone-acceptance-test).

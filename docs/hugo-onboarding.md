# Optional Hugo setup

Someone who says hello in a new private chat sees **Set up Hugo** and **Maybe later**. A direct task goes straight to the task. The invitation stays out of groups and ongoing forms. Ignoring the invitation or tapping **Maybe later** leaves chat available. Ask for “set up Hugo” or “update my booking details” anytime. “Setup link” requests a plain URL for Instagram Web.

1. Open only a link from Hugo. Continue inside Instagram to save contact details, or open the private link in Safari or Chrome for Google sign-in.
2. Tap **Copy & open Instagram**. Paste the six-digit pairing message into the original private DM with Hugo and send it. If clipboard access is unavailable, type the message manually. Return to the browser to finish.
3. Save a booking name, email, US or Canadian phone number and city in any combination. Use the browser’s contact Autofill or select a [1Password Identity](https://support.1password.com/credit-card-address-filling/) if available. Review the fields before saving. Hugo reads only the named fields and the calendar preference. It has no access to a vault or other saved logins.
4. Optionally connect Google Calendar from the same page. When details have changed, **Save & connect Google Calendar** saves them before opening the provider. Free/busy checks run on request. Automatic event creation for confirmed haircuts starts off. A profile is separate from authorization to share details with a particular business.

### Email receipts

Hugo sends the confirmation image in the private chat as soon as a supported booking or waitlist entry is confirmed. If email receipts are off, Hugo offers a private link after the first confirmation. Open it within ten minutes, pair your browser, and choose **Save email & send a code**. Enter the six digits from your email on the setup page within ten minutes. Keep this email code out of Instagram. Only the browser pairing message goes in your private DM.

Choose **Verify & send my receipt** to receive that receipt and future ones automatically. The original receipt is available for 30 minutes after confirmation. If you already have setup open, finish there. Ignoring the invitation keeps receipts in Instagram. Hugo won't keep prompting you on later bookings.

A saved contact address alone leaves email receipts off. To change your preferences, ask Hugo to manage your settings, pair your browser and select **Turn off email receipts**. Changing the saved email turns off receipts until you verify the new address.

## Website sign-ins

Hugo’s setup does not connect every website account. The contact form supports ordinary browser Autofill. Delegated sign-in via [1Password Agentic Autofill for Browserbase](https://docs.browserbase.com/integrations/1password/agentic-autofill) would separately require an OAuth app registered in a 1Password Business account, eligible US-region Individual or Families accounts and desktop approvals. This deployment has no registered client for that flow. Customers should never send a password or a website’s verification code to Hugo. Complete sign-in on the destination site when necessary.

## Operator setup

1. Apply the additive schema in `scripts/schema.sql` to the dedicated Hugo database before rolling out the worker. Grant the worker read and write access to `bot_customer_profiles` and `bot_setup_sessions`. Keep these tables inaccessible to public clients.
2. Use active official Meta private DMs and the canonical HTTPS `APP_ORIGIN`. Set `HUGO_PERSONAL_SETUP=1` on that service. No new Instagram credentials, group routing or Google permissions are needed to chat.
3. For Calendar, configure the separate [requester project](hugo-salon-calendar.md). Use a distinct linking key. The callback is `/api/hugo-connect` on that origin. The worker rechecks the private account and pinned ID before calendar access. Keep links and OAuth values out of logs.
4. Configure [haircut partners](hugo-salon.md) and [approved restaurant links](hugo-concierge.md#restaurant-links-in-private-dms) separately. A saved profile or a pasted URL cannot authorize checkout. Hugo asks for missing details, shows the offer for these restaurant and Setmore bookings and waits for a direct yes. Unsupported pages, payments, verification and sensitive changes stay with the user.
5. To reuse contact details on an approved [request form](hugo-computer-use.md), add `savedDetailsFor` with value `restaurant`, `fitness` or `personal-care` to its entry in `HUGO_REQUEST_FORMS`. Use this only for a fixed-service, fee-free reservation or appointment without extra terms. Hugo reviews what it can request and checks the submission receipt. Generic forms have no verified service duration, so they do not create calendar events.

### Confirmation delivery

Apply the receipt tables from `scripts/schema.sql` on the same database used by the web service and workers. Keep `bot_booking_receipts`, `bot_receipt_mail_limits` and `bot_live_handoffs` private. In eligible private Meta DMs, Hugo can send a generated PNG after a verified result even when email is off. The image includes only the supported venue and booking facts. Meta can fetch the image through an unguessable link for five minutes. Exclude that route’s token from logs. Routine cleanup removes the encrypted summary and delivery record after about an hour. Email limits use hourly counters and hashed recipient keys.

For optional customer delivery, set the following server-side values on both the setup service and the workers. Leave the mode off until the sender is ready.

| Variable              | Value                                                        |
| --------------------- | ------------------------------------------------------------ |
| `HUGO_RECEIPT_EMAIL`  | `resend` to enable the opt-in flow, `off` to disable sending |
| `HUGO_RECEIPT_FROM`   | A bare email address on your verified sending domain         |
| `HUGO_RESEND_API_KEY` | A dedicated Resend sending key restricted to that domain     |

Hugo checks the same verified address and opt-in again before dispatch. A late opt-in cannot send earlier confirmations. The email code expires after ten minutes or five wrong attempts. Code requests are limited to one per minute and five per hour for each user and address. Provider acceptance does not guarantee inbox delivery. A missing image or email is never a reason to resubmit the booking.

### Operator practice preview

Use only a supervised private Meta DM designated by `HUGO_CHECKOUT_TEST_CHAT` with [link checkout](hugo-checkout.md) enabled. For an email preview, use the operator’s own active Gmail connection through Composio (`COMPOSIO_API_KEY`, `IGBOT_COMPOSIO_USER_ID`, `IGBOT_GMAIL_ACCOUNT_ID`). Hugo reads only the connected mailbox address and sends the labeled preview there via the dedicated Resend sender. It cannot target a customer or use their saved contact details.

From that DM, send **hugo test big way receipt for 4** once. Check for a clearly labeled Coquitlam waitlist preview in the private chat and, if configured, in the operator mailbox. It uses a fixed party of four and never joins the waitlist. This exercises both transports without a real merchant submission. Customer authorization and final receipt verification are tested separately with fixtures. Keep live previews out of automated QA.

## Privacy and recovery

With [100 Stars public lookup](hugo-salon.md#100-stars-guest-checkout) enabled, leave `HUGO_SETMORE_GUEST=0` to let customers finish on Setmore. The guest checkout requires operator approval before use and has only simulated receipt coverage. Once enabled and accepted by the customer, Hugo enters the name and phone in Browserbase. Setmore can save a customer record even if booking fails and may send text or WhatsApp reminders. Hugo leaves the email and comments fields blank. Calendar preferences apply only after receipt verification.

The invitation is a one-use fragment with a ten-minute lifetime. A same-origin exchange sets a secure HTTP-only browser cookie. Only the original signed private DM sender can verify the browser. Five bad attempts close access. A new invitation replaces the old session. Pairing grants 15 minutes to manage encrypted preferences. Profile changes invalidate pending quotes that rely on the old revision. Disabling personal setup prevents use of saved preferences.

The Google callback must arrive in the verified browser and match the live attempt. An unmatched or expired grant cannot be used by a worker. If an authorization was interrupted, review Google account access and remove any unused connection in Composio. A failed calendar write does not trigger another booking. Check Google before adding the event manually.

Use **Forget my details** to remove the profile and disconnect its calendar. Existing bookings and events remain. A chat stop invalidates the setup session. For a stopped chat use the operator deletion process in `/data-deletion`, including removal of the linked Composio account. Retain the opt-out.

Run `npm run qa` for the signed webhook, database, receipt, browser and mobile tests. Use simulated providers for submissions. Check a live private conversation separately with “setup link” and its pairing message. Close setup without saving for a read-only profile check.

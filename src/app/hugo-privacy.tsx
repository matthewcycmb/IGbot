import type { ReactNode } from 'react';

export type Guide = {
  title: string;
  intro: string;
  sections: [string, ReactNode][];
  related: string;
};

const contact = <a href="https://www.instagram.com/hugothedog.co/">@hugothedog.co</a>;
const stop = (
  <>
    Send <strong>stop</strong> or <strong>unsubscribe</strong> in your private chat, or{' '}
    <strong>Hugo stop</strong> in an approved group. This turns off Hugo for everyone in that conversation,
    clears its recent context, plans, tasks and unsubmitted drafts, and cancels pending reminders. It leaves a
    record of the opt-out. It does not cancel a booking or order already sent to a business.
  </>
);

export const hugoGuides: Record<string, Guide> = {
  'privacy-policy': {
    title: 'Hugo privacy policy',
    intro:
      'Updated December 29, 2026. Hugo is an AI assistant on Instagram. This policy covers private messages to @hugothedog.co and groups where Hugo has been enabled.',
    sections: [
      [
        'What Hugo can see',
        <>
          Messaging Hugo doesn’t connect your own inbox. Hugo receives messages sent to its account through
          Meta’s Instagram API. Unipile connects to Hugo’s account for groups and may also receive inbox data.
          In approved groups, Hugo can process new messages even when nobody mentions it. Other members can
          see replies and reminders posted in the group. The operator of {contact} can read messages in the
          account’s inbox and review requests.
        </>,
      ],
      [
        'What we use and why',
        'We use message text, replies, reactions, edits, timestamps, Instagram account and conversation identifiers and message IDs to understand context, answer questions, coordinate plans and send reminders. Shared places, contact details and voice notes help us carry out requests. Delivery and usage records help us prevent duplicate replies, honor opt-outs, investigate errors and enforce limits.',
      ],
      [
        'When AI processes messages',
        <>
          Hugo may send <a href="https://openai.com/policies/privacy-policy/">OpenAI</a> up to 20 messages
          from the same chat over the previous 24 hours, voice transcripts and short audio clips for
          transcription. For a quick answer, Hugo may send a standalone question or greeting through{' '}
          <a href="https://openrouter.ai/docs/guides/privacy/data-collection">OpenRouter</a> to Moonshot AI’s
          Kimi. This request excludes previous messages and account identifiers, but can include personal
          details you type. Moonshot AI may retain the text.
        </>,
      ],
      [
        'Searches, bookings and reminders',
        'Searches can include a location, preferences, time and group size. For actions you request, Hugo may share the necessary details, such as a name, phone number or email, with the relevant business, booking site or connected service. These services handle submitted details under their own policies. Anyone with a private calendar link can see its reminder until the link expires.',
      ],
      [
        'Shopping carts',
        'When you ask for an item, Hugo can send the product search or identifier and quantity to the shop and Shopify. For supported products Hugo creates a guest cart without your saved contact or payment details. Your private link opens once and expires in 30 minutes. Anyone with the link can open the cart, so keep it private. The shop controls how long it keeps carts and handles payment.',
      ],
      [
        'Paying a restaurant',
        'When you open a menu or checkout, the restaurant and its payment provider handle your payment. Keep card details out of Instagram. For participating restaurants, Hugo shares a random order reference with Stripe and checks payment and pickup notices against your request. Hugo keeps an encrypted link between the reference and your chat for up to two hours. Stopping Hugo does not cancel a purchase.',
      ],
      [
        'Email reminders',
        'Hugo sends a reminder through Resend only when you ask for email delivery to your verified address. Verifying your address for receipts alone does not turn on email reminders. DM “cancel email reminders” to cancel pending email reminders.',
      ],
      [
        'Restaurant booking links',
        'In a private chat, a link can identify a restaurant that Hugo supports. For these bookings, Hugo checks openings in Browserbase and asks you to approve the specific offer before sending your name, phone number and reservation details to the restaurant’s booking site.',
      ],
      [
        'Finishing a Big Way waitlist entry',
        'If Snappy needs you to finish, Hugo may send a private, single-use link that expires in five minutes. Keep it private. Hugo encrypts the waitlist details. If you choose Live View, Hugo fills your name, mobile number and party size in an isolated Browserbase session in the US for up to two minutes. You handle verification and decide whether to join. Hugo checks the resulting receipt. A verified setup session can skip the last four digits. If you choose to remember this browser after entering them, a cookie lets you skip that check for the same chat and number for up to 30 days. Remembering a new browser replaces the previous one. Clear site data on this browser or use the forget option in Hugo setup to remove access. If you choose direct prefill instead, Snappy’s web address includes your name and number and may appear in browser history and site logs. You can open a blank form instead.',
      ],
      [
        'Places and travel',
        'Hugo may use Google Places to find a business, Browserbase to check booking pages, and OpenTable or Mindbody to look for openings. For flight and hotel searches, Hugo may send Duffel airports or a city centre, dates and the number of adults. A search does not make a booking. Keep passport and payment details out of chat. If you open a separate travel site, its own privacy policy applies.',
      ],
      [
        'When you approve a phone call',
        'Hugo uses Vapi to call the business and share your booking name and request. Hugo identifies itself as an AI assistant and explains that the call is transcribed. We disable Vapi’s audio recording and use the transcript to check what the business confirmed. Vapi and its providers may retain call data under their own policies. Stopping Hugo cannot undo a call already placed.',
      ],
      [
        'Optional private setup',
        'In a private DM, you can ask to set up Hugo. The one-use link expires after ten minutes. Verify your browser by sending its pairing code only to Hugo. You can save a name, phone number, email and city to use on supported bookings. Using Autofill here shares only the fields you save and does not give Hugo access to a password manager. We encrypt these details and your calendar connection reference and keep them until you change or remove them. Google Calendar access uses Composio. You can ask Hugo to check for conflicts or add a supported booking to your calendar. You can also choose to add confirmed haircuts automatically. Review the permissions on Google’s consent screen before connecting.',
      ],
      [
        'Confirmation images in private chats',
        'After verifying a supported booking or waitlist entry, Hugo may send a summary image in your private Instagram chat. It can show the business, location, service, local time and party size. Hugo leaves out your name, contact details and booking reference. Meta gets the image through a temporary link. Anyone with that link can view it for up to five minutes. The image in Instagram may remain after the link expires.',
      ],
      [
        'Optional email receipts',
        <>
          Saving a booking email alone leaves receipts off. If you request a code, Resend receives your
          address and sends the code. Enter it on the setup page within ten minutes to turn on receipts for
          future supported bookings and waitlist entries. If Hugo offered to email the receipt in your chat,
          verifying within 30 minutes of confirmation includes that receipt too. Resend handles delivery of
          the summary and image to your verified address. To stop these emails, DM Hugo{' '}
          <strong>manage my settings</strong>, verify your browser and choose{' '}
          <strong>Turn off email receipts</strong>. Changing your saved address also turns them off.
          Businesses may send their own confirmations.
        </>,
      ],
      [
        'Haircut appointments',
        'Hugo can check public appointment listings using Browserbase and Stagehand. Looking up an opening does not require your name or phone number. When you supply the requested details or approve a specific offer that uses your saved details, Hugo can send them to the shop or its scheduling service. Square may create a customer profile even if the appointment fails. If you ask Hugo to check or update your connected calendar, Composio handles the request with Google Calendar.',
      ],
      [
        '100 Stars guest checkout',
        <>
          By default you finish booking on Setmore yourself. If Hugo offers to book a haircut with Alex at 100
          Stars in Coquitlam, Hugo waits for you to say yes to the quoted appointment. The shop allows
          cancellation or rescheduling up to one hour before your appointment. Contact the shop to make a
          change after booking.
          <br />
          <br />
          After your approval, Hugo enters your name and phone number into Setmore’s guest form in a remote
          browser hosted by Browserbase in the United States. Hugo requests that Browserbase turn off session
          recording and logging. Setmore and the shop may keep a customer record even if the booking fails.
          You may receive appointment reminders by text or WhatsApp. Hugo leaves email and comments blank.
        </>,
      ],
      [
        'Where information goes',
        <>
          Vercel hosts Hugo and Supabase provides its database in the United States. Providers may process
          information outside your country. We use essential cookies for operator sign-in and account setup.
          Instagram and <a href="https://www.unipile.com/privacy-policy/">Unipile</a> keep their own records.
          We don’t sell chat data or use it for advertising.
        </>,
      ],
      [
        'How long Hugo keeps information',
        <>
          Recent chat context is encrypted and expires about 24 hours after its last update. Tasks expire
          after a day. We keep plans for seven days after the event. Scheduled reminder text stays encrypted
          until delivery, cancellation or expiry. Private form drafts expire after ten minutes and other
          unsubmitted requests after a day. We keep submitted requests and merchant receipts for up to seven
          days after their latest update. Routine cleanup removes separate image delivery records and
          encrypted summary details after about an hour. To limit email requests, Hugo uses hourly counters
          keyed by a hash of your email address. Hugo clears the encrypted call request when processing
          finishes. Routine cleanup removes call queue records older than 24 hours.
        </>,
      ],
      [
        'What may stay longer',
        'Delivery records can remain for 30 days after the scheduled time. We may keep conversation identifiers, routing settings and opt-out records longer to deliver messages correctly and respect your choices. Routine cleanup runs periodically. Instagram messages, calendar copies and third-party records have separate lifetimes.',
      ],
      ['How to stop Hugo', stop],
      [
        'Get help from a person',
        <>
          DM {contact} with “report a problem” or “talk to a human.” Asking for a human pauses automated chat
          replies in that DM until the operator closes the handoff. Scheduled reminders stay active unless you
          cancel them. Keep personal details out of groups.
        </>,
      ],
      [
        'Support and deletion records',
        'The operator reviews requests in Instagram. Hugo records a reference, the type of request, a conversation ID, a coded sender ID and timestamps in a separate support queue. The queue does not copy your message text. Open requests stay in the queue for review. Routine cleanup removes closed requests after seven days.',
      ],
      [
        'Contact and deletion',
        <>
          For privacy questions, access, corrections or deletion, send a private Instagram message to the
          operator of {contact}. See <a href="/data-deletion">how to request deletion</a> for the details to
          include. We’ll post policy changes on this page with an updated date.
        </>,
      ],
    ],
    related: 'data-deletion',
  },
  'data-deletion': {
    title: 'Delete your Hugo data',
    intro:
      'You can stop Hugo in a chat and ask the operator to delete information associated with your account.',
    sections: [
      ['Stop Hugo in a chat', stop],
      [
        'Remove saved details',
        'DM “set up Hugo” and verify your browser. Choose “Forget my details” and “Remove my setup” to erase your saved preferences and disconnect your calendar. Existing appointments and calendar events stay in place. You can also revoke access in your Google account. Stopping a chat closes setup sessions and leaves your saved profile in place. If you’ve stopped Hugo, contact the operator below to request deletion.',
      ],
      [
        'Request deletion privately',
        <>
          Send a private Instagram message to {contact} from the account you used with Hugo. Write “delete my
          data” or “Privacy request — delete my Hugo data.” Mention whether the request concerns a private
          chat or a group and, if helpful, the approximate date. Keep other people’s messages, passwords,
          security codes and payment details out of your request.
        </>,
      ],
      [
        'What happens next',
        'The operator reviews requests manually and may ask you to verify the account before removing associated data. You can still request deletion after stopping Hugo. In that case Hugo stays silent. Ask the operator for confirmation in the same conversation. An automated reply does not confirm deletion. A minimal record may remain to honor a stop request or meet legal obligations.',
      ],
      [
        'Copies outside Hugo',
        'Deleting Hugo’s records does not remove messages or images from Instagram, receipts in your email, copies saved by other participants or reminders imported into a calendar. Manage those copies in the relevant app. Contact the business directly about data it received for a booking or order.',
      ],
    ],
    related: 'privacy-policy',
  },
  support: {
    title: 'Hugo support',
    intro: 'Hugo is an AI assistant. You can reach the people behind Hugo in the same Instagram inbox.',
    sections: [
      [
        'Talk to a person',
        <>
          Send “talk to a human” in a private DM to {contact}. Hugo pauses automated chat replies until the
          operator closes your request. Existing reminders stay scheduled. Use “cancel my reminder” to cancel
          a reminder.
        </>,
      ],
      [
        'Report a problem',
        'Send “report a problem” in a private DM. Include a short description after a colon if helpful. Keep any reference Hugo gives you. Leave out passwords, payment details, verification codes and other people’s messages.',
      ],
      ['Stop Hugo', stop],
      [
        'Delete your data',
        <>
          Send “delete my data” in a private DM. The operator reviews requests manually. Read the{' '}
          <a href="/data-deletion">deletion instructions</a> for what happens next.
        </>,
      ],
    ],
    related: 'privacy-policy',
  },
};

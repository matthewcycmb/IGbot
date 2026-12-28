import Link from 'next/link';
import { notFound } from 'next/navigation';
import { GuideLinks } from '../guide-links';
import { hugoGuides, type Guide } from '../hugo-privacy';

const organizerGuides: Record<string, Guide> = {
  blog: {
    title: 'How it works',
    intro: 'You ask Maya, “Lunch Friday at 3pm?” She’s in. Here’s what happens next.',
    sections: [
      [
        'A quick double-check',
        'IG bot asks you both to confirm Friday at 3pm in the same Instagram DM. If Maya adds “Let’s meet at The Keg,” IG bot sends a fresh confirmation with the restaurant. Each of you reacts ❤️ to the latest message.',
      ],
      [
        'Lunch is on',
        'Once you both confirm, IG bot posts “locked in!” with the date, time and place. You can find lunch under Your plans, even after a week of sharing reels.',
      ],
      [
        'One less thing to remember',
        'If you confirm more than a day ahead, IG bot checks in on Thursday at 3pm to see if lunch still works.',
      ],
    ],
    related: 'confirmations',
  },
  'privacy-policy': {
    title: 'Privacy',
    intro:
      'New messages in all eligible DMs and groups are included by default. You can turn off individual chats under Conversations.',
    sections: [
      [
        'Who handles your messages?',
        'When you approve, UniLogin shares your Instagram browser session with Unipile. Unipile can send IG bot updates from across your inbox. When AI checks are on, IG bot sends OpenAI short, masked excerpts to check whether you’ve agreed on a plan.',
      ],
      [
        'How long does IG bot keep them?',
        <>
          IG bot encrypts recent chat text and keeps it for about 24 hours. It keeps plan details for seven
          days after the event. <a href="https://www.unipile.com/privacy-policy/">Unipile</a> and{' '}
          <a href="https://developers.openai.com/api/docs/guides/your-data">OpenAI</a> have separate retention
          policies.
        </>,
      ],
      [
        'Removing your data',
        'Choose Disconnect and delete to remove your connection, saved plans and local message data. Messages already sent in Instagram stay there.',
      ],
    ],
    related: 'acceptable-use-policy',
  },
  terms: {
    title: 'Pilot guide',
    intro:
      'Only the person connecting Instagram needs a private invite. Friends can keep using Instagram as usual.',
    sections: [
      [
        'Connect your account',
        'Sign in only at Instagram.com in the browser where you’ll approve. Open your private invite, choose Connect Instagram and keep the tab open. IG bot never asks for your Instagram password.',
      ],
      [
        'On iPhone or iPad',
        'Approval in Safari is experimental. It requires a signed private build of IGbot Approval for iOS or iPadOS 17 or later. There’s no public release. Review UniLogin’s permissions and enable it in Safari settings. In the same Safari profile, tap Copy code on IG bot, then open the page menu and choose UniLogin → Link a profile. Paste the code.',
      ],
      [
        'On a computer or Android',
        'Open UniLogin in Chrome, Edge or Firefox on your computer. Choose Link a profile and enter the code, even if you started on a phone. Firefox for Android also offers the add-on. Approval there is experimental.',
      ],
      [
        'Check the account',
        'Verify the Instagram username before approving access for Unipile. Return to the original IG bot tab. After verification, choose Open Instagram DMs.',
      ],
      [
        'Choose where IG bot helps',
        'All eligible DMs and groups are on by default, including new chats. Ask your friends first. Open Conversations to turn a chat off. This removes its plans and cancels its reminders.',
      ],
      [
        'Make your first plan',
        'Try “Lunch Friday at 3pm at The Keg?” in Instagram. Once your friend agrees, look for the assistant’s message. Both of you can react ❤️ to confirm. Open Your plans to see the details later.',
      ],
    ],
    related: 'acceptable-use-policy',
  },
  support: {
    title: 'Help',
    intro: 'Trouble confirming a plan? Start here.',
    sections: [
      [
        'Why didn’t IG bot ask us to confirm?',
        'Check that the chat is on under Conversations. Include the activity, day and time, like “Coffee Saturday at 10am?” IG bot waits for someone to agree. You can choose a place later.',
      ],
      [
        'Why does it say one of two confirmed?',
        'Each of you needs to react ❤️ to the assistant’s latest question. Long-press that message and choose the red heart. A heart sent as a separate message or a typed “yes” won’t count.',
      ],
      [
        'What does “Delivery unverified” mean?',
        'Check the DM before sending anything. If the message is missing and you see Copy message under Your plans, you can paste it into the chat.',
      ],
      [
        'Who can approve a change?',
        'Only the person who connected Instagram can approve a change. Reply “ok” directly to the assistant’s latest proposal in the DM. Then everyone reacts ❤️ to the new confirmation.',
      ],
      [
        'How do I cancel lunch?',
        'Tell the chat “I have to cancel.” When the assistant asks, reply “reschedule” or “just cancel.” To cancel immediately, send /cancel lunch.',
      ],
    ],
    related: 'status',
  },
  'acceptable-use-policy': {
    title: 'Using IG bot with friends',
    intro:
      'Give your friends a heads-up before you turn on automatic messages. They won’t need to sign up or install anything.',
    sections: [
      [
        'Ask first',
        'Try “Want to use IG bot for our plans? It reads new messages here and checks in when we pick a time.” Give everyone in the chat a chance to agree.',
      ],
      [
        'Make it clear who’s speaking',
        'IG bot sends messages from your Instagram account and signs each one as your personal assistant.',
      ],
      [
        'Give each other a way out',
        'Anyone can send “stop” to turn off IG bot for the whole chat. You can’t undo that choice on the website. To call off just one plan, reply /cancel to its confirmation.',
      ],
    ],
    related: 'privacy-policy',
  },
  confirmations: {
    title: 'Confirmations and check-ins',
    intro: 'Everything happens in the Instagram chat where you made the plan.',
    sections: [
      [
        'When you agree on a plan',
        'IG bot repeats the activity, date, time and any place you picked. Check the details and react ❤️ to the prompt. Once everyone confirms, you’ll see “locked in!”',
      ],
      [
        'Can we pick a place later?',
        'Yes. “I work at Metrotown” is a detail about your day. “Let’s meet at Metrotown” gives your lunch a meeting place. When you add the first place, IG bot automatically asks everyone to confirm again.',
      ],
      [
        'Different time or place?',
        'Try “Can we move lunch to 4pm?” or “Let’s meet at Earls instead.” The assistant pauses the old reminder and asks the organizer to approve the new details. Once the organizer replies “ok,” everyone reacts ❤️ to the new confirmation. Earlier hearts don’t carry over.',
      ],
      [
        'Cancel or reschedule?',
        'If someone says “I have to cancel,” the assistant asks whether to reschedule or just cancel. Reply “reschedule” and suggest a new day and time, or “just cancel” to call it off. Send /cancel lunch to cancel immediately.',
      ],
      [
        'The day before',
        'For plans confirmed more than a day ahead, IG bot checks in once at the same local time. For Friday lunch, you might see “still good for lunch tomorrow at 3pm at The Keg?” on Thursday.',
      ],
      ['Still going?', 'React ❤️ to the new question. When everyone confirms again, IG bot posts “all set!”'],
    ],
    related: 'support',
  },
  status: {
    title: 'Connection status',
    intro: 'Check your connection in the same browser you used to set up IG bot.',
    sections: [
      [
        'Where to check your connection',
        <>
          Open <Link href="/">Your plans</Link> to check for a pause, an Instagram sign-in request or a
          service interruption. If your session has expired, use your private invite to get back in.
        </>,
      ],
      [
        'If Instagram disconnects',
        'Choose Reconnect Instagram. If your existing approval has expired, follow the steps to approve your profile again. Check upcoming plans with your friends after a gap.',
      ],
      [
        'If a check-in is due',
        'While automatic reminders are unavailable, open the original DM and check in with your friend yourself.',
      ],
    ],
    related: 'terms',
  },
};

// The two deployments have different inbox access, controls and operators.
const hugo = process.env.HUGO_DASHBOARD === '1';
const guides: Record<string, Guide> = hugo ? { ...organizerGuides, ...hugoGuides } : organizerGuides;
const isHugoGuide = (slug: string) => hugo && Object.hasOwn(hugoGuides, slug);
export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(guides).map((guide) => ({ guide }));
}

type Props = { params: Promise<{ guide: string }> };

function getGuide(slug: string) {
  if (!Object.hasOwn(guides, slug)) notFound();
  return guides[slug];
}

export async function generateMetadata({ params }: Props) {
  const slug = (await params).guide;
  const guide = getGuide(slug);
  if (isHugoGuide(slug))
    return { title: guide.title, description: guide.intro, robots: { index: true, follow: true } };
  return { title: guide.title + ' | IG bot', description: guide.intro };
}

export default async function GuidePage({ params }: Props) {
  const { guide } = await params;
  const { title, intro, sections, related } = getGuide(guide);
  return (
    <div className="marketing-site">
      <main id="content" className="legal-page">
        <div className="back-button">
          <Link href="/#home">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M10 5.75L3.75 12L10 18.25M4.5 12H20.25" />
            </svg>
            Home
          </Link>
        </div>
        <article className="legal">
          <div className="legal__section">
            <h1>{title}</h1>
            <p>{intro}</p>
          </div>
          {sections.map(([heading, copy]) => (
            <section className="legal__section" key={heading}>
              <h2>{heading}</h2>
              <p>{copy}</p>
            </section>
          ))}
          <p>
            <Link href={'/' + related}>{guides[related].title}</Link>
          </p>
        </article>
        {!isHugoGuide(guide) && (
          <div className="legal-page__links">
            <GuideLinks current={guide} />
          </div>
        )}
      </main>
    </div>
  );
}

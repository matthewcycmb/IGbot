import { formatPrompt } from '../planner/messages';

// The original phone photos carry a live HTML text overlay.
function ThreadHeader() {
  return (
    <div className="dm__head" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M15 4 7 12l8 8" />
      </svg>
      <i></i>
      <b>Maya</b>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M4 3h3l2 5-2 2q2 5 7 7l2-2 5 2v3q0 2-3 1C9 19 5 15 3 6Q2 3 4 3Z" />
      </svg>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M5 5h8q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3Z M16 10l6-4v12l-6-4" />
      </svg>
    </div>
  );
}
function Composer() {
  return (
    <div className="dm__compose" aria-hidden="true">
      <span>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          <path d="M9 5h6l2 3h3q2 0 2 2v8q0 2-2 2H4q-2 0-2-2v-8q0-2 2-2h3z M16 14a4 4 0 1 1-8 0 4 4 0 1 1 8 0" />
        </svg>
      </span>
      <b>Message…</b>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M9 5a3 3 0 0 1 6 0v6a3 3 0 1 1-6 0Z M5 10v1a7 7 0 1 0 14 0v-1 M12 18v4" />
      </svg>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3Z M4 17l5-5 5 5 3-3 4 4 M16 8a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 1 1 2.4 0" />
      </svg>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20Z M7 12h10M12 7v10" />
      </svg>
    </div>
  );
}

type Line = ['in' | 'out' | 'assistant' | 'reaction', string];
type Example = { photo: string; stamp: string; lines: Line[] };
// Compress the blank line for the illustrated phone screens.
const invite = (time: string) =>
  formatPrompt({ title: 'lunch', day: 'friday, jan 8', time, location: 'The Keg' }, 'Sam', 1).replaceAll(
    '\n\n',
    '\n',
  );
export type Scene = 'invite' | 'confirmed' | 'checkin' | 'change';
const examples: Record<Scene, Example> = {
  invite: {
    photo: 'reschedule',
    stamp: 'Tuesday 12:57 PM',
    lines: [
      ['out', 'Lunch Friday at 3pm at The Keg?'],
      ['in', 'yes!! i’m down 🙌'],
      ['assistant', invite('3pm')],
    ],
  },
  confirmed: {
    photo: 'flight-delay',
    stamp: 'Tuesday 12:58 PM',
    lines: [
      ['assistant', invite('3pm')],
      ['reaction', '❤️ 2'],
      [
        'assistant',
        "locked in! lunch on friday, jan 8 at 3pm\nat The Keg.\n/cancel to call it off\n- sam's personal assistant",
      ],
    ],
  },
  checkin: {
    photo: 'voice-note',
    stamp: 'Thursday 3:00 PM',
    lines: [
      [
        'assistant',
        "still good for lunch tomorrow at 3pm\nat The Keg?\n❤️ to confirm\n- sam's personal assistant",
      ],
      ['reaction', '❤️ 2'],
    ],
  },
  change: {
    photo: 'link-payment',
    stamp: 'Thursday 3:04 PM',
    lines: [
      ['in', 'can we move lunch to 4pm?'],
      [
        'assistant',
        "sam, does this change work for you?\nlunch on friday, jan 8 at 4pm\nat The Keg\nreply “ok” and i’ll ask everyone to confirm.\n- sam's personal assistant",
      ],
      ['out', 'ok'],
      ['assistant', invite('4pm')],
    ],
  },
};
const speakers = {
  in: 'Maya says',
  out: 'Sam says',
  assistant: 'IG bot says',
  reaction: 'Sam and Maya reacted',
};
export function PhoneExample({ scene }: { scene: Scene }) {
  const { photo, stamp, lines } = examples[scene];
  const variants = scene !== 'change';
  return (
    <div className="landing__photo">
      <img
        src={'/igbot/' + photo + (variants ? '-1024' : '') + '.webp'}
        srcSet={
          variants
            ? [600, 824, 1024].map((w) => '/igbot/' + photo + '-' + w + '.webp ' + w + 'w').join(', ')
            : undefined
        }
        sizes={variants ? '(min-width: 769px) 600px, 100vw' : undefined}
        alt=""
        width="600"
        height="800"
        loading="lazy"
      />
      <div className={'dm dm--' + scene} role="group" aria-label="Example Instagram DM between Sam and Maya">
        <div className="dm__thread">
          <ThreadHeader />
          <div className="dm__stamp">{stamp}</div>
          {lines.map(([who, text]) => (
            <div className={'dm__' + who} key={text}>
              <span className="visually-hidden">{speakers[who]} </span>
              {text}
            </div>
          ))}
          <Composer />
        </div>
      </div>
    </div>
  );
}

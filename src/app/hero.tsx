'use client';

import { Fragment, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { GuideLinks } from './guide-links';
import { mountLanding } from './landing-motion';
import { PhoneExample, type Scene } from './phone-example';
import type { ApprovalBrowser } from './pairing';
import { Stickman } from './stickman';

export function Logo({ bot = false }: { bot?: boolean }) {
  return (
    <a className="logo" aria-label={bot ? 'Hugo home' : 'IG bot home'} href="/#home">
      {bot ? 'Hugo' : 'IG bot'}
    </a>
  );
}

export function Navigation({ onOpen, bot }: { onOpen: (value: 'how' | 'privacy') => void; bot?: boolean }) {
  return (
    <header>
      <Logo bot={bot} />
      <nav>
        <button onClick={() => onOpen('how')}>How it works</button>
        <button onClick={() => onOpen('privacy')}>Privacy</button>
      </nav>
    </header>
  );
}

function words(text: string, start = 0) {
  return text.split(' ').map((word, i) => (
    <Fragment key={i}>
      {i > 0 && ' '}
      <span className="w" style={{ '--i': i + start } as CSSProperties}>
        {word}
      </span>
    </Fragment>
  ));
}

function Examples() {
  const parts = [
    ['Ask a friend to'],
    ['grab lunch,', 'fork-knife'],
    ['get coffee,', 'cup-hot'],
    ['or'],
    ['see a movie.', 'popcorn'],
    ['Once you agree on a'],
    ['day', 'calendar'],
    ['and'],
    ['time,', 'clock'],
    ['IG bot asks you both to confirm in the same Instagram DM.'],
  ];
  let index = 0;
  return (
    <div className="home__examples">
      <p className="reveal-text">
        {parts.map(([text, icon], i) => {
          const label = words(text, index);
          index += label.length;
          return (
            <Fragment key={text}>
              {i > 0 && ' '}
              {icon ? (
                <span className="home__task" role="button" tabIndex={0}>
                  {label}
                  <span className="reaction-anchor" aria-hidden="true">
                    <span className="reaction">
                      <span className="reaction__icon">
                        <canvas data-icon={icon} width={36} height={36} />
                      </span>
                    </span>
                  </span>
                </span>
              ) : (
                label
              )}
            </Fragment>
          );
        })}
      </p>
    </div>
  );
}

function Story({
  id,
  icons,
  title,
  text,
  children,
}: {
  id: string;
  icons: string[];
  title: string;
  text?: string;
  children?: ReactNode;
}) {
  const copy = (
    <>
      <div className="landing__doodles" aria-hidden="true">
        {icons.map((icon) => (
          <div className="landing__doodle" key={icon}>
            <canvas data-icon={icon} width={0} height={0} />
          </div>
        ))}
      </div>
      <div className="landing__text">
        <h2 className="reveal-text">{words(title)}</h2>
        {text ? <p className="reveal-text">{words(text)}</p> : <Examples />}
      </div>
    </>
  );
  return (
    <section className={'landing__section' + (children ? '' : ' landing__section--apps')} data-reach={id}>
      {children ? (
        <>
          <div className="landing__copy">{copy}</div>
          <div className="landing__photos">{children}</div>
        </>
      ) : (
        copy
      )}
    </section>
  );
}

function Phone({ scene, caption }: { scene: Scene; caption: string }) {
  return (
    <figure>
      <PhoneExample scene={scene} />
      <div className="landing__float" aria-hidden="true">
        <div className="landing__float-photo" />
        <p className="reveal-text">{words(caption)}</p>
      </div>
      <figcaption className="reveal-text">{words(caption)}</figcaption>
    </figure>
  );
}

export const instagramInbox = 'https://www.instagram.com/direct/inbox/';

export function ApprovalHint({ browser }: { browser: ApprovalBrowser }) {
  if (browser === 'ios-safari' || browser === 'ios-other')
    return (
      <span className="safari-hint">
        {browser === 'ios-other' && 'Open your private IG bot invite in Safari. '}
        Experimental setup requires the private IGbot Approval build with UniLogin enabled in Safari.
      </span>
    );
  return browser === 'mobile' ? 'Approve once on your computer.' : 'Approve once in this browser.';
}

type Props = {
  fast: boolean;
  inbox: boolean;
  ai: boolean;
  browser: ApprovalBrowser;
  busy: boolean;
  connected: boolean;
  openInbox: boolean;
  connect: () => void;
  login: () => void;
  how: () => void;
};

export function Hero({ fast, inbox, ai, browser, busy, connected, openInbox, connect, login, how }: Props) {
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    mountLanding(main.current!, controller.signal);
    return () => controller.abort();
  }, [fast, connected, openInbox]);

  return (
    <div className="marketing-site">
      <main className="landing" id="content" ref={main}>
        <div className="landing__top">
          <header className="landing__header">
            <a href="#content" className="landing__wordmark" aria-label="IG bot home" onClick={backToTop}>
              IG bot
            </a>
            <nav className="landing__nav">
              {fast && !connected ? (
                <button onClick={how}>How it works</button>
              ) : (
                <button onClick={login}>{connected ? 'Your plans' : 'Log in'}</button>
              )}
            </nav>
          </header>
          <section className="landing__hero">
            <a href="#content" aria-label="IG bot home" className="landing__stickman" onClick={backToTop}>
              <Stickman />
            </a>
            <h1 className="reveal-text">
              {words('An assistant that')}
              <br />
              {words('lives in your DMs and', 3)}
              <br />
              {words('remembers your plans.', 8)}
            </h1>
            <div className="landing__cta-slot">
              {fast && !connected && (
                <div className="connection-hint">
                  <ApprovalHint browser={browser} />
                  <div>
                    Unipile gets access to your Instagram session.
                    {inbox
                      ? ' IG bot reads new messages and sends confirmations and reminders in all eligible DMs and groups.'
                      : ' Choose a chat to enable automatic replies.'}
                    {ai && ' OpenAI checks masked excerpts.'}
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
        <Story id="tasks" icons={['ring']} title="Make plans like you always do">
          <Phone
            scene="invite"
            caption="Pick a spot now or later. If you add one later, IG bot asks you both to confirm again."
          />
          <Phone
            scene="confirmed"
            caption="React ❤️ to the assistant’s message to confirm. Once you both do, IG bot posts the details."
          />
        </Story>
        <Story
          id="anywhere"
          icons={['bell', 'message-circle']}
          title="“Are we still on for tomorrow?”"
          text="Let IG bot ask this time. If you confirm more than a day ahead, it checks in once the day before you meet."
        >
          <Phone scene="checkin" caption="Lunch on Friday at 3 pm? Expect a check-in on Thursday at 3 pm." />
        </Story>
        <Story
          id="privacy"
          icons={['clock']}
          title="Need an extra hour?"
          text="Need to move lunch or switch restaurants? Once you reply “ok” to the assistant’s proposal, you and your friend confirm the new details with a fresh ❤️."
        >
          <Phone
            scene="change"
            caption="Can’t make it? Tell the assistant “reschedule” or “just cancel” when it asks."
          />
        </Story>
        <Story
          id="apps"
          icons={['calendar']}
          title="Find your plans, even 40 reels later"
          text="Add your private IG bot calendar to see lunch alongside the rest of your week. Your friend won’t get a calendar invite."
        />
        <Story
          id="about"
          icons={['heart']}
          title="You choose the chats"
          text="IG bot signs each message it sends from your account. New messages in eligible DMs and groups are included by default. Turn off any chat under Conversations. Anyone in the chat can type “stop” to opt out."
        />
        <div className="landing__cta">
          {openInbox ? (
            <a className="landing__cta-link" rel="noreferrer" href={instagramInbox}>
              <span>Open Instagram DMs</span>
              <NextArrow />
            </a>
          ) : (
            <button className="landing__cta-link" onClick={connect} disabled={busy}>
              <span>{connected ? 'Your plans' : 'Connect Instagram'}</span>
              <NextArrow />
            </button>
          )}
        </div>
        <GuideLinks landing />
      </main>
    </div>
  );
}

function backToTop(event: React.MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  window.scrollTo(0, 0);
}

function NextArrow() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9.5 18.25L15.75 12L9.5 5.75" />
    </svg>
  );
}

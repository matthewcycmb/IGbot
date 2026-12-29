'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, Check, ChevronRight, Copy, LoaderCircle } from 'lucide-react';
import s from './connect.module.css';

const chat = 'https://ig.me/m/hugothedog.co';
type Details = { name: string; phone: string; area: string; calendar: boolean };
type Profile = Details & {
  state: 'ready';
  tag: string;
  calendarAvailable: boolean;
  calendarConnected: boolean;
};
type Session = Profile | { state: 'pending'; code: string; tag: string } | { state: 'expired' | 'forgotten' };
type Screen = Session | { state: 'browser' | 'opening' | 'saved' | 'skipped' };
type Request =
  | { action: 'begin'; token: string }
  | { action: 'status'; tag?: string }
  | { action: 'connectCalendar' | 'disconnectCalendar' | 'forget' | 'finish'; tag: string }
  | ({ action: 'save'; tag: string } & Details);

async function request(body: Request): Promise<Session | { url: string }> {
  const response = await fetch('/api/hugo-connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    referrerPolicy: 'origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(16000),
    body: JSON.stringify(body),
  });
  if ([401, 403, 410].includes(response.status)) return { state: 'expired' };
  if (response.status === 429) throw new Error('Please wait a moment, then try again.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Please try again.');
  if (
    body.action === 'connectCalendar' &&
    /^https:\/\/connect\.composio\.dev\/link\/[\w-]+$/.test(result.url)
  )
    return { url: result.url };
  if (result.state === 'expired' || result.state === 'forgotten') return result;
  if (result.tag && (!('tag' in body) || !body.tag || result.tag === body.tag)) {
    if (result.state === 'ready' || (result.state === 'pending' && /^\d{6}$/.test(result.code)))
      return result;
  }
  throw new Error('I couldn’t verify that request. Please try again.');
}

function CopyButton({ link, code }: { link?: boolean; code?: string }) {
  const [status, setStatus] = useState<'copied' | 'manual'>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(code ?? window.location.href);
      setStatus('copied');
    } catch {
      setStatus('manual');
    }
  }
  return (
    <>
      <button type="button" className={link ? s.primary : s.copy} onClick={copy}>
        {status === 'copied' ? <Check /> : <Copy />}
        <span aria-live="polite">{status === 'copied' ? 'Copied' : link ? 'Copy setup link' : 'Copy'}</span>
      </button>
      {status === 'manual' && (
        <p role="status" className={s.note}>
          {link
            ? 'Use the browser menu to open this page in Safari or Chrome.'
            : 'Press and hold the code to copy it, or type it into your DM.'}
        </p>
      )}
    </>
  );
}

function Instagram({ label = 'Back to Instagram', newTab = false }) {
  return (
    <a className={s.primary} href={chat} target={newTab ? '_blank' : '_self'} rel="noreferrer noopener">
      {label} <ArrowRight />
    </a>
  );
}

function Progress({ step }: { step: 1 | 2 }) {
  return (
    <div className={s.progress}>
      Step {step} of 2 <i />
      <i data-active={step === 2} />
    </div>
  );
}

function Preferences({
  profile,
  embedded,
  run,
  busy,
}: {
  profile: Profile;
  embedded: boolean;
  run: Run;
  busy: boolean;
}) {
  const [name, setName] = useState(profile.name);
  const [area, setArea] = useState(profile.area);
  const [phone, setPhone] = useState(profile.phone);
  const [calendar, setCalendar] = useState(profile.calendar);
  const [forget, setForget] = useState(false);
  const { tag, calendarConnected: connected } = profile;
  const changed =
    name !== profile.name ||
    area !== profile.area ||
    phone !== profile.phone ||
    (connected && calendar !== profile.calendar);
  const details = {
    name: name.trim(),
    area: area.trim(),
    phone: phone.trim(),
    calendar: connected && calendar,
  };
  function submit(next: 'finish' | 'connectCalendar') {
    const save: Request[] = changed ? [{ action: 'save', tag, ...details }] : [];
    void run([...save, { action: next, tag }], 'saved');
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit('finish');
      }}
      method="post"
      aria-busy={busy}
    >
      <Progress step={2} />
      <h1 tabIndex={-1}>Make Hugo yours</h1>
      <p>
        All fields are optional. Once you confirm a booking in your DM, Hugo can share your contact details
        with the shop.
      </p>
      <fieldset disabled={busy}>
        <label>
          Name{' '}
          <input
            maxLength={70}
            autoComplete="name"
            placeholder="Your booking name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Phone number{' '}
          <input
            type="tel"
            autoComplete="tel"
            placeholder="US or Canada"
            maxLength={28}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </label>
        <label>
          City or neighbourhood{' '}
          <input
            autoComplete="address-level2"
            maxLength={60}
            placeholder="Where to look for nearby spots"
            value={area}
            onChange={(e) => setArea(e.target.value)}
          />
        </label>
        <section className={s.calendar}>
          <h2>
            <CalendarDays aria-hidden /> Google Calendar{' '}
            {connected && (
              <span>
                <Check />
                Connected
              </span>
            )}
          </h2>
          {connected ? (
            <>
              <label className={s.check}>
                <input type="checkbox" checked={calendar} onChange={(e) => setCalendar(e.target.checked)} />
                Add confirmed haircuts automatically
              </label>
              <button
                type="button"
                className={s.text}
                onClick={() => {
                  void run([{ action: 'disconnectCalendar', tag }]);
                }}
              >
                Disconnect calendar
              </button>
            </>
          ) : !profile.calendarAvailable ? (
            <p>Calendar setup is unavailable right now. You can still save your details.</p>
          ) : embedded ? (
            <p>To connect, DM Hugo “setup link” and open the new link in Safari or Chrome.</p>
          ) : (
            <>
              <p>
                Check for conflicts when you ask and add confirmed haircuts. Review Google access through
                Composio.
              </p>
              <button type="button" onClick={() => submit('connectCalendar')} className={s.text}>
                {changed ? 'Save details & connect' : 'Connect Google Calendar'} <ChevronRight />
              </button>
            </>
          )}
        </section>
        <button type="submit" className={s.primary}>
          Save and finish <ArrowRight />
        </button>
        {forget ? (
          <div className={s.confirm}>
            <p>
              Remove your saved details and disconnect your calendar? Existing appointments and events will
              stay.
            </p>
            <button type="button" className={s.danger} onClick={() => void run([{ action: 'forget', tag }])}>
              Remove my setup
            </button>
            <button type="button" onClick={() => setForget(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <div className={s.secondary}>
            <button type="button" onClick={() => void run([{ action: 'finish', tag }], 'skipped')}>
              {changed ? 'Discard changes' : 'Close setup'}
            </button>
            {(profile.name || profile.area || profile.phone || connected) && (
              <button type="button" className={s.danger} onClick={() => setForget(true)}>
                Forget my details
              </button>
            )}
          </div>
        )}
      </fieldset>
    </form>
  );
}

type Run = (requests: Request[], end?: 'saved' | 'skipped') => Promise<void>;

export function Connect() {
  const [screen, setScreen] = useState<Screen>({ state: 'opening' });
  const [embedded, setEmbedded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [calendarReturn, setCalendarReturn] = useState<string | null>(null);
  const working = useRef(false);
  const run = useCallback<Run>(async (requests, end) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      for (const body of requests) {
        const result = await request(body);
        if ('url' in result) {
          location.assign(result.url);
          return;
        }
        if (body.action === 'begin') history.replaceState(history.state, '', '/connect');
        if (body.action === 'finish' && end) {
          setScreen({ state: end });
          return;
        }
        setScreen(result);
        if (result.state !== 'ready') return;
      }
    } catch (e) {
      setError(
        e instanceof Error && e.name === 'Error'
          ? e.message
          : 'Hugo couldn’t connect. Check your connection and try again.',
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
  }, []);

  const open = useCallback(
    (allowEmbedded = false) => {
      const token = location.hash.slice(1);
      const inApp = /Instagram|FBAN|FBAV/i.test(navigator.userAgent);
      setEmbedded(inApp);
      const callback = new URLSearchParams(location.search).get('calendar');
      if (location.search) {
        setCalendarReturn(callback);
        history.replaceState(history.state, '', '/connect' + location.hash);
      }
      if (token && !/^[\w-]{43}$/.test(token)) {
        history.replaceState(history.state, '', '/connect');
        setScreen({ state: 'expired' });
      } else if (token && inApp && !allowEmbedded) {
        setScreen({ state: 'browser' });
      } else {
        setScreen({ state: 'opening' });
        void run([token ? { action: 'begin', token } : { action: 'status' }]);
      }
    },
    [run],
  );

  useEffect(() => {
    // Defer the one-use exchange past React's development mount replay.
    const start = setTimeout(() => open(), 0);
    // A new private invitation may reuse an existing setup tab.
    const newLink = () => {
      if (location.hash) location.reload();
    };
    window.addEventListener('hashchange', newLink);
    return () => {
      clearTimeout(start);
      window.removeEventListener('hashchange', newLink);
    };
  }, [open]);

  const tag = 'tag' in screen ? screen.tag : undefined;
  useEffect(() => {
    // Clear contact data from an idle browser even when it stays open.
    if (screen.state !== 'ready') return;
    const timeout = setTimeout(() => setScreen({ state: 'expired' }), 15 * 60 * 1000);
    return () => clearTimeout(timeout);
  }, [screen.state, tag]);
  useEffect(() => {
    if (screen.state !== 'opening') {
      document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }, [screen.state]);
  useEffect(() => {
    if (!tag) return;
    const refresh = () => {
      if (!document.hidden) void run([{ action: 'status', tag }]);
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    const poll = screen.state === 'pending' && !error ? setInterval(refresh, 3000) : undefined;
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', restore);
    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', restore);
    };
  }, [screen.state, tag, run, error]);

  return (
    <div key={screen.state} className={s.content}>
      {screen.state === 'opening' &&
        (error ? (
          <h1 tabIndex={-1}>Let’s try again</h1>
        ) : (
          <p role="status">
            <LoaderCircle className={s.spin} /> Opening setup…
          </p>
        ))}
      {screen.state === 'browser' && (
        <>
          <h1 tabIndex={-1}>Set up Hugo</h1>
          <p>
            Want to connect Google Calendar? Open this private link in Safari or Chrome so Google can verify
            you.
          </p>
          <CopyButton link />
          <p className={s.note}>Paste it in your browser within 10 minutes. Keep the link to yourself.</p>
          <button type="button" disabled={busy} className={s.alt} onClick={() => open(true)}>
            Continue here without Calendar
          </button>
        </>
      )}
      {screen.state === 'pending' && (
        <>
          <Progress step={1} />
          <h1 tabIndex={-1}>Link your chat</h1>
          <p>
            Send this message to <strong>@hugothedog.co</strong> in your private Instagram chat. Then come
            back here.
          </p>
          <div className={s.code}>
            <code dir="ltr">link {screen.code}</code>
            <CopyButton code={'link ' + screen.code} />
          </div>
          <Instagram newTab label="Open Instagram" />
          {!error && (
            <p role="status" className={s.wait}>
              <LoaderCircle className={s.spin} /> Waiting for your DM…
            </p>
          )}
          <p className={s.note}>
            Only send a code you requested yourself. It gives this browser access to your setup for 15
            minutes.
          </p>
        </>
      )}
      {screen.state === 'ready' && (
        <>
          {calendarReturn === 'connected' && screen.calendarConnected && (
            <p className={s.notice} role="status">
              Calendar connected. Choose what to save below.
            </p>
          )}
          {calendarReturn === 'failed' && !screen.calendarConnected && (
            <p role="alert">I couldn’t link your calendar. You can try again or finish without it.</p>
          )}
          <Preferences key={screen.tag} profile={screen} embedded={embedded} run={run} busy={busy} />
        </>
      )}
      {screen.state === 'expired' && (
        <>
          <h1 tabIndex={-1}>Get a fresh link</h1>
          <p>
            DM Hugo “setup link” and copy the full link into Safari or Chrome. Each link works once for 10
            minutes.
          </p>
          <Instagram label="Open Instagram" />
        </>
      )}
      {(screen.state === 'saved' || screen.state === 'skipped' || screen.state === 'forgotten') && (
        <>
          <h1 tabIndex={-1}>
            {screen.state === 'saved'
              ? 'You’re all set!'
              : screen.state === 'forgotten'
                ? 'Setup removed'
                : 'Setup closed'}
          </h1>
          <p>
            {screen.state === 'saved'
              ? 'Try asking Hugo “Book me a haircut tomorrow afternoon.”'
              : 'You can still chat with Hugo. DM “setup link” to come back anytime.'}
          </p>
          <Instagram />
        </>
      )}
      {error && (
        <div className={s.warning}>
          <p role="alert">{error}</p>
          {screen.state === 'opening' && (
            <button className={s.alt} onClick={() => open(true)}>
              Try again
            </button>
          )}
          {screen.state === 'pending' && (
            <button className={s.alt} onClick={() => void run([{ action: 'status', tag }])}>
              Check again
            </button>
          )}
        </div>
      )}
    </div>
  );
}

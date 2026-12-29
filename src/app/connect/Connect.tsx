'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, Check, ChevronRight, Copy, LoaderCircle, Mail } from 'lucide-react';
import s from './connect.module.css';

const chat = 'https://ig.me/m/hugothedog.co';
type Details = { name: string; email: string; phone: string; area: string; calendar: boolean };
type Profile = Details & {
  state: 'ready';
  tag: string;
  calendarAvailable: boolean;
  calendarConnected: boolean;
  receiptEmailAvailable: boolean;
  receiptPending?: true;
  receipts: 'off' | 'pending' | 'enabled';
};
type Session =
  | Profile
  | { state: 'pending'; code: string; tag: string; receiptPending?: true }
  | { state: 'expired' | 'forgotten' };
type Screen = Session | { state: 'browser' | 'opening' | 'saved' | 'skipped' };
type Request =
  | { action: 'begin'; token: string }
  | { action: 'status'; tag?: string }
  | { action: 'saveReceiptEmail' | 'sendReceiptCode'; tag: string; email: string }
  | { action: 'verifyReceiptCode'; tag: string; email: string; code: string }
  | { action: 'disableReceipts'; tag: string }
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

function Instagram({ label = 'Back to Instagram', pairing }: { label?: string; pairing?: string }) {
  const [manual, setManual] = useState(false);
  async function copyPairing() {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText('link ' + pairing);
      setManual(false);
    } catch {
      setManual(true);
    }
  }
  return (
    <>
      <a
        className={s.primary}
        href={chat}
        target={pairing ? '_blank' : '_self'}
        rel="noreferrer noopener"
        onClick={pairing ? copyPairing : undefined}
      >
        {label} <ArrowRight />
      </a>
      {manual && (
        <p className={s.note} role="status">
          Couldn’t copy automatically. Type the message above in Hugo’s DM.
        </p>
      )}
    </>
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
  const form = useRef<HTMLFormElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState(profile.email ?? '');
  const [changed, setChanged] = useState(false);
  const [forget, setForget] = useState(false);
  const [receiptStart, setReceiptStart] = useState(
    profile.receiptPending === true && profile.receiptEmailAvailable && profile.receipts !== 'enabled',
  );
  const receiptFlow = receiptStart && profile.receiptEmailAvailable;
  const { tag, calendarConnected: connected } = profile;
  const sameEmail = address.trim() === profile.email;
  const verifying = sameEmail && profile.receipts === 'pending' && profile.receiptEmailAvailable;

  // Native contact autofill and password-manager extensions can populate
  // several controls together without firing a separate React change event.
  // Read only our four named contact fields and the optional calendar toggle.
  function changes(node: HTMLFormElement): Details | undefined {
    const fields = new FormData(node);
    const read = (k: string) => String(fields.get(k) ?? '').trim();
    const details = {
      name: read('name'),
      email: read('email'),
      phone: read('phone'),
      area: read('city'),
      calendar: connected && fields.has('calendar'),
    };
    if (
      details.name !== profile.name ||
      details.area !== profile.area ||
      details.phone !== profile.phone ||
      details.email !== (profile.email ?? '') ||
      details.calendar !== profile.calendar
    )
      return details;
  }
  function submit(next: 'finish' | 'connectCalendar' | 'sendReceiptCode') {
    if (!form.current?.reportValidity()) return;
    // Never post blank values for fields omitted from the email-only screen.
    const details = receiptFlow ? undefined : changes(form.current);
    const save: Request[] = details ? [{ action: 'save', tag, ...details }] : [];
    if (next === 'sendReceiptCode') {
      const email = emailField.current?.value.trim();
      if (!email) {
        emailField.current?.setCustomValidity('Add your email to receive a code.');
        emailField.current?.reportValidity();
        emailField.current?.setCustomValidity('');
        return;
      }
      if (receiptFlow && email !== profile.email) save.push({ action: 'saveReceiptEmail', tag, email });
      setAddress(email);
      void run([...save, { action: next, tag, email }]);
      return;
    }
    void run([...save, { action: next, tag }], 'saved');
  }
  function verify() {
    const email = emailField.current?.value.trim();
    const input = codeField.current;
    if (!input || !email || email !== profile.email) {
      emailField.current?.focus();
      return;
    }
    const code = input.value.trim();
    if (!/^\d{6}$/.test(code)) {
      input.setCustomValidity('Enter all six digits.');
      input.reportValidity();
      input.setCustomValidity('');
      return;
    }
    input.value = '';
    void run([{ action: 'verifyReceiptCode', tag, email, code }]);
  }
  const emailInput = (
    <label>
      Email{' '}
      <input
        ref={emailField}
        name="email"
        onChange={(e) => setAddress(e.currentTarget.value)}
        type="email"
        required={receiptFlow}
        maxLength={254}
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="For confirmations"
        defaultValue={profile.email}
      />
    </label>
  );
  const codeInput = (
    <label className={s.pin}>
      Email code
      <input
        ref={codeField}
        type="text"
        inputMode="numeric"
        maxLength={6}
        autoComplete="one-time-code"
        placeholder="6 digits"
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            verify();
          }
        }}
      />
    </label>
  );
  if (receiptFlow && profile.receipts === 'enabled')
    return (
      <>
        <h1 tabIndex={-1}>Email receipts are on</h1>
        <p role="status">
          <strong>{profile.email}</strong> is verified. I’ll automatically email receipts for supported
          bookings.
        </p>
        <button
          type="button"
          className={s.primary}
          disabled={busy}
          onClick={() => void run([{ action: 'finish', tag }], 'saved')}
        >
          Done <Check />
        </button>
        <button type="button" className={s.more} disabled={busy} onClick={() => setReceiptStart(false)}>
          Manage settings
        </button>
      </>
    );
  if (receiptFlow)
    return (
      <form
        key="receipt"
        ref={form}
        autoComplete="on"
        aria-busy={busy}
        method="post"
        className={s.receipt}
        onSubmit={(event) => {
          event.preventDefault();
          if (verifying) verify();
          else submit('sendReceiptCode');
        }}
      >
        <Progress step={2} />
        <h1 tabIndex={-1}>
          {profile.receiptPending ? 'Get your receipt by email' : 'Email future receipts'}
        </h1>
        <p role="status">
          {profile.receiptPending
            ? 'Verify your email once. I’ll send this receipt and future booking receipts automatically.'
            : 'This offer expired. Your receipt is still in your Instagram chat. Verify your email for future receipts.'}
        </p>
        <fieldset disabled={busy}>
          {emailInput}
          {verifying && (
            <>
              <p role="status">Check your inbox for a 6-digit code. It expires in 10 minutes.</p>
              {codeInput}
            </>
          )}
          <button type="submit" className={s.primary}>
            {!verifying
              ? 'Save email & send a code'
              : profile.receiptPending
                ? 'Verify & send my receipt'
                : 'Verify for future receipts'}
            <ArrowRight />
          </button>
          <div className={s.secondary}>
            <button type="button" onClick={() => void run([{ action: 'finish', tag }], 'skipped')}>
              Maybe later
            </button>
            {verifying ? (
              <button type="button" className={s.text} onClick={() => submit('sendReceiptCode')}>
                Send again
              </button>
            ) : sameEmail ? (
              <button type="button" onClick={() => setReceiptStart(false)}>
                Other settings
              </button>
            ) : null}
          </div>
        </fieldset>
      </form>
    );
  return (
    <form
      ref={form}
      autoComplete="on"
      onChange={(event) => setChanged(!!changes(event.currentTarget))}
      onSubmit={(event) => {
        event.preventDefault();
        submit('finish');
      }}
      method="post"
      aria-busy={busy}
    >
      <Progress step={2} />
      <h1 tabIndex={-1}>Make Hugo yours</h1>
      <p>Everything’s optional. I’ll ask in chat before sharing your details for a booking.</p>
      <fieldset disabled={busy}>
        <label>
          Name{' '}
          <input
            name="name"
            maxLength={70}
            autoComplete="name"
            placeholder="Your booking name"
            defaultValue={profile.name}
          />
        </label>
        {emailInput}
        <label>
          Phone number{' '}
          <input
            name="phone"
            type="tel"
            autoComplete="tel"
            placeholder="US or Canada"
            maxLength={28}
            defaultValue={profile.phone}
          />
        </label>
        <label>
          City or neighbourhood{' '}
          <input
            name="city"
            autoComplete="address-level2"
            maxLength={60}
            placeholder="Where to look for nearby spots"
            defaultValue={profile.area}
          />
        </label>
        <details className={s.autofill}>
          <summary>Use Autofill or 1Password</summary>
          <p>
            Tap a field and choose your contact card. In 1Password, choose an Identity. Review the filled
            details before saving. Hugo never sees your vault or passwords.
          </p>
        </details>
        {(profile.receiptEmailAvailable || profile.receipts === 'enabled') && (
          <section className={s.calendar} aria-label="Email receipts">
            <h2>
              <Mail aria-hidden /> Email receipts
              {profile.receipts === 'enabled' && sameEmail && (
                <span>
                  <Check />
                  Verified
                </span>
              )}
            </h2>
            {profile.receipts === 'enabled' && (
              <>
                <p role="status">
                  {!sameEmail
                    ? 'Saving a different email turns receipts off. Verify the new address to turn them back on.'
                    : profile.receiptEmailAvailable
                      ? 'Hugo will email confirmations for supported bookings.'
                      : 'Email delivery is temporarily unavailable.'}
                </p>
                <button
                  type="button"
                  className={s.text}
                  onClick={() => void run([{ action: 'disableReceipts', tag }])}
                >
                  Turn off email receipts
                </button>
              </>
            )}
            {verifying && (
              <>
                <p role="status">
                  Check {profile.email} for a code. Enter it here within 10 minutes to get{' '}
                  {profile.receiptPending ? 'this receipt and future confirmations' : 'future confirmations'}{' '}
                  by email.
                </p>
                {codeInput}
                <button type="button" className={s.text} onClick={verify}>
                  Verify &amp; turn on receipts
                </button>
                <button type="button" className={s.resend} onClick={() => submit('sendReceiptCode')}>
                  Send again
                </button>
              </>
            )}
            {profile.receiptEmailAvailable &&
              !verifying &&
              (profile.receipts !== 'enabled' || !sameEmail) && (
                <>
                  {profile.receipts !== 'enabled' && (
                    <p>
                      {profile.receiptPending
                        ? 'Verify your email to get this receipt and future receipts automatically.'
                        : 'Want a copy of future booking confirmations? Verify the email above first.'}
                    </p>
                  )}
                  <button type="button" className={s.text} onClick={() => submit('sendReceiptCode')}>
                    Save &amp; send a code <ChevronRight />
                  </button>
                </>
              )}
          </section>
        )}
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
                <input name="calendar" type="checkbox" defaultChecked={profile.calendar} />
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
              <p>Check for conflicts and add confirmed bookings through Composio.</p>
              <button type="button" onClick={() => submit('connectCalendar')} className={s.text}>
                Save &amp; connect Google Calendar <ChevronRight />
              </button>
            </>
          )}
        </section>
        <button type="submit" className={s.primary}>
          {verifying ? 'Finish without email receipts' : 'Save and finish'} <ArrowRight />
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
            {(profile.name || profile.area || profile.phone || profile.email || connected) && (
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
            Set up email receipts and booking details here, or open this private link in Safari or Chrome to
            add Google Calendar too.
          </p>
          <button type="button" disabled={busy} className={s.primary} onClick={() => open(true)}>
            Continue here without Calendar
          </button>
          <div className={s.external}>
            <CopyButton link />
            <p className={s.note}>Paste it in your browser within 10 minutes. Keep the link to yourself.</p>
          </div>
        </>
      )}
      {screen.state === 'pending' && (
        <>
          <Progress step={1} />
          <h1 tabIndex={-1}>{screen.receiptPending ? 'Link your chat for receipts' : 'Link your chat'}</h1>
          <p>
            Paste and send this message to <strong>@hugothedog.co</strong> in your private Instagram chat.
            Then come back here.
          </p>
          <div className={s.code}>
            <code dir="ltr">link {screen.code}</code>
            <CopyButton code={'link ' + screen.code} />
          </div>
          <Instagram pairing={screen.code} label="Copy & open Instagram" />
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
              ? 'Try “book me a haircut tomorrow afternoon.” To change your details, DM “set up Hugo” anytime.'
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

'use client';
import { localZone } from '../zone';
import { formatPrompt, styles } from '../planner/messages';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CalendarCheck2,
  CalendarPlus,
  Check,
  ChevronRight,
  CircleAlert,
  Clipboard,
  KeyRound,
  Link2,
  LoaderCircle,
  MessageCircle,
  Pause,
  Play,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { ApprovalHint, Hero, Navigation, instagramInbox } from './hero';
import { GroupAccess, GroupIntro, GroupSteps, KimiNotice } from './group-pilot';
import { BotActions } from './bot-actions';
import { Conversations } from './conversations';
import { Pairing, approvalBrowser, type ApprovalBrowser, type Handoff } from './pairing';
import type { SetupState, PlanCard, MetaStatus } from '../shared';

type Panel =
  | 'how'
  | 'privacy'
  | 'connect'
  | 'conversations'
  | 'handoff'
  | 'choose'
  | 'group'
  | 'expand'
  | 'delete'
  | 'calendar'
  | 'mute'
  | 'unmute'
  | 'activate'
  | 'style'
  | 'pause';
type Profile = NonNullable<SetupState['profile']>;
type Chat = { id: string; name: string; group: boolean };
type Result = { url?: string; deleted?: boolean; ok?: boolean; restored?: boolean };
async function request<T>(path: string, body?: object): Promise<T> {
  const res = await fetch('/api/' + path, {
    cache: 'no-store',
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error || 'Unable to connect. Try again.');
  return payload;
}
function Modal({ children, close, entry }: { children: ReactNode; close: () => void; entry: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={entry ? 'entry' : undefined}
      aria-labelledby="dialog-heading"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="sheet">
        <button className="close" aria-label={entry ? 'Home' : 'Close'} onClick={close}>
          {entry ? (
            <>
              <ArrowLeft size={14} />
              Home
            </>
          ) : (
            <X size={20} />
          )}
        </button>
        {children}
      </div>
    </dialog>
  );
}
function Heading({ children, icon }: { children: ReactNode; icon: ReactNode }) {
  return (
    <>
      <div className="symbol">{icon}</div>
      <h2 id="dialog-heading">{children}</h2>
    </>
  );
}
const labels: Record<PlanCard['status'], string> = {
  suggested: 'Found in your chat',
  deciding: 'Cancel or reschedule?',
  rescheduling: 'Rescheduling',
  approving: 'Waiting for your OK',
  confirming: 'Confirming',
  confirmed: 'Confirmed',
  checking: 'Checking in',
  reconfirmed: 'All set',
  cancelled: 'Cancelled',
  declined: 'Declined',
};

function PlanProgress({ plan, bot }: { plan: PlanCard; bot: boolean }) {
  if (bot && (plan.status === 'confirming' || plan.status === 'confirmed')) {
    const reminders = [plan.reminderAt, plan.secondReminderAt].filter(
      (date): date is string => !!date && Date.parse(date) > Date.now(),
    );
    return (
      <p>
        {plan.count} of {Math.max(2, plan.total)} confirmed
        <br />
        {plan.status === 'confirming'
          ? plan.openInvite
            ? 'The requester and one friend need to react ❤️ to Hugo’s latest question.'
            : 'Both friends need to react ❤️ to Hugo’s latest question.'
          : reminders.length
            ? 'Upcoming reminders · ' + reminders.map((date) => time(date, plan.timeZone)).join(' and ')
            : 'No upcoming reminders.'}
        <br />
        Participants can send <b>/cancel {plan.title.toLowerCase()}</b> in the group to cancel.
      </p>
    );
  }
  switch (plan.status) {
    case 'deciding':
      return (
        <p>
          Reminders are on hold. Reply <b>reschedule</b> or <b>just cancel</b> to the assistant in Instagram.
        </p>
      );
    case 'rescheduling':
      return (
        <p>
          {plan.needs === 'where' ? 'Suggest a new meeting place' : 'Suggest a new day or time'} in the same
          DM. The old reminder is off.
        </p>
      );
    case 'approving':
      return (
        <p>
          Only you can approve this change. Reply <b>ok</b> to the assistant’s proposal in Instagram. Everyone
          will need to react ❤️ to the new confirmation.
        </p>
      );
    case 'confirming':
    case 'checking':
    case 'confirmed':
    case 'reconfirmed':
      return (
        <p>
          {plan.count} of {plan.total} confirmed
          {plan.status === 'confirmed' && plan.reminderAt
            ? ' · Check-in ' + time(plan.reminderAt, plan.timeZone)
            : ''}
          <br />
          {plan.status === 'checking' || plan.status === 'confirming'
            ? 'React ❤️ to the assistant’s latest message to confirm. '
            : ''}
          {!plan.location && 'Add a place in the chat anytime. Everyone will get a fresh confirmation. '}
          Send <b>/cancel {plan.title.toLowerCase()}</b> in the DM to cancel.
        </p>
      );
    default:
      return null;
  }
}
function time(date: string, zone: string) {
  return new Intl.DateTimeFormat('en', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: localZone(zone, date),
  }).format(new Date(date));
}

function OperatorAlerts({ profile }: { profile: Profile }) {
  const { monitor, historyRetryAt, historyUsage, missedReplies, timezone } = profile;
  const groupsOnly = profile.meta?.route === 'meta';
  const notices = [
    historyRetryAt &&
      `Instagram limited message history. ${groupsOnly ? 'Unipile group replies' : 'Replies'} and approvals are on hold until at least ${time(historyRetryAt, timezone)} (${timezone}). Ask again after the hold ends.`,
    !historyRetryAt &&
      historyUsage?.remaining === 0 &&
      `Instagram history reads are used up until ${time(historyUsage.resetAt, timezone)}.`,
    monitor?.lowHistory && 'Instagram history reads are running low.',
    monitor?.highSpend &&
      'Estimated AI spending reached today’s alert threshold. Check your provider’s billing for actual charges.',
    monitor?.highFailureRate &&
      'The delivery failure rate reached the alert threshold. Check the Instagram connection.',
    monitor?.slowReplies && 'Reply times reached the delay threshold.',
    !!monitor?.deliveries?.overdue && 'Messages are waiting past their scheduled send time.',
    !!missedReplies && `Undelivered group replies in the past day · ${missedReplies}`,
  ].filter((text): text is string => !!text);
  if (!notices.length) return null;
  return (
    <section className="private-mode" role="status">
      {notices.map((text) => (
        <p key={text}>{text}</p>
      ))}
    </section>
  );
}

const metaNotices: Record<NonNullable<MetaStatus['issue']>, string> = {
  configuration: 'Check the Meta configuration and the latest account verification.',
  webhook: 'Verify a fresh private message through the signed Meta webhook.',
  identity: 'Check that the connected professional account belongs to Hugo.',
  subscriptions: 'Check Meta’s message and reaction subscriptions for this account.',
  existing_chats:
    'Switching is on hold while private work or opt-outs need attention. Keep existing stops in place.',
  auth: 'Refresh Hugo’s Instagram authorization and verify the account again.',
  restriction: 'Review the restriction in Instagram before resuming.',
  rate_limit: 'Meta limited requests. Wait for the next account check.',
  unavailable: 'The last Meta check failed. Check the connection and try again.',
};

function PrivateMessages({ profile: p, handle }: { profile: Profile; handle: string }) {
  const meta = p.meta;
  const official = meta?.route === 'meta';
  const available =
    p.active &&
    !p.interrupted &&
    p.worker &&
    !p.enforcement &&
    !p.paused &&
    (official
      ? !meta.issue && meta.mode === 'active' && meta.configured && !!meta.checkedAt
      : !p.historyRetryAt);
  const reviewing = meta && !official && meta.mode !== 'off';
  const issue = meta?.issue ?? (reviewing && !meta.configured ? 'configuration' : undefined);
  return (
    <section className="private-mode" aria-label="Private messages">
      <div>
        <MessageCircle size={17} aria-hidden="true" />
        <strong>Private DMs</strong>
        <span>{available ? 'On' : 'On hold'}</span>
      </div>
      {meta && (
        <p>
          <strong>{official ? 'Meta' : 'Unipile'}</strong> for private DMs · Unipile for groups
        </p>
      )}
      {issue && <p role="status">{metaNotices[issue]}</p>}
      {reviewing && !issue && (
        <p>
          {meta.verifiedAt
            ? 'Signed Meta message received ' + time(meta.verifiedAt, p.timezone) + '.'
            : 'Waiting for a signed Meta message.'}
          {meta.mode === 'verify'
            ? ' Verification mode keeps replies on Unipile.'
            : ' Waiting for the switch to Meta.'}
        </p>
      )}
      {official && meta.checkedAt && <p>Meta account checked {time(meta.checkedAt, p.timezone)}.</p>}
      <p>
        {official ? (
          'Hugo replies to private text messages within 24 hours of the last eligible DM.'
        ) : (
          <>Anyone can DM @{handle} a question or voice note. No mention needed.</>
        )}{' '}
        DM plans and replies stay in that conversation. Send “stop” there to opt out.
      </p>
    </section>
  );
}

function DeliverySummary({ monitor }: { monitor: NonNullable<Profile['monitor']> }) {
  const { deliveries, replyP95Ms } = monitor;
  return (
    <section aria-label="Message delivery">
      {deliveries && (
        <>
          <p>
            <strong>Past hour</strong> · {deliveries.sent.toLocaleString('en-CA')} sent ·{' '}
            {deliveries.failed.toLocaleString('en-CA')} failed
          </p>
          <p>Delayed by over 90 seconds right now · {deliveries.overdue.toLocaleString('en-CA')}</p>
        </>
      )}
      {replyP95Ms !== null ? (
        <p>
          Reply time (p95) · {(replyP95Ms / 1000).toLocaleString('en-CA', { maximumFractionDigits: 2 })} s
          over the past 15 minutes
        </p>
      ) : (
        !monitor.unavailable && <p>Reply time appears after five replies in 15 minutes.</p>
      )}
      {monitor.unavailable && <p>Some activity data is unavailable. Check again shortly.</p>}
    </section>
  );
}

export default function Page() {
  const [state, setState] = useState<SetupState>();
  const [home, setHome] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [browser, setBrowser] = useState<ApprovalBrowser>('desktop');
  const [returnToPhone, setReturnToPhone] = useState<'phone' | 'phone-error'>();
  const [handoff, setHandoff] = useState<Handoff>();
  const autoPick = useRef(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState<string>();
  const [style, setStyle] = useState(1);
  const [invite, setInvite] = useState('');
  const [manualEntry, setManualEntry] = useState(false);
  const [timezone, setTimezone] = useState('');
  const [chats, setChats] = useState<Chat[]>([]);
  const [chat, setChat] = useState<Chat>();
  const [cursor, setCursor] = useState<string>();
  const [targetId, setTargetId] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [linking, setLinking] = useState(false);
  const initial = useRef(false);
  const profile = state?.signedIn ? state.profile : undefined;
  const monitor = profile?.monitor;
  const handle = state?.botHandle;
  const needsSafari = !handle && browser === 'ios-other';
  const linkHandle = profile ? handle : (username ?? handle)?.trim().replace(/^@/, '').toLowerCase();
  const invalidHandle =
    !!handle &&
    !profile &&
    (!linkHandle ||
      !/^[a-z0-9_](?:[a-z0-9_.]{0,28}[a-z0-9_])?$/.test(linkHandle) ||
      linkHandle.includes('..'));
  const target = profile?.plans.find(
    (plan) => plan.id === targetId && plan.status === 'suggested' && !plan.failure,
  );
  useEffect(() => {
    const navigate = () => {
      setHome(location.hash === '#home');
      if (location.hash === '#home') window.scrollTo(0, 0);
    };
    navigate();
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  function showPlans() {
    if (location.hash === '#home') history.replaceState(history.state, '', '/');
    setHome(false);
    window.scrollTo(0, 0);
  }
  const refresh = useCallback(async () => {
    const result = await request<SetupState>('status');
    setState(result);
    return result;
  }, []);
  useEffect(() => {
    if (initial.current) return;
    initial.current = true;
    setTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    const currentBrowser = approvalBrowser(navigator);
    setBrowser(currentBrowser);
    const url = new URL(location.href);
    const key = new URLSearchParams(url.hash.slice(1)).get('invite');
    const link = url.searchParams.get('link');
    const google = url.searchParams.get('google');
    if (key || link || google) window.history.replaceState(null, '', '/');
    if (link === 'phone' || link === 'phone-error') {
      setReturnToPhone(link);
      return;
    }
    autoPick.current = link === 'pending';
    void (async () => {
      try {
        // An in-app browser cannot use Safari's extension. Avoid exchanging
        // the private invite for a second, unusable personal session there.
        if (key && currentBrowser === 'ios-other') {
          const existing = await refresh();
          if (!existing.botHandle) {
            if (!existing.profile) setPanel('connect');
            return;
          }
        }
        if (key) await request('unlock', { invite: key });
        if (link === 'pending') setLinking(true);
        const result = await refresh();
        if (key && result.botHandle && result.ready && !result.profile && !result.linking)
          setPanel('connect');
        if (
          currentBrowser !== 'ios-other' &&
          !result.botHandle &&
          result.pendingApprovalUntil &&
          !result.profile?.active
        ) {
          autoPick.current = true;
          setHandoff({ deadline: Date.parse(result.pendingApprovalUntil) });
          setPanel('handoff');
        }
        if (google === 'connected' && result.profile?.google?.connected)
          setNotice('Google Calendar connected. Confirmed plans will sync automatically.');
        if (google === 'error')
          setError('Google Calendar was not connected. You can try again under Private calendar.');
        if (link === 'error' && !result.profile?.active)
          setError('The sign-in was cancelled or expired. You can try again.');
        if (link === 'pending' && !result.linking && !result.profile)
          setError('We could not verify the Instagram connection. Try again.');
        setLinking(!!result.linking);
      } catch (err) {
        setError((err as Error).message);
        setLinking(false);
        await refresh().catch(() => {});
      }
    })();
  }, [refresh]);
  useEffect(() => {
    if (!state?.signedIn || profile?.active || linking) return;
    const onReturn = () => {
      if (document.hidden) return;
      void refresh()
        .then((s) => {
          if (s.profile?.active) {
            setPanel(null);
            setError('');
          }
        })
        .catch(() => {});
    };
    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [state?.signedIn, profile?.active, linking, refresh]);
  const waiting = !!handoff?.deadline;
  useEffect(() => {
    if (!linking && !profile && !waiting) return;
    let tries = 0;
    const timer = setInterval(
      async () => {
        if (document.hidden && !linking) return;
        try {
          const result = await refresh();
          if (linking && !result.linking) setLinking(false);
          if (linking && ++tries >= 20 && result.linking) {
            setLinking(false);
            setError('Waiting for provider verification. Check your webhook setup, then reload.');
          }
        } catch {
          setError('Unable to refresh your connection. Check your network.');
        }
      },
      linking ? 1500 : waiting ? 2500 : 10000,
    );
    return () => clearInterval(timer);
  }, [linking, !!profile, refresh, waiting]);
  useEffect(() => {
    if (!handoff?.deadline) return;
    const deadline = handoff.deadline;
    const expire = () => {
      if (Date.now() >= deadline)
        setHandoff((current) => (current === handoff ? { expired: true } : current));
    };
    const timer = setTimeout(expire, Math.max(0, deadline - Date.now()));
    document.addEventListener('visibilitychange', expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [handoff]);
  useEffect(() => {
    if (!profile?.active || linking || busy || !autoPick.current) return;
    autoPick.current = false;
    setHandoff(undefined);
    setPanel(null);
    setError('');
    if (!profile.all && !profile.allowAll && !profile.chats.length && !profile.paused && profile.worker)
      listChats(!!handle);
  }, [profile, linking, busy, handle]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  function show(next: Panel | null) {
    if (busy) return;
    if (panel === 'connect') {
      setInvite('');
      setManualEntry(false);
    }
    setPanel(next);
    setError('');
    setNotice('');
    if (panel === 'handoff' && next === null && !profile?.active) {
      setHandoff(undefined);
      autoPick.current = false;
      setBusy(true);
      void request('control', { action: 'cancel-handoff' })
        .catch(() => setError('Couldn’t cancel pairing. Let the code expire before trying again.'))
        .finally(() => setBusy(false));
    }
  }
  async function perform(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const action = (body: object) =>
    perform(async () => {
      const result = await request<Result>('control', body);
      if (result.url) {
        location.assign(result.url);
        return;
      }
      await refresh();
      if (!('action' in body && body.action === 'calendar' && 'enabled' in body && body.enabled))
        setPanel(null);
      if (result.deleted) {
        setUsername(undefined);
        setNotice('Instagram disconnected and local data deleted.');
      }
    });
  function startConnection() {
    if (busy) return;
    if (!state?.signedIn || !state.ready || (needsSafari && !profile)) {
      show('connect');
      return;
    }
    if (invalidHandle) return;
    if (home) showPlans();
    const options = {
      action: 'connect',
      method: handle ? 'hosted' : 'pair',
      timezone: handle ? 'America/Vancouver' : profile?.timezone || timezone,
      consent: true,
      ...(needsSafari && { restoreOnly: true }),
      ...(!profile && handle && { handle: linkHandle }),
      ...(!profile && state.inboxDefault && { inbox: true }),
    };
    if (handle) return action(options);
    // Personal access is verified on this page. Only a provider-verified
    // profile can make the Instagram shortcut available.
    if (!needsSafari) {
      show('handoff');
      setHandoff({});
      autoPick.current = true;
    }
    return perform(async () => {
      const result = await request<{ code?: string; expiresAt?: string; restored?: boolean }>(
        'control',
        options,
      );
      if (result.restored) {
        const verified = await refresh();
        if (!verified.profile?.active) throw Error('Couldn’t verify your account. Try again.');
        setNotice('Instagram reconnected.');
        return;
      }
      if (needsSafari) {
        setPanel('connect');
        return;
      }
      const deadline = Date.parse(result.expiresAt ?? '');
      if (!result.code || !Number.isFinite(deadline) || deadline <= Date.now())
        throw Error('Couldn’t start approval. Try again.');
      setHandoff({ value: result.code, deadline });
    });
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice('Copied');
    } catch {
      setError('Copy the text manually from the box.');
    }
  }
  function listChats(group: boolean, next?: string) {
    if (!next) {
      setChats([]);
      setCursor(undefined);
      setChat(undefined);
      setName(profile?.name ?? '');
      show(group ? 'group' : 'choose');
    }
    setLoading(true);
    request<{ items: Chat[]; cursor?: string }>('chats' + (next ? '?cursor=' + encodeURIComponent(next) : ''))
      .then(({ items, cursor }) => {
        const available = items.filter(
          (item) => item.group === group && (!handle || !profile?.chats.some((c) => c.id === item.id)),
        );
        setChats((old) => [...(next ? old : []), ...available]);
        setCursor(cursor);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }
  const submit = (label: string, onClick: () => void, disabled = false) => (
    <button className="primary full" disabled={busy || disabled} onClick={onClick}>
      {busy ? <LoaderCircle className="spin" size={18} /> : null}
      {label}
      <ArrowRight size={18} />
    </button>
  );
  const connectPanel = () => {
    const unlocked = state?.signedIn;
    if (!state)
      return (
        <>
          <Heading icon={<Link2 />}>Checking connection</Heading>
          <p>Checking the server and Instagram connection.</p>
          {submit('Try again', () =>
            perform(async () => {
              await refresh();
            }),
          )}
        </>
      );
    if (!state.ready)
      return (
        <>
          <Heading icon={<Link2 />}>Connect Instagram</Heading>
          <p>
            {handle
              ? 'This private pilot uses a separate Instagram profile and only the groups you approve.'
              : 'IG bot connects through Unipile. Once connected, confirmations and reminders appear in your existing Instagram chat.'}
          </p>
          <div className="callout">
            <b>Live connection isn’t configured yet</b>
            <p>
              The pilot needs a verified Instagram integration, a secure webhook and a running worker. No
              messages have been accessed or sent from this page.
            </p>
          </div>
          {submit('View setup guide', () => {
            location.assign('/setup');
          })}
        </>
      );
    if (needsSafari)
      return (
        <>
          <Heading icon={<Link2 />}>Continue in Safari</Heading>
          <p>
            <ApprovalHint browser={browser} />
          </p>
          <p>
            Use the original invite. This page’s address no longer includes your private invite code. Sign in
            to Instagram only at Instagram.com in the same Safari profile.
          </p>
          <button className="text" onClick={() => show('privacy')}>
            Privacy
          </button>
        </>
      );
    if (!unlocked)
      return (
        <>
          <Heading icon={<KeyRound />}>Sign in to {handle ? 'Hugo' : 'IG bot'}</Heading>
          <p>
            {handle
              ? 'Use your private setup link or enter your pilot code.'
              : 'Open your private IG bot invite on this device to sign in automatically. Your Instagram password stays with Instagram.'}
          </p>
          {!handle && !manualEntry ? (
            <button className="primary full" onClick={() => setManualEntry(true)}>
              Use a pilot code
            </button>
          ) : (
            <form
              method="post"
              onSubmit={(event) => {
                event.preventDefault();
                if (!invite.trim()) return;
                void perform(async () => {
                  await request('unlock', { invite: invite.trim() });
                  setInvite('');
                  const updated = await refresh();
                  if (updated.profile) {
                    showPlans();
                    setPanel(null);
                  }
                });
              }}
            >
              <label>
                Pilot code
                <input
                  type="password"
                  aria-describedby="pilot-code-info"
                  autoComplete="off"
                  required
                  value={invite}
                  onChange={(e) => setInvite(e.target.value)}
                />
              </label>
              <button type="submit" className="primary full" disabled={busy || !invite.trim()}>
                {busy && <LoaderCircle className="spin" size={18} />}Continue
              </button>
            </form>
          )}
          <button className="secondary full" onClick={() => show('how')}>
            How to connect Instagram
          </button>
          <p className="session-info" id="pilot-code-info">
            {handle
              ? 'Only the person who manages @' + handle + ' needs the pilot code. Keep it private.'
              : manualEntry
                ? 'Enter only the private code supplied with your IG bot invite. Never enter your Instagram password here.'
                : 'Only the organizer needs an invite. Friends can use Instagram as usual.'}
          </p>
          {handle ? (
            <button className="text" onClick={() => show('privacy')}>
              Privacy
            </button>
          ) : (
            <nav className="links" aria-label="About IG bot">
              <a href="/blog">How it works</a>
              <a href="/privacy-policy">Privacy</a>
              <a href="/support">Help</a>
            </nav>
          )}
        </>
      );
    return (
      <>
        <Heading icon={<Link2 />}>Connect Instagram</Heading>
        {handle ? (
          <>
            <p>
              Sign in on Unipile’s website with your bot’s Instagram username and password. Hugo never
              receives your password. Check that Instagram permits automated access before connecting.
            </p>
            {!profile && (
              <label>
                Instagram username
                <input
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  value={username ?? handle}
                  disabled={busy}
                  onChange={(event) => setUsername(event.target.value)}
                  aria-invalid={invalidHandle}
                  aria-describedby="profile-hint"
                />
              </label>
            )}
            <p id="profile-hint">
              {invalidHandle ? (
                'Enter the bot’s username, with or without @. Use up to 30 letters, numbers, periods or underscores.'
              ) : (
                <>
                  Use only <b>@{linkHandle}</b>. Groups stay off until you approve each one here.
                  {state.directMessages && ' The bot will also answer new private messages automatically.'}
                </>
              )}
            </p>
          </>
        ) : (
          <p>
            Approve once in a signed-in browser. Unipile will have access to your Instagram session.
            {state.inboxDefault
              ? ' IG bot will process new messages and send automatic confirmations and reminders in all eligible DMs and groups. You can exclude chats later.'
              : ' Choose a conversation before automatic messages start.'}
            {state.ai && ' OpenAI checks short, masked excerpts.'}
          </p>
        )}
        {submit('Connect Instagram', () => startConnection(), invalidHandle)}
        {!handle && (
          <div className="web-entry">
            <ApprovalHint browser={browser} />
          </div>
        )}
      </>
    );
  };
  const dashboard = (p: Profile) => (
    <main className="board">
      <section className="panel">
        <div className="row panel-title">
          <div>
            <h1>{handle ? 'Group plans' : 'Your plans'}</h1>
            <p>
              {p.account} · {p.timezone}
            </p>
          </div>
          <button
            className="secondary"
            disabled={!!p.enforcement}
            onClick={() => (p.paused ? action({ action: 'pause', paused: false }) : show('pause'))}
          >
            {p.paused ? <Play size={16} /> : <Pause size={16} />}
            {p.paused ? 'Resume' : 'Pause'}
          </button>
        </div>
        {p.active && !p.interrupted && (p.all || p.chats.length > 0 || (handle && state?.directMessages)) && (
          <a className="primary full open-dms" rel="noreferrer" href={instagramInbox}>
            <MessageCircle size={18} /> Open Instagram DMs <ArrowRight size={18} />
          </a>
        )}
        {handle && <OperatorAlerts profile={p} />}
        {handle && monitor?.support !== undefined && (
          <details className="private-mode service-status" open={!!monitor.support?.length}>
            <summary>Support requests {monitor.support && `· ${monitor.support.length}`}</summary>
            {monitor.support === null ? (
              <p>Support requests are temporarily unavailable. Check the Instagram inbox.</p>
            ) : monitor.support.length === 0 ? (
              <p>No open requests.</p>
            ) : (
              <>
                <p>
                  Showing the oldest 50 open requests. Find the reference or time in Instagram. Verify and
                  handle each request there before closing it here. Closing a request doesn’t delete data.
                </p>
                {monitor.support.map((item) => (
                  <section key={item.reference} style={{ marginBlock: '1rem' }}>
                    <strong>{item.title}</strong>
                    <p>
                      {item.group ? 'Group' : 'Private DM'} · {time(item.at, p.timezone)}
                    </p>
                    <p>Reference {item.reference}</p>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => void action({ action: 'resolve-support', reference: item.reference })}
                    >
                      {item.paused ? 'End human handoff' : 'Mark handled'}
                    </button>
                  </section>
                ))}
              </>
            )}
          </details>
        )}
        {handle && monitor?.reports !== undefined && (
          <details className="private-mode service-status">
            <summary>Task reports {monitor.reports && `· ${monitor.reports.length}`}</summary>
            {monitor.reports === null ? (
              <p>Reports are temporarily unavailable.</p>
            ) : monitor.reports.length === 0 ? (
              <p>No failed tasks reported in the past week.</p>
            ) : (
              <>
                <p>Up to 50 recent reports from the past week. Times shown in {p.timezone}.</p>
                {monitor.reports.map((report) => (
                  <section key={report.reference} style={{ marginBlock: '1rem' }}>
                    <strong>{report.title}</strong>
                    <p>
                      {report.channel} · {time(report.at, p.timezone)}
                    </p>
                    <p>{report.action}</p>
                    <small>Reference {report.reference}</small>
                  </section>
                ))}
              </>
            )}
          </details>
        )}
        {handle && state?.directMessages && <PrivateMessages profile={p} handle={handle} />}
        {handle && p.tools && (
          <details className="private-mode service-status">
            <summary>Connected services &amp; usage</summary>
            {monitor && <DeliverySummary monitor={monitor} />}
            {p.endpoints && (
              <details>
                <summary>Instagram API usage by endpoint</summary>
                <p>
                  Calls over the last minute and 24 hours. Daily counts include cache hits. Held requests
                  stayed local.
                </p>
                {p.endpoints.length === 0 && <p>No activity recorded yet.</p>}
                {p.endpoints.map((e) => (
                  <section key={e.route} style={{ overflowWrap: 'anywhere', marginBlock: '1rem' }}>
                    <strong>{e.route.startsWith('Meta ') ? e.route : 'Unipile ' + e.route}</strong>
                    <p>
                      {e.minute} in 60s · {e.day} in 24h · {e.reminders} for reminders
                    </p>
                    <p>
                      {e.failures} failed · {e.throttled} limited · {e.cached} cached · {e.held} held
                    </p>
                    <p>
                      {e.remaining != null && e.allowance != null
                        ? e.remaining + ' of ' + e.allowance + ' left'
                        : 'Quota unknown'}
                      {e.resetAt && ' · resets ' + time(e.resetAt, p.timezone)}
                      {e.checkedAt && ' · checked ' + time(e.checkedAt, p.timezone)}
                    </p>
                  </section>
                ))}
              </details>
            )}
            {p.historyUsage && !p.historyRetryAt && (
              <p>
                Instagram history · {p.historyUsage.remaining.toLocaleString('en-CA')} of{' '}
                {p.historyUsage.allowance.toLocaleString('en-CA')} reads left at{' '}
                {time(p.historyUsage.checkedAt, p.timezone)}. This window resets{' '}
                {time(p.historyUsage.resetAt, p.timezone)}.
              </p>
            )}
            <p>Only you can approve a group request. Direct messages can’t use these accounts.</p>
            {(
              [
                ['Calendar', p.tools.calendar],
                ['Gmail drafts', p.tools.email],
                ['Google Tasks', p.tools.task],
                ['Table bookings', p.tools.table],
                ...(p.tools.venueEmail ? [['Restaurant email requests', true] as const] : []),
                ...(p.tools.venuePhone ? [['Reservation calls', true] as const] : []),
              ] as const
            ).map(([label, enabled]) => (
              <div key={label}>
                <strong>{label}</strong>
                <span>{enabled ? 'Configured' : 'Setup needed'}</span>
              </div>
            ))}
            <p>
              To connect Google services, run <code>npm run bot:apps</code> on the bot’s Mac. Use your{' '}
              <a
                href="https://dashboard.composio.dev/~/project/settings/api-keys"
                target="_blank"
                rel="noreferrer"
              >
                Composio project key
              </a>{' '}
              in the private setup window.
            </p>
            {p.tools.venueEmail && (
              <p>
                Try “Hugo, book Kosoo Robson in Vancouver for four next Friday at 7pm.” You review each email
                before it goes out. A sent request still needs the restaurant’s confirmation.
              </p>
            )}
            {p.tools.web && (
              <>
                <div>
                  <strong>Agent S web navigation</strong>
                  <span>Enabled</span>
                </div>
                <div>
                  <strong>Native desktop clicks</strong>
                  <span>{p.tools.desktop ? 'Opted in' : 'Off'}</span>
                </div>
                <p>
                  Try “Hugo, open nuba.ca and find the Kitsilano menu.” Hugo uses a fresh browser. New sites
                  need your approval for each request. The group gets the verified link.
                </p>
              </>
            )}
            {!!p.tools.catalog?.length && <p>Available commands · {p.tools.catalog.join(', ')}</p>}
            <p>Try “Hugo, add a task to bring ice”. The chat’s checklist works without a Google account.</p>
            {p.usage && (
              <p>
                Active model · {p.usage.model}
                <br />
                Today across all models · Vancouver
                <br />
                {p.usage.calls} AI calls · {p.usage.searches} web searches · about US${p.usage.usd.toFixed(5)}
                {p.usage.unpriced ? ' plus ' + p.usage.unpriced + ' unpriced calls' : ''}. Voice transcription
                and provider fees are separate.
              </p>
            )}
            {monitor?.incompleteSpend && (
              <p>
                {p.usage
                  ? 'Some calls have no price yet. The estimate excludes them.'
                  : 'AI cost tracking is off.'}
              </p>
            )}
          </details>
        )}
        {handle && !state?.ai && (
          <div className="callout">
            <b>AI replies and restaurant search are off</b>
            <p>Connect OpenAI on the server to enable these features.</p>
          </div>
        )}
        {p.enforcement ? (
          <div className="callout" role="alert">
            <b>Instagram automation paused</b>
            <p>
              Hugo received a {p.enforcement.reason.replaceAll('_', ' ')} signal at{' '}
              {time(p.enforcement.detectedAt, p.timezone)}. Check Instagram and Unipile first. Stop and
              reminder cancellations still work for known chats.
            </p>
            <p>
              Clearing this hold will discard pending replies, plans and reminders from before the review.
            </p>
            {submit('I resolved the warning · clear hold', () =>
              action({ action: 'resume-reviewed', incident: p.enforcement?.incident }),
            )}
          </div>
        ) : p.interrupted ? (
          <div className="callout">
            <b>Waiting for Instagram</b>
            <p>Messages are on hold. {handle ? 'Hugo' : 'IG bot'} will check the connection automatically.</p>
          </div>
        ) : !p.active ? (
          <div className="callout">
            <b>Instagram disconnected</b>
            <p>
              Tap to check your existing connection. If approval is still active, you’ll reconnect here.
              Recent plans will need a fresh confirmation.
            </p>
            {submit('Reconnect Instagram', () => startConnection())}
          </div>
        ) : p.paused ? (
          <div className="callout">Paused. No new messages are being processed or sent.</div>
        ) : !p.worker || !state?.ready ? (
          <div className="callout">The worker is offline. Automatic reminders are unavailable.</div>
        ) : handle && !p.chats.length ? (
          <div className="empty">
            <h2>Choose your first group</h2>
            <p>
              Ask everyone first, then add @{handle} to the group on Instagram. Approve it here to start
              planning. Private DMs stay off.
            </p>
            {submit('Choose a group', () => listChats(true))}
          </div>
        ) : handle && !p.plans.length ? (
          <div className="empty">
            <CalendarCheck2 size={32} />
            {p.chats.every((c) => c.muted) ? (
              <h2>All groups are off</h2>
            ) : (
              <>
                <h2>Ready for your next plan</h2>
                <p>
                  Try “Sushi Friday at 7pm?” in an approved group. Once a friend agrees, both of you react ❤️
                  to Hugo’s question.
                </p>
                {state.ai && <p>Need ideas? Try “@{handle} where can we get sushi in Vancouver?”</p>}
              </>
            )}
          </div>
        ) : !p.all && !p.allowAll && !p.chats.length ? (
          <div className="empty">
            <h2>Pick one friend</h2>
            <p>Start in an existing DM. Your friend won’t need a link or another app.</p>
            {submit('Choose a conversation', () => listChats(false))}
          </div>
        ) : (
          !p.plans.length && (
            <div className="empty">
              <CalendarCheck2 size={32} />
              <h2>
                {p.chats.length && p.chats.every((c) => c.muted) && !p.all
                  ? 'Chat muted'
                  : 'Ready for your next plan'}
              </h2>
              <p>
                {!p.all && p.chats.length && p.chats.every((c) => c.muted)
                  ? 'This chat has opted out.'
                  : 'Try “Lunch Friday at 3pm?” in Instagram. Add a place now or later. React ❤️ to the assistant’s latest message to confirm.'}
              </p>
            </div>
          )
        )}
        {handle && p.active && !p.paused && !p.interrupted && (
          <BotActions items={p.actions ?? []} busy={busy} blocked={!!p.historyRetryAt} run={action} />
        )}
        {p.plans.map((plan) => (
          <article key={plan.id}>
            <div className="row">
              <h2>{plan.title}</h2>
              <strong>{plan.failure ? 'Delivery unverified' : labels[plan.status]}</strong>
            </div>
            <p>
              {(plan.status === 'deciding' || (plan.status === 'rescheduling' && plan.needs !== 'where')) &&
                'Previous · '}
              {plan.status === 'approving' && 'Proposed · '}
              {time(plan.startsAt, plan.timeZone)} · {plan.chat}
              {plan.location && (
                <>
                  <br />
                  <b>{plan.location}</b>
                </>
              )}
            </p>
            {plan.failure ? (
              <>
                <p>Check Instagram before sending. The assistant couldn’t verify delivery.</p>
                {plan.copyText && (
                  <>
                    <textarea readOnly aria-label="Backup message" value={plan.copyText} />
                    <button className="text" onClick={() => copy(plan.copyText!)}>
                      <Clipboard size={15} /> Copy message
                    </button>
                  </>
                )}
              </>
            ) : plan.status === 'suggested' ? (
              <div className="row">
                <button
                  className="text"
                  onClick={() => {
                    setTargetId(plan.id);
                    show('activate');
                  }}
                >
                  Ask in Instagram
                </button>
                <button
                  className="text"
                  onClick={() => action({ action: 'dismiss', chatId: plan.chatId, planId: plan.id })}
                >
                  Dismiss
                </button>
              </div>
            ) : (
              <PlanProgress plan={plan} bot={!!handle} />
            )}
            {p.all && (
              <button
                className="text"
                onClick={() => {
                  setChat({ id: plan.chatId, name: plan.chat, group: false });
                  show('mute');
                }}
              >
                Mute this chat
              </button>
            )}
          </article>
        ))}
        <div className="controls">
          {handle && p.chats.length > 0 && <h2>Approved groups</h2>}
          {p.chats.map((chat) => (
            <div className="row" key={chat.id}>
              <span>
                {chat.name}
                {chat.syncFailed ? ' · Recent history unavailable' : ''}
              </span>
              {handle && chat.stopped ? (
                'Opted out'
              ) : handle && chat.muted ? (
                <button
                  className="text"
                  disabled={busy || p.paused || !p.active}
                  onClick={() => {
                    setChat(chat);
                    show('unmute');
                  }}
                >
                  Unmute
                </button>
              ) : chat.muted ? (
                'Muted'
              ) : (
                <button
                  className="text"
                  onClick={() => {
                    setChat(chat);
                    show('mute');
                  }}
                >
                  Mute
                </button>
              )}
            </div>
          ))}
          {handle && p.active && p.chats.length > 0 && !p.paused && (
            <button onClick={() => listChats(true)}>
              Approve another group <ChevronRight size={16} />
            </button>
          )}
          {!handle && p.allowGroups && !p.allowAll && p.chats.length === 1 && !p.paused && (
            <button onClick={() => listChats(true)}>
              Add one group <ChevronRight size={16} />
            </button>
          )}
          {!handle && p.allowAll && !p.all && !p.paused && (
            <button onClick={() => show('expand')}>
              Enable all eligible conversations <ChevronRight size={16} />
            </button>
          )}
          {!handle && p.all && (
            <button className="conversation-setting" onClick={() => show('conversations')}>
              <MessageCircle size={17} />
              <span>
                Conversations
                <small>
                  All eligible DMs and groups{p.excludedCount ? ' · ' + p.excludedCount + ' off' : ''}
                </small>
              </span>
              <ChevronRight size={16} />
            </button>
          )}
          {!handle && (
            <>
              <button
                onClick={() => {
                  setStyle(p.promptStyle ?? 1);
                  show('style');
                }}
              >
                <MessageCircle size={17} /> Message style <ChevronRight size={16} />
              </button>
              <button onClick={() => show('calendar')}>
                <CalendarPlus size={17} /> Private calendar <ChevronRight size={16} />
              </button>
            </>
          )}
          <button onClick={() => show('delete')} className="danger">
            <Trash2 size={16} /> Disconnect and delete
          </button>
        </div>
      </section>
    </main>
  );
  const warning = error ? (
    <div role="alert" className="warning">
      <CircleAlert size={17} />
      {error}
    </div>
  ) : null;
  return (
    <>
      {returnToPhone || linking || handle || (profile && !home) ? (
        <div className="canvas">
          <Navigation onOpen={show} bot={!!handle} />
          {returnToPhone ? (
            <main className="board">
              <section className="panel">
                <h1>Return to your phone</h1>
                <p>
                  {returnToPhone === 'phone-error'
                    ? 'Instagram approval was interrupted. Try again on the device where you started.'
                    : 'IG bot will verify the connection on the device where you started. You can close this tab.'}
                </p>
              </section>
            </main>
          ) : linking ? (
            <main className="board">
              <section className="panel row">
                <LoaderCircle className="spin" />
                Verifying your Instagram connection…
              </section>
            </main>
          ) : handle && (!profile || home) ? (
            <GroupIntro handle={handle}>
              {profile
                ? submit('Group plans', showPlans)
                : state?.ready
                  ? submit('Set up Hugo', () => show('connect'))
                  : submit('View setup guide', () => location.assign('/setup'))}
              {!profile && (
                <p>
                  Private pilot · The bot needs a dedicated Instagram profile and permission for automated
                  access.
                </p>
              )}
            </GroupIntro>
          ) : profile ? (
            dashboard(profile)
          ) : null}
        </div>
      ) : (
        <Hero
          fast={!!(state?.ready && state.signedIn)}
          inbox={!!state?.inboxDefault}
          ai={!!state?.ai}
          browser={browser}
          busy={busy || !state}
          connected={!!profile}
          openInbox={!!(profile?.active && !profile.interrupted && (profile.all || profile.chats.length))}
          connect={profile ? showPlans : () => startConnection()}
          login={profile ? showPlans : () => show('connect')}
          how={() => show('how')}
        />
      )}
      {!panel && (warning || notice) && (
        <div className="toast" role="status">
          {warning || notice}
          <button
            aria-label="Dismiss"
            onClick={() => {
              setError('');
              setNotice('');
            }}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {panel && (
        <Modal key={panel} entry={panel === 'connect'} close={() => show(null)}>
          {panel === 'how' && (
            <>
              <Heading icon={<Send />}>How it works</Heading>
              {handle ? (
                <GroupSteps handle={handle} direct={state?.directMessages} />
              ) : (
                <div className="steps">
                  <div>
                    <b>Connect once</b>
                    <p>
                      <ApprovalHint browser={browser} />{' '}
                      {browser === 'ios-safari'
                        ? 'Copy the code, then open UniLogin from Safari’s page menu.'
                        : 'Enter your code in UniLogin to approve your Instagram profile.'}{' '}
                      Once connected, use the Instagram app as usual.
                      {state?.inboxDefault
                        ? ' All eligible DMs and groups are on by default. Change them under Conversations.'
                        : ' Choose an eligible chat.'}
                    </p>
                  </div>
                  <div>
                    <b>Confirm with a heart</b>
                    <p>
                      Agree on an activity, day and time. Everyone reacts ❤️ to the assistant’s message. If
                      you pick a place later, everyone confirms again. For plans confirmed more than a day
                      ahead, the assistant checks in the day before.
                    </p>
                  </div>
                  <div>
                    <b>Change or cancel</b>
                    <p>
                      If someone needs to cancel, choose “reschedule” or “just cancel” in the chat. To change
                      a day, time or place already picked, the organizer replies “ok” before everyone confirms
                      again. Send <b>/cancel</b> to call it off immediately.
                    </p>
                  </div>
                </div>
              )}
              {state?.inboxDefault && !profile && (
                <p className="fine">
                  Connecting lets Unipile access your Instagram session and IG bot process new messages and
                  send automatic reminders in all eligible chats.{' '}
                  {state.ai && 'OpenAI checks short, masked excerpts.'}
                </p>
              )}
              {profile
                ? submit('Got it', () => show(null))
                : submit('Connect Instagram', () => (handle ? show('connect') : startConnection()))}
            </>
          )}
          {panel === 'privacy' && (
            <>
              <Heading icon={<ShieldCheck />}>Your chats, your choice</Heading>
              <p>
                {handle
                  ? 'Unipile connects to the bot account for approved groups.' +
                    (state?.directMessages ? ' Hugo also handles private messages from Instagram.' : '') +
                    ' The operator can disconnect the bot here.'
                  : 'When you approve, UniLogin shares your selected Instagram browser session with Unipile. This gives Unipile account access. IG bot receives an account ID and processes only enabled chats. You can revoke access in UniLogin.'}
              </p>
              <p>
                Recent text stays encrypted in the processing queue and short-term context for about 24 hours.
                Plan details are kept until seven days after the event.
              </p>
              {handle && (
                <p>
                  The operator sees group booking and shopping requests here for up to a day. Getting a quote
                  shares request details with the connected provider. Only the operator can approve a
                  transaction. Submitted requests and receipts stay private for seven days after the latest
                  status check. Stopping the bot won’t cancel an order.
                </p>
              )}
              <p>
                {handle
                  ? 'For planning and replies, Hugo may send OpenAI up to 20 messages from the same chat in the past 24 hours. Hugo reads voice note transcripts and may send short audio clips to OpenAI for transcription. Searches can include a neighbourhood, nearby business names, food preferences, group size, timing, activity or requested public resource. Walking estimates use a shared public landmark. '
                  : 'When AI checks are enabled, only short, masked excerpts go to OpenAI. '}
                <a
                  href="https://developers.openai.com/api/docs/guides/your-data"
                  target="_blank"
                  rel="noreferrer"
                >
                  OpenAI
                </a>{' '}
                and{' '}
                <a href="https://www.unipile.com/privacy-policy/" target="_blank" rel="noreferrer">
                  Unipile
                </a>{' '}
                have separate retention policies.
              </p>
              {handle ? (
                <>
                  <KimiNotice />
                  <p>
                    Messages come from @{handle}. Anyone can type “stop” to mute the chat. Read the{' '}
                    <a href="/privacy-policy">Hugo privacy policy</a> or{' '}
                    <a href="/data-deletion">request data deletion</a>.
                  </p>
                </>
              ) : (
                <p>
                  Messages are signed by your assistant. Anyone can type “stop” to mute the chat. You can
                  pause or disconnect and delete your data at any time.
                </p>
              )}
              {submit('Got it', () => show(null))}
            </>
          )}
          {panel === 'connect' && connectPanel()}
          {panel === 'conversations' && profile?.all && (
            <>
              <Heading icon={<MessageCircle />}>Conversations</Heading>
              <Conversations
                request={request}
                active={profile.active}
                refresh={refresh}
                hasPlan={(id) => profile.plans.some((p) => p.chatId === id)}
              />
            </>
          )}
          {panel === 'style' && profile && (
            <>
              <Heading icon={<MessageCircle />}>Message style</Heading>
              <p>Choose how your assistant asks everyone to confirm a plan.</p>
              <div className="styles" role="group" aria-label="Message styles">
                {styles.map((label, index) => (
                  <button
                    key={label}
                    aria-label={`Style ${index + 1} · ${label}`}
                    aria-pressed={style === index + 1}
                    disabled={busy}
                    onClick={() => setStyle(index + 1)}
                  >
                    {index + 1}
                  </button>
                ))}
              </div>
              <div className="message-sample" aria-live="polite">
                {formatPrompt(
                  { title: 'lunch', day: 'friday, jan 8', time: '3pm', location: 'The Keg' },
                  profile.name,
                  style,
                )}
              </div>
              <p className="fine">Preview only. Saving changes future invitations. It won’t send a DM.</p>
              {submit('Save style', () => action({ action: 'style', style }))}
            </>
          )}
          {!handle && panel === 'handoff' && handoff && (
            <>
              <Heading icon={<Link2 />}>Approve Instagram access</Heading>
              <Pairing
                key={handoff.deadline ?? 'start'}
                browser={browser}
                handoff={handoff}
                busy={busy}
                start={startConnection}
              />
            </>
          )}
          {(panel === 'choose' || panel === 'group') && (
            <>
              <Heading icon={<MessageCircle />}>
                Choose {panel === 'choose' ? 'one friend' : 'a group'}
              </Heading>
              {handle ? (
                <>
                  <p>
                    Connected as <b>{profile?.account}</b>. Select a group that has invited @{handle}.
                  </p>
                  <GroupAccess handle={handle} />
                </>
              ) : (
                <p>
                  Connected as <b>{profile?.account}</b>. Choose a chat where everyone agrees. IG bot will
                  read recent and new messages there and send confirmations and reminders from this account.{' '}
                  {state?.ai ? 'OpenAI checks short, masked excerpts.' : 'Planning runs locally.'}
                </p>
              )}
              <div className="choices">
                {chats.map((c) => (
                  <button key={c.id} aria-pressed={chat?.id === c.id} onClick={() => setChat(c)}>
                    {c.name} {chat?.id === c.id && <Check size={18} />}
                  </button>
                ))}
              </div>
              {loading ? (
                <LoaderCircle className="spin" />
              ) : cursor ? (
                <button className="text" onClick={() => listChats(panel === 'group', cursor)}>
                  Load more
                </button>
              ) : !chats.length ? (
                handle ? (
                  <p>No new groups found. Add @{handle} to an Instagram group, then reopen this list.</p>
                ) : (
                  <p>No eligible conversations found.</p>
                )
              ) : null}
              {panel === 'choose' && (
                <details className="signature">
                  <summary>
                    {name.trim()
                      ? 'Signed by ' + name.trim().toLowerCase() + '’s personal assistant'
                      : 'Add a first name to your sign-off'}{' '}
                    · {profile?.timezone || timezone}
                  </summary>
                  <label>
                    First name (optional)
                    <input
                      value={name}
                      autoComplete="given-name"
                      placeholder="Your first name"
                      maxLength={30}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                </details>
              )}
              {submit(
                handle ? 'Approve this group' : 'Enable automatic messages',
                () =>
                  action({
                    action: 'select',
                    chatId: chat?.id,
                    consent: true,
                    ...(panel === 'choose' && name.trim() && { name: name.trim() }),
                  }),
                !chat,
              )}
            </>
          )}
          {panel === 'expand' && (
            <>
              <Heading icon={<MessageCircle />}>Expand to your inbox?</Heading>
              <p>
                IG bot will process new messages and send confirmations and reminders in all eligible DMs and
                groups. Existing opt-outs stay muted. Change individual chats under Conversations.
                {state?.ai && ' OpenAI checks short, masked excerpts.'}
              </p>
              {submit('Enable all eligible chats', () => action({ action: 'inbox', consent: true }))}
            </>
          )}
          {panel === 'pause' && (
            <>
              <Heading icon={<Pause />}>Pause your assistant?</Heading>
              <p>
                New messages won’t be processed or sent. When you resume, recent plans will need a fresh
                confirmation so outdated reminders stay off.
              </p>
              {submit(handle ? 'Pause Hugo' : 'Pause IG bot', () =>
                action({ action: 'pause', paused: true }),
              )}
            </>
          )}
          {panel === 'mute' && (
            <>
              <Heading icon={<MessageCircle />}>Mute {chat?.name}?</Heading>
              <p>
                This removes its plans and stops processing for this chat.
                {handle
                  ? ' You can unmute it later unless someone has opted out.'
                  : profile?.all
                    ? ' You can turn it back on under Conversations.'
                    : ' Muting lasts until you disconnect.'}
              </p>
              {submit('Mute conversation', () => action({ action: 'mute', chatId: chat?.id }))}
            </>
          )}
          {panel === 'unmute' && handle && (
            <>
              <Heading icon={<MessageCircle />}>Unmute {chat?.name}?</Heading>
              <GroupAccess handle={handle} />
              {submit('Unmute group', () => action({ action: 'unmute', chatId: chat?.id }))}
            </>
          )}
          {panel === 'activate' && !target && (
            <>
              <Heading icon={<Send />}>Plan changed</Heading>
              <p>This suggestion is no longer available. Check the latest details in Your plans.</p>
              {submit('Back to your plans', () => show(null))}
            </>
          )}
          {panel === 'activate' && target && (
            <>
              <Heading icon={<Send />}>Confirm {target.title.toLowerCase()}?</Heading>
              <p>
                {time(target.startsAt, target.timeZone)}
                {target.location && ' at ' + target.location}.{' '}
                {handle
                  ? 'Hugo will ask the people making this plan in '
                  : 'Your assistant will ask everyone in '}
                {target.chat} to confirm.
              </p>
              {submit('Send in Instagram', () =>
                action({ action: 'activate', chatId: target.chatId, planId: target.id }),
              )}
            </>
          )}
          {panel === 'delete' && (
            <>
              <Heading icon={<Trash2 />}>Disconnect Instagram?</Heading>
              <p>
                {handle
                  ? 'Remove the Unipile connection and delete plans and message data here.'
                  : 'Remove the Unipile connection, delete plans and message data here, and revoke your private calendar.'}{' '}
                Messages already sent in Instagram will remain.
              </p>
              {submit('Disconnect and delete', () => action({ action: 'delete' }))}
            </>
          )}
          {panel === 'calendar' && (
            <>
              <Heading icon={<CalendarPlus />}>Private calendar</Heading>
              {profile?.google?.configured && (
                <>
                  <h3>Google Calendar</h3>
                  {profile.google.connected ? (
                    <>
                      <p>
                        {profile.google.error
                          ? 'Sync is delayed. IG bot will retry automatically.'
                          : 'Confirmed plans sync to your IGbot calendar. Cancellations remove the event.'}
                      </p>
                      <button
                        className="text"
                        disabled={busy}
                        onClick={() => action({ action: 'google-disconnect' })}
                      >
                        Disconnect Google Calendar
                      </button>
                      <p>Disconnecting leaves existing Google events in place.</p>
                    </>
                  ) : (
                    <>
                      <p>
                        Automatically add private, one-hour events to a separate IGbot calendar. No guests are
                        invited.
                      </p>
                      {profile.calendar && (
                        <p>Remove any existing IGbot subscription from Google first to avoid duplicates.</p>
                      )}
                      {submit(
                        'Connect Google Calendar',
                        () => action({ action: 'google-connect' }),
                        !!profile.paused || !profile.active,
                      )}
                    </>
                  )}
                  <h3>Calendar subscription</h3>
                </>
              )}
              <p>
                Subscribe once to see confirmed plans as one-hour events. Your calendar provider controls how
                quickly changes appear.
              </p>
              {profile?.calendar ? (
                <>
                  <p>Anyone with a subscription link can read your plans. Keep both links private.</p>
                  <textarea value={profile.calendar} readOnly />
                  <a className="primary full" href={profile.calendar.replace(/^https?:/, 'webcal:')}>
                    Subscribe in Calendar
                  </a>
                  {profile.googleFeed && (
                    <>
                      <p>
                        For Google Calendar, copy the Google link below and paste it into{' '}
                        <a
                          href="https://calendar.google.com/calendar/u/0/r/settings/addbyurl"
                          target="_blank"
                          rel="noreferrer"
                        >
                          <b>From URL</b>
                        </a>{' '}
                        on a computer. Leave public access off. This link shares only plan titles and times.
                      </p>
                      <button className="text" onClick={() => copy(profile.googleFeed!)}>
                        Copy Google Calendar link
                      </button>
                    </>
                  )}
                  <div className="row">
                    <button className="text" onClick={() => copy(profile.calendar!)}>
                      Copy link
                    </button>
                    <button className="text" onClick={() => action({ action: 'calendar', enabled: false })}>
                      Revoke links
                    </button>
                  </div>
                </>
              ) : (
                submit('Create private link', () => action({ action: 'calendar', enabled: true }))
              )}
            </>
          )}
          {warning}
          {notice && <p role="status">{notice}</p>}
        </Modal>
      )}
    </>
  );
}

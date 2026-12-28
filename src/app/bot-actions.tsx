'use client';

import { useEffect, useId, useState } from 'react';
import {
  ArrowUpRight,
  BedDouble,
  Check,
  Clock3,
  CalendarDays,
  Globe,
  Mail,
  ListChecks,
  LockKeyhole,
  Plane,
  RefreshCw,
  ShoppingBag,
  Utensils,
} from 'lucide-react';
import type { ActionCard } from '../shared';

type Props = { items: ActionCard[]; busy: boolean; blocked?: boolean; run: (body: object) => void };
const categories = {
  browser: { title: 'Public website', icon: Globe, link: 'Approve once' },
  calendar: { title: 'Google Calendar event', icon: CalendarDays, link: 'Create event' },
  email: { title: 'Gmail draft', icon: Mail, link: 'Save draft' },
  catalog: { title: 'Connected app', icon: ListChecks, link: 'Approve action' },
  task: { title: 'Google task', icon: ListChecks, link: 'Create task' },
  restaurant: { title: 'Table reservation', icon: Utensils, link: 'Find a table' },
  flight: { title: 'Flight', icon: Plane, link: 'Browse flights' },
  stay: { title: 'Stay', icon: BedDouble, link: 'Browse stays' },
  purchase: { title: 'Purchase', icon: ShoppingBag, link: 'Compare prices' },
};
const statuses = {
  ready: 'Ready to review',
  quoted: 'Quote ready',
  submitting: 'Submitting',
  pending: 'Pending',
  unknown: 'Unverified',
  confirmed: 'Confirmed',
  failed: 'Failed',
};
const statusNotes = {
  submitting: 'Your request is being submitted. Check its status before taking any other action.',
  pending: 'Waiting for the provider to confirm. Please avoid submitting this request again.',
  unknown:
    'The provider hasn’t confirmed the outcome. Check the status or contact them before ordering again.',
  failed: 'The provider reported a failure. Check with them before starting a new request.',
};

function RequestCard({ item, busy, blocked, run }: Omit<Props, 'items'> & { item: ActionCard }) {
  const { state, quote, approval } = item;
  const { title, icon: Icon, link } = categories[item.kind];
  const titleId = useId();
  const [recipient, setRecipient] = useState('');
  const [reviewed, setReviewed] = useState<string>();
  const [watch, setWatch] = useState<string>();
  const [verified, setVerified] = useState<string>();
  const email = item.channel === 'venue-email';
  const phone = item.channel === 'phone';
  const deadline = Date.parse(quote?.expiresAt ?? '');
  const [now, setNow] = useState(Date.now);
  const expired = state === 'quoted' && !(deadline > now);
  const canDismiss = state === 'ready' || state === 'quoted';
  const canCheck = state === 'unknown' || state === 'pending' || state === 'submitting';
  const checkEnabled = canCheck && (!email || (item.watching && !!item.reference));
  const total = quote && `${quote.currency} ${quote.total}`;
  const openTable = item.kind === 'restaurant' && quote?.provider === 'opentable';
  const url = URL.parse(item.url);
  const external = url?.protocol === 'https:' && !url.username && !url.password ? url : undefined;
  const showLink = state === 'ready' && !item.canQuote;
  const status = expired
    ? item.channel
      ? 'Review expired'
      : 'Quote expired'
    : showLink
      ? 'Finish online'
      : item.channel && state === 'quoted'
        ? 'Review required'
        : statuses[state];

  useEffect(() => {
    if (state !== 'quoted' || expired) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(86400000, Math.max(0, deadline - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [deadline, expired, now, state]);

  function submit(op: 'quote' | 'approve' | 'dismiss' | 'check') {
    if (busy) return;
    if (op === 'approve') {
      if (state !== 'quoted' || !approval || reviewed !== approval || !(deadline > Date.now())) return;
      setReviewed(undefined);
    }
    run({
      action: 'bot-action',
      id: item.id,
      op,
      ...(op === 'approve' && {
        approval,
        ...(openTable && { acceptOpenTable: true }),
        ...(item.channel && { confirmContact: item.channel }),
        ...(email && watch && watch === approval && { watchReply: true }),
      }),
    });
  }

  function record(op: 'record-booked' | 'record-declined' | 'stop-watch') {
    if (busy || !item.resolution || (op !== 'stop-watch' && verified !== item.resolution)) return;
    setVerified(undefined);
    run({ action: 'bot-action', id: item.id, op, resolution: item.resolution });
  }
  const browser = item.kind === 'browser';
  if (
    browser ||
    item.kind === 'catalog' ||
    item.kind === 'task' ||
    item.kind === 'email' ||
    item.kind === 'calendar'
  ) {
    const draft = item.kind === 'email';
    const ready = state === 'ready' && !!approval;
    const reviewedThis = ready && reviewed === approval;
    const notes = browser
      ? {
          ready: 'This site is no longer available for review. Dismiss the request and start again.',
          confirmed: 'Hugo found a page on this site.',
          failed: 'Hugo couldn’t verify a page on this site.',
          unknown: 'Hugo couldn’t verify the result of this visit.',
          submitting: 'Hugo is checking this site.',
        }
      : {
          ready: 'The connected account has changed. Dismiss this request and start again.',
          confirmed: draft ? 'Saved as a draft. No email was sent.' : 'Saved in the connected account.',
          failed: 'Check the account connection. The request could not start.',
          unknown: 'Check the connected app for the result before starting a new request.',
          submitting: 'Check the connected app for the result before starting a new request.',
        };
    return (
      <article className="request-card" aria-labelledby={titleId}>
        <header>
          <h3 id={titleId}>
            <Icon size={18} />
            {title}
          </h3>
          <strong role="status" data-tone={state}>
            {browser && state === 'submitting'
              ? 'Checking'
              : browser && state === 'confirmed'
                ? 'Checked'
                : statuses[state]}
          </strong>
        </header>
        <p className="request-group">
          From <bdi>{item.chat}</bdi>
        </p>
        <blockquote>
          <bdi>{item.request}</bdi>
        </blockquote>
        {!ready && state !== 'pending' && state !== 'quoted' && <p>{notes[state]}</p>}
        {state === 'ready' && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!reviewedThis || busy) return;
              setReviewed(undefined);
              run({
                action: 'bot-action',
                id: item.id,
                op: 'approve',
                approval,
                ...(draft ? { recipient: recipient.trim() } : {}),
              });
            }}
          >
            {ready && (
              <>
                {draft && (
                  <label>
                    Recipient for this draft
                    <input
                      type="email"
                      required
                      maxLength={254}
                      value={recipient}
                      onChange={(e) => {
                        setRecipient(e.target.value);
                        setReviewed(undefined);
                      }}
                    />
                  </label>
                )}
                <label className="request-review">
                  <input
                    type="checkbox"
                    checked={reviewedThis}
                    onChange={(e) => setReviewed(e.target.checked ? approval : undefined)}
                  />
                  {browser
                    ? 'Allow one public site visit and share the link with this group. No sign-in or form submission. The site can see this server’s public IP address.'
                    : 'Save to my connected account. ' +
                      (draft ? 'This creates a draft only.' : 'The group will see a confirmation.')}
                </label>
              </>
            )}
            <div className="request-actions">
              {ready && (
                <button className="primary" type="submit" disabled={!reviewedThis || busy || blocked}>
                  {link}
                </button>
              )}
              <button className="text" type="button" disabled={busy} onClick={() => submit('dismiss')}>
                Dismiss
              </button>
            </div>
          </form>
        )}
      </article>
    );
  }

  return (
    <article className="request-card" aria-labelledby={titleId}>
      <header>
        <h3 id={titleId}>
          <Icon size={18} aria-hidden="true" />
          {title}
        </h3>
        <strong
          role="status"
          data-tone={state === 'unknown' || state === 'failed' || expired ? 'alert' : state}
        >
          {state === 'confirmed' && <Check size={14} aria-hidden="true" />}
          {quote?.test && 'Test · '}
          {status}
        </strong>
      </header>
      <p className="request-group">
        From <bdi>{item.chat}</bdi>
      </p>
      <blockquote>
        <bdi>{item.request}</bdi>
      </blockquote>

      {state === 'ready' && (
        <p>
          {item.canQuote ? (
            email ? (
              'Review the exact message and recipient before sending one request from your connected Gmail.'
            ) : phone ? (
              'Review the restaurant, call recipient and maximum cost first. You’ll approve the call separately.'
            ) : (
              'Check the price and terms first. You’ll approve the final total separately.'
            )
          ) : external ? (
            <>
              Finish on <bdi>{external.hostname.replace(/^www\./, '')}</bdi>. Hugo hasn’t placed an order or
              booking.
            </>
          ) : (
            'No checkout link is available. Ask the group for a new request.'
          )}
        </p>
      )}
      {quote && (
        <div className="request-quote">
          {quote.test && <p className="request-test">Test mode · No real charge or booking</p>}
          {email ? (
            <>
              <h4>Reservation email</h4>
              <p style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-line' }}>
                {quote.summary.replace(' · Subject:', '\nSubject:').replace(' · Message: ', '\n\n')}
              </p>
            </>
          ) : (
            <h4>{quote.summary}</h4>
          )}
          <p>{quote.terms}</p>
          {openTable && (
            <p>
              <a
                href="https://www.opentable.ca/c/en/legal/terms-and-conditions/"
                target="_blank"
                rel="noopener noreferrer"
              >
                OpenTable Terms of Use
              </a>{' '}
              ·{' '}
              <a
                href="https://www.opentable.ca/c/en/legal/privacy-policy/"
                target="_blank"
                rel="noopener noreferrer"
              >
                Privacy Policy
              </a>
            </p>
          )}
          <div className="request-total">
            <span>{phone ? 'Call limit' : email ? 'Booking fee authorized' : 'Total'}</span>
            <bdi>{total}</bdi>
          </div>
          {state === 'quoted' && (
            <p className="request-deadline">
              <Clock3 size={14} aria-hidden="true" />
              {expired ? (
                'Dismiss this quote and request a new one in the chat.'
              ) : (
                <time dateTime={quote.expiresAt}>
                  Expires{' '}
                  {new Date(deadline).toLocaleString('en-CA', {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                    timeZoneName: 'short',
                  })}
                </time>
              )}
            </p>
          )}
        </div>
      )}
      {item.reference && (
        <p className="request-reference">
          Reference <bdi>{item.reference}</bdi>
        </p>
      )}
      {item.operatorVerified ? (
        <p>You recorded the restaurant’s response.</p>
      ) : email && state === 'pending' ? (
        <p>Request sent. Check Gmail for the restaurant’s answer. The table is still unconfirmed.</p>
      ) : (
        (canCheck || state === 'failed') && <p>{statusNotes[state]}</p>
      )}
      {state === 'quoted' && email && !expired && approval && (
        <label className="request-review">
          <input
            type="checkbox"
            disabled={busy}
            checked={watch === approval}
            onChange={(e) => setWatch(e.target.checked ? approval : undefined)}
          />
          Let Hugo check only this Gmail thread up to five times automatically within 24 hours. Share a
          verified booking with the group. Optional.
        </label>
      )}
      {item.resolution && (
        <>
          {email && item.watching && (
            <button className="text" disabled={busy} onClick={() => record('stop-watch')}>
              Stop checking this thread
            </button>
          )}
          <p>
            If you heard back directly, record the result once. This updates the group without sending another
            request.
          </p>
          <label className="request-review">
            <input
              type="checkbox"
              disabled={busy}
              checked={verified === item.resolution}
              onChange={(e) => setVerified(e.target.checked ? item.resolution : undefined)}
            />
            I checked the restaurant’s response for this exact location, party, date and time.
          </label>
          <div className="request-actions">
            <button
              className="secondary"
              disabled={busy || verified !== item.resolution}
              onClick={() => record('record-booked')}
            >
              Table confirmed
            </button>
            <button
              className="text"
              disabled={busy || verified !== item.resolution}
              onClick={() => record('record-declined')}
            >
              No booking
            </button>
          </div>
        </>
      )}
      {state === 'quoted' && !expired && approval && quote && (
        <label className="request-review">
          <input
            type="checkbox"
            checked={reviewed === approval}
            disabled={busy}
            onChange={(e) => setReviewed(e.target.checked ? approval : undefined)}
          />
          {email
            ? 'Send this request once from my connected Gmail. I can book for this party.'
            : phone
              ? 'I authorize this recorded AI call for the listed diner and accept the call limit.'
              : openTable
                ? 'I agree to the restaurant’s policies and OpenTable’s Terms of Use.'
                : 'I’ve reviewed the details and agree to the terms.'}
        </label>
      )}
      {(canDismiss || checkEnabled) && (
        <div className="request-actions">
          {state === 'ready' && item.canQuote && (
            <button className="primary" disabled={busy} onClick={() => submit('quote')}>
              {email ? 'Preview email' : phone ? 'Review call' : 'Get quote'}
            </button>
          )}
          {showLink && external && (
            <a className="secondary" href={external.href} target="_blank" rel="noopener noreferrer">
              {item.kind === 'purchase' && external.pathname.startsWith('/cart/') ? 'View cart' : link}
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          )}
          {state === 'quoted' && !expired && approval && quote && (
            <button
              className="primary"
              disabled={busy || blocked || reviewed !== approval}
              onClick={() => submit('approve')}
            >
              {email
                ? 'Send reservation request'
                : phone
                  ? quote.test
                    ? 'Call demo'
                    : 'Call the restaurant'
                  : (quote.test ? 'Approve test ' : 'Approve ') + total}
            </button>
          )}
          {checkEnabled && (
            <button className="secondary" disabled={busy} onClick={() => submit('check')}>
              <RefreshCw size={15} aria-hidden="true" /> Check status
            </button>
          )}
          {canDismiss && (
            <button className="text" disabled={busy} onClick={() => submit('dismiss')}>
              Dismiss
            </button>
          )}
        </div>
      )}
    </article>
  );
}

export function BotActions({ items, busy, blocked, run }: Props) {
  if (!items.length) return null;
  return (
    <section className="bot-actions" aria-label="Bookings and purchases">
      <h2>
        {items.some((i) => ['task', 'calendar', 'email', 'catalog', 'browser'].includes(i.kind))
          ? 'Requests for review'
          : 'Bookings & purchases'}
      </h2>
      <p>
        <LockKeyhole size={14} aria-hidden="true" /> Private review · Only you can approve
      </p>
      {items.map((item) => (
        <RequestCard key={item.id} item={item} busy={busy} blocked={blocked} run={run} />
      ))}
    </section>
  );
}

import { mac, scope } from './config';
import { controlDb, db, type Thread } from './db';
import { isMetaChat } from './meta-config';

// The dashboard only decodes these fixed labels. Never put model output, URLs,
// error bodies, payment details, usernames or provider IDs in the alert table.
const reasons = {
  ai: ['Assistant unavailable', 'Check the model connection and fallback route.'],
  model_limit: ['Model rate limit', 'Check provider throughput and retry timing.'],
  model_budget: ['Model budget exhausted', 'Check the provider balance and key spending cap.'],
  dining: ['Restaurant search failed', 'Check the search provider and its quota.'],
  browser: ['Browser lookup failed', 'Check browser availability and the navigation timeout.'],
  checkout: ['Checkout failed', 'Check the merchant connection and the submission checks.'],
  receipt: ['Receipt unverified', 'Reconcile with the merchant before any retry.'],
  cancellation: ['Cancellation unverified', 'Verify the existing reservation before any retry.'],
  call: ['Phone booking unverified', 'Check the call outcome before dialing again.'],
  payment: ['Payment issue', 'Check the payment provider status before any retry.'],
  calendar: ['Calendar update unverified', 'Check calendar sync without repeating the booking.'],
  action: ['App action failed', 'Check the connected app before any retry.'],
  inbox: ['Incoming request failed', 'Check worker health and the event retry queue.'],
  delivery: ['Reply unavailable', 'Check the channel connection and send limits.'],
  reminder_delivery: ['Reminder unavailable', 'Check the delivery window and reminder capacity.'],
} as const;
const channels = { group: 'Group chat', meta: 'Meta DM', direct: 'Unipile DM' };
export type TaskReason = keyof typeof reasons;
type Chat = Pick<Thread, 'id' | 'is_group'>;
export function isTaskReason(value: unknown): value is TaskReason {
  return typeof value === 'string' && Object.hasOwn(reasons, value);
}

// Use a stable key across retries of the same operation. Commit separately so
// even a subsequent failed Instagram send cannot roll back the incident.
export async function recordTaskReport(
  reason: TaskReason,
  thread: Chat,
  source: string,
): Promise<string | undefined> {
  if (scope() !== 'bot' || !isTaskReason(reason)) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const channel = isMetaChat(thread.id) ? 'meta' : thread.is_group ? 'group' : 'direct';
    const digest = mac('task-report', JSON.stringify([reason, thread.id, source]));
    const reference = Buffer.from(digest, 'base64url').toString('hex').slice(0, 16);
    const code = `task.v1.${channel}.${reason}.${reference}`;
    const query = {
      query_timeout: 1000,
      text: `INSERT INTO bot_monitor_alerts(code) VALUES ($1)
        ON CONFLICT (code) DO UPDATE SET last_logged=bot_monitor_alerts.last_logged RETURNING code`,
      values: [code],
    };
    // The query timeout starts after pool acquisition. Include any wait for
    // a connection in the customer-facing deadline. A late commit is safe.
    const result = await Promise.race([
      controlDb().query<{ code: string }>(query),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1000);
      }),
    ]);
    if (result?.rows[0]?.code === code) return reference;
  } catch {
    // The original recovery instructions still need to reach the customer.
  } finally {
    clearTimeout(timer);
  }
  console.warn('Hugo task reporting unavailable');
}

export async function taskReports() {
  if (scope() !== 'bot') return [];
  try {
    const query = {
      query_timeout: 1500,
      text: `SELECT code,last_logged FROM bot_monitor_alerts
        WHERE code LIKE 'task.v1.%' AND last_logged>now()-interval '7 days'
        ORDER BY last_logged DESC LIMIT 50`,
    };
    const { rows } = await db().query<{ code: string; last_logged: Date }>(query);
    return rows.flatMap(({ code, last_logged }) => {
      const parts = /^task\.v1\.(group|meta|direct)\.([a-z_]+)\.([0-9a-f]{16})$/.exec(code);
      if (!parts || !isTaskReason(parts[2])) return [];
      const [title, action] = reasons[parts[2]];
      return [
        {
          reference: parts[3],
          channel: channels[parts[1] as keyof typeof channels],
          at: last_logged.toISOString(),
          title,
          action,
        },
      ];
    });
  } catch {
    return null;
  }
}

// Some existing tools return fixed strings instead of a typed failure. Match
// their explicit failure states only, never a generic "couldn't" or a handoff.
function toolFailure(text: string): TaskReason | undefined {
  if (text === 'I couldn’t verify that order. It may have gone through. Check MealMe before ordering again.')
    return 'payment';
  if (
    /^I couldn’t verify a booking at .+\. Please check with them before trying again\.$/i.test(text) ||
    text === 'I couldn’t verify the call. Check with the venue before trying again.'
  )
    return 'call';
  if (/^I couldn’t verify a cancellation\. Check with .+ before trying again\.$/i.test(text))
    return 'cancellation';
  if (
    /^I (?:couldn’t verify (?:a receipt|the booking)|didn’t get a clear receipt)\. Check with .+ before trying again\.$/i.test(
      text,
    ) ||
    /^I couldn’t verify the result\. Check your texts or ask .+ before joining again\.$/i.test(text)
  )
    return 'receipt';
  if (
    /^I couldn’t verify (?:the latest details|this chat), so I didn’t submit anything\./i.test(text) ||
    text === 'I couldn’t verify the appointment time. Nothing was sent.' ||
    text === 'I couldn’t verify the number request, so I didn’t join.'
  )
    return 'checkout';
  if (
    /^I couldn’t check (?:openings|that) just now\. Nothing booked\.$/i.test(text) ||
    /^I couldn’t verify that page\. I didn’t submit anything\.$/i.test(text) ||
    /^My browser isn’t connected right now\. I haven’t opened anything\.$/i.test(text)
  )
    return 'browser';
  if (
    /^I couldn’t (?:verify that update\. Check the connected app before trying again|start that request\. Check the app connection)\.$/i.test(
      text,
    )
  )
    return 'action';
  if (/^(?:Booked! |Got you ).* I couldn’t verify the calendar entry\.$/.test(text)) return 'calendar';
}

export async function reportTaskFailure(text: string, thread: Chat, source: string, issue?: TaskReason) {
  const reason = issue ?? toolFailure(text);
  if (!reason) return text;
  const reference = await recordTaskReport(reason, thread, source);
  // Keep structured booking receipts parseable for cancellation. Preserve
  // uncertain submission warnings verbatim, even when reporting is down.
  if (!reference || reason === 'calendar') return text;
  return text + (/[.!?]$/.test(text) ? ' ' : '. ') + 'I’ve reported this to the team.';
}

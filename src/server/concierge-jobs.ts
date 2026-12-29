import type { PoolClient } from 'pg';
import { mac, open, seal, scope, directMessages } from './config';
import { transaction, type Thread } from './db';
import { enforcementActive } from './enforcement';
import { isMetaChat, metaMode } from './meta-config';
import { readPreferences } from './personal-setup';
import { pendingFor } from './reconcile';
import {
  voiceDestination,
  checkVapiCall,
  startVapiCall,
  vapiConfigured,
  type ConciergeCall,
  type CallResult,
} from './concierge-vapi';

export type PhoneTools = { enabled: () => boolean; start: typeof startVapiCall; check: typeof checkVapiCall };
const voice: PhoneTools = { enabled: vapiConfigured, start: startVapiCall, check: checkVapiCall };
type Job = {
  destination: string;
  request: ConciergeCall;
  peer: string;
  actor: string;
  revision?: string;
  sources: string[];
  callId?: string;
};
type Row = {
  id: string;
  chat_id: string;
  source: string;
  payload: Buffer;
  state: string;
  created_at: Date;
  attempts: number;
};
export function localTime(value: string) {
  const [h, m] = value.split(':');
  return (+h % 12 || 12) + (m === '00' ? '' : ':' + m) + (+h < 12 ? 'am' : 'pm');
}
export const whenCall = (r: Pick<ConciergeCall, 'date' | 'time'>) =>
  new Date(r.date + 'T12:00Z').toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }) +
  ' at ' +
  localTime(r.time);
const binding = (id: string) => 'concierge-call:' + id;
export function phoneEnabled(tools = voice) {
  return (
    scope() === 'bot' &&
    directMessages() &&
    metaMode() === 'active' &&
    process.env.HUGO_CONCIERGE === '1' &&
    tools.enabled()
  );
}
// Commit in the same transaction as the reviewed DM. A worker can only
// claim the call after that DM has a provider receipt.
export async function queueCall(c: PoolClient, t: Thread, id: string, job: Job, tools = voice) {
  if (
    !phoneEnabled(tools) ||
    !isMetaChat(t.id) ||
    t.is_group ||
    t.direct_peer !== job.peer ||
    !job.sources.length
  )
    return 'Calls are off right now. Nothing booked.';
  const r = job.request,
    dest = mac('call-place', r.place);
  if (job.destination !== voiceDestination(r.place, r.service ?? 'restaurant'))
    return 'The venue details changed. I didn’t call.';
  const request = mac('call-request', JSON.stringify([job.actor, r.place, r.date, r.time]));
  await c.query('SELECT pg_advisory_xact_lock(723340, 8)');
  const added = await c.query(
    `INSERT INTO bot_concierge_calls(id,chat_id,source,destination,request_key,payload,state)
 SELECT $1,$2,$3,$4,$5,$6,'queued' FROM bot_concierge_calls WHERE created_at>now()-interval '24 hours'
 HAVING count(*) FILTER(WHERE request_key=$5 AND state<>'cancelled')=0
 AND count(*) FILTER(WHERE chat_id=$2 AND created_at>now()-interval '1 hour')<2
 AND count(*) FILTER(WHERE destination=$4 AND created_at>now()-interval '15 minutes')=0
 AND count(*) FILTER(WHERE created_at>now()-interval '1 hour')<12
 ON CONFLICT DO NOTHING`,
    [id, t.id, job.sources.at(-1), dest, request, seal(binding(id), job)],
  );
  return added.rowCount
    ? 'I’ll call ' + r.place.split(',')[0] + ' now and let you know what they say.'
    : 'I can’t make another call for that right now. Check with the venue before trying again.';
}
function receipt(r: ConciergeCall, result: CallResult) {
  const place = r.place.split(',')[0];
  if (result.status === 'confirmed') {
    const what =
      r.service === 'restaurant' || !r.service ? 'a table for ' + r.party : 'a ' + r.service + ' appointment';
    return (
      'Got you ' +
      what +
      ' at ' +
      place +
      ' on ' +
      whenCall(r) +
      '. It’s under ' +
      r.name.split(' ')[0] +
      ' 🐶'
    );
  }
  return result.status === 'unavailable'
    ? 'I couldn’t get that spot at ' + place + '. Nothing confirmed.'
    : 'I couldn’t verify a booking at ' + place + '. Please check with them before trying again.';
}
async function validCall(c: PoolClient, row: Row, job: Job, starting: boolean) {
  const q = await c.query(
    `SELECT 1 FROM threads t JOIN organizer o ON o.singleton WHERE t.id=$1 AND t.direct_peer=$2
 AND t.bot_approved AND t.selected AND NOT t.muted AND NOT t.stopped AND NOT t.is_group
 AND t.started_at<=$3 AND o.active AND NOT o.paused
 AND (SELECT count(*) FROM message_marks WHERE chat_id=t.id AND message_id=ANY($4::text[]) AND digest IS NOT NULL)=cardinality($4::text[])
 AND EXISTS(SELECT 1 FROM deliveries WHERE chat_id=t.id AND kind='reply' AND plan_id=$5 AND status='sent')`,
    [row.chat_id, job.peer, row.created_at, job.sources, row.source],
  );
  if (!q.rowCount || !isMetaChat(row.chat_id)) return false;
  if (!starting) return true;
  if (job.destination !== voiceDestination(job.request.place, job.request.service ?? 'restaurant'))
    return false;
  if (
    Date.now() - +row.created_at > 75000 ||
    (await c.query(pendingFor('$1') + ' LIMIT 1', [row.chat_id])).rowCount
  )
    return false;
  if (
    (
      await c.query(
        'SELECT 1 FROM message_marks WHERE chat_id=$1 AND recorded_at>$2 AND message_id<>$3 LIMIT 1',
        [row.chat_id, row.created_at, row.source],
      )
    ).rowCount
  )
    return false;
  return (await readPreferences(c, job.actor))?.revision === job.revision;
}
// A lost POST receipt cannot be treated as a rejection. A stale dialing
// claim becomes uncertain, never dialed again. Polling is read-only.
export async function processCall(tools = voice) {
  if (scope() !== 'bot' || metaMode() !== 'active' || process.env.HUGO_CONCIERGE !== '1') return false;
  const claim = await transaction(async (c) => {
    const row = (
      await c.query<Row>(
        `SELECT * FROM bot_concierge_calls WHERE payload IS NOT NULL AND due_at<=clock_timestamp() ORDER BY due_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
      )
    ).rows[0];
    if (!row) return;
    const job = open<Job>(binding(row.id), row.payload);
    const starting = row.state === 'queued';
    const valid = await validCall(c, row, job, starting);
    await c.query(
      `UPDATE bot_concierge_calls SET state=CASE WHEN state='queued' THEN 'dialing' ELSE state END,
 attempts=attempts+1,due_at=clock_timestamp()+interval '40 seconds' WHERE id=$1`,
      [row.id],
    );
    return { row, job, valid, starting };
  });
  if (!claim) return false;
  const { row, job, starting, valid } = claim;
  const current = async () =>
    phoneEnabled(tools) &&
    !(await enforcementActive()) &&
    (await transaction(
      async (c) =>
        (await validCall(c, row, job, true)) &&
        !!(
          await c.query(
            "SELECT 1 FROM bot_concierge_calls WHERE id=$1 AND attempts=$2 AND state='dialing' AND payload IS NOT NULL AND due_at>clock_timestamp()",
            [row.id, row.attempts + 1],
          )
        ).rowCount,
    ));
  let result: CallResult = { status: 'uncertain' };
  if (starting && !valid) result = { status: 'unavailable' };
  else if (valid && !(await enforcementActive()) && Date.now() - +row.created_at < 360000) {
    try {
      if (starting)
        result = (await current())
          ? await tools.start(job.request, true, current)
          : { status: 'unavailable' };
      else if (row.state === 'polling' && job.callId) result = await tools.check(job.request, job.callId);
    } catch {
      result = { status: 'uncertain' };
    }
  }
  await transaction(async (c) => {
    const lock = await c.query(
      'SELECT 1 FROM bot_concierge_calls WHERE id=$1 AND attempts=$2 AND payload IS NOT NULL FOR UPDATE',
      [row.id, row.attempts + 1],
    );
    if (!lock.rowCount) return;
    const callId = job.callId ?? result.callId;
    if (result.status === 'pending' && callId && row.attempts < 40) {
      await c.query(
        "UPDATE bot_concierge_calls SET state='polling',payload=$2,due_at=clock_timestamp()+interval '8 seconds' WHERE id=$1",
        [row.id, seal(binding(row.id), { ...job, callId })],
      );
      return;
    }
    const notify = await validCall(c, row, job, false);
    await c.query('UPDATE bot_concierge_calls SET payload=NULL,state=$2 WHERE id=$1', [
      row.id,
      notify ? 'done' : 'cancelled',
    ]);
    if (!notify) return;
    const id = 'call:' + row.id;
    const reply = {
      quoteId: id,
      sourceAt: new Date().toISOString(),
      omitQuote: true,
      text: receipt(job.request, result),
    };
    await c.query(
      `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,reply_body) VALUES ($1,$2,1,'reply',now(),$3) ON CONFLICT DO NOTHING`,
      [row.chat_id, id, seal(row.chat_id, reply)],
    );
  });
  return true;
}

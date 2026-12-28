import { db, owner } from '../src/server/db';
import { equal, origin, ready, scope } from '../src/server/config';
import { Unipile } from '../src/provider';
import { plannerModel } from '../src/planner/ai';
const events = [
  'account.add',
  'account.reconnect',
  'account.remove',
  'account.locked',
  'account.unlocked',
  'account.status.running',
  'account.status.disconnected',
  'account.status.errored',
  'account.status.degraded',
  'account.status.partial',
  'message.new',
  'message.update',
  'message.delete',
  'message.reaction.new',
  'message.reaction.delete',
];

function report(label: string, ok: boolean) {
  console.log((ok ? '✓ ' : '× ') + label);
  if (!ok) process.exitCode = 1;
}
async function check() {
  report('Server configuration and HTTPS origin', ready());
  if (!ready()) return;
  const o = await owner();
  const missing = (
    await db().query(
      "SELECT to_regclass('message_marks') AS marks,to_regclass('deliveries') AS deliveries,to_regclass('chat_routes') AS routes",
    )
  ).rows[0];
  report('Database schema', !!o && !!missing.marks && !!missing.deliveries && !!missing.routes);
  if (!missing.routes) {
    console.log('Run npm run db:setup to update the pilot schema.');
    return;
  }
  const res = await fetch('https://api.unipile.com/v2/webhooks/endpoints/', {
    headers: { 'X-API-KEY': process.env.UNIPILE_API_KEY! },
    signal: AbortSignal.timeout(8000),
  });
  report('Unipile scoped endpoint access', res.ok);
  if (!res.ok) return;
  const { data } = (await res.json()) as {
    data: { url: string; enabled: boolean; trigger_events: string[]; secret: string }[];
  };
  const hook = data.find((h) => h.url === origin() + '/api/webhook');
  report(
    'Webhook enabled with required events',
    !!hook?.enabled && events.every((e) => hook.trigger_events.includes(e)),
  );
  report('Webhook signing secret', !!hook?.secret && equal(hook.secret, process.env.UNIPILE_WEBHOOK_SECRET!));
  if (o.account_id && o.active) {
    const account = await new Unipile(process.env.UNIPILE_API_KEY!).account(o.account_id);
    report(
      'Instagram account connected to the correct owner',
      account.active && account.userId === o.self_id,
    );
  }
  console.log('Scope', scope());
  console.log(
    'Planner',
    process.env.OPENAI_API_KEY ? 'rules and masked AI checks · ' + plannerModel() : 'local rules',
  );
  console.log(
    'Worker',
    o.worker_at && Date.now() - o.worker_at.getTime() < 60000 ? 'recent heartbeat' : 'waiting for worker',
  );
  console.log(
    'Instagram',
    o.active ? (o.paused ? 'paused' : o.enabled_at ? 'enabled' : 'choose a chat') : 'awaiting sign-in',
  );
  if (o.enabled_at) {
    const full = o.all_chats && scope() === 'inbox';
    if (o.calendar_key) {
      const feed = (await db().query('SELECT calendar_read_at FROM organizer')).rows[0];
      console.log(
        'Calendar subscription last fetched',
        feed.calendar_read_at?.toISOString() ?? 'waiting for first fetch',
      );
    }
    const t = (
      await db().query(
        `SELECT count(*) FILTER(WHERE NOT muted) AS enabled,
      count(*) FILTER(WHERE synced AND NOT muted) AS synced, count(*) FILTER(WHERE muted) AS excluded
      FROM threads WHERE selected OR $1`,
        [full],
      )
    ).rows[0];
    if (full)
      console.log(
        'All eligible chats enabled for new messages.',
        t.enabled,
        'known active chats,',
        t.excluded,
        'excluded',
      );
    else console.log('Selected chats', t.enabled, 'active,', t.synced, 'synced');
    const routes = (
      await db().query(
        `SELECT count(*) FILTER(WHERE verified) AS linked,
      count(*) FILTER(WHERE NOT verified AND proof IS NOT NULL) AS checking
      FROM chat_routes r JOIN threads t ON t.id=r.chat_id WHERE (t.selected OR $1) AND NOT t.muted`,
        [full],
      )
    ).rows[0];
    console.log('Alternate Instagram chat IDs', routes.linked, 'verified,', routes.checking, 'being checked');
    const plans = await db().query(
      `SELECT p->>'status' AS state, jsonb_array_length(p->'yes') AS replies,
      jsonb_array_length(p->'participants') AS participants
      FROM threads t CROSS JOIN LATERAL jsonb_array_elements(t.plans) p
      WHERE (t.selected OR $1) AND NOT t.muted AND (p->>'startsAt')::timestamptz>now()
      AND p->>'status' IN ('confirming','checking','deciding','rescheduling','approving')`,
      [full],
    );
    for (const p of plans.rows) console.log('Plan', p.state, p.replies, 'of', p.participants, 'replies');
    const queue = (await db().query('SELECT count(body) AS waiting FROM events')).rows[0];
    console.log('Events waiting', queue.waiting);
    const deliveries = await db().query(
      'SELECT kind,status,count(*) AS total FROM deliveries GROUP BY kind,status',
    );
    for (const row of deliveries.rows) console.log('Deliveries', row.kind, row.status, row.total);
  }
}
try {
  await check();
} catch {
  report('Readiness check failed. Verify network and database configuration.', false);
} finally {
  if (process.env.DATABASE_URL) await db().end();
}

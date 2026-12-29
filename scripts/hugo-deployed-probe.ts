// Used ONLY in a disposable, operator-authenticated test deployment. No
// production routes import this module. The dedicated SQL role cannot
// access the live schema. The handler embeds only the ticket digest.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { db, owner } from '../src/server/db';
import { guardedModelFetch } from '../src/server/model-capacity';
import {
  claimWorkers,
  startWorkerHeartbeat,
  releaseWorker,
  workerStartDelay,
} from '../src/server/worker-leases';
import { drainCloud } from '../src/server/cloud';
import { processNext, type Client } from '../src/server/process';
import { parseMetaEvents, verifyMetaSignature } from '../src/server/meta-events';
import { ingestSignedMeta } from '../src/server/meta-ingress';
import { metaChatId, metaReady } from '../src/server/meta-config';
import { checkMetaRoute } from '../src/server/meta-routing';
import type { BotAI } from '../src/server/bot-ai';

const account = '17841400000000001',
  base = 9007199254740993n;
const peer = (i: number) => String(base + BigInt(i));
const instance = randomUUID().slice(0, 8);
const fixtures = [
  ['what is a capybara?', 'a rodent'],
  ['what do puffins eat?', 'fish'],
  ['what can we play?', 'try charades'],
  ['who invented basketball?', 'james naismith'],
];
let configured = false;
type Lab = { role: string; until: number; digest: string; slots: number };
function setup(lab: Lab, key: string) {
  const derive = (s: string) => createHmac('sha256', key).update(s).digest('hex');
  const conn = new URL(process.env.DATABASE_URL!);
  assert(conn.hostname.endsWith('.pooler.supabase.com') && conn.port === '6543');
  assert(/^hugo_worker\.[a-z0-9]+$/.test(conn.username));
  conn.username = conn.username.replace('hugo_worker.', lab.role + '.');
  conn.password = derive('temporary');
  Object.assign(process.env, {
    DATABASE_URL: conn.href,
    APP_SECRET: derive('fixtures'),
    APP_ORIGIN: 'https://example.invalid',
    PILOT_INVITE: derive('pilot'),
    META_IG_ACCESS_TOKEN: derive('token'),
    META_IG_APP_ID: '199911',
    META_LOGIN: 'unified',
    META_APP_SECRET: derive('signature'),
    META_VERIFY_TOKEN: derive('verify'),
    META_IG_ACCOUNT_ID: account,
    META_DM_MODE: 'active',
    HUGO_ACCOUNT_ID: 'uni',
    BOT_EXCLUDED_USER: 'excluded',
    UNIPILE_API_KEY: 'fake',
    UNIPILE_WEBHOOK_SECRET: 'fake',
    OPENAI_API_KEY: 'fake',
    OPENROUTER_API_KEY: '',
    HUGO_INSTANCE_WORKERS: String(lab.slots),
    HUGO_MAX_WORKERS: String(Math.min(30, lab.slots * 3)),
    IGBOT_RECORD_USAGE: '1',
    META_TYPING_ENABLED: '1',
    META_TEXT_SEND_RPS: '100',
  });
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input));
    assert.equal(u.origin, 'https://graph.facebook.com');
    if (u.pathname.endsWith('assigned_instagram_accounts'))
      return Response.json({ data: [{ id: account, username: 'hugothedog.co' }] });
    if (u.pathname.endsWith('/subscribed_apps'))
      return Response.json({
        data: [{ app_id: '199911', subscribed_fields: ['messages', 'message_reactions'] }],
      });
    assert(u.pathname.endsWith('/' + account + '/messages') && init?.method === 'POST');
    const msg = JSON.parse(String(init.body)),
      id = msg.recipient.id,
      i = Number(BigInt(id) - base);
    assert(i >= 0 && i < 10000 && id === peer(i));
    if (msg.sender_action) return Response.json({ recipient_id: id });
    assert.equal(msg.message.text.toLowerCase().replace(/[.!]$/, ''), fixtures[i % 4][1]);
    await sleep(850);
    await db().query('INSERT INTO mock_receipt(peer) VALUES ($1)', [id]);
    return Response.json({ recipient_id: id, message_id: 'sent-' + i });
  };
  configured = true;
}
const api = new Proxy({} as Client, { get: () => assert.fail('unexpected provider') });
const syntheticModel = guardedModelFetch(
  'kimi',
  async () => {
    await sleep(1200);
    return Response.json({ usage: { cost: 0.0002 } });
  },
  1,
);
const model: BotAI = {
  async decide(input) {
    const m = input.history.at(-1)!;
    const i = Number(m.id.slice(7));
    assert(input.direct && input.addressed && m.id === 'source-' + i && m.text === fixtures[i % 4][0]);
    const completion = await syntheticModel('https://example.invalid/model');
    assert(completion.ok);
    await completion.json();
    return { kind: 'answer', text: fixtures[i % 4][1] };
  },
  async restaurants() {
    throw Error('unexpected tool');
  },
};
async function admit(i: number) {
  const body = Buffer.from(
    JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: account,
          messaging: [
            {
              sender: { id: peer(i) },
              recipient: { id: account },
              timestamp: Date.now(),
              message: { mid: 'source-' + i, text: fixtures[i % 4][0] },
            },
          ],
        },
      ],
    }),
  );
  const secret = process.env.META_APP_SECRET!;
  assert(
    verifyMetaSignature(body, 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'), secret),
  );
  return ingestSignedMeta(parseMetaEvents(JSON.parse(body.toString()), account));
}
async function exercise(action: string, n: number, slots: number) {
  if (action === 'boot') {
    process.env.META_DM_MODE = 'verify';
    try {
      await admit(0);
    } finally {
      process.env.META_DM_MODE = 'active';
    }
    await checkMetaRoute();
    assert(metaReady(await owner()));
    await Promise.all(Array.from({ length: slots * 3 + 1 }, (_, i) => admit(i)));
    // Fail after the durable AI reservation and abandon a real lease.
    const leases = await claimWorkers(1);
    assert.equal(leases.length, 1);
    await assert.rejects(
      processNext(api, {
        ...model,
        async decide() {
          throw Error('worker lost');
        },
      }),
      /worker lost/,
    );
    const r = await db().query(
      'select count(*)::int n from events where ai_claim is not null and run_at>now()',
    );
    assert.equal(r.rows[0].n, 1);
    await db().query(
      "insert into bench_control(job) select 'lost:'||chat_id from events where ai_claim is not null",
    );
    return { abandoned: leases[0].slot, claimed: r.rows[0].n };
  }
  if (action === 'feed') {
    const start = Date.now();
    let accepted = 0;
    for (let i = 3 * slots + 1; i < n; i += 12) {
      const batch = Array.from({ length: Math.min(n - i, 12) }, (_, j) => i + j);
      const results = await Promise.all(batch.map(admit));
      assert(results.every(Boolean));
      accepted += batch.length;
      if (i % 120 === slots * 3 + 1) await admit(i);
      await sleep(Math.max(0, start + Math.ceil(accepted / 12) * 1000 - Date.now()));
    }
    return { accepted };
  }
  if (action === 'work' || action === 'handoff') {
    const deadline = Date.now() + (action === 'work' ? 110000 : 37000);
    let leased = 0,
      renewed = 0,
      reclaimed = false;
    do {
      const leases = await claimWorkers(slots);
      const jobs = await Promise.allSettled(
        leases.map(async (l) => {
          leased++;
          const heartbeat = startWorkerHeartbeat(l, () => renewed++);
          if (l.slot === 1) reclaimed = true;
          try {
            await sleep(workerStartDelay(l.slot));
            await drainCloud(
              api,
              deadline,
              undefined,
              undefined,
              async () => {
                assert(await heartbeat.keep(), 'Worker lease expired');
                return true;
              },
              false,
              model,
            );
          } finally {
            await heartbeat.stop();
            await releaseWorker(l);
          }
        }),
      );
      for (const r of jobs) if (r.status === 'rejected') throw r.reason;
      if (Date.now() < deadline) await sleep(320);
    } while (Date.now() < deadline);
    return { leased, renewed, reclaimed };
  }
  assert(action === 'audit');
  const rows = (await db().query("select chat_id,plan_id,provider_id from deliveries where status='sent'"))
    .rows;
  for (const row of rows) {
    const i = Number(row.plan_id.slice(7));
    assert(
      i >= 0 && i < n && row.chat_id === metaChatId(account, peer(i)) && row.provider_id === 'sent-' + i,
    );
  }
  const result = (
    await db().query(`select
    (select round(extract(epoch from m.arrived-b.stamp)*1000)::int from bench_control b
      join deliveries d on b.job='lost:'||d.chat_id
      join mock_receipt m on d.provider_id='sent-'||(m.peer::bigint-9007199254740993)::text) as "recoveredMs",
    (select round(usd*5000)::int from bot_ai_capacity where provider='kimi') as "modelCharges",
    (select round(avg(duration_ms))::int from bot_latency where stage='reply') as "meanMs",
    (select count(*)::int from events) arrivals,
    (select count(*)::int from events where body is not null) pending,
    (select count(*)::int from deliveries where status<>'sent') incomplete,
    (select count(*)::int from mock_receipt) sent,
    (select count(distinct provider_id)::int from deliveries) receipts,
    (select count(*)::int from bot_worker_leases where expires_at>now()) active,
    (select count(*)::int from bot_provider_calls where held) held,
    (select count(*)::int from bot_provider_calls where route like 'Meta POST%' and route not like '%(typing)' and not held) attempts,
    (select count(*)::int from bot_latency where stage like '%expired') expired,
    (select count(*)::int from bot_request_budget) admitted,
    (select percentile_disc(array[0.50,0.95,0.99,1]) within group(order by duration_ms) from bot_latency where stage='reply') latencies`)
  ).rows[0];
  return { ...result, matched: rows.length };
}
export function probe(lab: Lab) {
  return async (req: Request) => {
    const input = await req.json().catch(() => null);
    if (
      !input ||
      Date.now() > lab.until ||
      !/^hugo_lab_[a-f0-9]{12}$/.test(lab.role) ||
      typeof input.key !== 'string' ||
      createHash('sha256').update(input.key).digest('hex') !== lab.digest
    )
      return new Response(null, { status: 403 });
    const { action, job, n } = input;
    let phase = 'setup';
    const start = Date.now();
    try {
      assert(Number.isInteger(n) && n >= 100 && n <= 1440 && /^[a-z0-9-]{1,30}$/.test(job));
      if (!configured) setup(lab, input.key);
      phase = 'isolation';
      const check = (
        await db().query(
          "SELECT current_schema, current_user,has_schema_privilege(current_user,'hugo','USAGE') prod",
        )
      ).rows[0];
      assert(check.current_schema === lab.role && check.current_user === lab.role && !check.prod);
      phase = 'reserve';
      if (action !== 'audit') await db().query('insert into bench_control(job) values ($1)', [job]);
      phase = 'exercise';
      const result = await exercise(action, n, lab.slots);
      return Response.json({ instance, action, elapsed: Date.now() - start, ...result });
    } catch (error) {
      const e = error as Error & { code?: string };
      return Response.json(
        {
          instance,
          action,
          phase,
          kind: e.name,
          code: e.code,
          where: e.stack
            ?.split('\n')
            .filter((l) => /^\s+at /.test(l))
            .slice(0, 2)
            .map((l) => l.slice(0, 120)),
        },
        { status: 500 },
      );
    }
  };
}

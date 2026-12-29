import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { GET, POST } from '../src/app/api/hugo-run/route';
import { cloudActive } from '../src/server/cloud-control';
import { CloudWake, workerDeployment } from '../src/server/cloud';
import { botHandle } from '../src/server/config';
import { addressedText } from '../src/server/bot-address';
import { hugoReady } from '../src/server/hugo-monitor';

beforeEach((t) => {
  assert.ok('mock' in t);
  const env = process.env;
  process.env = {
    NODE_ENV: 'test',
    HUGO_CLOUD: '1',
    APPROVED_SCOPE: 'bot',
    CRON_SECRET: 'c'.repeat(40),
    DATABASE_URL: 'postgresql://invalid/blocked',
    HUGO_ACCOUNT_ID: 'private-bot',
    BOT_EXCLUDED_USER: 'organizer',
    APP_ORIGIN: 'https://hugo.invalid',
    IGBOT_DIRECT_MESSAGES: '1',
    APP_SECRET: 's'.repeat(32),
    PILOT_INVITE: 'p'.repeat(32),
    UNIPILE_API_KEY: 'fake',
    UNIPILE_WEBHOOK_SECRET: 'fake',
    OPENAI_API_KEY: 'fake',
  };
  t.after(() => {
    process.env = env;
  });
  t.mock.method(globalThis, 'fetch', async () => assert.fail('External request'));
});

test('a renamed cloud bot uses its deployed username even with a stale link record', () => {
  const saved = 'instabot1111111';
  const current = 'hugothedog.co';
  process.env.BOT_HANDLE = '@HugoTheDog.Co';
  const active = botHandle(saved);
  assert.equal(active, current);
  assert.equal(
    addressedText('@hugothedog.co whats latest news recently', active),
    'whats latest news recently',
  );
  for (const other of ['@instabot1111111', '@hugothedog.co.uk', '@hugothedogXco', '@hugothedog.co2'])
    assert.equal(addressedText(other + ' help', active), undefined, other);
  delete process.env.HUGO_CLOUD;
  assert.equal(botHandle(saved), saved);
});

test('cron requires a strong bearer secret and active production configuration', async () => {
  const check = async (authorization: string, status: number) => {
    const r = await GET(new Request('https://hugo.invalid/api/hugo-run', { headers: { authorization } }));
    assert.equal(r.status, status);
    assert.equal(await r.text(), '');
  };
  await check('', 401);
  await check('Bearer wrong', 401);
  process.env.VERCEL_ENV = 'preview';
  await check('Bearer ' + process.env.CRON_SECRET, 503);
  process.env.CRON_SECRET = 'weak';
  await check('Bearer weak', 401);
});

test('worker handoffs reject stale deployments, previews, wrong domains and missing auth', async () => {
  const domain = 'hugo-instagram.vercel.app';
  const production = {
    ...process.env,
    NODE_ENV: 'production' as const,
    APP_ORIGIN: 'https://' + domain,
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_PROJECT_PRODUCTION_URL: domain,
    VERCEL_DEPLOYMENT_ID: 'dpl_fixture',
  };
  const reject = async (deployment: string, authorization = 'Bearer ' + process.env.CRON_SECRET) => {
    const res = await POST(
      new Request(production.APP_ORIGIN + '/api/hugo-run', {
        method: 'POST',
        headers: { authorization, 'x-hugo-deployment': deployment },
      }),
    );
    assert.equal(res.status, 401);
  };
  process.env = production;
  assert.equal(workerDeployment(), 'dpl_fixture');
  await reject('dpl_old');
  await reject('dpl_fixture', '');
  for (const [key, value] of Object.entries({
    VERCEL_ENV: 'preview',
    VERCEL: '0',
    VERCEL_PROJECT_PRODUCTION_URL: 'other.vercel.app',
    APP_ORIGIN: 'https://other.vercel.app',
    NODE_ENV: 'test',
    HUGO_CLOUD: '0',
  })) {
    process.env = { ...production, [key]: value };
    assert.equal(workerDeployment(), undefined);
    await reject('dpl_fixture');
  }
});

test('a misconfigured worker is never reported as ready', async () => {
  for (const [key, value] of Object.entries({
    VERCEL_ENV: 'preview',
    APPROVED_SCOPE: 'inbox',
    BOT_LOCAL_RELAY: '1',
    GROUP_DATABASE_URL: 'invalid',
    BOT_EXCLUDED_USER: '',
    IGBOT_DIRECT_MESSAGES: '0',
    HUGO_ACCOUNT_ID: '',
  })) {
    const old = process.env[key];
    process.env[key] = value;
    assert.equal(await cloudActive(), false, key);
    assert.equal(await hugoReady(), false, key);
    if (old === undefined) delete process.env[key];
    else process.env[key] = old;
  }
});

test(
  'a new webhook interrupts a 45 second nudge wait, including a signal just before sleep',
  { timeout: 2000 },
  async () => {
    const wake = new CloudWake();
    const waiting = wake.sleep(45_000);
    wake.signal();
    await waiting;
    assert.equal(wake.pending, true);
    await wake.sleep(45_000);
    wake.pending = false;
    await wake.sleep(1);
    assert.equal(wake.pending, false);
  },
);

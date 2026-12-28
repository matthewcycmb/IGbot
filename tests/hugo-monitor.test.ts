import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { GET } from '../src/app/api/health/[probe]/route';
import { monitorWarnings, runMonitor, type MonitorSnapshot } from '../src/server/hugo-monitor';

beforeEach((t) => {
  assert.ok('mock' in t);
  const env = process.env;
  process.env = { NODE_ENV: 'test', IGBOT_RECORD_USAGE: '1' };
  t.after(() => {
    process.env = env;
  });
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected external request'));
  t.after(() => assert.equal(network.mock.callCount(), 0));
});

const healthy: MonitorSnapshot = {
  ready: true,
  alerts: [],
  linked: true,
  paused: false,
  workerAgeSeconds: 15,
  deliveries: { sent: 10, failed: 0, overdue: 0 },
  usdToday: 0,
  unknownPriceCalls: 0,
  replyP95Ms: null,
};
const history = {
  allowance: 100,
  remaining: 10,
  resetAt: '2099-01-02T00:00:00Z',
  checkedAt: '2099-01-01T00:00:00Z',
};

test('health endpoints are uncached, empty and fail closed without bot configuration', async () => {
  for (const [probe, status] of [
    ['live', 200],
    ['ready', 503],
    ['debug', 404],
  ] as const) {
    const response = await GET(new Request('https://hugo.invalid/api/health/' + probe + '?details=true'), {
      params: Promise.resolve({ probe }),
    });
    assert.equal(response.status, status);
    assert.equal(await response.text(), '');
    assert.match(response.headers.get('cache-control')!, /no-store/);
  }
});

test('failed configuration logs one fixed warning even without a database', async (t) => {
  process.env.APP_SECRET = 'private_value';
  const logs: string[] = [];
  t.mock.method(console, 'warn', (text: string) => logs.push(text));
  for (let i = 0; i < 3; i++) {
    const snapshot = await runMonitor();
    assert.equal(snapshot.ready, false);
    assert.deepEqual(snapshot.alerts, ['configuration']);
    assert.equal(snapshot.usdToday, null);
  }
  assert.deepEqual(
    logs.map((text) => JSON.parse(text)),
    [{ service: 'hugo', level: 'warn', code: 'configuration' }],
  );
});

test('missing history counters are unknown, low and blocked history are different warnings', () => {
  assert.deepEqual(monitorWarnings(healthy), []);
  assert.deepEqual(monitorWarnings({ ...healthy, history }), ['history_low']);
  assert.deepEqual(monitorWarnings({ ...healthy, history: { ...history, remaining: 0 } }), [
    'history_blocked',
  ]);
  assert.deepEqual(monitorWarnings({ ...healthy, history, historyRetryAt: history.resetAt }), [
    'history_blocked',
  ]);
  process.env.HUGO_HISTORY_WARN_PERCENT = '5';
  assert.deepEqual(monitorWarnings({ ...healthy, history }), []);
  process.env.HUGO_HISTORY_WARN_PERCENT = '200';
  assert.deepEqual(monitorWarnings({ ...healthy, history }), ['history_low']);
});

test('thresholds respect minimum attempts, missing prices, invalid overrides and exact boundaries', () => {
  assert.deepEqual(monitorWarnings({ ...healthy, deliveries: { sent: 0, failed: 1, overdue: 0 } }), []);
  const state = {
    ...healthy,
    usdToday: 5,
    unknownPriceCalls: 1,
    replyP95Ms: 8000,
    deliveries: { sent: 8, failed: 2, overdue: 1 },
  };
  assert.deepEqual(monitorWarnings(state), [
    'spend_incomplete',
    'spend_high',
    'delivery_failures',
    'delivery_backlog',
    'slow_replies',
  ]);
  process.env.HUGO_AI_WARN_USD = '6.75';
  process.env.HUGO_REPLY_WARN_MS = '9000';
  process.env.HUGO_FAILURE_WARN_PERCENT = '25';
  assert.deepEqual(monitorWarnings(state), ['spend_incomplete', 'delivery_backlog']);
  process.env.HUGO_AI_WARN_USD = 'bad';
  process.env.IGBOT_RECORD_USAGE = '0';
  assert.deepEqual(monitorWarnings({ ...healthy, usdToday: 5 }), ['spend_incomplete', 'spend_high']);
});

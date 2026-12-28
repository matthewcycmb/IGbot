import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { executeTool, toolAvailable, toolBinding, type ToolRequest } from '../src/server/tool-connectors';

const email = {
  kind: 'email',
  to: 'sam@example.org',
  subject: 'Dinner this Friday? 🍜'.repeat(3),
  body: 'Hey Sam,\nWant to grab noodles in Kits?',
} as const;
const calendar = {
  kind: 'calendar',
  title: 'Family dinner',
  startsAt: '2099-08-17T19:30:00-07:00',
  timeZone: 'America/Vancouver',
  durationMinutes: 90,
} as const;
const task = { kind: 'task', title: 'bring napkins' } as const;

type Call = { url: string; init: RequestInit };
type Body = {
  endpoint: string;
  connected_account_id: string;
  user_id: string;
  method: string;
  body: Record<string, unknown>;
};
const account = (slug: string) => ({
  id: 'ca_' + slug,
  toolkit: { slug },
  user_id: 'pilot',
  is_disabled: false,
  status: 'ACTIVE',
});
function setup(t: TestContext, simulate: (call: Call) => Response) {
  const before = process.env;
  process.env = {
    NODE_ENV: 'test',
    COMPOSIO_API_KEY: 'project-test',
    IGBOT_COMPOSIO_USER_ID: 'pilot',
    IGBOT_GMAIL_ACCOUNT_ID: 'ca_gmail',
    IGBOT_GOOGLECALENDAR_ACCOUNT_ID: 'ca_googlecalendar',
    IGBOT_GOOGLETASKS_ACCOUNT_ID: 'ca_googletasks',
  };
  t.after(() => {
    process.env = before;
  });
  const calls: Call[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return simulate({ url, init });
  });
  return calls;
}
function body(call: Call): Body {
  return JSON.parse(String(call.init.body));
}

test('Gmail creates an unsent plain text draft only and keeps Unicode intact', async (t) => {
  const calls = setup(t, (c) =>
    Response.json(
      c.init.method === 'GET'
        ? account('gmail')
        : {
            status: 200,
            data: { id: 'r-111', message: { id: 'abc', labelIds: ['DRAFT'] }, link: 'https://example.com' },
          },
    ),
  );
  assert(toolAvailable('email'));
  assert.deepEqual(await executeTool(email, 'a01', toolBinding('email')), { status: 'done' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://backend.composio.dev/api/v3/connected_accounts/ca_gmail');
  assert.equal(calls[1].url, 'https://backend.composio.dev/api/v3/tools/execute/proxy');
  for (const c of calls) {
    assert.equal(c.init.cache, 'no-store');
    assert.equal(c.init.redirect, 'error');
    assert(c.init.signal);
    assert.equal(new Headers(c.init.headers).get('x-api-key'), 'project-test');
  }
  const req = body(calls[1]);
  assert.equal(req.endpoint, 'https://gmail.googleapis.com/gmail/v1/users/me/drafts');
  assert.equal(req.user_id, 'pilot');
  assert.equal(req.connected_account_id, 'ca_gmail');
  assert.equal(req.method, 'POST');
  const mime = Buffer.from((req.body.message as { raw: string }).raw, 'base64url').toString();
  const [header, encoded] = mime.split('\r\n\r\n');
  assert.match(header, /^To: sam@example.org\r\nSubject: /);
  assert.doesNotMatch(header, /\b(?:bcc|cc):/i);
  const subject = Array.from(header.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g), (m) =>
    Buffer.from(m[1], 'base64').toString(),
  ).join('');
  assert.equal(subject, email.subject);
  assert.equal(Buffer.from(encoded, 'base64').toString(), email.body.replace('\n', '\r\n'));
});
test('private Calendar event uses approved instant and duration and verifies returned event ID', async (t) => {
  let mismatch = false;
  const calls = setup(t, (c) =>
    c.init.method === 'GET'
      ? Response.json(account('googlecalendar'))
      : Response.json({
          status: 201,
          data: {
            ...body(c).body,
            kind: 'calendar#event',
            status: 'confirmed',
            ...(mismatch && { id: 'wrong' }),
          },
        }),
  );
  assert.deepEqual(await executeTool(calendar, 'c01'), { status: 'done' });
  const req = body(calls[1]);
  assert.equal(req.endpoint, 'https://www.googleapis.com/calendar/v3/calendars/primary/events');
  assert.match(String(req.body.id), /^[a-f0-9]{64}$/);
  assert.deepEqual(req.body, {
    id: req.body.id,
    summary: calendar.title,
    visibility: 'private',
    start: { dateTime: '2099-08-18T02:30:00.000Z', timeZone: calendar.timeZone },
    end: { dateTime: '2099-08-18T04:00:00.000Z', timeZone: calendar.timeZone },
  });
  mismatch = true;
  assert.deepEqual(await executeTool(calendar, 'c02'), { status: 'unknown' });
});
test('Tasks creates only the approved title in the default list', async (t) => {
  const calls = setup(t, (c) =>
    Response.json(
      c.init.method === 'GET'
        ? account('googletasks')
        : { status: 200, data: { kind: 'tasks#task', status: 'needsAction', title: task.title, id: 'a01' } },
    ),
  );
  assert.deepEqual(await executeTool(task, 't01'), { status: 'done' });
  assert.deepEqual(body(calls[1]), {
    connected_account_id: 'ca_googletasks',
    user_id: 'pilot',
    method: 'POST',
    endpoint: 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks',
    body: { title: task.title },
  });
});
test('no fallback to another connection, owner or project and no changes for malformed input', async (t) => {
  const calls = setup(t, () => Response.json({}));
  for (const req of [
    { ...email, to: 'hi@example.com\r\nBCC: a@example.org' },
    { ...email, subject: 'Hi\nCC: a@example.org' },
    { ...email, send: true },
    { ...calendar, durationMinutes: 0 },
    { ...calendar, timeZone: 'Bogus/Zone' },
    { ...calendar, startsAt: '2099-09-02T12:00:00' },
    { ...task, endpoint: 'https://example.org' },
    { kind: 'constructor' },
  ])
    assert.deepEqual(await executeTool(req as ToolRequest, 'a01'), { status: 'unavailable' });
  const binding = toolBinding('email');
  process.env.IGBOT_GMAIL_ACCOUNT_ID = 'ca_other';
  assert.deepEqual(await executeTool(email, 'a01', binding), { status: 'unavailable' });
  delete process.env.IGBOT_COMPOSIO_USER_ID;
  assert(!toolAvailable('calendar'));
  assert.deepEqual(await executeTool(email, 'a01'), { status: 'unavailable' });
  assert.equal(calls.length, 0);
});
test('inactive, shared, disabled, wrong service and wrong owner accounts never receive a write', async (t) => {
  let claim = {};
  const calls = setup(t, () => Response.json({ ...account('gmail'), ...claim }));
  for (claim of [
    { user_id: 'other' },
    { id: 'ca_other' },
    { status: 'EXPIRED' },
    { toolkit: { slug: 'googletasks' } },
    { experimental: { account_type: 'SHARED' } },
    { is_disabled: true },
    { auth_config: { is_disabled: true } },
  ]) {
    assert.deepEqual(await executeTool(email, 'a01'), { status: 'unavailable' });
  }
  assert(calls.length > 0 && calls.every((c) => c.init.method === 'GET'));
});
test('missing, inconsistent and interrupted receipts stay unknown with no write retry', async (t) => {
  let reply: unknown;
  const calls = setup(t, (c) => {
    if (c.init.method === 'GET') return Response.json(account('gmail'));
    if (!reply) throw Error('secret provider error');
    return Response.json(reply);
  });
  for (reply of [
    { status: 200, data: {} },
    { status: 200, data: { id: 'r-111' } },
    { status: 200, data: { id: 'r-111', message: { id: 'aaa', labelIds: ['SENT'] } } },
    { status: 500, data: { id: 'r-111', message: { id: 'aaa' } } },
    null,
  ]) {
    assert.deepEqual(await executeTool(email, 'a01'), { status: 'unknown' });
  }
  assert.equal(calls.filter((c) => c.init.method === 'POST').length, 5);
});

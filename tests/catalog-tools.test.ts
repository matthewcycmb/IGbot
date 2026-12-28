import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { catalogBinding, catalogNames, parseCatalog, executeCatalog } from '../src/server/catalog-tools';

const spec = {
  toolkit: 'todoist',
  account: 'ca_test',
  slug: 'TODOIST_CREATE_TASK',
  version: '20260901_00',
  args: [
    { name: 'content', description: 'title' },
    { name: 'description', description: 'details' },
  ],
  fixed: { project_id: 'project1' },
};
const meta = {
  slug: spec.slug,
  toolkit: { slug: spec.toolkit },
  version: spec.version,
  no_auth: false,
  input_parameters: {
    type: 'object',
    properties: {
      content: { type: 'string' },
      description: { anyOf: [{ type: 'null' }, { type: 'string' }] },
      project_id: { type: 'string' },
    },
    required: ['content'],
  },
};
const account = {
  toolkit: meta.toolkit,
  id: spec.account,
  user_id: 'owner',
  status: 'ACTIVE',
  is_disabled: false,
};
const receipt = { successful: true, error: null, data: { id: 'abc', content: 'private provider output' } };
const configure = (overrides: object = {}) => {
  process.env.IGBOT_COMPOSIO_ACTIONS = JSON.stringify({ note: { ...spec, ...overrides } });
};
function setup(t: TestContext) {
  const env = process.env;
  process.env = { NODE_ENV: 'test', COMPOSIO_API_KEY: 'synthetic', IGBOT_COMPOSIO_USER_ID: 'owner' };
  t.after(() => {
    process.env = env;
  });
  configure();
  const calls: { url: string; init: RequestInit }[] = [];
  const replies: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = replies.shift();
    if (next === undefined) throw Error('unexpected call');
    if (next instanceof Error) throw next;
    return next instanceof Response ? next : Response.json(next);
  });
  return { calls, replies };
}
function preview(text = 'use note: Friday dinner | bring napkins') {
  const parsed = parseCatalog(text);
  assert(parsed && typeof parsed === 'object');
  return parsed;
}

test('catalog is off without verified configuration. Ordinary conversation has no route', (t) => {
  const { calls } = setup(t);
  for (const text of [
    'can you use note',
    'please use note: hi | there',
    'note: hi | there',
    'here is /app note hi | there',
    '/apple',
  ])
    assert.equal(parseCatalog(text), undefined);
  assert.deepEqual(catalogNames(), ['note']);
  assert.equal(parseCatalog('/app note'), 'try /app note title | details');
  assert.doesNotMatch(String(parseCatalog('/app unknown a')), /ca_test|owner|project1|synthetic/);
  delete process.env.COMPOSIO_API_KEY;
  assert.deepEqual(catalogNames(), []);
  assert.equal(typeof parseCatalog('/app note hi | there'), 'string');
  assert.equal(calls.length, 0);
});

test('both commands produce the same private preview and no implicit arguments', (t) => {
  setup(t);
  const result = preview();
  assert.deepEqual(preview('/app note Friday dinner | bring napkins'), result);
  assert.deepEqual(result.request, {
    kind: 'catalog',
    alias: 'note',
    values: ['Friday dinner', 'bring napkins'],
  });
  assert.equal(
    result.summary,
    'TODOIST_CREATE_TASK (20260901_00)\nAccount ca_test\nproject_id = "project1"\ncontent = "Friday dinner"\ndescription = "bring napkins"',
  );
  assert.equal(catalogBinding(result.request), result.binding);
  for (const value of [
    'x|y|z',
    'a|',
    'a|someone@example.org',
    'a|https://example.org',
    'x|\ntrick',
    'x|\u2066bidi',
    'x|' + 'a'.repeat(361),
    'a | 4242424242424242',
  ]) {
    assert.equal(typeof parseCatalog('use note: ' + value), 'string');
  }
  assert.equal(catalogBinding({ ...result.request, values: ['hi', ''] }), undefined);
});

test('configuration rejects unchecked destinations and operations, fixed account overrides, and latest versions', (t) => {
  setup(t);
  for (const invalid of [
    { version: 'latest' },
    { version: '00000000_00' },
    { account: 'instant_account' },
    { slug: 'OTHER_CREATE_TASK' },
    { slug: 'TODOIST_EXECUTE_CODE' },
    { slug: 'TODOIST_PROXY' },
    { slug: 'TODOIST_UPLOAD_FILE' },
    { slug: 'TODOIST_BOOK_TABLE' },
    { toolkit: 'stripe', slug: 'STRIPE_CREATE_CARD' },
    { toolkit: 'browser', slug: 'BROWSER_CREATE_TASK' },
    { fixed: { endpoint: 'https://example.org' } },
    { fixed: { content: 'surprise' } },
    { fixed: { token: 'xyz' } },
    { auth: 'x' },
    { args: [{ name: 'project_id', description: 'destination' }] },
    { args: [spec.args[0], spec.args[0]] },
  ]) {
    configure(invalid);
    assert.deepEqual(catalogNames(), [], JSON.stringify(invalid));
  }
  process.env.IGBOT_COMPOSIO_ACTIONS = '{';
  assert.deepEqual(catalogNames(), []);
});

test('any changed value, account, version, target or owner invalidates the review before network I/O', async (t) => {
  const { calls } = setup(t);
  const { request, binding } = preview();
  assert.deepEqual(await executeCatalog({ ...request, values: ['new', 'title'] }, binding, 'a'), {
    status: 'unavailable',
  });
  for (const change of [
    { account: 'ca_other' },
    { fixed: { project_id: 'elsewhere' } },
    { version: '20260902_00' },
    { args: spec.args.slice().reverse() },
  ]) {
    configure(change);
    assert.deepEqual(await executeCatalog(request, binding, 'b'), { status: 'unavailable' });
  }
  configure();
  process.env.IGBOT_COMPOSIO_USER_ID = 'another';
  assert.deepEqual(await executeCatalog(request, binding, 'c'), { status: 'unavailable' });
  assert.equal(calls.length, 0);
});

test('recheck tool shape and private account, then issue a single pinned POST and keep output private', async (t) => {
  const { calls, replies } = setup(t);
  const { request, binding } = preview();
  replies.push(meta, account, receipt);
  const first = executeCatalog(request, binding, 'a01');
  const duplicate = executeCatalog(request, binding, 'a01');
  assert.deepEqual(await first, { status: 'done' });
  assert.deepEqual(await duplicate, { status: 'unavailable' });
  assert.deepEqual(await executeCatalog(request, binding, 'a01'), { status: 'unavailable' });
  const root = 'https://backend.composio.dev/api/v3/';
  assert.deepEqual(
    calls.map((c) => [c.url, c.init.method]),
    [
      [root + 'tools/TODOIST_CREATE_TASK?version=20260901_00', 'GET'],
      [root + 'connected_accounts/ca_test', 'GET'],
      [root + 'tools/execute/TODOIST_CREATE_TASK', 'POST'],
    ],
  );
  for (const { init } of calls) {
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert(init.signal);
    assert.equal(new Headers(init.headers).get('x-api-key'), 'synthetic');
  }
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), {
    user_id: 'owner',
    connected_account_id: 'ca_test',
    version: spec.version,
    arguments: { content: 'Friday dinner', description: 'bring napkins', project_id: 'project1' },
  });
});

test('schema changes, inactive accounts and mismatched owners cannot reach a write', async (t) => {
  const { calls, replies } = setup(t);
  const { request, binding } = preview();
  for (const change of [
    { slug: 'TODOIST_RUN_TASK' },
    { toolkit: { slug: 'other' } },
    { version: 'latest' },
    { no_auth: true },
    { is_deprecated: true },
    { input_parameters: { ...meta.input_parameters, required: ['title'] } },
    {
      input_parameters: {
        ...meta.input_parameters,
        properties: { ...meta.input_parameters.properties, content: { type: 'array' } },
      },
    },
    {
      input_parameters: {
        ...meta.input_parameters,
        properties: { ...meta.input_parameters.properties, content: { type: 'string', maxLength: 2 } },
      },
    },
  ]) {
    replies.push({ ...meta, ...change });
    assert.deepEqual(await executeCatalog(request, binding, 'schema'), { status: 'unavailable' });
  }
  for (const change of [
    { id: 'ca_wrong' },
    { toolkit: { slug: 'other' } },
    { user_id: 'other' },
    { status: 'REVOKED' },
    { is_disabled: true },
    { auth_config: { is_disabled: true } },
    { experimental: { account_type: 'SHARED' } },
  ]) {
    replies.push(meta, { ...account, ...change });
    assert.deepEqual(await executeCatalog(request, binding, 'inactive'), { status: 'unavailable' });
  }
  assert(calls.every((c) => c.init.method === 'GET'));
});

test('another toolkit and flat parameter format work. Ambiguous writes never get retried', async (t) => {
  const { calls, replies } = setup(t);
  configure({
    toolkit: 'example',
    slug: 'EXAMPLE_ADD_NOTE',
    fixed: {},
    args: [
      { name: 'title', description: 'title' },
      { name: 'body', description: 'note' },
    ],
  });
  const { request, binding } = preview();
  const toolkit = { slug: 'example' };
  let count = 0;
  for (const result of [
    new Error('timeout'),
    new Response('later', { status: 503 }),
    { successful: false, data: { id: 'abc' } },
    { successful: true, data: {} },
    { ...receipt, error: 'denied' },
    { successful: true, data: { id: '123', status: 'queued' } },
  ]) {
    replies.push(
      {
        ...meta,
        toolkit,
        slug: 'EXAMPLE_ADD_NOTE',
        input_parameters: { title: { type: 'string', required: true }, body: { type: 'string' } },
      },
      { ...account, toolkit },
      result,
    );
    assert.deepEqual(await executeCatalog(request, binding, 'b' + count), { status: 'unknown' });
    count++;
  }
  assert.equal(calls.filter((c) => c.init.method === 'POST').length, count);
});

import { strict as assert } from 'node:assert';
import test from 'node:test';
import OpenAI from 'openai';
import { evaluate, type Evaluation } from '../src/planner';
import { agreementClassifier, configuredClassifier, minimize } from '../src/planner/ai';

const at = '2027-01-04T18:00:00.000Z';
const input: Evaluation = {
  now: at,
  organizer: 'PrivateHandle',
  timeZone: 'UTC',
  group: false,
  backfill: false,
  plans: [],
  history: [
    {
      id: 'msg_1',
      senderId: 'owner',
      at,
      text: 'Alex @private, wanna grab lunch Friday at 3:30pm, 123 Main Street?',
    },
    { id: 'msg_2', senderId: 'peer_id', at, text: 'yes!! I’m down 🙌' },
  ],
};

const decision = { proposal: 'invitation', reply: 'accepts' };
const asMessage = (value: unknown) => ({ type: 'output_text', text: JSON.stringify(value) });

// Exercise the SDK's real structured parser with an in-memory transport only.
function mockClient(content = asMessage(decision) as object, status = 'completed') {
  const requests: {
    model: string;
    store: boolean;
    reasoning?: unknown;
    input: string;
    text: { format: { type: string; strict: boolean } };
  }[] = [];
  const client = new OpenAI({
    apiKey: 'unused',
    maxRetries: 0,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      if (content instanceof Response) return content;
      return Response.json({
        object: 'response',
        id: 'fake',
        status,
        output: [
          { type: 'message', role: 'assistant', content: Array.isArray(content) ? content : [content] },
        ],
      });
    },
  });
  return { client, requests };
}

test('structured classifier receives only bounded, masked snippets and requests no storage', async () => {
  const { client, requests } = mockClient();
  const result = await evaluate(input, agreementClassifier(client, 'gpt-6-luna'));
  assert.equal(result.prompts.length, 1);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.model, 'gpt-6-luna');
  assert.deepEqual(request.reasoning, { effort: 'none' });
  assert.equal(request.store, false);
  assert.equal(request.text.format.type, 'json_schema');
  assert.equal(request.text.format.strict, true);
  const allowed = JSON.parse(request.input);
  assert.deepEqual(Object.keys(allowed).sort(), ['proposal', 'response']);
  assert.match(allowed.proposal, /activity/);
  assert.match(allowed.response, /down/);
  assert.doesNotMatch(
    request.input,
    /Alex|private|Friday|3:30|123|Main|Street|lunch|msg_|peer_id|owner|@|\d/i,
  );
  assert(minimize('yes '.repeat(100), 'Lunch').length <= 160);
  assert.equal(configuredClassifier(), undefined);
});

test('a model override uses the selected model without assuming reasoning settings', async () => {
  const { client, requests } = mockClient();
  await evaluate(input, agreementClassifier(client, 'gpt-5.4-mini'));
  assert.equal(requests[0].model, 'gpt-5.4-mini');
  assert.equal(requests[0].reasoning, undefined);
});

test('uncertainty, refusals, malformed output and incomplete model calls fail closed', async () => {
  for (const [content, status] of [
    [asMessage({ ...decision, proposal: 'unclear' }), 'completed'],
    [asMessage({ ...decision, reply: 'conditional' }), 'completed'],
    [asMessage({ ...decision, reply: 'declines' }), 'completed'],
    [asMessage({ ...decision, reply: 'other' }), 'completed'],
    [asMessage({ ...decision, reply: 'other-value' }), 'completed'],
    [asMessage({}), 'completed'],
    [{ type: 'refusal', refusal: 'declined' }, 'completed'],
    [[asMessage(decision), { type: 'refusal', refusal: 'declined' }], 'completed'],
    [{ type: 'output_text', text: '{invalid' }, 'completed'],
    [asMessage(decision), 'incomplete'],
    [new Response('Unavailable', { status: 503 }), 'failed'],
  ] as const) {
    const { client, requests } = mockClient(content, status);
    const result = await evaluate(input, agreementClassifier(client, 'gpt-6-luna'));
    assert.deepEqual(result, { plans: [], prompts: [] });
    assert.equal(requests.length, 1);
  }
});

test('ambiguous invitations and negative replies stay local, even with an approving classifier', async () => {
  const { client, requests } = mockClient();
  for (const [invite, answer] of [
    ['Lunch Friday?', 'yes'],
    ['Coffee Friday at 3?', 'sure'],
    ['Lunch Friday at 3ish?', 'sure'],
    ['Dinner Friday 7pm?', 'yes but not sure'],
    ['Dinner Friday 7pm?', 'I would love to if I can'],
    ['Dinner Friday 7pm?', 'I love it @private'],
    ['Dinner Friday 7pm?', '❤️'],
    ['Order lunch Friday 3pm?', 'yeah'],
    ['Call me for lunch Friday at 3pm?', 'yup'],
  ]) {
    const history = [
      { ...input.history[0], text: invite },
      { ...input.history[1], text: answer },
    ];
    assert.deepEqual(
      (await evaluate({ ...input, history }, agreementClassifier(client, 'gpt-6-luna'))).prompts,
      [],
      invite,
    );
  }
  assert.equal(requests.length, 0);
});

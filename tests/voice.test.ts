import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { parseEvent, type RemoteMessage, Unipile } from '../src/provider';
import { voiceMarker } from '../src/provider/voice';
import { readVoice } from '../src/server/voice';
import { pinRequest, executePin } from '../src/server/bot-pins';
import type { Owner, Thread } from '../src/server/db';
import { mac } from '../src/server/config';

const at = '2026-12-20T03:15:00Z';
const start = new Date(Date.parse(at) - 60000);
const attachment = {
  id: 'a/1',
  type: 'audio',
  voice_note: true,
  mimetype: 'audio/mp4',
  url: 'https://untrusted.example/audio?private=token',
  content: 'PRIVATE-AUDIO',
  duration: 12,
  file_size: 10300,
  waveform: [23],
};
const raw = {
  chat_id: 'approved',
  id: 'm',
  provider: 'instagram',
  is_sender: false,
  sender_id: 'a',
  timestamp: at,
  text: '',
  attachments: [attachment],
};
const org = {
  account_id: 'acc_test',
  all_chats: false,
  enabled_at: start,
  active: true,
  paused: false,
  interrupted: false,
  self_id: 'bot',
  bot_direct_since: start,
} as Owner;
const group = {
  id: 'approved',
  selected: true,
  bot_approved: true,
  started_at: start,
  is_group: true,
  muted: false,
  stopped: false,
} as Thread;
const api = new Unipile('fake-unipile-key');

function incoming(changes: object = {}, enabled?: boolean) {
  return parseEvent(
    JSON.stringify({
      id: 'event',
      type: 'message.new',
      created_at: at,
      account_provider: 'instagram',
      account_id: 'acc_test',
      payload: { ...raw, ...changes },
    }),
    enabled,
  );
}
function note(changes: object = {}): RemoteMessage {
  const event = incoming(changes, true);
  assert(event?.kind === 'new' && event.message.voice);
  return event.message;
}
function setup(t: TestContext) {
  const saved = process.env;
  process.env = {
    NODE_ENV: 'test',
    APPROVED_SCOPE: 'bot',
    IGBOT_DIRECT_MESSAGES: '1',
    OPENAI_API_KEY: 'test-only',
    APP_SECRET: 's'.repeat(32),
  };
  t.after(() => {
    process.env = saved;
  });
}
test('the bot receives one native note with no waveform, inline bytes or URL; personal mode stays text-only', (t) => {
  setup(t);
  const m = note();
  assert.deepEqual(m.voice, { id: attachment.id });
  assert.match(m.text, /^\[voice:[a-f0-9]{64}\]$/);
  assert.doesNotMatch(JSON.stringify(m), /PRIVATE|untrusted|waveform|token/);
  process.env.APPROVED_SCOPE = 'inbox';
  assert.equal(incoming(), null);
  assert(incoming({}, true));
  for (const changes of [
    { attachments: [] },
    { attachments: [attachment, attachment] },
    { attachments: [{ ...attachment, voice_note: false }] },
    { attachments: [{ ...attachment, type: 'file' }] },
    { attachments: [{ ...attachment, id: '..' }] },
    { is_sender: true },
    { is_disappearing: true },
    { is_hidden: true },
    { view_mode: 'once' },
    { forwarded: {} },
    { is_event: true },
    { is_deleted: true },
  ])
    assert(!('message' in (incoming(changes, true) ?? {})) || incoming(changes, true)?.kind === 'delete');
});
test('a supplied transcript wins, an address at the start invokes the group bot and ordinary mentions stay passive', async (t) => {
  setup(t);
  const text = 'Hey, IG bot, where should we eat?';
  let calls = 0;
  const client = {
    voiceText: async () => {
      calls++;
      return 'wrong';
    },
  };
  for (const msg of [
    note({ text }),
    note({ text: null, transcription: { text } }),
    note({ transcript: text }),
    note({ attachments: [{ ...attachment, transcript: text }] }),
  ]) {
    assert.equal(msg.text, voiceMarker(attachment.id));
    assert.equal(
      await readVoice(client, org, group, msg, 'instabot1111111', at),
      '@instabot1111111 where should we eat?',
    );
  }
  const statement = 'i was telling IG bot yesterday';
  assert.equal(await readVoice(client, org, group, note({ transcript: statement }), 'igbot', at), statement);
  assert.equal(calls, 0);
});
test('inactive, opted-out, old, duplicate-origin and unapproved messages cannot invoke transcription', async (t) => {
  setup(t);
  const m = note();
  let calls = 0;
  const client = {
    voiceText: async () => {
      calls++;
      return 'nope';
    },
  };
  const read = (o = org, g = group, message = m, now = at) => readVoice(client, o, g, message, 'igbot', now);
  for (const change of [
    { paused: true },
    { enabled_at: null },
    { account_id: null },
    { interrupted: true },
    { active: false },
  ])
    assert.equal(await read({ ...org, ...change }), undefined);
  for (const change of [
    { bot_approved: false },
    { selected: false },
    { muted: true },
    { stopped: true },
    { started_at: new Date(Date.parse(at) + 5000) },
    { id: 'different' },
    { is_group: false },
  ])
    assert.equal(await read(org, { ...group, ...change }), undefined);
  assert.equal(await read(org, group, { ...m, self: true }), undefined);
  assert.equal(await read(org, group, m, new Date(Date.parse(at) + 300001).toISOString()), undefined);
  for (const change of [{ duration: 121 }, { file_size: 4 * 1024 * 1024 + 1 }, { is_unavailable: true }])
    assert.equal(await read(org, group, note({ attachments: [{ ...attachment, ...change }] })), undefined);
  process.env.APPROVED_SCOPE = 'groups';
  assert.equal(await read(), undefined);
  assert.equal(calls, 0);
});
test('recent messages and webhooks match even when only the webhook carried a transcript', async (t) => {
  setup(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [raw] }));
  const [fromGet] = await api.messages('acc_test', group.id);
  const fromWebhook = note({ transcript: 'IGbot, dinner?' });
  assert.equal(fromGet.text, fromWebhook.text);
  assert.notEqual(fromGet.text, note({ attachments: [{ ...attachment, id: 'other' }] }).text);
  process.env.APPROVED_SCOPE = 'inbox';
  assert.deepEqual(await api.messages('acc_test', group.id), []);
});
test('audio is fetched only through the authenticated attachment endpoint and transcribed once', async (t) => {
  setup(t);
  const calls: { url: string; init: RequestInit }[] = [];
  const bytes = Buffer.from('0000ftypM4A test');
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'data:,') return new Response(); // SDK checks local multipart support.
    calls.push({ url: String(url), init });
    if (calls.length === 1) return new Response(bytes, { headers: { 'Content-Type': 'audio/mp4' } });
    return Response.json({ text: 'Hey Insta bot! Any games for 3?' });
  });
  const result = await readVoice(api, org, group, note({ text: '[Voice Message]' }), 'igbot', at);
  assert.equal(result, '@igbot Any games for 3?');
  assert.equal(calls.length, 2);
  assert.equal(
    calls[0].url,
    'https://api.unipile.com/v2/acc_test/chats/approved/messages/m/attachments/a%2F1',
  );
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(new Headers(calls[0].init.headers).get('x-api-key'), 'fake-unipile-key');
  assert.equal(calls[1].url, 'https://api.openai.com/v1/audio/transcriptions');
  assert(!new Headers(calls[1].init.headers).has('x-api-key'));
  const form = calls[1].init.body as FormData;
  assert.equal(form.get('model'), 'gpt-transcribe');
  const file = form.get('file') as File;
  assert.equal(file.name, 'voice.m4a');
  assert.equal(file.size, bytes.length);
});
test('only new notes from the approved private peer can be read in direct mode', async (t) => {
  setup(t);
  const msg = note();
  const dm = {
    ...group,
    is_group: false,
    direct_peer: mac('participant', JSON.stringify([msg.chatId, msg.senderId])),
  };
  const calls: string[] = [];
  const client = {
    voiceText: async (_account: string, m: RemoteMessage) => {
      calls.push(m.id);
      return 'which ramen spot?';
    },
  };
  assert.equal(await readVoice(client, org, dm, msg, 'igbot', at), 'which ramen spot?');
  assert.equal(await readVoice(client, org, dm, { ...msg, senderId: 'other' }, 'igbot', at), undefined);
  assert.equal(
    await readVoice(
      client,
      { ...org, bot_direct_since: new Date(Date.parse(at) + 5000) },
      dm,
      msg,
      'igbot',
      at,
    ),
    undefined,
  );
  process.env.IGBOT_DIRECT_MESSAGES = '0';
  assert.equal(await readVoice(client, org, dm, msg, 'igbot', at), undefined);
  assert.deepEqual(calls, [msg.id]);
});
test('redirects, oversized streams, images and unknown data fail without uploading anything', async (t) => {
  setup(t);
  const huge = 4 * 1024 * 1024 + 1;
  const inputs = [
    new Response('no', { status: 302, headers: { location: attachment.url } }),
    new Response('0000ftypM4A test', { headers: { 'content-type': 'image/jpeg' } }),
    new Response('0000ftypM4A test', { headers: { 'content-length': String(huge) } }),
    new Response(new Uint8Array(huge)),
    new Response(Buffer.from('unrelated text'), { headers: { 'content-type': 'audio/mp4' } }),
    new Response(Buffer.from('RIFF')),
  ];
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    return inputs.shift();
  });
  const n = inputs.length;
  for (let i = 0; i < n; i++) assert.equal(await readVoice(api, org, group, note(), 'igbot', at), undefined);
  assert.equal(urls.length, n);
  assert(urls.every((url) => url.startsWith('https://api.unipile.com/v2/')));
});
test('missing credentials or transcription errors never send requests to an attachment URL or leak failures', async (t) => {
  setup(t);
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === 'data:,') return new Response();
    calls.push(String(url));
    if (calls.length === 1) return new Response(Buffer.from('OggS synthetic sample'));
    return Response.json({ error: { message: 'private provider details' } }, { status: 429 });
  });
  delete process.env.OPENAI_API_KEY;
  assert.equal(await readVoice(api, org, group, note(), 'igbot', at), undefined);
  assert.equal(calls.length, 0);
  process.env.OPENAI_API_KEY = 'test-only';
  assert.equal(await readVoice(api, org, group, note(), 'igbot', at), undefined);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], 'https://api.openai.com/v1/audio/transcriptions');
});
test('native pins recheck both voice attachments independently of transcript availability', async (t) => {
  setup(t);
  const stamp = Date.now();
  const thread = { ...group, started_at: new Date(stamp - 5000) };
  const target = { ...note(), at: new Date(stamp - 500).toISOString() };
  const req = {
    ...note({ attachments: [{ ...attachment, id: 'command' }] }),
    id: 'm2',
    replyTo: target.id,
    at: new Date(stamp).toISOString(),
  };
  const command = { ...req, voiceKey: req.text, text: 'pin this' };
  const pin = pinRequest('pin this', command, [
    { ...target, voiceKey: target.text, text: 'meet at the gate' },
    command,
  ])?.pin;
  assert(pin);
  let writes = 0;
  const client = {
    pinMessage: async () => {
      writes++;
    },
  };
  await executePin(client, 'acc', thread, pin, [{ ...target, text: voiceMarker('changed') }, req]);
  assert.equal(writes, 0);
  await executePin(client, 'acc', thread, pin, [target, req]);
  assert.equal(writes, 1);
});

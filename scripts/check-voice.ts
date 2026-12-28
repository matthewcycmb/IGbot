// Mac-only integration check. Synthesize fictitious speech locally and send
// only those clips to the real transcription model. Never contact Instagram.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transcribeAttachment } from '../src/provider/voice';
import { readVoice } from '../src/server/voice';
import type { Owner, Thread } from '../src/server/db';

const dir = mkdtempSync(join(tmpdir(), 'igbot-voice-'));
const raw = join(dir, 'sample.aiff'),
  file = join(dir, 'sample.m4a');
const original = globalThis.fetch;
const path = { account_id: 'sample', chat_id: 'practice', message_id: 'message', attachment_id: 'note' };
const origin = 'https://api.unipile.com/v2/sample/chats/practice/messages/message/attachments/note';
process.env.APPROVED_SCOPE = 'bot';
const cases = [
  ['Hey I G bot, what should we play if there are three of us?', /play/i, true],
  ['Hey Insta bot, suggest two ramen spots in Vancouver.', /Vancouver/i, true],
  ['Hey I G bot, remind us about sushi this Friday at seven P M.', /sushi.*Friday/i, true],
  ['Sounds good, I can make it.', /make it/i, false],
  ['Stop.', /stop/i, false],
] as const;
try {
  globalThis.fetch = async (input, opts) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === origin) return new Response(readFileSync(file), { headers: { 'Content-Type': 'audio/mp4' } });
    assert.equal(new URL(url).origin, 'https://api.openai.com');
    return original(input, opts);
  };
  let failures = 0;
  for (const [sample, expected, call] of cases) {
    execFileSync('say', ['-v', 'Samantha', '-o', raw, sample]);
    execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', raw, file]);
    const start = performance.now();
    const text = await transcribeAttachment('sample', path, encodeURIComponent);
    const at = new Date().toISOString();
    const org = { enabled_at: new Date(0), account_id: 'sample', active: true } as Owner;
    const thread = {
      id: path.chat_id,
      selected: true,
      is_group: true,
      bot_approved: true,
      started_at: new Date(0),
    } as Thread;
    const normalized =
      text &&
      (await readVoice(
        {},
        org,
        thread,
        {
          id: 'message',
          text: '',
          at,
          self: false,
          senderId: 'friend',
          chatId: path.chat_id,
          voice: { id: 'note', transcript: text },
        },
        'igbot',
        at,
      ));
    const ok = !!normalized && expected.test(normalized) && normalized.startsWith('@igbot ') === call;
    if (!ok) failures++;
    console.log(ok ? 'pass' : 'fail', Math.round(performance.now() - start), 'ms', text ?? 'unavailable');
    for (const f of [raw, file]) if (existsSync(f)) unlinkSync(f);
  }
  if (failures) process.exitCode = 1;
} finally {
  globalThis.fetch = original;
  for (const f of [raw, file]) if (existsSync(f)) unlinkSync(f);
  rmdirSync(dir);
}

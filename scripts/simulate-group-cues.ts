// Fully offline. Vary the conversation, incoming text, webhook and provider
// snapshot independently. This checks routing, not language model accuracy.
import assert from 'node:assert/strict';
import { addressedText } from '../src/server/bot-address';
import { nudgeContext, stillOpen } from '../src/server/group-nudges';
import type { PlanningKind } from '../src/server/group-cues';
import type { Message } from '../src/planner';

const handle = 'instabot1111111';
const zone = 'America/Vancouver';
const at = Date.UTC(2027, 3, 1, 20);
const questions: Record<PlanningKind, string[]> = {
  food: [
    'what should we eat',
    'where are we eating',
    'where should we eat in Vancouver',
    'any dinner ideas',
    'where should we go for lunch',
  ],
  time: [
    'what time should we meet',
    'when are we meeting',
    'what time is dinner',
    'when is everyone free',
    'what time works for everyone',
  ],
  place: [
    'where should we meet',
    'where do we wanna go',
    'where are we meeting',
    'where should we hang out',
    'where are we going',
  ],
  activity: [
    'what should we do',
    'what are we doing',
    'what’s the plan',
    'whats the move',
    'what do you guys wanna do',
  ],
};
const uncertain = [
  'idk',
  'lol idk',
  'dunno',
  'no clue',
  'not sure yet',
  'no idea',
  'up to u',
  'you pick',
  'whatever',
  '🤷',
];
const answered = [
  'idk maybe sushi',
  'pizza?',
  'meet at the station',
  'i think 7',
  'stop',
  'no',
  'idk if i can make it',
  'ask jo',
  'let’s go bowling',
  'i got a table',
];
const greetings = ['', 'yo ', 'hey chat, ', 'guys ', 'so ', 'hey ', 'y’all, ', 'everyone '];
const endings = ['?', '???', ' 😭', ' lol', '?!!'];
const msg = (id: string, text: string, offset = 0): Message => ({
  id,
  text,
  at: new Date(at + offset).toISOString(),
  senderId: id,
});
const remote = (m: Message) => ({ ...m, chatId: 'gc', self: false });
const callNames = ['IGbot', 'insta bot', handle, '@' + handle, 'ig bot', 'Instabot'];
const cases = {
  uncertain: 0,
  silence: 0,
  answered: 0,
  missed: 0,
  stale: 0,
  wrongThread: 0,
  edited: 0,
  directed: 0,
};
for (const [kind, lines] of Object.entries(questions))
  for (const line of lines)
    for (const greeting of greetings)
      for (const end of endings)
        for (const [i, maybe] of uncertain.entries()) {
          const q = msg('question', greeting + line + end);
          const r = msg('reply', maybe, (i + 1) * 1000);
          if (i % 2 === 0) r.replyTo = q.id;
          const active = nudgeContext([q, r], q.id, handle, zone, at + 15_000);
          assert(active && active.input.cue?.uncertain && active.kind === kind, q.text + ' / ' + r.text);
          assert(stillOpen(active, 'gc', [remote(r), remote(q)], at + 16_000));
          cases.uncertain++;
          const quiet = nudgeContext([q], q.id, handle, zone, at + 45_000);
          assert(quiet && !quiet.input.cue?.uncertain && quiet.kind === kind);
          assert(stillOpen(quiet, 'gc', [remote(q)], at + 45_001));
          cases.silence++;
          assert(!stillOpen(active, 'gc', [remote(q), remote(r)], at + 120_000));
          cases.stale++;
          assert(!stillOpen(active, 'other', [remote(q), remote(r)], at + 16_000));
          cases.wrongThread++;
          assert(!stillOpen(active, 'gc', [{ ...remote(q), text: 'nvm' }, remote(r)], at + 16_000));
          cases.edited++;
          for (const option of answered) {
            const yes = msg('answer', option, 12_000);
            assert(!nudgeContext([q, r, yes], q.id, handle, zone, at + 16_000));
            cases.answered++;
            assert(!stillOpen(active, 'gc', [remote(yes), remote(q), remote(r)], at + 16_000));
            cases.missed++;
          }
          for (const name of callNames) {
            assert.equal(addressedText(name + ', ' + q.text, handle), q.text);
            assert.equal(addressedText(name + 'x, ' + q.text, handle), undefined);
            cases.directed++;
          }
        }
console.log({ cases, total: Object.values(cases).reduce((n, k) => n + k, 0) });

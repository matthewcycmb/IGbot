import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planningQuestion, unsureReply, nudgeText, type PlanningKind } from '../src/server/group-cues';

const examples: Record<PlanningKind, string[]> = {
  food: [
    'what should we eat',
    'what do we eat',
    'what we thinking for dinner?',
    'idk what we should eat',
    'we can’t decide where to eat',
    'what should we order for lunch?',
    'what should we have for dinner?',
    'where does everyone want to eat?',
    'where do we wanna go for lunch tomorrow?',
    'where should we eat in Vancouver?',
    'where should we go for dinner in North Vancouver tonight?',
    'where should we eat tonight near Kitsilano?',
    'any restaurant recs around Montréal?',
    'WHAT SHOULD WE EAT???',
    'soooo, what are we eating tn 😭',
    'guys where should we go for dinner?',
    'hey chat what do y’all wanna eat?',
    'what’s for dinner',
    'what should we do for lunch tomorrow?',
    'any dinner ideas?',
    'any food recs?',
    'any ideas for dinner?',
    'what food should we get',
    'where r we eating tmrw?',
    'what’s everyone craving?',
    'what are we having for dinner?',
    'any ideas on where to eat?',
  ],
  activity: [
    'what should we do?',
    'we can’t decide what to do tonight',
    'any ideas for Friday',
    'hey guys, any ideas for this weekend?',
    'what’s the move tonight',
    'what we doing friday night',
    'what r we doing tmr?',
    'whats the plan?',
    'what do yall wanna do later?',
  ],
  place: [
    'where should we go',
    'no idea where we should meet',
    'where are we meeting?',
    'where r we meeting up on Sat',
    'where should we hang out?',
    'where do you guys wanna go?',
    'where we going tonight?',
    'wheres the meeting spot?',
  ],
  time: [
    'what time are we meeting',
    'we don’t know when to leave',
    'what time do we meet?',
    'what time is dinner?',
    'when are we all free?',
    'when are we meeting up?',
    'what time should we meet for lunch tomorrow',
    'when is everyone free',
    'what time works for everyone?',
    'when should we leave?',
    'what time r we going?',
  ],
};

for (const [kind, questions] of Object.entries(examples)) {
  test('casual planning questions about ' + kind, () => {
    for (const s of questions) assert.equal(planningQuestion(s), kind, s);
  });
}

test('an ordinary question or an already resolved plan never invites the bot', () => {
  for (const s of [
    '',
    'ok',
    'idk',
    'idk what i should eat',
    'we can’t decide what to do about the exam',
    'anyone?',
    'what time?',
    'any ideas?',
    'what’s up?',
    'what did you eat?',
    'what is Friday?',
    'what should I eat?',
    'what should we eat in case of emergency?',
    'where should we go near my therapist?',
    'what should we buy?',
    'how do we train a chatbot?',
    'where should we go to college?',
    'what should we eat if i have a peanut allergy?',
    'where can we go for urgent care?',
    'when can we cancel?',
    'what are we doing about the rent?',
    'what should we do if it rains?',
    'what should we eat? i booked sushi',
    'what should we eat? never mind',
    'what should we eat?\nwe decided on pizza',
    'who cares what we eat?',
    'someone said “where should we go”',
    'where should we go @alex',
    '@joe what should we eat?',
    '/cancel',
    'cancel dinner',
    'stop',
    'we decided to meet Friday at 7',
    'let’s do sushi tonight',
    'https://example.org/?q=what+should+we+eat',
    'what should we eat? stop',
    'can u book dinner?',
    'pin this',
    'remind us about dinner',
    'where should we go for dinner? 6045550123',
    'what should we eat? '.repeat(1000),
  ])
    assert.equal(planningQuestion(s), undefined, s);
});

test('only standalone uncertainty keeps a planning question open', () => {
  for (const s of [
    'IDK',
    'idk yet',
    'idkkkk lol',
    'idk 🤷‍♂️',
    'idk tbh',
    'honestly, i don’t know',
    'i dunno',
    'no idea',
    'not sure yet',
    'whatever',
    'i’m good with anything',
    'up to u',
    'you decide',
    '🤷🏼‍♀️',
    'lol idk, wbu?',
  ])
    assert(unsureReply(s), s);
  for (const s of [
    'yes',
    'sure!',
    'no',
    'stop',
    '❤️',
    'okay',
    'i’m down',
    'idk maybe sushi',
    'idk but pizza?',
    'idk if i’m free',
    'i’m not sure about it',
    'whatever, i booked it',
    'whatever you do don’t go there',
    'no clue what to do about school',
    'idk @sam',
    'idk\nstop',
  ])
    assert(!unsureReply(s), s);
});

test('fallbacks are short, conversational and never claim to have acted', () => {
  for (const kind of Object.keys(examples) as PlanningKind[]) {
    const text = nudgeText(kind);
    assert.match(text, /^\p{Lu}/u);
    assert(text.length < 80);
    assert.doesNotMatch(text, /[\u2014@]|booked|ordered|confirmed|https?:/);
  }
  assert.match(nudgeText('food', 'what should we eat?'), /city or neighbourhood/);
  assert.match(nudgeText('food'), /city or neighbourhood/);
  assert.match(nudgeText('food', 'where should we eat near me?'), /city or neighbourhood/);
  assert.doesNotMatch(nudgeText('food', 'where should we eat in Vancouver?'), /city|neighbourhood/);
});

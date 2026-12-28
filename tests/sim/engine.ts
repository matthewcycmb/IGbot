import assert from 'node:assert/strict';
import { evaluate, receiptText, type Message, type Plan } from '../../src/planner';
import { acceptsReaction, applyReaction } from '../../src/planner/reactions';

type Expect =
  | 'quiet'
  | 'confirm'
  | 'choice'
  | 'details'
  | 'approval'
  | 'cancelled'
  | 'declined'
  | 'stop'
  | 'vote'
  | 'locked'
  | 'withdrawn';
export type Step = {
  from: 'owner' | 'friend' | 'guest';
  text: string;
  expect: Expect;
  reaction?: 'add' | 'remove';
  at?: string;
  replyTo?: string;
  id?: string;
  plan?: Partial<
    Pick<Plan, 'title' | 'startsAt' | 'reminderAt' | 'status' | 'participants' | 'yes' | 'secondReminderAt'>
  > & { location?: string | null };
  count?: number;
  index?: number;
};
export type Scenario = {
  id: string;
  title: string;
  why: string;
  steps: Step[];
  now?: string;
  timeZone?: string;
  group?: boolean;
  bot?: boolean;
  promptStyle?: number;
  classifier?: 'accept' | 'reject' | 'outage';
};
export type Turn = {
  actor: string;
  text: string;
  at: string;
  expected: Expect;
  actual: string;
  sent: string[];
  state: string[];
  observed?: Record<string, unknown>;
};
// Capture checked fields at this turn, before a subsequent reaction mutates
// a voter array. The persisted replay can then be audited without the planner.
function checkFields(turn: Turn, plan: Plan, expected: NonNullable<Step['plan']>) {
  turn.observed = {};
  for (const [key, value] of Object.entries(expected)) {
    const field = plan[key as keyof Plan];
    const observed = key === 'location' ? (field ?? null) : field;
    turn.observed[key] = Array.isArray(observed) ? [...observed] : observed;
    assert.deepEqual(observed, value, 'Wrong ' + key);
  }
}
export type Result = Pick<Scenario, 'id' | 'title' | 'why'> & {
  turns: Turn[];
  failure?: string;
};
const statuses = {
  confirm: 'confirming',
  choice: 'deciding',
  details: 'rescheduling',
  approval: 'approving',
  cancelled: 'cancelled',
  declined: 'declined',
};
const wording = {
  confirm: /❤️/,
  choice: /reschedule or just cancel/i,
  details: /where should we meet|day and time/i,
  approval: /reply “ok”/i,
  cancelled: /cancelled/i,
};

// Each message takes a separate trip through the production planner. A sent
// question gets a synthetic provider ID so subsequent replies bind normally.
// Transport, real reaction transitions and delivery retries run in test:db.
export async function simulate(spec: Scenario): Promise<Result> {
  const result: Result = { id: spec.id, title: spec.title, why: spec.why, turns: [] };
  let plans: Plan[] = [];
  const history: Message[] = [];
  let clock = Date.parse(spec.now ?? '2027-01-04T18:00:00.000Z');
  const aliases: Record<string, string> = {};
  try {
    assert(spec.steps.length > 0 && spec.title && spec.why, 'Scenario needs a title, rationale and steps');
    for (const [i, step] of spec.steps.entries()) {
      if (step.at) clock = Date.parse(step.at);
      const at = new Date(clock).toISOString();
      clock += 1000;
      const replyTo = step.replyTo ? (aliases[step.replyTo] ?? step.replyTo) : undefined;
      const message: Message = {
        id: step.id ?? 'm' + (i + 1),
        senderId: step.from,
        text: step.text,
        at,
        replyTo,
      };
      const turn: Turn = {
        actor: step.from,
        text: step.text,
        at,
        expected: step.expect,
        actual: 'exception',
        sent: [],
        state: [],
      };
      result.turns.push(turn);
      if (step.reaction) {
        const plan = plans.find((p) => acceptsReaction(p, message, at));
        const before = plan?.yes.length ?? 0;
        if (plan && !(plan.bot && message.senderId === 'owner')) {
          applyReaction(plan, message.senderId, message, step.reaction === 'remove');
        }
        const after = plan?.yes.length ?? 0;
        turn.actual =
          before === after
            ? 'quiet'
            : after < before
              ? 'withdrawn'
              : plan?.status === 'confirmed'
                ? 'locked'
                : 'vote';
        const current = plans[step.index ?? 0];
        if (turn.actual === 'locked' && !current.receiptId) {
          current.receiptId = aliases.receipt = 'r' + (i + 1);
          turn.sent.push(receiptText(current, 'Matthew Chan'));
        }
        turn.state = plans.map((p) =>
          [p.title, p.status, p.startsAt, p.location, p.yes.join('+')].filter(Boolean).join(' · '),
        );
        assert.equal(turn.actual, step.expect, 'Wrong reaction outcome');
        assert.equal(plans.length, step.count ?? 1);
        assert(step.plan?.yes && step.plan.status, 'Reactions require expected voters and state');
        checkFields(turn, current, step.plan);
        if (turn.sent.length) assert.match(turn.sent[0], /^locked in!/);
        continue;
      }
      history.push(message);
      const outcome = await evaluate(
        {
          history: history.slice(-20),
          plans,
          now: at,
          timeZone: spec.timeZone ?? 'America/Vancouver',
          organizer: 'Matthew Chan',
          group: spec.group ?? false,
          bot: spec.bot,
          backfill: false,
          promptStyle: spec.promptStyle,
        },
        spec.classifier
          ? async () => {
              if (spec.classifier === 'outage') throw Error('Simulated outage');
              return spec.classifier === 'accept';
            }
          : null,
      );
      const { prompts, plans: next } = outcome;
      const target = prompts[0] && next.find((p) => p.id === prompts[0].planId);
      const declined = next.find(
        (p) => p.status === 'declined' && plans.find((prev) => prev.id === p.id)?.status !== 'declined',
      );
      const actual = outcome.mute
        ? 'stop'
        : target
          ? (target.followUp ?? 'confirm')
          : declined
            ? 'declined'
            : 'quiet';
      Object.assign(turn, {
        actual,
        sent: prompts.map((p) => p.text),
        state: next.map((p) => [p.title, p.status, p.startsAt, p.location].filter(Boolean).join(' · ')),
      });
      assert.equal(actual, step.expect, 'Wrong action');
      assert.equal(
        prompts.length,
        actual === 'quiet' || actual === 'stop' || actual === 'declined' ? 0 : 1,
        'Unexpected delivery count',
      );
      if (step.count !== undefined) assert.equal(next.length, step.count, 'Wrong plan count');
      if (actual === 'quiet' || actual === 'stop')
        assert.deepEqual(next, plans, 'A silent turn changed a plan');
      const p = step.index !== undefined ? next[step.index] : (target ?? declined ?? next.at(-1));
      if (step.plan) {
        assert(p, 'Missing expected plan');
        checkFields(turn, p, step.plan);
      }
      if (actual !== 'quiet' && actual !== 'stop') {
        const plan = target ?? declined;
        assert(plan);
        assert.equal(plan.status, statuses[actual]);
        assert.deepEqual(plan.yes, [], 'Old votes carried over');
        assert.equal(plan.promptId, undefined, 'Old confirmation still live');
        if (actual !== 'confirm') assert.equal(plan.reminderAt, null, 'Old reminder still live');
        if (actual !== 'declined') {
          const body = prompts[0].text;
          assert.match(body, wording[actual]);
          if (!plan.bot) assert.match(body, /\n- matthew's personal assistant$/);
          assert.doesNotMatch(body, /\b(?:undefined|NaN|Invalid Date)\b/);
          if (actual === 'confirm' || actual === 'approval') {
            assert(body.toLowerCase().includes(plan.title.toLowerCase()), 'Missing activity');
            if (plan.location) assert(body.includes(plan.location), 'Missing venue');
          }
          if (actual === 'confirm') {
            plan.promptId = aliases.prompt = 'p' + (i + 1);
            plan.promptAt = at;
          } else {
            plan.followUpId = aliases.followup = 'f' + (i + 1);
            plan.followUpAt = at;
          }
        }
      }
      plans = next;
    }
  } catch (error) {
    result.failure =
      'Turn ' +
      result.turns.length +
      ' · ' +
      (error instanceof Error ? error.message : String(error)).slice(0, 700);
  }
  return result;
}
export async function check(specs: Scenario[]) {
  let failed = 0;
  for (const spec of specs) {
    const r = await simulate(spec);
    if (r.failure) {
      console.error(r.id, r.failure, r.turns.at(-1));
      failed++;
    }
  }
  console.log(specs.length - failed + ' of ' + specs.length + ' passed');
  if (failed) process.exitCode = 1;
}

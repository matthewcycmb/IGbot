import type { PoolClient } from 'pg';
import type { Message } from '../planner';
import { displayFragment } from '../perspective';
import { privateDetails } from './action-intent';
import { directMessages, open, scope, seal } from './config';
import type { Thread } from './db';

type Task = { task_no: number; requester: string; source_id: string; payload: Buffer };
type Command =
  { kind: 'list'; mine: boolean } | { kind: 'add'; title: string } | { kind: 'finish'; number: number };

// Accept only commands for this chat's checklist. A meeting request, a
// shopping list, or a Google Calendar command belongs to a different tool.
function command(text: string): Command | undefined {
  const s = text
    .trim()
    .replace(/^(?:\/|(?:(?:can|could|would) you )?(?:please |pls )?)/i, '')
    .replace(/(?:,? (?:please|pls))?[.!?]*$/i, '');
  if (
    /^(?:(?:show(?: me)?|list|read|what(?:'s|’s| is) on) )?(?:(?:the|our|my|this chat's) )?(?:tasks|task list|checklist|to[ -]?dos?(?: list)?)$/i.test(
      s,
    ) ||
    /^what tasks are left$/i.test(s)
  )
    return { kind: 'list', mine: /\bmy\b/i.test(s) };
  const finish =
    /^(?:done|complete|check off) (?:task )?#?([1-9]\d{0,8})$/i.exec(s) ??
    /^mark (?:task )?#?([1-9]\d{0,8}) (?:as )?(?:done|complete|finished)$/i.exec(s) ??
    /^(?:remove|delete) task #?([1-9]\d{0,8})$/i.exec(s);
  if (finish) return { kind: 'finish', number: Number(finish[1]) };
  if (
    /\b(?:to|on|in) (?:my |our |the )?(?:google |apple |outlook )?(?:calendar|gmail|inbox|google tasks)\b/i.test(
      s,
    )
  )
    return;
  const add =
    /^add (.+?) to (?:(?:the|our|my) )?(?:tasks|task list|checklist|to[ -]?dos?(?: list)?)$/i.exec(s) ??
    /^(?:add|create|make) (?:(?:a|the) )?(?:new )?(?:task|to[ -]?do)(?: to |[: ]+)([\s\S]+)$/i.exec(s) ??
    /^(?:task|to[ -]?do):\s*([\s\S]+)$/i.exec(s);
  if (add) return { kind: 'add', title: add[1].trim() };
}

function validTitle(title: string) {
  return (
    title.length > 0 &&
    title.length <= 80 &&
    !privateDetails(title) &&
    !/[\p{Cc}\p{Cf}<>@#]|\S+\.\p{L}{2,}|https?:|(?:\d[ -]?){4}|\b(?:credentials?|api key|pin code|secret|access token|passcode|ignore (?:the )?(?:previous|prior)|system prompt)\b/iu.test(
      title,
    )
  );
}

function key(chatId: string, source: string) {
  return JSON.stringify(['chat-task', chatId, source]);
}

// The caller has already verified a direct request and owns the thread's
// transaction. No generated text or assistant message reaches this writer.
export async function chatTasks(
  c: PoolClient,
  t: Thread,
  latest: Message,
  text: string,
): Promise<string | undefined> {
  if (
    scope() !== 'bot' ||
    !t.bot_approved ||
    !t.selected ||
    t.muted ||
    t.stopped ||
    !latest.senderId ||
    latest.senderId === 'owner' ||
    !latest.id ||
    (!t.is_group && (!directMessages() || t.direct_peer !== latest.senderId))
  )
    return;
  const action = command(text);
  if (!action) return;
  if (action.kind === 'add' && !validTitle(action.title))
    return 'use 80 characters or less and leave out private details, links and tags';
  const allowed = await c.query(
    `SELECT 1 FROM threads WHERE id=$1 AND selected AND bot_approved AND NOT muted AND NOT stopped
     AND is_group=$2 AND (is_group OR direct_peer=$3) AND started_at<=$4 FOR UPDATE`,
    [t.id, t.is_group, latest.senderId, latest.at],
  );
  if (!allowed.rowCount) return;
  const { rows } = await c.query<Task>(
    'SELECT task_no,requester,source_id,payload FROM chat_tasks WHERE chat_id=$1 AND expires_at>now() ORDER BY task_no',
    [t.id],
  );
  if (action.kind === 'list') {
    const visible = action.mine ? rows.filter((row) => row.requester === latest.senderId) : rows;
    if (!visible.length) return 'nothing on the list yet. try “add a task to bring ice”';
    return [
      'still to do',
      ...visible.map((row) => {
        const title = open<string>(key(t.id, row.source_id), row.payload);
        return '#' + row.task_no + ' ' + displayFragment(title, row.requester === latest.senderId);
      }),
    ].join('\n');
  }
  if (action.kind === 'finish') {
    const task = rows.find((row) => row.task_no === action.number);
    if (!task) return 'i don’t see #' + action.number + ' on this list. try “show tasks”';
    if (task.requester !== latest.senderId)
      return 'only the person who added #' + task.task_no + ' can take it off the list';
    await c.query('DELETE FROM chat_tasks WHERE chat_id=$1 AND task_no=$2 AND requester=$3', [
      t.id,
      task.task_no,
      latest.senderId,
    ]);
    return 'took #' + task.task_no + ' off the list';
  }
  const existing = rows.find((row) => row.source_id === latest.id);
  if (existing) return 'already on the list as #' + existing.task_no;
  if (rows.length >= 8) return 'the list has 8 tasks already. check one off before adding another';
  const result = await c.query<{ task_no: number }>(
    `WITH updated AS (UPDATE threads SET task_seq=task_seq+1 WHERE id=$1 RETURNING task_seq)
     INSERT INTO chat_tasks(chat_id,task_no,requester,source_id,payload)
       SELECT $1,task_seq,$2,$3,$4 FROM updated RETURNING task_no`,
    [t.id, latest.senderId, latest.id, seal(key(t.id, latest.id), action.title)],
  );
  const number = result.rows[0].task_no;
  const list = t.is_group ? 'the group list' : 'your list';
  return 'added #' + number + ' to ' + list + ' for 24h. say “done #' + number + '” to check it off';
}

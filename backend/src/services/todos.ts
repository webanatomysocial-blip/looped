// Personal to-do list. A to-do can carry an alarm: at that time the owner gets a private WhatsApp message
// (through the same outbox as the team's other notices) with snooze links. Snoozing moves the alarm and re-arms it.
import { Knex } from 'knex';
import crypto from 'crypto';
import { ServiceError } from './access';
import { jidForIdentity, shareLinkBase } from './assignmentNotices';

let ready: Promise<void> | null = null;
export function ensureTodoTable(db: Knex): Promise<void> {
  return (ready ??= (async () => {
    if (await db.schema.hasTable('user_todos')) return;
    await db.schema.createTable('user_todos', (t) => {
      t.increments('id').primary();
      t.integer('user_id').notNullable().index();
      t.string('title', 300).notNullable();
      t.dateTime('remind_at').nullable();
      t.dateTime('reminded_at').nullable();     // set when the alarm went out; cleared by a snooze or a new time
      t.integer('snooze_count').notNullable().defaultTo(0);
      t.dateTime('done_at').nullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.index(['remind_at', 'reminded_at']);
    });
  })().catch((e) => { ready = null; throw e; }));
}

export const SNOOZE_MINUTES = [10, 15, 30, 60, 180, 1440];

function when(input: unknown): Date | null {
  if (input === null || input === undefined || input === '') return null;
  const d = new Date(String(input));
  if (isNaN(d.getTime())) throw new ServiceError(400, 'Please pick a valid alarm time');
  return d;
}
const title = (v: unknown) => {
  const s = String(v ?? '').trim().slice(0, 300);
  if (!s) throw new ServiceError(400, 'Please write what you need to do');
  return s;
};
async function own(db: Knex, userId: number, id: number) {
  const row = await db('user_todos').where({ id, user_id: userId }).first();
  if (!row) throw new ServiceError(404, 'To-do not found');
  return row;
}

export async function listTodos(db: Knex, userId: number) {
  await ensureTodoTable(db);
  const rows = await db('user_todos').where({ user_id: userId }).orderByRaw('done_at is not null').orderBy([{ column: 'remind_at', order: 'asc' }, { column: 'id', order: 'desc' }]);
  const linked = !!(await db('assistant_identities').where({ user_id: userId, status: 'active', channel: 'whatsapp' }).first('id').catch(() => null));
  // What happened to each alarm's WhatsApp message (sent, waiting, failed and why), so a failure is visible
  const keys = rows.filter((t: any) => t.reminded_at && t.remind_at).map((t: any) => `todo:${t.id}:${new Date(t.remind_at).getTime()}`);
  const sent = keys.length ? await db('whatsapp_outbox').whereIn('event_key', keys).select('event_key', 'status', 'last_error').catch(() => []) : [];
  const byKey = new Map(sent.map((r: any) => [r.event_key, r]));
  const todos = rows.map((t: any) => {
    if (!t.reminded_at || !t.remind_at) return { ...t, wa: null };
    const r: any = byKey.get(`todo:${t.id}:${new Date(t.remind_at).getTime()}`);
    return { ...t, wa: r ? { status: r.status, error: r.last_error } : { status: 'not_sent', error: linked ? 'not_queued' : 'not_linked' } };
  });
  return { todos, whatsapp_linked: linked };
}

export async function createTodo(db: Knex, userId: number, body: any) {
  await ensureTodoTable(db);
  const [id] = await db('user_todos').insert({ user_id: userId, title: title(body?.title), remind_at: when(body?.remind_at) });
  return db('user_todos').where({ id: typeof id === 'object' ? (id as any).id : id }).first();
}

export async function updateTodo(db: Knex, userId: number, id: number, body: any) {
  await ensureTodoTable(db);
  await own(db, userId, id);
  const patch: any = {};
  if (body?.title !== undefined) patch.title = title(body.title);
  if (body?.remind_at !== undefined) { patch.remind_at = when(body.remind_at); patch.reminded_at = null; }
  if (body?.done !== undefined) patch.done_at = body.done ? new Date() : null;
  if (Object.keys(patch).length) await db('user_todos').where({ id, user_id: userId }).update(patch);
  return db('user_todos').where({ id }).first();
}

export async function deleteTodo(db: Knex, userId: number, id: number) {
  await ensureTodoTable(db);
  await own(db, userId, id);
  await db('user_todos').where({ id, user_id: userId }).del();
  return { ok: true };
}

async function snooze(db: Knex, id: number, minutes: number, now: Date) {
  if (!SNOOZE_MINUTES.includes(minutes)) throw new ServiceError(400, 'Unknown snooze time');
  const remind_at = new Date(now.getTime() + minutes * 60_000);
  await db('user_todos').where({ id }).update({ remind_at, reminded_at: null, snooze_count: db.raw('snooze_count + 1') });
  return remind_at;
}

export async function snoozeTodo(db: Knex, userId: number, id: number, minutes: number, now = new Date()) {
  await ensureTodoTable(db);
  const row = await own(db, userId, id);
  if (row.done_at) throw new ServiceError(400, 'This to-do is already done');
  await snooze(db, id, Number(minutes), now);
  return db('user_todos').where({ id }).first();
}

// Snooze links in the WhatsApp message. Signed for this to-do, this alarm time and this snooze length, so a link
// stops working once the alarm has moved (a snooze, a new time, marking it done).
function sign(id: number, alarmMs: number, minutes: number) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not set');
  return crypto.createHmac('sha256', secret).update(`todo-snooze:${id}:${alarmMs}:${minutes}`).digest('hex').slice(0, 32);
}
export async function snoozeFromLink(db: Knex, q: any, now = new Date()): Promise<{ ok: boolean; message: string }> {
  await ensureTodoTable(db);
  const id = Number(q?.id), at = Number(q?.at), m = Number(q?.m), sig = String(q?.sig ?? '');
  const row = id ? await db('user_todos').where({ id }).first() : null;
  const good = row && row.remind_at && new Date(row.remind_at).getTime() === at && SNOOZE_MINUTES.includes(m)
    && sig.length === 32 && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(id, at, m)));
  if (!good) return { ok: false, message: 'This snooze link has expired. Open Loop to change the alarm.' };
  if (row.done_at) return { ok: false, message: 'This to-do is already done.' };
  const until = await snooze(db, id, m, now);
  return { ok: true, message: `Snoozed. We'll remind you again at ${ist(until)}.` };
}

const ist = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });
const label = (m: number) => m >= 1440 ? `${m / 1440} day` : m >= 60 ? `${m / 60} hr` : `${m} min`;

// Runs every minute: each due alarm is claimed once (reminded_at), then queued as a private WhatsApp message.
export async function runTodoAlarms(db: Knex, now = new Date()) {
  await ensureTodoTable(db);
  const due = await db('user_todos').whereNull('done_at').whereNull('reminded_at').whereNotNull('remind_at').where('remind_at', '<=', now).limit(200);
  const site = shareLinkBase();
  let queued = 0;
  for (const t of due) {
    const claimed = await db('user_todos').where({ id: t.id }).whereNull('reminded_at').update({ reminded_at: now });
    if (!claimed) continue;
    const ident = await db('assistant_identities').where({ user_id: t.user_id, status: 'active', channel: 'whatsapp' }).first('external_sender_id').catch(() => null);
    const to = ident ? jidForIdentity(String(ident.external_sender_id)) : null;
    if (!to) continue; // not linked to WhatsApp: the alarm still shows as ringing in Loop
    const at = new Date(t.remind_at).getTime();
    const links = site ? [15, 60].map((m) => `Snooze ${label(m)}: ${site}/api/public/todo/snooze?id=${t.id}&at=${at}&m=${m}&sig=${sign(t.id, at, m)}`) : [];
    const text = [`⏰ Reminder: ${String(t.title)}`, '', ...links, site ? `\nOpen your to-do list: ${site}/todos` : ''].filter((l) => l !== '').join('\n');
    await db('whatsapp_outbox').insert({
      event_key: `todo:${t.id}:${at}`, kind: 'todo', task_id: 0,
      payload: JSON.stringify({ text, caption: text, mentions: [], tags: [], to }),
      status: 'pending', attempts: 0, next_attempt_at: now,
    }).then(() => queued++).catch((e: any) => { if (!/unique|duplicate/i.test(String(e?.message))) throw e; });
  }
  return queued;
}

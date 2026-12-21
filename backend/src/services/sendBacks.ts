// Send-backs: why work went back (rework = the stage holder's mistake, new changes = new requirements) and what each
// one cost in time. Time decides who a late ticket's delay belongs to; the number of reworks, then of new changes,
// breaks a tie. Used by the delay escalation, Team Capacity and Client Hours, so they all agree.
import { Knex } from 'knex';
import { toMs } from '../db';

export type BackKind = 'rework' | 'new_changes';
export const REWORK_REASONS: Record<string, string> = { missed_requirement: 'Missed a requirement', quality: 'Quality issue', wrong_file: 'Wrong file or format', other: 'Other' };
export const BACK_ACTIONS = ['manager_declined', 'admin_declined', 'sent_back', 'client_declined'];

// What the reviewer chose. A client's own request is always new changes; anything unclear is rework (the old rule).
export function sendBackMeta(body: any, client = false): { back_kind: BackKind; back_reason: string | null; requested_by: 'client' | 'internal' | null } {
  if (client) return { back_kind: 'new_changes', back_reason: null, requested_by: 'client' };
  if (body?.back_kind === 'new_changes') return { back_kind: 'new_changes', back_reason: null, requested_by: body?.requested_by === 'client' ? 'client' : 'internal' };
  return { back_kind: 'rework', back_reason: REWORK_REASONS[body?.back_reason] ? String(body.back_reason) : 'other', requested_by: null };
}

export interface Back { id: number; task_id: number; at: number; kind: BackKind; reason: string | null; requested_by: string | null; from: number; to: number; actor_id: number | null; actor_name: string; seconds: number; by_user: Record<number, number> }
type Session = { task_id: number; user_id: number; stage_idx: number | null; started_at: any; ended_at: any };

// The send-back a session belongs to: the latest one before it started whose redo covers that stage
export function backFor(backs: Back[], s: { task_id: number; stage_idx: number | null; start: number }): Back | null {
  let hit: Back | null = null;
  for (const b of backs) if (b.task_id === s.task_id && b.at <= s.start && s.stage_idx != null && s.stage_idx >= b.to && s.stage_idx <= b.from && (!hit || b.at > hit.at)) hit = b;
  return hit;
}

// Every send-back of these tickets, with the timer time spent redoing the stages it sent back (to..from)
export async function ticketBacks(db: Knex, taskIds: number[], nowMs = Date.now()): Promise<Map<number, Back[]>> {
  const out = new Map<number, Back[]>();
  if (!taskIds.length) return out;
  const rows = await db('xlr8_ticket_log').whereIn('task_id', taskIds).whereIn('action', BACK_ACTIONS).whereNotNull('to_stage_idx').where((q: any) => q.whereNull('back_kind').orWhereNot('back_kind', 'cancelled')).orderBy('id')
    .select('id', 'task_id', 'action', 'actor_id', 'actor_name', 'from_stage_idx', 'to_stage_idx', 'back_kind', 'back_reason', 'requested_by', 'created_at').catch(() => [] as any[]);
  const backs: Back[] = rows.map((r: any) => ({
    id: Number(r.id), task_id: Number(r.task_id), at: toMs(r.created_at), kind: r.back_kind === 'new_changes' || r.action === 'client_declined' ? 'new_changes' : 'rework',
    reason: r.back_reason ?? null, requested_by: r.action === 'client_declined' ? 'client' : r.requested_by ?? null,
    from: Number(r.from_stage_idx ?? r.to_stage_idx), to: Number(r.to_stage_idx), actor_id: r.actor_id == null ? null : Number(r.actor_id), actor_name: String(r.actor_name || 'a reviewer'), seconds: 0, by_user: {},
  }));
  if (!backs.length) return out;
  const sessions: Session[] = await db('task_sessions').whereIn('task_id', [...new Set(backs.map((b) => b.task_id))]).select('task_id', 'user_id', 'stage_idx', 'started_at', 'ended_at');
  for (const s of sessions) {
    const start = toMs(s.started_at), sec = Math.max(0, ((s.ended_at == null ? nowMs : toMs(s.ended_at)) - start) / 1000);
    const b = backFor(backs, { task_id: Number(s.task_id), stage_idx: s.stage_idx == null ? null : Number(s.stage_idx), start });
    if (!b || !Number.isFinite(sec)) continue;
    b.seconds += sec; b.by_user[Number(s.user_id)] = (b.by_user[Number(s.user_id)] ?? 0) + sec;
  }
  for (const b of backs) out.set(b.task_id, [...(out.get(b.task_id) ?? []), b]);
  return out;
}

const hrs = (s: number) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`; };
// Who a late ticket's delay belongs to. Time lost first, then the number of reworks, then of new changes.
// New changes: whoever asked (nobody inside the team when the client asked). Reworks: the people who redid the work.
export async function delayBlame(db: Knex, taskId: number, nowMs = Date.now()): Promise<{ ids: number[]; reason: string; excused: boolean } | null> {
  const backs = (await ticketBacks(db, [taskId], nowMs)).get(taskId) ?? [];
  if (!backs.length) return null;
  const rw = backs.filter((b) => b.kind === 'rework'), nc = backs.filter((b) => b.kind === 'new_changes');
  const rwSec = rw.reduce((n, b) => n + b.seconds, 0), ncSec = nc.reduce((n, b) => n + b.seconds, 0);
  const changesWin = ncSec !== rwSec ? ncSec > rwSec : rw.length !== nc.length ? nc.length > rw.length : false;
  const tally = `${hrs(rwSec)} of rework (${rw.length}) vs ${hrs(ncSec)} of new changes (${nc.length})`;
  if (changesWin) {
    const internal = nc.filter((b) => b.requested_by !== 'client');
    const by = [...new Set(nc.map((b) => (b.requested_by === 'client' ? 'the client' : b.actor_name)))].join(', ');
    return { ids: [...new Set(internal.map((b) => b.actor_id).filter((x): x is number => x != null))], reason: `Delayed by new changes: ${tally}. Asked for by ${by}`, excused: !internal.length };
  }
  // The people who redid the reworked stages, most time first; stage holders when no time was tracked
  const per = new Map<number, number>();
  for (const b of rw) for (const [u, s] of Object.entries(b.by_user)) per.set(Number(u), (per.get(Number(u)) ?? 0) + s);
  let ids = [...per.entries()].sort((a, b) => b[1] - a[1]).map(([u]) => u);
  if (!ids.length) ids = (await db('task_assignees').where({ task_id: taskId, assignee_role: 'employee' }).whereIn('stage_idx', [...new Set(rw.map((b) => b.to))])
    .where((q: any) => q.whereNull('skipped').orWhere('skipped', 0)).pluck('user_id')).map(Number);
  return { ids: [...new Set(ids)], reason: `Delayed by rework: ${tally}`, excused: false };
}

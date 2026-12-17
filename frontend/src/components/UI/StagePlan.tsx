import { useEffect, useState } from 'react';
import { CalendarClock, AlertTriangle } from 'lucide-react';
import { xlr8Api } from '../../services/api';

// Times are shown in India time, where the 9 am–7 pm working day is set
const IST = { timeZone: 'Asia/Kolkata' } as const;
const day = (ms: number) => new Date(ms).toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short' });
const time = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { ...IST, hour: 'numeric', minute: '2-digit' });
export const when = (ms: number) => `${day(ms)}, ${time(ms)}`;
// "Tue 9 Dec, 11:00 am – 2:00 pm" (the end's day only when it differs)
// "Start any time between Wed 9 Dec, 5:16 pm and Thu 10 Dec, 3:36 pm"
export const startText = (p: any) => `Start any time between ${when(Number(p.start_ms))} and ${when(Number(p.latest_start_ms ?? p.start_ms))}`;
export const windowText = (s: number, e: number) => `${when(s)} – ${day(s) === day(e) ? time(e) : when(e)}`;
export const workDur = (min: number) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`; };

// Working minutes (9–7, Mon–Fri, India time) between two instants: same rule the server uses for lateness
export function workMinutesBetween(from: number, to: number): number {
  if (!(to > from)) return 0;
  const IST_MS = 330 * 60_000, DAY = 86_400_000;
  let total = 0;
  for (let d = Math.floor((from + IST_MS) / DAY) * DAY - IST_MS; d < to; d += DAY) {
    const wd = new Date(d + IST_MS + 12 * 3_600_000).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const a = Math.max(from, d + 9 * 3_600_000), b = Math.min(to, d + 19 * 3_600_000);
    if (b > a) total += b - a;
  }
  return Math.floor(total / 60_000);
}

export interface PlanRow { stage_idx: number; name?: string; user_name?: string | null; hours: number | string; start_ms: number | string; end_ms: number | string; due_ms: number | string; done_ms?: number | string | null; queued_min?: number | string }

// On time / late badge for a stage of a live ticket
export function planStatus(p: PlanRow, current: boolean, now = Date.now()): { label: string; tone: 'good' | 'warn' | 'bad' } | null {
  const due = Number(p.due_ms);
  if (p.done_ms != null) {
    const late = workMinutesBetween(due, Number(p.done_ms));
    return late > 0 ? { label: `Done ${workDur(late)} late`, tone: 'bad' } : { label: 'Done on time', tone: 'good' };
  }
  if (!current) return null;
  if (now > due) return { label: `Late ${workDur(workMinutesBetween(due, now))}`, tone: 'bad' };
  if (now > Number((p as any).latest_start_ms ?? p.start_ms)) return { label: 'Should have started', tone: 'warn' };
  return null;
}
export const TONE = {
  good: { color: '#15803d', background: 'rgba(34,197,94,0.12)' },
  warn: { color: '#b45309', background: 'rgba(245,158,11,0.14)' },
  bad: { color: '#b91c1c', background: 'rgba(239,68,68,0.12)' },
};

// Ticket form: the plan for the stages as filled in so far, recalculated as people, hours, deadline or priority change
export function StagePlanPreview({ body }: { body: Record<string, unknown> | null }) {
  const [plan, setPlan] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const key = body ? JSON.stringify(body) : '';
  useEffect(() => {
    if (!body) { setPlan(null); return; }
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      xlr8Api.planPreview(body).then((r) => { if (live) setPlan(r.data); }).catch(() => { if (live) setPlan(null); }).finally(() => { if (live) setBusy(false); });
    }, 400);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!body || !plan?.stages?.length) return null;
  return (
    <div className="stage-plan" aria-live="polite" style={{ border: `1.5px solid ${plan.fits ? 'rgba(59,130,246,0.3)' : 'rgba(239,68,68,0.35)'}`, background: plan.fits ? 'rgba(59,130,246,0.05)' : 'rgba(239,68,68,0.05)', borderRadius: 10, padding: '10px 12px', fontSize: 12, opacity: busy ? 0.6 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, marginBottom: 6 }}>
        <CalendarClock size={14} /> Stage plan: follow these times to avoid delays
      </div>
      {!plan.fits && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', color: '#b91c1c', fontWeight: 600, marginBottom: 8 }}>
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>With everyone's current work this can finish at {when(plan.finish_ms)}, {workDur(plan.short_min)} of working time after the deadline. Move the deadline, reduce hours, pick someone free sooner, or mark it urgent.</span>
        </div>
      )}
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--ink-muted)', fontSize: 11 }}>
            <th style={{ fontWeight: 600, padding: '2px 6px 4px 0' }}>Stage</th>
            <th style={{ fontWeight: 600, padding: '2px 6px 4px' }}>Start any time between</th>
            <th style={{ fontWeight: 600, padding: '2px 0 4px 6px' }}>Finish by</th>
          </tr>
        </thead>
        <tbody>
          {plan.stages.map((s: any) => (
            <tr key={s.stage_idx} style={{ borderTop: '1px solid var(--sand-border, #e5e7eb)' }}>
              <td style={{ padding: '5px 6px 5px 0', verticalAlign: 'top' }}>
                <div style={{ fontWeight: 600 }}>{s.stage_idx + 1}. {s.name}</div>
                <div style={{ color: 'var(--ink-muted)', fontSize: 11 }}>{s.user_name || 'Not assigned yet'} · {workDur(Number(s.hours) * 60)}</div>
              </td>
              <td style={{ padding: '5px 6px', verticalAlign: 'top' }}>
                {when(s.start_ms)} – {when(s.latest_start_ms ?? s.start_ms)}
                {s.queued_min > 0 && <div style={{ color: 'var(--ink-muted)', fontSize: 11 }}>after their current work</div>}
              </td>
              <td style={{ padding: '5px 0 5px 6px', verticalAlign: 'top', fontWeight: 600 }}>{when(s.due_ms)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ color: 'var(--ink-muted)', fontSize: 11, marginTop: 6 }}>
        Worked out from each person's free working hours (9 am–6 pm, Mon–Fri), their tickets already planned, their open work and approved leave. Each person can start any time in their window; starting later than it makes the next stages late. Everyone gets their times on WhatsApp and in Loop.
      </div>
    </div>
  );
}

// Dashboard: the signed-in person's planned stages, soonest first
export function MyStagePlan({ onOpen, limit = 3 }: { onOpen?: (taskId: number) => void; limit?: number }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [all, setAll] = useState(false);
  const [taking, setTaking] = useState<number | null>(null);
  const load = () => xlr8Api.myPlan().then((r) => setRows(r.data)).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  const takeNow = async (id: number) => {
    setTaking(id);
    try { await xlr8Api.takeNow(id); await load(); }
    catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); }
    finally { setTaking(null); }
  };
  if (!rows?.length) return null;
  const now = Date.now();
  return (
    <div className="card" style={{ padding: 16, marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 14, marginBottom: 10 }}>
        <CalendarClock size={16} /> My plan <span style={{ fontWeight: 500, color: 'var(--ink-muted)', fontSize: 12 }}>when to work on each stage</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {(all ? rows : rows.slice(0, limit)).map((r) => {
          const current = Number(r.stage_idx) === Number(r.xlr8_stage_idx ?? 0);
          const st = planStatus(r, current, now);
          return (
            <div key={`${r.task_id}-${r.stage_idx}`}>
            <button type="button" onClick={() => onOpen?.(Number(r.task_id))}
              style={{ width: '100%', textAlign: 'left', background: 'var(--surface)', border: '1px solid var(--sand-border, #e5e7eb)', borderRadius: 8, padding: '8px 10px', cursor: onOpen ? 'pointer' : 'default', display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.title}</span>
                <span style={{ display: 'block', fontSize: 12, color: 'var(--ink-muted)' }}>
                  {r.project_name ? `${r.project_name} · ` : ''}Stage {Number(r.stage_idx) + 1}{current ? '' : ' (coming up)'} · {startText(r).toLowerCase()} · {workDur(Number(r.hours) * 60)} of work
                </span>
              </span>
              <span style={{ textAlign: 'right', flexShrink: 0, fontSize: 12 }}>
                <span style={{ display: 'block', color: 'var(--ink-muted)' }}>Finish by</span>
                <span style={{ display: 'block', fontWeight: 700 }}>{when(Number(r.due_ms))}</span>
                {st && <span style={{ display: 'inline-block', marginTop: 2, fontSize: 10, fontWeight: 700, borderRadius: 99, padding: '1px 6px', ...TONE[st.tone] }}>{st.label}</span>}
              </span>
            </button>
            {r.take_now && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '6px 10px', background: 'rgba(99,102,241,0.07)', borderRadius: '0 0 8px 8px', marginTop: -2 }}>
                <span>The previous stage was finished after 6 pm. It comes to you at 9 am, or you can take it up now.</span>
                <button type="button" disabled={taking === Number(r.task_id)} onClick={() => takeNow(Number(r.task_id))}
                  style={{ flexShrink: 0, padding: '5px 12px', borderRadius: 7, border: 'none', background: '#4f46e5', color: '#fff', fontWeight: 600, fontSize: 12, cursor: 'pointer' }}>Take it now</button>
              </div>
            )}
            </div>
          );
        })}
      </div>
      {rows.length > limit && <button type="button" className="attn-more" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${rows.length}`}</button>}
    </div>
  );
}

// Ticket drawer: where a late ticket lost its time. Each stage is measured against its own finish-by; time a stage only
// received late is not counted against it.
export function DelaySummary({ s }: { s: any }) {
  if (!s || !(s.late_min > 0 || s.causes?.length)) return null;
  const reached = (s.rows ?? []).filter((r: any) => r.state !== 'not_reached');
  return (
    <div style={{ marginTop: 12, border: '1.5px solid rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.04)', borderRadius: 10, padding: '10px 12px', fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, marginBottom: 6 }}>
        <AlertTriangle size={14} color="#b91c1c" />
        {s.late_min > 0 ? `Ticket is ${workDur(s.late_min)} of working time past its deadline` : 'Some stages ran past their finish-by time'}
      </div>
      {s.causes?.length > 0 && (
        <div style={{ marginBottom: 6 }}>
          <b>Delay caused at:</b> {s.causes.map((c: any) => `Stage ${c.stage_idx + 1} ${c.name}${c.user_name ? ` (${c.user_name})` : ''} +${workDur(c.own_min)}`).join(' · ')}
        </div>
      )}
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--ink-muted)', fontSize: 11 }}>
            <th style={{ fontWeight: 600, padding: '2px 6px 4px 0' }}>Stage</th>
            <th style={{ fontWeight: 600, padding: '2px 6px 4px' }}>Got it</th>
            <th style={{ fontWeight: 600, padding: '2px 6px 4px' }}>Finished</th>
            <th style={{ fontWeight: 600, padding: '2px 0 4px 6px' }}>Delay added</th>
          </tr>
        </thead>
        <tbody>
          {reached.map((r: any) => (
            <tr key={r.stage_idx} style={{ borderTop: '1px solid var(--sand-border, #e5e7eb)' }}>
              <td style={{ padding: '4px 6px 4px 0' }}>{r.stage_idx + 1}. {r.name}{r.user_name ? ` · ${r.user_name}` : ''}</td>
              <td style={{ padding: '4px 6px' }}>{r.received_late_min > 0 ? `${workDur(r.received_late_min)} late` : 'On time'}</td>
              <td style={{ padding: '4px 6px' }}>{r.state === 'working' ? (r.late_min > 0 ? `Still working, ${workDur(r.late_min)} past finish-by` : 'Still working, on time') : r.late_min > 0 ? `${workDur(r.late_min)} late` : 'On time'}</td>
              <td style={{ padding: '4px 0 4px 6px', fontWeight: 700, color: r.own_min > 0 ? '#b91c1c' : r.own_min < 0 ? '#15803d' : 'var(--ink-muted)' }}>
                {r.own_min > 0 ? `+${workDur(r.own_min)}` : r.own_min < 0 ? `made up ${workDur(-r.own_min)}` : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {s.sent_back?.length > 0 && (
        <div style={{ marginTop: 6, color: 'var(--ink-muted)' }}>
          Sent back for changes {s.sent_back.length} time{s.sent_back.length > 1 ? 's' : ''}: {s.sent_back.map((b: any) => `${b.actor_name || 'someone'}${b.comment ? ` ("${b.comment.slice(0, 60)}")` : ''}`).join('; ')}
        </div>
      )}
      <div style={{ marginTop: 6, color: 'var(--ink-muted)', fontSize: 11 }}>Working time only. A stage is not counted for the delay it received from the stage before it.</div>
    </div>
  );
}

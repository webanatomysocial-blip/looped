import { ask } from '../components/UI/dialogs';
import { reviewTurn } from '../components/UI/TaskViewDrawer';
import { Lock, Paperclip, Link2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { assigneeChip } from '../components/UI/assigneeChip';
import { useParams, Link } from 'react-router-dom';
import axios from 'axios';
import AttachmentMeta from '../components/UI/AttachmentMeta';
import { fmtVersion, ticketVersion } from '../utils/ticketVersion';
import { fmtDate, fmtDateTime } from '../utils/date';

const API = '/api';

const URL_RE = /(https?:\/\/[^\s]+)/g;
function linkify(text: string) {
  return text.split(URL_RE).map((p, i) =>
    URL_RE.test(p)
      ? <a key={i} href={p} target="_blank" rel="noopener noreferrer" style={{ color: '#000', textDecoration: 'underline', wordBreak: 'break-all' }}>{p}</a>
      : p
  );
}

function fmtSec(s: number) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function fmtTs(ts: any) {
  try {
    return fmtDateTime(ts, '');
  } catch { return ''; }
}

const ACTION_LABELS: Record<string, string> = {
  created: 'Created', assigned: 'Assigned to employee', employee_accepted: 'Accepted',
  employee_declined: 'Declined', work_done: 'Marked done',
  manager_approved: 'Manager approved', manager_declined: 'Returned to employee',
  next_stage: 'Moved to next stage', sent_to_admin: 'Sent to admin',
  admin_approved: 'Admin approved', admin_declined: 'Admin returned to employee',
  admin_skip_client: 'Completed (client skipped)', admin_skipped: 'Admin skipped',
  client_approved: 'Client approved', completed: 'Completed',
};

const STATUS_COLORS: Record<string, { bg: string; color: string; border: string }> = {
  todo:           { bg: '#f2f2f2', color: '#5a5a5a', border: '#ccc' },
  in_progress:    { bg: '#f8f8f8', color: '#000', border: '#f2f2f2' },
  done:           { bg: '#f2f2f2', color: '#000', border: '#ffee80' },
  completed:      { bg: '#f8f8f8', color: '#1f7a4d', border: '#a9d3ba' },
  manager_review: { bg: '#f8f8f8', color: '#5a5a5a', border: '#eee' },
  admin_review:   { bg: '#f8f8f8', color: '#5a5a5a', border: '#ccc' },
  client_review:  { bg: '#f8f8f8', color: '#000', border: '#ffee80' },
  rejected:       { bg: '#f8f8f8', color: '#c62828', border: '#fdecea' },
};
const PRIORITY_COLORS: Record<string, { bg: string; color: string }> = {
  urgent: { bg: '#f8f8f8', color: '#c62828' },
  high:   { bg: '#f8f8f8', color: '#000' },
  medium: { bg: '#f2f2f2', color: '#000' },
  low:    { bg: '#f8f8f8', color: '#1f7a4d' },
};

function Avatar({ name, color, url, size = 28 }: { name: string; color?: string; url?: string; size?: number }) {
  const initials = name?.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) || '?';
  return (
    <div style={{ width: size, height: size, borderRadius: '50%', flexShrink: 0, overflow: 'hidden', background: url ? 'transparent' : (color || '#878787'), display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: size * 0.38, fontWeight: 700, color: '#fff' }}>
      {url ? <img src={url} alt={name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : initials}
    </div>
  );
}

// ─── Stage Flow (mirrors TaskViewDrawer logic exactly) ───────────────────────
function StageFlow({ task, log }: { task: any; log: any[] }) {
  const stages: any[] = task.xlr8_stages || [];
  const stageAssignees: any[] = task.stage_assignees || [];
  const stageTracked: any[] = task.stage_tracked || [];
  const currentIdx: number = task.xlr8_stage_idx ?? 0;
  const isCompleted = task.status === 'completed' || task.xlr8_status === 'completed';

  const lastLogEntry = log[log.length - 1];
  const lastWasRejected = lastLogEntry && !lastLogEntry.action.includes('stage_pre_declined') &&
    (lastLogEntry.action.includes('declined') || lastLogEntry.action.includes('reject'));

  const stageTypeOf = (s: any) => s?.type === 'manager' ? 'manager' : s?.type === 'admin' ? 'admin' : s?.reviewer ? 'admin' : 'employee';
  const skippedIdxSet = new Set(stageAssignees.filter((a: any) => a.skipped).map((a: any) => Number(a.stage_idx)));
  type DeclineEvent = { fromIdx: number; toIdx: number; comment: string | null; at: string; actor_name: string; employeeDecline?: boolean };
  const declineEvents: DeclineEvent[] = [];
  let trackedIdx = 0, lastAdminIdx = -1, lastManagerIdx = -1;
  for (const entry of log) {
    if (entry.action === 'next_stage') {
      const m = (entry.comment ?? '').match(/^Stage (\d+):/);
      if (m) {
        trackedIdx = Number(m[1]) - 1;
        if ((entry.comment ?? '').includes('Admin Review')) lastAdminIdx = trackedIdx;
        else if ((entry.comment ?? '').includes('Manager Review')) lastManagerIdx = trackedIdx;
      }
    } else if (entry.action === 'admin_declined') {
      const fromIdx = lastAdminIdx >= 0 ? lastAdminIdx : trackedIdx;
      let pi = fromIdx - 1;
      while (pi >= 0 && (stageTypeOf(stages[pi]) !== 'employee' || skippedIdxSet.has(pi))) pi--;
      declineEvents.push({ fromIdx, toIdx: pi >= 0 ? pi : 0, comment: entry.comment ?? null, at: entry.created_at, actor_name: entry.actor_name ?? '' });
      trackedIdx = pi >= 0 ? pi : 0; lastAdminIdx = -1;
    } else if (entry.action === 'manager_declined') {
      const fromIdx = lastManagerIdx >= 0 ? lastManagerIdx : trackedIdx;
      let pi = fromIdx - 1;
      while (pi >= 0 && (stageTypeOf(stages[pi]) !== 'employee' || skippedIdxSet.has(pi))) pi--;
      declineEvents.push({ fromIdx, toIdx: pi >= 0 ? pi : 0, comment: entry.comment ?? null, at: entry.created_at, actor_name: entry.actor_name ?? '' });
      trackedIdx = pi >= 0 ? pi : 0; lastManagerIdx = -1;
    } else if (entry.action === 'employee_declined') {
      declineEvents.push({ fromIdx: trackedIdx, toIdx: trackedIdx, comment: entry.comment ?? null, at: entry.created_at, actor_name: entry.actor_name ?? '', employeeDecline: true });
    }
  }

  const rejectedStageIdx = (() => {
    if (!lastWasRejected) return currentIdx;
    if (lastLogEntry.action === 'admin_declined') {
      const idx = stages.findIndex((s: any, si: number) => si > currentIdx && s.type === 'admin');
      return idx >= 0 ? idx : currentIdx;
    }
    return currentIdx;
  })();
  const redoIdx = rejectedStageIdx > currentIdx ? currentIdx : rejectedStageIdx - 1;

  const fa = task.xlr8_final_approval || {};
  const allStagesDone = isCompleted || ['pending_admin', 'pending_client', 'completed'].includes(task.xlr8_status);

  const cardW = 180, arrowW = 40, unitW = cardW + arrowW;
  const totalW = stages.length * cardW + (stages.length - 1) * arrowW;
  const baseArcH = 40, arcStep = 20;
  const realArcs = declineEvents.filter(ev => ev.fromIdx !== ev.toIdx);
  const maxArcH = baseArcH + (realArcs.length - 1) * arcStep;

  const approvalCards: { key: string; label: string; color: string; accentColor: string; isDone: boolean; isActive: boolean }[] = [];
  if (fa.adminRequired) {
    approvalCards.push({ key: 'admin', label: 'Admin Approval', color: '#000', accentColor: 'rgba(255,221,0,0.08)',
      isDone: isCompleted || task.xlr8_status === 'pending_client',
      isActive: task.xlr8_status === 'pending_admin' });
  }
  if (fa.clientOptional) {
    approvalCards.push({ key: 'client', label: 'Client Approval', color: '#000', accentColor: 'rgba(0,0,0,0.08)',
      isDone: isCompleted,
      isActive: task.xlr8_status === 'pending_client' });
  }

  // Version after each event: work rejections bump the last number, employee declines don't
  let rejSoFar = 0;
  const versionAfter = declineEvents.map(ev => (ev.employeeDecline ? null : ++rejSoFar));

  return (
    <div style={{ overflowX: 'auto', position: 'relative' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#5a5a5a' }}>
        Version
        <span title="Each rejection adds 1 to the last number" style={{ fontWeight: 700, fontSize: 12, color: '#000', background: 'rgba(0,0,0,0.1)', border: '1px solid rgba(0,0,0,0.25)', borderRadius: 8, padding: '1px 7px', fontVariantNumeric: 'tabular-nums' }}>
          {ticketVersion(log)}
        </span>
      </div>
      <div style={{ width: 'max-content' }}>
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'stretch', gap: 0, marginTop: 10 }}>
          {stages.map((stage: any, i: number) => {
            const isRejected   = lastWasRejected && i === rejectedStageIdx;
            const isRedoTarget = lastWasRejected && i === redoIdx;
            const isDone    = !isRedoTarget && !isRejected && (isCompleted || i < currentIdx);
            const isCurrent = !isCompleted && i === currentIdx && !isRejected;
            const isPending = !isCompleted && !isRejected && i > currentIdx && i !== redoIdx;
            const stageAssignee = stageAssignees.filter((a: any) => a.stage_idx === i && a.user_id);
            const trackedSec = Number(stageTracked.find((t: any) => t.stage_idx === i)?.tracked_seconds ?? 0);
            const label = stage.type === 'admin' ? 'Admin Review' : stage.type === 'manager' ? 'Manager Review' : stage.category_name;
            const borderColor = isRejected ? '#c62828' : isDone ? '#1f7a4d' : isCurrent ? '#000' : isRedoTarget ? '#ffdd00' : '#eee';
            const bgColor = isRejected ? 'rgba(198,40,40,0.05)' : isDone ? 'rgba(31,122,77,0.06)' : isCurrent ? 'rgba(0,0,0,0.05)' : isRedoTarget ? 'rgba(255,221,0,0.05)' : 'rgba(255,255,255,0.6)';
            const dotColor = isRejected ? '#c62828' : isDone ? '#1f7a4d' : isCurrent ? '#000' : isRedoTarget ? '#ffdd00' : '#ccc';
            const isReview = stage.type === 'manager' || stage.type === 'admin' || stage.reviewer === true;
            return (
              <div key={i} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', flexShrink: 0 }}>
                <div style={{ width: cardW, minHeight: 130, border: `2px solid ${borderColor}`, borderRadius: 12, padding: '14px 12px 12px', background: bgColor, position: 'relative', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ position: 'absolute', top: -10, left: 10, background: dotColor, color: '#fff', borderRadius: 99, fontSize: 11, fontWeight: 700, padding: '1px 7px', whiteSpace: 'nowrap' }}>Stage {i + 1}</div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: isPending ? '#5a5a5a' : '#000', lineHeight: 1.3, marginTop: 4 }}>{label}</div>
                  <div style={{ flex: 1 }}>
                    {stageAssignee.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {stageAssignee.map((a: any) => {
                          const p = assigneeChip({ acceptance: a.acceptance_status, working: !!a.is_active, logged: trackedSec > 0, stageDone: isDone, stageCurrent: isCurrent || isRedoTarget, reviewStage: isReview });
                          return (
                            <span key={a.user_id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: isPending ? '#5a5a5a' : '#000', flexWrap: 'wrap' }}>
                              <Avatar name={a.user_name || '?'} color={isPending ? '#ccc' : a.avatar_color} url={isPending ? undefined : a.avatar_url} size={16} />
                              {a.user_name?.split(' ')[0]}
                              {p && <span style={{ fontSize: 11, fontWeight: 700, padding: '1px 5px', borderRadius: 99, background: p.bg, color: p.color }}>{p.label}</span>}
                            </span>
                          );
                        })}
                      </div>
                    ) : <span style={{ fontSize: 11, color: '#5a5a5a', fontStyle: 'italic' }}>TBD</span>}
                  </div>
                  {(() => {
                    const estSec = stageAssignee.reduce((s: number, a: any) => s + (Number(a.est_hours) || 0) * 3600, 0);
                    const overSec = trackedSec > 0 && estSec > 0 ? Math.max(0, trackedSec - estSec) : 0;
                    return (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: trackedSec > 0 ? '#5a5a5a' : '#ccc' }}>
                        {trackedSec > 0 ? fmtSec(trackedSec) : '—'} logged
                        {overSec > 0 && <span style={{ fontSize: 11, fontWeight: 700, color: '#c62828', background: 'rgba(198,40,40,0.1)', borderRadius: 99, padding: '1px 5px', marginLeft: 2 }}>+{fmtSec(overSec)} over</span>}
                      </div>
                    );
                  })()}
                  {isRejected && lastLogEntry?.comment && <div style={{ fontSize: 11, color: '#c62828', background: 'rgba(198,40,40,0.08)', borderRadius: 8, padding: '4px 6px', fontStyle: 'italic' }}>✕ "{lastLogEntry.comment}"</div>}
                </div>
                {i < stages.length - 1 && (
                  <div style={{ width: arrowW, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <svg width="40" height="20" viewBox="0 0 40 20">
                      <line x1="0" y1="10" x2="30" y2="10" stroke={isDone ? '#1f7a4d' : '#eee'} strokeWidth="2" strokeDasharray={isPending ? '4 3' : 'none'} />
                      <polygon points="40,10 28,4 28,16" fill={isDone ? '#1f7a4d' : '#eee'} />
                    </svg>
                  </div>
                )}
              </div>
            );
          })}

          {/* Final approval cards */}
          {approvalCards.map((c, ci) => (
            <div key={c.key} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', flexShrink: 0 }}>
              <div style={{ width: 32, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <svg width="32" height="20" viewBox="0 0 32 20">
                  <line x1="0" y1="10" x2="22" y2="10" stroke={ci === 0 && allStagesDone ? '#1f7a4d' : '#eee'} strokeWidth="2" strokeDasharray={!allStagesDone ? '4 3' : 'none'} />
                  <polygon points="32,10 20,4 20,16" fill={ci === 0 && allStagesDone ? '#1f7a4d' : '#eee'} />
                </svg>
              </div>
              <div style={{ width: 160, minHeight: 100, border: `2px solid ${c.isDone ? '#1f7a4d' : c.isActive ? c.color : '#eee'}`, borderRadius: 12, padding: '14px 12px 12px', background: c.isDone ? 'rgba(31,122,77,0.06)' : c.isActive ? c.accentColor : 'rgba(255,255,255,0.6)', position: 'relative', display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}>
                <div style={{ position: 'absolute', top: -10, left: 10, background: c.isDone ? '#1f7a4d' : c.isActive ? c.color : '#ccc', color: '#fff', borderRadius: 99, fontSize: 11, fontWeight: 700, padding: '1px 7px', whiteSpace: 'nowrap' }}>{c.label}</div>
                <div style={{ fontSize: 12, fontWeight: 600, color: c.isDone ? '#1f7a4d' : c.isActive ? c.color : '#5a5a5a', marginTop: 4 }}>
                  {c.isDone ? '✓ Approved' : c.isActive ? 'Pending approval' : 'Awaiting stages'}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Rejection arcs */}
        {realArcs.length > 0 && (
          <div style={{ marginTop: 8, position: 'relative', minWidth: totalW }}>
            <svg width={totalW} height={maxArcH + 4} viewBox={`0 0 ${totalW} ${maxArcH + 4}`} style={{ display: 'block', overflow: 'visible' }}>
              <defs><marker id="rejArrow" markerWidth="8" markerHeight="8" refX="1" refY="4" orient="auto-start-reverse"><polygon points="8,4 0,0 0,8" fill="#c62828" /></marker></defs>
              {realArcs.map((ev, ei) => {
                const fromX = ev.fromIdx * unitW + cardW / 2;
                const toX = ev.toIdx * unitW + cardW / 2;
                const h = maxArcH - ei * arcStep;
                const isLast = ei === realArcs.length - 1;
                return (
                  <path key={ei} d={`M ${fromX} 4 C ${fromX} ${h}, ${toX} ${h}, ${toX} 4`}
                    stroke="#c62828" strokeWidth={isLast ? 2.5 : 1.5} fill="none"
                    markerEnd={isLast ? 'url(#rejArrow)' : undefined}
                    strokeDasharray="5 3" opacity={0.25 + (ei / Math.max(1, realArcs.length - 1)) * 0.75} />
                );
              })}
            </svg>
          </div>
        )}

        {/* Rejection history */}
        {declineEvents.length > 0 && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 5 }}>
            {declineEvents.map((ev, ei) => (
              <div key={ei} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12 }}>
                <div style={{ width: 18, height: 18, borderRadius: '50%', background: ei === declineEvents.length - 1 ? '#c62828' : '#f3b8b3', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 8, fontWeight: 700, color: '#fff', flexShrink: 0, marginTop: 1 }}>{ei + 1}</div>
                <div>
                  <span style={{ fontWeight: 700, color: ei === declineEvents.length - 1 ? '#c62828' : '#f3b8b3' }}>Rejection {ei + 1}</span>
                  {ev.actor_name && <span style={{ color: '#5a5a5a', marginLeft: 4 }}>by {ev.actor_name}</span>}
                  {ev.at && <span style={{ color: '#5a5a5a', marginLeft: 4 }}>· {fmtTs(ev.at)}</span>}
                  {versionAfter[ei] != null && <span style={{ color: '#5a5a5a', marginLeft: 4 }}>· {fmtVersion(versionAfter[ei]! - 1)} → <strong style={{ color: '#000' }}>{fmtVersion(versionAfter[ei]!)}</strong></span>}
                  {ev.comment && <span style={{ color: '#c62828', fontStyle: 'italic', marginLeft: 4 }}>— "{ev.comment}"</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// For a Loop user opening the shared link: their own Accept / Decline when this ticket is still waiting for them,
// checked with their own login (the server decides; this page only asks). Others see no buttons. Always a way to Loop.
function AcceptBar({ taskId }: { taskId: number }) {
  const token = (() => { try { return localStorage.getItem('token'); } catch { return null; } })();
  const [me, setMe] = useState<any>(null); const [full, setFull] = useState<any>(null);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');
  // A plain client: no redirect to the login page on a 401 (this page is public)
  const call = (method: 'get' | 'post', url: string, data?: any) => axios({ method, url: `/api${url}`, data, headers: { Authorization: `Bearer ${token}` } });
  const load = () => { if (!token) return; call('get', '/auth/me').then((r) => setMe(r.data)).catch(() => setMe(false)); call('get', `/tasks/${taskId}`).then((r) => setFull(r.data)).catch(() => setFull(false)); };
  useEffect(load, [taskId]);
  const here = `${window.location.pathname}`;
  const link = (to: string, label: string) => <a href={to} style={{ fontSize: 13, fontWeight: 600, color: '#000', textDecoration: 'underline' }}>{label}</a>;
  const box = (children: any) => <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', background: 'rgba(255,221,0,0.08)', border: '1px solid rgba(255,221,0,0.35)', borderRadius: 12, padding: '12px 16px', marginBottom: 16 }}>{children}</div>;
  if (!token || me === false) return box(<><span style={{ fontSize: 13, color: '#333' }}>On this ticket? Log in to Loop to accept or decline it.</span>{link(`/login?next=${encodeURIComponent(here)}`, 'Log in')}</>);
  if (!me || full === null) return null;
  const dash = link('/dashboard', 'Open my dashboard');
  if (!full) return box(<><span style={{ fontSize: 13, color: '#333' }}>Signed in as {me.name}.</span>{dash}</>);   // not theirs to see
  const mine = (full.stage_assignees ?? full.assignees ?? []).filter((a: any) => a.user_id === me.id && !Number(a.skipped) && (a.acceptance_status === 'pending' || a.acceptance_status == null));
  const open = ['employee', 'manager'].includes(me.role) && !['pending_approval', 'draft', 'completed', 'cancelled'].includes(full.status) && mine.length > 0;
  // This link is only for accepting or declining at the start; reviews are done in Loop, so say where
  if (full.ticket_type_id && reviewTurn(full, me)) return box(<><span style={{ fontSize: 13, color: '#333' }}>Signed in as {me.name}. This ticket is waiting for your review. Review it in Loop, not from this link.</span>
    <Link to="/tasks" state={{ openTaskId: taskId }} style={{ fontSize: 13, fontWeight: 600, color: '#000', textDecoration: 'underline' }}>Review in Tickets</Link></>);
  if (!open) return box(<><span style={{ fontSize: 13, color: '#333' }}>{msg || `Signed in as ${me.name}. Nothing for you to accept here.`}</span>{dash}</>);
  const ticket = !!full.ticket_type_id;
  const holder = ticket && full.xlr8_status === 'pending_assignee' && full.xlr8_assignee_id === me.id;
  const act = async (accept: boolean) => {
    let comment: string | undefined;
    if (!accept) { comment = await ask({ title: 'Reason for declining', text: 'Optional.', confirm: 'Decline', danger: true, input: { multiline: true } }) ?? undefined; if (comment === undefined) return; }
    setBusy(true); setMsg('');
    try {
      if (!ticket) await call('post', `/tasks/${taskId}/accept`, { action: accept ? 'accept' : 'decline' });
      else if (accept) await call('post', full.xlr8_status === 'pending_assignee' ? `/xlr8/tickets/${taskId}/employee-accept` : `/xlr8/tickets/${taskId}/stage-pre-accept`, {});
      else await call('post', holder ? `/xlr8/tickets/${taskId}/employee-decline` : `/xlr8/tickets/${taskId}/stage-pre-decline`, { comment });
      setMsg(accept ? 'Accepted. You can start from your dashboard.' : 'Declined.');
      load();
    } catch (e: any) { setMsg(e?.response?.data?.error || 'Something went wrong. Please try again in Loop.'); }
    finally { setBusy(false); }
  };
  return box(<>
    <span style={{ fontSize: 13, fontWeight: 600, color: '#000' }}>{msg || `${me.name}, this ${ticket ? 'ticket' : 'task'} is waiting for your acceptance.`}</span>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <button disabled={busy} onClick={() => act(true)} className="btn-primary">Accept</button>
      <button disabled={busy} onClick={() => act(false)} className="btn-secondary" style={{ color: 'var(--red)' }}>Decline</button>
      {dash}
    </div>
  </>);
}

export default function ShareTask() {
  const { token } = useParams<{ token: string }>();
  const [task, setTask] = useState<any>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'info' | 'comments' | 'activity'>('info');

  useEffect(() => {
    document.documentElement.style.overflow = 'auto';
    document.body.style.overflow = 'auto';
    document.body.style.height = 'auto';
    return () => {
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
      document.body.style.height = '';
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    axios.get(`${API}/public/task/${token}`)
      .then(r => setTask(r.data))
      .catch(() => setError('This ticket link is invalid or has been revoked.'));
  }, [token]);

  if (error) return <div className="link-off"><span><Lock size={30} /></span><p>{error}</p></div>;

  if (!task) return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f2f2f2' }}>
      <div style={{ width: 32, height: 32, borderRadius: '50%', border: '3px solid #eee', borderTopColor: '#ffdd00', animation: 'spin 0.7s linear infinite' }} />
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  );

  const mon = task.created_at ? new Date(task.created_at).toLocaleString('en-US', { month: 'short' }).toUpperCase() : '';
  const proj = (task.project_name || '').replace(/\s+/g, '').toUpperCase().slice(0, 8);
  const taskKey = `${proj}-${task.id}-${mon}`;
  const statusStyle = STATUS_COLORS[task.status] || STATUS_COLORS.todo;
  const priorityStyle = PRIORITY_COLORS[task.priority] || PRIORITY_COLORS.medium;
  const activityLog: any[] = task.activity_log || [];
  const comments: any[] = task.comments || [];
  const deliverables: any[] = task.deliverables || [];
  const hasStages = task.ticket_type_id && (task.xlr8_stages?.length > 0);

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', fontFamily: 'var(--font)', padding: '40px 20px 80px' }}>
      <div style={{ maxWidth: 1400, margin: '0 auto' }}>

        <AcceptBar taskId={task.id} />
        {/* Header card */}
        <div style={{ borderRadius: 20, border: '1px solid var(--sand-border)', background: 'var(--dark-glow)', padding: '30px 30px 0', marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: '#ccc', marginBottom: 6 }}>{task.project_name}{task.client_name ? ` · ${task.client_name}` : ''}</div>
              <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600, letterSpacing: '-.035em', color: '#fff', lineHeight: 1.15 }}>{task.title}</h1>
            </div>
            <span style={{ fontSize: 12, fontWeight: 700, padding: '5px 14px', borderRadius: 99, border: `1px solid ${statusStyle.border}`, background: statusStyle.bg, color: statusStyle.color, textTransform: 'capitalize', whiteSpace: 'nowrap' }}>
              {task.status?.replace(/_/g, ' ')}
            </span>
          </div>

          {/* Info grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10, marginBottom: 20 }}>
            {[
              { label: 'Ticket Key', value: <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 13 }}>{taskKey}</span> },
              { label: 'Due Date', value: fmtDate(task.due_date) },
              { label: 'Created by', value: task.created_by_name || '—' },
              { label: 'Priority', value: <span style={{ fontSize: 12, fontWeight: 700, padding: '2px 8px', borderRadius: 99, background: priorityStyle.bg, color: priorityStyle.color, textTransform: 'capitalize' }}>{task.priority || 'medium'}</span> },
            ].map(({ label, value }) => (
              <div key={label} style={{ background: 'rgba(255,255,255,.1)', borderRadius: 16, padding: '12px 14px' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: '#ccc', marginBottom: 4 }}>{label}</div>
                <div style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>{value}</div>
              </div>
            ))}
          </div>

          {/* Tabs */}
          <div style={{ display: 'flex', borderTop: '1px solid rgba(255,255,255,.14)', marginTop: 4 }}>
            {(['info', 'comments', 'activity'] as const).map(t => (
              <button key={t} onClick={() => setTab(t)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '10px 18px', fontSize: 12, fontWeight: 700, textTransform: 'capitalize', color: tab === t ? '#fff' : '#ccc', borderBottom: tab === t ? '3px solid #ffdd00' : '2px solid transparent', marginBottom: -1 }}>
                {t === 'info' ? 'Info' : t === 'comments' ? `Comments${comments.length ? ` (${comments.length})` : ''}` : 'Activity Log'}
              </button>
            ))}
          </div>
        </div>

        {/* ── Info tab ── */}
        {tab === 'info' && (
          <>
            {/* Description */}
            {task.description && (
              <div style={{ borderRadius: 20, border: '1px solid var(--sand-border)', background: '#fff', padding: '20px 24px', marginBottom: 16 }}>
                <div style={{ fontSize: 17, letterSpacing: '-.02em', fontWeight: 700, color: '#000', marginBottom: 10 }}>Description</div>
                <div style={{ fontSize: 13, color: '#000', lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>{linkify(task.description)}</div>
              </div>
            )}

            {/* Stage Flow */}
            {hasStages && (
              <div style={{ borderRadius: 20, border: '1px solid var(--sand-border)', background: '#fff', padding: '20px 24px', marginBottom: 16 }}>
                <div style={{ fontSize: 17, letterSpacing: '-.02em', fontWeight: 700, color: '#000', marginBottom: 4 }}>Stage Flow</div>
                <StageFlow task={task} log={activityLog} />
              </div>
            )}

            {/* Attachments */}
            {deliverables.length > 0 && (
              <div style={{ borderRadius: 20, border: '1px solid var(--sand-border)', background: '#fff', padding: '20px 24px', marginBottom: 16 }}>
                <div style={{ fontSize: 17, letterSpacing: '-.02em', fontWeight: 700, color: '#000', marginBottom: 12 }}>Attachments</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {deliverables.map((d: any) => (
                    <a key={d.id} href={d.url} target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 12, background: 'rgba(0,0,0,0.03)', border: '1px solid rgba(0,0,0,0.06)', textDecoration: 'none', color: '#000', fontSize: 13, fontWeight: 500 }}>
                      <span style={{ fontSize: 16 }}>{d.type === 'file' ? <Paperclip size={16} /> : <Link2 size={16} />}</span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name || d.url}</span>
                        <AttachmentMeta d={d} />
                      </span>
                      <span style={{ fontSize: 11, color: '#5a5a5a' }}>↗</span>
                    </a>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* ── Comments tab (read-only) ── */}
        {tab === 'comments' && (
          <div style={{ borderRadius: 20, border: '1px solid var(--sand-border)', background: '#fff', padding: '20px 24px' }}>
            {comments.filter(c => !c.parent_id).length > 0 ? comments.filter(c => !c.parent_id).map((c: any) => (
              <div key={c.id} style={{ marginBottom: 14 }}>
                <div style={{ display: 'flex', gap: 10 }}>
                  <Avatar name={c.user_name || '?'} color={c.avatar_color} size={28} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12 }}><strong style={{ color: '#000' }}>{c.user_name}</strong> <span style={{ color: '#5a5a5a', fontSize: 11, marginLeft: 4 }}>{fmtTs(c.created_at)}</span></div>
                    <div style={{ fontSize: 13, color: '#000', marginTop: 2, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{linkify(c.comment || '')}</div>
                  </div>
                </div>
                {comments.filter(r => r.parent_id === c.id).map((r: any) => (
                  <div key={r.id} style={{ display: 'flex', gap: 8, marginLeft: 38, marginTop: 8, paddingLeft: 10, borderLeft: '2px solid rgba(0,0,0,0.08)' }}>
                    <Avatar name={r.user_name || '?'} color={r.avatar_color} size={22} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12 }}><strong style={{ color: '#000' }}>{r.user_name}</strong> <span style={{ color: '#5a5a5a', fontSize: 11, marginLeft: 4 }}>{fmtTs(r.created_at)}</span></div>
                      <div style={{ fontSize: 12, color: '#000', marginTop: 2, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{linkify(r.comment || '')}</div>
                    </div>
                  </div>
                ))}
              </div>
            )) : (
              <div style={{ fontSize: 13, color: '#5a5a5a', fontStyle: 'italic' }}>No comments yet.</div>
            )}
          </div>
        )}

        {/* ── Activity Log tab ── */}
        {tab === 'activity' && (
          <div style={{ borderRadius: 20, border: '1px solid var(--sand-border)', background: '#fff', padding: '20px 24px' }}>
            {activityLog.length > 0 ? activityLog.map((entry: any, i: number) => {
              const isDanger = entry.action?.includes('declined') || entry.action?.includes('reject');
              return (
                <div key={i} style={{ fontSize: 12, padding: '10px 12px', borderRadius: 8, background: isDanger ? 'rgba(198,40,40,0.06)' : 'rgba(31,122,77,0.06)', border: `1px solid ${isDanger ? 'rgba(198,40,40,0.18)' : 'rgba(31,122,77,0.18)'}`, marginBottom: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span><strong style={{ color: '#000' }}>{entry.actor_name}</strong> · <span style={{ color: '#5a5a5a' }}>{ACTION_LABELS[entry.action] || entry.action}</span></span>
                    <span style={{ fontSize: 11, color: '#5a5a5a', whiteSpace: 'nowrap' }}>{fmtTs(entry.created_at)}</span>
                  </div>
                  {entry.comment && <div style={{ fontSize: 12, color: '#5a5a5a', fontStyle: 'italic', marginTop: 3 }}>"{entry.comment}"</div>}
                </div>
              );
            }) : (
              <div style={{ fontSize: 13, color: '#5a5a5a', fontStyle: 'italic' }}>
                {task.ticket_type_id ? 'No workflow history yet.' : 'Activity log is available for XLR8 workflow tickets only.'}
              </div>
            )}
          </div>
        )}

        <div style={{ textAlign: 'center', fontSize: 12, color: '#5a5a5a', marginTop: 32 }}>
          This is a live ticket link — it always reflects the latest status.
        </div>
      </div>
    </div>
  );
}

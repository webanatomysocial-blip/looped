import HaltBar, { canHalt } from './HaltBar';
import BackKindChoice, { BackKind, NEW_BACK } from './BackKindChoice';
<title>TaskViewDrawer</title>
import { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, formatDistanceToNow } from 'date-fns';
import { Paperclip, Link2, ExternalLink, Trash2, CornerDownRight, Pencil, X, Check } from 'lucide-react';
import XLR8StageFlow, { fmtSec } from './XLR8StageFlow';
import MentionField, { renderMentions, Person } from './MentionField';
import { tasksApi, xlr8Api, calendarApi } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { fmtDate, fmtDateTime } from '../../utils/date';
import { DelaySummary } from './StagePlan';
import { MiniAvatar } from './Avatar';
import TaskApprovalSection from '../approvals/TaskApprovalSection';
import { taskStage, reworkFromLog, TASK_STAGE_LABELS, TASK_STAGE_BADGE } from '../../utils/taskStatus';

const URL_RE = /(https?:\/\/[^\s]+)/g;
function linkifyText(text: string) {
  const parts = text.split(URL_RE);
  return parts.map((p, i) =>
    URL_RE.test(p)
      ? <a key={i} href={p} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--blue, #2563eb)', textDecoration: 'underline', wordBreak: 'break-all' }}>{p}</a>
      : p
  );
}

interface Props {
  taskId: number;
  onClose: () => void;
  // Show the task's approval (Start Review, Review…) at the top of Info — Tasks page only
  showApproval?: boolean;
  // Called after an approval action so the page behind can refresh
  onChanged?: () => void;
}

const ACTION_LABELS: Record<string, string> = {
  created: 'Created', assigned: 'Assigned to employee', employee_accepted: 'Accepted',
  employee_declined: 'Declined', halt_requested: 'Asked to halt', halted: 'Halted', halt_declined: 'Halt turned down', resumed: 'Resumed', work_done: 'Marked done',
  manager_approved: 'Manager approved', manager_declined: 'Returned to employee', sent_back: 'Sent back to an earlier stage',
  next_stage: 'Moved to next stage', sent_to_admin: 'Sent to admin',
  admin_approved: 'Admin approved', admin_declined: 'Admin returned to employee', admin_skip_client: 'Completed (client skipped)',
  admin_skipped: 'Admin skipped', client_approved: 'Client approved', completed: 'Completed',
};


// A work stage's holder can send the ticket back to an earlier stage (e.g. what they received isn't ready)
function WorkSendBack({ task, onDone }: { task: any; onDone: () => void }) {
  const [back, setBack] = useState<{ idx: number; name: string; assignee: string | null }[] | null>(null);
  const [target, setTarget] = useState<number | null>(null); const [comment, setComment] = useState(''); const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<BackKind>(NEW_BACK);
  if (!((task.xlr8_stage_idx ?? 0) > 0)) return null;
  const open = async () => { try { const r = await xlr8Api.returnStages(task.id); setBack(r.data); setTarget(r.data.length ? r.data[r.data.length - 1].idx : null); } catch { setBack([]); } };
  const send = async () => {
    if (!comment.trim()) { alert('Please say what needs to change'); return; }
    setBusy(true);
    try { await xlr8Api.sendBack(task.id, comment, target, kind); setBack(null); setComment(''); onDone(); }
    catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); } finally { setBusy(false); }
  };
  const btn = { padding: '7px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' } as const;
  return (<>
    <button disabled={busy} style={{ ...btn, border: '1.5px solid rgba(220,38,38,0.4)', background: 'rgba(220,38,38,0.06)', color: '#b91c1c' }} onClick={() => (back ? setBack(null) : open())}>Send back</button>
    {back && (
      <div style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
        {back.length > 0 ? <select className="form-input" value={target ?? ''} onChange={(e) => setTarget(e.target.value === '' ? null : Number(e.target.value))}>
          {back.map((b) => <option key={b.idx} value={b.idx}>Back to stage {b.idx + 1}: {b.name}{b.assignee ? ` (${b.assignee})` : ''}</option>)}
        </select> : <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>It goes back to the previous stage.</span>}
        <BackKindChoice value={kind} onChange={setKind} />
        <textarea className="form-input" rows={2} placeholder="What needs to change? (required)" value={comment} onChange={(e) => setComment(e.target.value)} />
        <div><button disabled={busy} style={{ ...btn, border: 'none', background: '#b91c1c', color: '#fff' }} onClick={send}>Send back with this note</button></div>
      </div>
    )}
  </>);
}

// Whose turn it is at a review stage: the stage's own reviewer (manager or designated employee), another manager or
// an admin at a manager review; an admin at an admin review. The server checks the same rules on every action.
function ReviewPanel({ task, me, onDone }: { task: any; me: any; onDone: () => void }) {
  const [busy, setBusy] = useState(false); const [back, setBack] = useState<{ idx: number; name: string; assignee: string | null }[] | null>(null);
  const [comment, setComment] = useState(''); const [target, setTarget] = useState<number | null>(null); const [kind, setKind] = useState<BackKind>(NEW_BACK);
  const stageIdx = task.xlr8_stage_idx ?? 0;
  const mgrReview = task.xlr8_status === 'pending_manager' && (task.xlr8_assignee_id ? task.xlr8_assignee_id === me.id || me.role === 'admin' : ['admin', 'manager'].includes(me.role));
  const adminReview = task.xlr8_status === 'pending_admin' && me.role === 'admin';
  if (!mgrReview && !adminReview) return null;
  const running = (task.stage_assignees ?? []).some((a: any) => a.user_id === me.id && a.stage_idx === stageIdx && Number(a.is_active));
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); onDone(); } catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); } finally { setBusy(false); } };
  const openBack = async () => { try { const r = await xlr8Api.returnStages(task.id); setBack(r.data); setTarget(r.data.length ? r.data[r.data.length - 1].idx : null); } catch { setBack([]); } };
  const sendBack = () => {
    if (!comment.trim()) { alert('Please say what needs to change'); return; }
    run(async () => { if (adminReview) await xlr8Api.adminDecline(task.id, comment, target, kind); else await xlr8Api.reviewTicket(task.id, 'decline', comment, undefined, target, kind); setBack(null); setComment(''); });
  };
  const btn = { padding: '7px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' } as const;
  return (
    <div style={{ background: 'rgba(74,144,226,0.07)', border: '1.5px solid rgba(74,144,226,0.35)', borderRadius: 10, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>{adminReview ? 'Admin review' : 'Your review'}: check the work, then approve or send it back</span>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button disabled={busy} style={{ ...btn, border: '1px solid rgba(0,0,0,0.15)', background: '#fff' }} onClick={() => run(() => tasksApi.timer(task.id, running ? 'pause' : 'start'))}>{running ? '⏸ Pause timer' : '▶ Start review timer'}</button>
          <button disabled={busy} style={{ ...btn, border: 'none', background: '#16a34a', color: '#fff' }} onClick={() => run(() => (adminReview ? xlr8Api.adminApprove(task.id) : xlr8Api.reviewTicket(task.id, 'approve')))}>Approve</button>
          <button disabled={busy} style={{ ...btn, border: '1.5px solid rgba(220,38,38,0.4)', background: 'rgba(220,38,38,0.06)', color: '#b91c1c' }} onClick={() => (back ? setBack(null) : openBack())}>Send back</button>
        </div>
      </div>
      {back && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {back.length > 0 && <select className="form-input" value={target ?? ''} onChange={(e) => setTarget(e.target.value === '' ? null : Number(e.target.value))}>
            {back.map((b) => <option key={b.idx} value={b.idx}>Back to stage {b.idx + 1}: {b.name}{b.assignee ? ` (${b.assignee})` : ''}</option>)}
          </select>}
          <BackKindChoice value={kind} onChange={setKind} />
          <textarea className="form-input" rows={2} placeholder="What needs to change? (required)" value={comment} onChange={(e) => setComment(e.target.value)} />
          <div><button disabled={busy} style={{ ...btn, border: 'none', background: '#b91c1c', color: '#fff' }} onClick={sendBack}>Send back with this note</button></div>
        </div>
      )}
    </div>
  );
}

export default function TaskViewDrawer({ taskId: openedId, onClose, showApproval = false, onChanged }: Props) {
  // A recurring task's "Days" chips switch the drawer to another day's copy
  const [taskId, setTaskId] = useState(openedId);
  useEffect(() => { setTaskId(openedId); }, [openedId]);
  const { user } = useAuth();
  const navigate = useNavigate();
  const [task, setTask] = useState<any>(null);
  // Bumped after an approval action to reload the task (status, stage flow)
  const [reloadKey, setReloadKey] = useState(0);
  const [haltOpen, setHaltOpen] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [log, setLog]   = useState<any[]>([]);
  const [deliverables, setDeliverables] = useState<any[]>([]);
  const [linkInput, setLinkInput] = useState('');
  const [uploading, setUploading] = useState(false);
  const [tab, setTab]   = useState<'info' | 'activity' | 'comments'>('info');
  const [loading, setLoading] = useState(true);
  const [linkCopied, setLinkCopied] = useState(false);
  const [drawerElapsed, setDrawerElapsed] = useState(0);
  const [comments, setComments] = useState<any[]>([]);
  const [commentText, setCommentText] = useState('');
  const [mentionPeople, setMentionPeople] = useState<Person[]>([]);
  useEffect(() => { tasksApi.mentionable(taskId).then((r) => setMentionPeople(r.data)).catch(() => setMentionPeople([])); }, [taskId]);
  const [submittingComment, setSubmittingComment] = useState(false);
  const [replyingTo, setReplyingTo] = useState<number | null>(null);
  const [replyText, setReplyText] = useState('');
  const [editingComment, setEditingComment] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const replyInputRef = useRef<HTMLInputElement>(null);

  const handleCopyLink = async () => {
    try {
      const r = await tasksApi.getShareToken(taskId);
      const url = `${window.location.origin}/share/task/${r.data.token}`;
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch {}
  };

  const addLink = async () => {
    const url = linkInput.trim();
    if (!url) return;
    try {
      const r = await tasksApi.addDeliverableLink(taskId, url);
      setDeliverables(prev => [...prev, r.data]);
      setLinkInput('');
    } catch {}
  };

  const addFile = async (file: File) => {
    setUploading(true);
    try {
      const r = await tasksApi.addDeliverableFile(taskId, file);
      setDeliverables(prev => [...prev, r.data]);
    } catch {} finally { setUploading(false); }
  };

  const removeDeliverable = async (id: number) => {
    try {
      await tasksApi.deleteDeliverable(taskId, id);
      setDeliverables(prev => prev.filter(d => d.id !== id));
    } catch {}
  };

  useEffect(() => {
    setLoading(true);
    setTask(null);
    setLog([]);
    setDeliverables([]);
    setComments([]);
    setCommentText('');
    setReplyingTo(null);
    setEditingComment(null);
    setTab('info'); setHaltOpen(false);
    tasksApi.get(taskId)
      .then(r => {
        setTask(r.data);
        if (r.data.ticket_type_id) {
          xlr8Api.getTicketLog(taskId).then(lr => setLog(lr.data)).catch(() => {});
        }
        tasksApi.getDeliverables(taskId).then(dr => setDeliverables(dr.data || [])).catch(() => {});
        tasksApi.getComments(taskId).then(cr => setComments(cr.data || [])).catch(() => {});
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [taskId]);

  // After an approval action: refresh in place (no reset), so the approval section and its popups stay
  useEffect(() => {
    if (!reloadKey) return;
    tasksApi.get(taskId).then(r => {
      setTask(r.data);
      if (r.data.ticket_type_id) xlr8Api.getTicketLog(taskId).then(lr => setLog(lr.data)).catch(() => {});
    }).catch(() => {});
    tasksApi.getDeliverables(taskId).then(dr => setDeliverables(dr.data || [])).catch(() => {});
  }, [reloadKey]);

  // Tick elapsed seconds so live-running stage tracked time stays accurate
  useEffect(() => {
    setDrawerElapsed(0);
    const id = setInterval(() => setDrawerElapsed(e => e + 1), 1000);
    return () => clearInterval(id);
  }, [taskId]);

  return (
    <div className="drawer-overlay">
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="drawer-panel">
        {/* Header */}
        <div className="drawer-header">
          <div className="drawer-header__label">
            {task?.project_name}{task?.client_name ? ` · ${task.client_name}` : ''}
          </div>
          <div className="drawer-header__row" style={{ alignItems: 'center', gap: 8 }}>
            <span className="drawer-header__title" style={{ flex: 1 }}>{task?.title ?? '…'}</span>
            {(task as any)?.recurring_task_id && (user?.role === 'admin' || user?.role === 'manager' || task?.created_by === user?.id) && (
              <button
                type="button"
                onClick={async () => {
                  if (await calendarApi.stopRecurring((task as any).recurring_task_id)) {
                    onClose();
                    onChanged?.();
                  }
                }}
                style={{ fontSize: 11, fontWeight: 700, padding: '4px 10px', borderRadius: 8, border: '1px solid #ef4444', background: '#fef2f2', color: '#dc2626', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                title="Stop this recurring ticket"
              >
                Stop recurring
              </button>
            )}
            {canHalt(task, user?.role) && !haltOpen && (
              <button type="button" onClick={() => { setTab('info'); setHaltOpen(true); }} title="Pause this ticket; a manager reviews the request"
                style={{ fontSize: 12, fontWeight: 800, padding: '6px 14px', borderRadius: 8, border: 'none', background: '#dc2626', color: '#fff', cursor: 'pointer', boxShadow: '0 1px 3px rgba(220,38,38,0.4)', whiteSpace: 'nowrap' }}>⏸ Halt ticket</button>
            )}
            {/* Admins edit any ticket: opens the full edit form on the Tasks page */}
            {user?.role === 'admin' && task && !task.recurring_task_id && (
              <button type="button" className="drawer-close" title="Edit ticket" aria-label="Edit ticket"
                onClick={() => { onClose(); navigate('/tasks', { state: { reassignTaskId: task.id } }); }}><Pencil size={14} /></button>
            )}
            <button type="button" className="drawer-close" onClick={onClose}>×</button>
          </div>
          {task && (
            <div style={{ display: 'flex', marginTop: 14, gap: 0, borderBottom: '1.5px solid var(--bg-sand)', marginBottom: -18 }}>
              {([['info','Info'], ['comments', `Comments${comments.length ? ` (${comments.length})` : ''}`], ['activity','Activity Log']] as const).map(([t, label]) => (
                <button key={t} type="button" onClick={() => setTab(t as any)} style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  padding: '6px 14px 10px',
                  fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em',
                  color: tab === t ? 'var(--ink)' : 'var(--ink-muted)',
                  borderBottom: tab === t ? '2px solid var(--ink)' : '2px solid transparent',
                  marginBottom: -1.5, whiteSpace: 'nowrap',
                }}>
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="drawer-body" style={{ overflowY: 'auto' }}>
          {loading && <div style={{ fontSize: 13, color: 'var(--ink-muted)', padding: '20px 0' }}>Loading…</div>}

          {task && tab === 'info' && <HaltBar task={task} role={user?.role} open={haltOpen} setOpen={setHaltOpen} onDone={() => { setReloadKey((k) => k + 1); onChanged?.(); }} />}
          {task && tab === 'info' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {/* A ticket under review has the clearer "Your review" panel below; showing both doubled the buttons */}
              {showApproval && !(task.ticket_type_id && ['pending_manager', 'pending_admin'].includes(task.xlr8_status)) && (
                <TaskApprovalSection taskId={taskId} onChanged={() => { setReloadKey(k => k + 1); onChanged?.(); }} />
              )}
              {/* The viewer still has to accept this: the stage flow below says "Awaiting acceptance", so the action is here */}
              {(() => {
                if (!user || !['employee', 'manager'].includes(user.role)) return null;
                if (['pending_approval', 'draft', 'completed', 'cancelled'].includes(task.status)) return null;
                // A review stage the ticket has already reached needs no acceptance: the review itself (Approve / Send back) is the action
                const inReview = (a: any) => task.xlr8_status === 'completed' || task.created_by === user.id || Number(a.stage_idx ?? 0) < Number(task.xlr8_stage_idx ?? 0) || (['pending_manager', 'pending_admin'].includes(task.xlr8_status) && Number(a.stage_idx ?? 0) <= Number(task.xlr8_stage_idx ?? 0));
                const mine = (task.stage_assignees ?? task.assignees ?? []).filter((a: any) => a.user_id === user.id && !Number(a.skipped) && (a.acceptance_status === 'pending' || a.acceptance_status == null) && !inReview(a));
                if (!mine.length) return null;
                const ticket = !!task.ticket_type_id;
                const holder = ticket && task.xlr8_status === 'pending_assignee' && task.xlr8_assignee_id === user.id;
                const act = async (accept: boolean) => {
                  setAccepting(true);
                  try {
                    if (!ticket) await tasksApi.accept(taskId, accept ? 'accept' : 'decline');
                    else if (accept) await (task.xlr8_status === 'pending_assignee' ? xlr8Api.employeeAccept(taskId) : xlr8Api.stagePreAccept(taskId));
                    else await (holder ? xlr8Api.employeeDecline(taskId) : xlr8Api.stagePreDecline(taskId));
                    setReloadKey(k => k + 1); onChanged?.();
                  } catch (e: any) { alert(e?.response?.data?.error || `Could not ${accept ? 'accept' : 'decline'}`); }
                  finally { setAccepting(false); }
                };
                return (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', background: 'rgba(245,158,11,0.08)', border: '1.5px solid rgba(245,158,11,0.4)', borderRadius: 10, padding: '12px 14px' }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>This {ticket ? 'ticket' : 'task'} is waiting for your acceptance</span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="cap-accept-btn cap-accept-btn--yes" disabled={accepting} onClick={() => act(true)}>Accept</button>
                      <button className="cap-accept-btn cap-accept-btn--no" disabled={accepting} onClick={() => act(false)}>Decline</button>
                    </div>
                  </div>
                );
              })()}
              {/* Review stage: the reviewer's timer, approve and send back, right here (they were only on other pages) */}
              {user && task.ticket_type_id && <ReviewPanel task={task} me={user} onDone={() => { setReloadKey(k => k + 1); onChanged?.(); }} />}
              {/* Done after 6 pm: waits for 9 am, unless the next stage's person takes it now */}
              {user && task.ticket_type_id && task.xlr8_status === 'held' && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', background: 'rgba(99,102,241,0.07)', border: '1.5px solid rgba(99,102,241,0.3)', borderRadius: 10, padding: '12px 14px' }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>
                    The previous stage was finished after 6 pm. It goes to the next stage at {fmtDateTime(task.xlr8_hold_until)}
                    {(task.held_next_user_ids ?? []).includes(user.id) ? ', or you can take it up now.' : '.'}
                  </span>
                  {((task.held_next_user_ids ?? []).includes(user.id) || ['manager', 'admin'].includes(user.role)) && (
                    <button disabled={accepting} style={{ padding: '7px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', border: 'none', background: '#4f46e5', color: '#fff' }}
                      onClick={async () => {
                        setAccepting(true);
                        try { await xlr8Api.takeNow(task.id); setReloadKey(k => k + 1); onChanged?.(); }
                        catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); }
                        finally { setAccepting(false); }
                      }}>{(task.held_next_user_ids ?? []).includes(user.id) ? 'Take it now' : 'Hand it over now'}</button>
                  )}
                </div>
              )}
              {/* Working stage: its assignee finishes it here to send it to the next stage (same rule as the server) */}
              {user && task.ticket_type_id && task.xlr8_status === 'in_progress' && task.xlr8_assignee_id === user.id && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', background: 'rgba(34,197,94,0.07)', border: '1.5px solid rgba(34,197,94,0.35)', borderRadius: 10, padding: '12px 14px' }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>Your stage: finish it to send it on, or send it back if what you received isn't ready</span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <WorkSendBack task={task} onDone={() => { setReloadKey(k => k + 1); onChanged?.(); }} />
                  <button disabled={accepting} style={{ padding: '7px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', border: 'none', background: '#16a34a', color: '#fff' }}
                    onClick={async () => {
                      if (!confirm('Mark your stage as done and send it to the next stage?')) return;
                      setAccepting(true);
                      try { await xlr8Api.markDone(task.id); setReloadKey(k => k + 1); onChanged?.(); }
                      catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); }
                      finally { setAccepting(false); }
                    }}>Mark as done</button>
                  </div>
                </div>
              )}
              {/* Recurring copy: its assignee (or creator) finishes it here too, timer or not */}
              {user && task.recurring_task_id && !task.ticket_type_id && task.status !== 'completed'
                && (task.assigned_to === user.id || task.created_by === user.id || (task.assignees ?? []).some((a: any) => a.user_id === user.id)) && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', background: 'rgba(34,197,94,0.07)', border: '1.5px solid rgba(34,197,94,0.35)', borderRadius: 10, padding: '12px 14px' }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>Today's recurring task: mark it done when you've finished</span>
                  <button disabled={accepting} style={{ padding: '7px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', border: 'none', background: '#16a34a', color: '#fff' }}
                    onClick={async () => {
                      setAccepting(true);
                      try { await tasksApi.timer(task.id, 'done'); setReloadKey(k => k + 1); onChanged?.(); }
                      catch (e: any) { alert(e?.response?.data?.error || "Couldn't mark this as done"); }
                      finally { setAccepting(false); }
                    }}>Mark as done</button>
                </div>
              )}
              {/* Meta */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                {[
                  { label: 'Ticket Key', value: (() => {
                    const mon = task.created_at ? (() => { const s = String(task.created_at); const iso = s.includes('T') || s.includes('Z') || s.includes('+') ? s : s.replace(' ', 'T') + 'Z'; return new Date(Number(s) || iso).toLocaleString('en-US', { month: 'short' }).toUpperCase(); })() : '';
                    const proj = (task.project_name || '').replace(/\s+/g, '').toUpperCase().slice(0, 8);
                    return (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{proj}-{task.id}-{mon}</span>
                        <button onClick={handleCopyLink} style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 99, border: '1px solid var(--border, #e5e5e5)', background: linkCopied ? 'rgba(34,197,94,0.1)' : 'transparent', color: linkCopied ? '#15803d' : 'var(--ink-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, transition: 'all 0.15s', fontFamily: 'inherit' }}>
                          {linkCopied ? '✓ Copied' : 'Copy link'}
                        </button>
                      </div>
                    );
                  })() },
                  { label: 'Status', value: (() => { const st = taskStage({ ...task, in_rework: task.ticket_type_id ? reworkFromLog(log) : false }); return <span className={`badge badge--${TASK_STAGE_BADGE[st]}`}>{TASK_STAGE_LABELS[st]}</span>; })() },
                  { label: 'Due Date', value: task.due_date ? format(new Date(task.due_date + 'T00:00:00'), 'dd-MM-yyyy') : '—' },
                  { label: 'Created by', value: task.created_by_name || '—' },
                ].map(({ label, value }) => (
                  <div key={label}>
                    <div className="drawer-info-label">{label}</div>
                    <div style={{ fontSize: 13, color: 'var(--ink)', marginTop: 2 }}>{value}</div>
                  </div>
                ))}
              </div>

              {/* Approval request: who it's waiting on, or why it was sent back */}
              {(() => {
                const podLabel = (p: string) => p === 'pod1' ? 'Pod 1' : p === 'pod2' ? 'Pod 2' : p;
                let waiting: string[] = [];
                try { waiting = task.crosspod_pods ? JSON.parse(task.crosspod_pods) : []; } catch { waiting = []; }
                let reasons: { pod: string; text: string }[] = [];
                try { reasons = task.crosspod_reasons ? JSON.parse(task.crosspod_reasons) : []; } catch { reasons = []; }
                if (waiting.length && task.status === 'pending_approval') return (
                  <div style={{ marginTop: 16, fontSize: 12, color: '#92400e', background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: 8, padding: '10px 12px' }}>
                    <div><strong>Waiting for approval</strong> from the {waiting.map(podLabel).join(' & ')} manager. Nothing starts and assignees aren't notified until it's approved.</div>
                    {reasons.length > 0 && (
                      <ul style={{ margin: '8px 0 0', paddingLeft: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {reasons.map((r, i) => {
                          const pending = waiting.includes(r.pod);
                          const mine = user?.role === 'manager' && user?.pod === r.pod;
                          return (
                            <li key={i} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: pending ? '#92400e' : 'var(--ink-muted)' }}>
                              <span style={{ flexShrink: 0, fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 99, marginTop: 1, background: mine && pending ? '#b45309' : pending ? 'rgba(180,83,9,0.15)' : 'rgba(22,163,74,0.12)', color: mine && pending ? '#fff' : pending ? '#b45309' : 'var(--green)' }}>
                                {mine && pending ? 'Your approval' : pending ? `${podLabel(r.pod)} manager` : `✓ ${podLabel(r.pod)} approved`}
                              </span>
                              <span style={{ textDecoration: pending ? 'none' : 'line-through' }}>{r.text}</span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
                if (task.crosspod_note && task.status === 'draft') return (
                  <div style={{ marginTop: 16, fontSize: 12, color: 'var(--red)', background: 'rgba(220,38,38,0.06)', border: '1px solid rgba(220,38,38,0.25)', borderRadius: 8, padding: '10px 12px' }}>
                    <strong>Request rejected</strong> — {task.crosspod_note}
                    {task.created_by === user?.id && <div style={{ color: 'var(--ink-muted)', marginTop: 4 }}>Use <strong>Edit &amp; resend</strong> on this ticket in the Tickets list to fix it and send it again.</div>}
                  </div>
                );
                return null;
              })()}

              {/* Manager approve/reject for pending_approval tasks — only someone who can decide sees the buttons */}
              {task.status === 'pending_approval' && (user?.role === 'admin' || (user?.role === 'manager' && (() => {
                try { return !task.crosspod_pods || (JSON.parse(task.crosspod_pods) as string[]).includes(user?.pod ?? ''); } catch { return true; }
              })())) && (
                <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
                  <button
                    onClick={async () => { try { await tasksApi.managerApprove(taskId, 'approve'); } catch (e: any) { alert(e.response?.data?.error || 'Could not approve'); } const r = await tasksApi.get(taskId); setTask(r.data); }}
                    style={{ flex: 1, padding: '9px 0', borderRadius: 8, border: 'none', background: 'var(--green)', color: '#fff', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}
                  >✓ Approve Ticket</button>
                  <button
                    onClick={async () => {
                      let comment: string | undefined;
                      { const c = window.prompt('Reason for rejecting (sent to the creator):'); if (c === null) return; comment = c; }
                      try { await tasksApi.managerApprove(taskId, 'reject', comment); } catch (e: any) { alert(e.response?.data?.error || 'Could not reject'); }
                      const r = await tasksApi.get(taskId); setTask(r.data);
                    }}
                    style={{ flex: 1, padding: '9px 0', borderRadius: 8, border: '1.5px solid var(--red)', background: 'transparent', color: 'var(--red)', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}
                  >✕ Reject</button>
                </div>
              )}

              {/* Description */}
              {Array.isArray(task.recurring_days) && task.recurring_days.length > 1 && (
                <div>
                  <div className="drawer-info-label">Days</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                    {task.recurring_days.map((d: any) => {
                      const on = Number(d.id) === Number(taskId);
                      const done = d.status === 'completed';
                      return (
                        <button key={d.id} type="button" onClick={() => setTaskId(Number(d.id))} aria-current={on ? 'true' : undefined}
                          title={done ? 'Completed' : d.status === 'overdue' ? 'Overdue' : 'Open'}
                          style={{ fontSize: 12, fontWeight: 600, padding: '4px 10px', borderRadius: 99, cursor: 'pointer',
                            border: `1px solid ${on ? 'var(--ink)' : 'var(--sand-border)'}`, background: on ? 'var(--ink)' : '#fff',
                            color: on ? '#fff' : done ? '#257a50' : 'var(--ink)' }}>
                          {fmtDate(String(d.recurrence_date).slice(0, 10))}{done ? ' · done' : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div>
                <div className="drawer-info-label">Description</div>
                {task.description
                  ? <div style={{ fontSize: 13, color: 'var(--ink)', lineHeight: 1.6, whiteSpace: 'pre-wrap', background: 'rgba(0,0,0,0.03)', borderRadius: 8, padding: '12px 14px', marginTop: 6 }}>{linkifyText(task.description)}</div>
                  : <div style={{ fontSize: 13, color: 'var(--ink-muted)', fontStyle: 'italic', marginTop: 4 }}>No description provided.</div>
                }
              </div>

              {/* Attachments — always visible for XLR8 tasks */}
              {task.ticket_type_id && (
                <div style={{ marginBottom: 20 }}>
                  <div className="drawer-info-label" style={{ marginBottom: 8 }}>Attachments</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {deliverables.length === 0 && (
                      <div style={{ fontSize: 12, color: 'var(--ink-muted)', fontStyle: 'italic', padding: '6px 0' }}>No attachments yet</div>
                    )}
                    {deliverables.map((d: any) => (
                      <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border)' }}>
                        {d.type === 'file' ? <Paperclip size={13} color="var(--ink-muted)" /> : <Link2 size={13} color="var(--ink-muted)" />}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <a href={d.url} target="_blank" rel="noopener noreferrer" style={{ display: 'block', fontSize: 12, color: 'var(--ink)', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</a>
                          {(d.uploader_name || d.stage_name) && (
                            <div style={{ fontSize: 10, color: 'var(--ink-muted)', marginTop: 2 }}>
                              {d.uploader_name && <>Added by <strong style={{ fontWeight: 600 }}>{d.uploader_name}</strong></>}
                              {d.stage_name && <span style={{ marginLeft: 6, padding: '1px 6px', borderRadius: 4, background: 'rgba(99,102,241,0.1)', color: '#4f46e5', fontWeight: 600 }}>{d.stage_name}</span>}
                            </div>
                          )}
                        </div>
                        <ExternalLink size={11} color="var(--ink-muted)" style={{ flexShrink: 0 }} />
                        <button onClick={() => removeDeliverable(d.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, flexShrink: 0 }}>
                          <Trash2 size={11} color="#ef4444" />
                        </button>
                      </div>
                    ))}
                    <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                      <input
                        value={linkInput}
                        onChange={e => setLinkInput(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') addLink(); }}
                        placeholder="Paste link (Drive, Figma, URL…)"
                        style={{ flex: 1, padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border)', fontSize: 12, background: 'var(--surface)', color: 'var(--ink)', outline: 'none' }}
                      />
                      <button onClick={addLink} style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap', color: 'var(--ink)' }}>+ Link</button>
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12, color: 'var(--ink-muted)', padding: '7px 12px', border: '1.5px dashed var(--border)', borderRadius: 8, justifyContent: 'center' }}>
                      <Paperclip size={13} />
                      {uploading ? 'Uploading…' : 'Upload a file'}
                      <input type="file" style={{ display: 'none' }} disabled={uploading}
                        onChange={async e => { const f = e.target.files?.[0]; if (f) await addFile(f); e.target.value = ''; }}
                      />
                    </label>
                  </div>
                </div>
              )}

              {/* XLR8 Stage Tracker */}
              {task.ticket_type_id && task.xlr8_stages?.length > 0 && (
                <div>
                  <div className="drawer-info-label" style={{ marginBottom: 12 }}>Stage Flow</div>
                  <XLR8StageFlow task={task} log={log} drawerElapsed={drawerElapsed}
                    onSkip={user && (task.created_by === user.id || ['manager', 'admin'].includes(user.role)) ? async (k, v) => {
                      try { await xlr8Api.setFinalSkips(task.id, { [k]: v }); setReloadKey(r => r + 1); onChanged?.(); }
                      catch (e: any) { alert(e.response?.data?.error || 'Could not change this'); }
                    } : undefined} />
                  <DelaySummary s={task.delay_summary} />
                </div>
              )}

              {/* Non-XLR8: assigned to */}
              {!task.ticket_type_id && (
                <div>
                  <div className="drawer-info-label">Assigned to</div>
                  <div style={{ fontSize: 13, color: 'var(--ink)', marginTop: 2 }}>
                    {task.assignees?.length > 0 ? task.assignees.map((a: any) => a.name).join(', ') : task.assigned_name || '—'}
                  </div>
                </div>
              )}

              {/* Attachments (non-XLR8 tasks) */}
              {!task.ticket_type_id && (
                <div>
                  <div className="drawer-info-label" style={{ marginBottom: 8 }}>Attachments</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {deliverables.length === 0 && <div style={{ fontSize: 12, color: 'var(--ink-muted)', fontStyle: 'italic' }}>No attachments yet</div>}
                    {deliverables.map((d: any) => (
                      <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border)' }}>
                        {d.type === 'file' ? <Paperclip size={13} color="var(--ink-muted)" /> : <Link2 size={13} color="var(--ink-muted)" />}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <a href={d.url} target="_blank" rel="noopener noreferrer" style={{ display: 'block', fontSize: 12, color: 'var(--ink)', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</a>
                          {(d.uploader_name || d.stage_name) && (
                            <div style={{ fontSize: 10, color: 'var(--ink-muted)', marginTop: 2 }}>
                              {d.uploader_name && <>Added by <strong style={{ fontWeight: 600 }}>{d.uploader_name}</strong></>}
                              {d.stage_name && <span style={{ marginLeft: 6, padding: '1px 6px', borderRadius: 4, background: 'rgba(99,102,241,0.1)', color: '#4f46e5', fontWeight: 600 }}>{d.stage_name}</span>}
                            </div>
                          )}
                        </div>
                        <ExternalLink size={11} color="var(--ink-muted)" style={{ flexShrink: 0 }} />
                        <button onClick={() => removeDeliverable(d.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2 }}><Trash2 size={11} color="#ef4444" /></button>
                      </div>
                    ))}
                    <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                      <input value={linkInput} onChange={e => setLinkInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addLink(); }} placeholder="Paste link…" style={{ flex: 1, padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border)', fontSize: 12, background: 'var(--surface)', color: 'var(--ink)', outline: 'none' }} />
                      <button onClick={addLink} style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer', fontSize: 12, color: 'var(--ink)' }}>+ Link</button>
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12, color: 'var(--ink-muted)', padding: '7px 12px', border: '1.5px dashed var(--border)', borderRadius: 8, justifyContent: 'center' }}>
                      <Paperclip size={13} />{uploading ? 'Uploading…' : 'Upload a file'}
                      <input type="file" style={{ display: 'none' }} disabled={uploading} onChange={async e => { const f = e.target.files?.[0]; if (f) await addFile(f); e.target.value = ''; }} />
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}

          {task && tab === 'activity' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {log.length > 0 ? log.map((entry: any, i: number) => {
                const isDanger = entry.action.includes('declined') || entry.action.includes('reject');
                return (
                  <div key={i} style={{ fontSize: 12, padding: '10px 12px', borderRadius: 8, background: isDanger ? 'rgba(239,68,68,0.06)' : 'rgba(76,175,125,0.06)', border: `1px solid ${isDanger ? 'rgba(239,68,68,0.18)' : 'rgba(76,175,125,0.18)'}` }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span><strong>{entry.actor_name}</strong> · <span style={{ color: 'var(--ink-muted)' }}>{ACTION_LABELS[entry.action] || entry.action}</span></span>
                      <span style={{ fontSize: 10, color: 'var(--ink-muted)', whiteSpace: 'nowrap' }}>
                        {(() => { const s = String(entry.created_at); const iso = s.includes('T') || s.includes('Z') || s.includes('+') ? s : s.replace(' ', 'T') + 'Z'; return format(new Date(Number(s) || iso), 'dd-MM-yyyy, h:mm a'); })()}
                      </span>
                    </div>
                    {entry.comment && <div style={{ fontSize: 11, color: 'var(--ink-muted)', fontStyle: 'italic', marginTop: 3 }}>"{entry.comment}"</div>}
                    {entry.back_kind && (() => {
                      const reload = () => xlr8Api.getTicketLog(task.id).then((lr) => setLog(lr.data)).catch(() => {});
                      const act = (p: Promise<any>) => p.then(reload).catch((e: any) => alert(e?.response?.data?.error || 'Could not save'));
                      const tag = entry.back_kind === 'cancelled' ? 'Send-back cancelled' : entry.back_kind === 'new_changes' ? `New changes${entry.requested_by === 'client' ? ' · from the client' : entry.requested_by === 'internal' ? ' · from our team' : ''}` : `Rework${entry.back_reason ? ' · ' + ({ missed_requirement: 'missed a requirement', quality: 'quality', wrong_file: 'wrong file', other: 'other' } as any)[entry.back_reason] : ''}`;
                      return (
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
                          <span className="badge" style={{ fontSize: 10 }}>{tag}</span>
                          {entry.dispute_status && <span className="badge" style={{ fontSize: 10 }}>{({ pending: 'Rejected, waiting for the manager', accepted: 'Manager changed it', rejected: 'Manager kept it', acknowledged: 'Accepted' } as any)[entry.dispute_status]}</span>}
                          {entry.dispute_note && <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>"{entry.dispute_note}"</span>}
                          {entry.back_kind !== 'cancelled' && !entry.dispute_status && user?.role === 'employee' && (<>
                            <button className="btn btn-ghost btn-sm" onClick={() => act(xlr8Api.disputeBack(task.id, entry.id, '', true))}>Accept</button>
                            <button className="btn btn-ghost btn-sm" onClick={() => { const n = window.prompt(entry.back_kind === 'rework' ? 'Why reject this rework? (for example: these were new changes, not a mistake)' : 'Why reject these changes? (for example: out of scope, already done)'); if (n?.trim()) act(xlr8Api.disputeBack(task.id, entry.id, n.trim())); }}>Reject</button></>)}
                          {entry.dispute_status === 'pending' && (user?.role === 'admin' || user?.role === 'manager') && (<>
                            <button className="btn btn-ghost btn-sm" onClick={() => act(xlr8Api.decideBack(task.id, entry.id, entry.back_kind))}>Keep as {entry.back_kind === 'rework' ? 'rework' : 'new changes'}</button>
                            <button className="btn btn-ghost btn-sm" onClick={() => act(xlr8Api.decideBack(task.id, entry.id, entry.back_kind === 'rework' ? 'new_changes' : 'rework'))}>Make it {entry.back_kind === 'rework' ? 'new changes' : 'a rework'}</button>
                            <button className="btn btn-ghost btn-sm" onClick={() => { if (window.confirm('Cancel this send-back? The ticket goes back to the person who sent it.')) act(xlr8Api.decideBack(task.id, entry.id, 'cancel')); }}>Cancel send-back</button></>)}
                        </div>
                      );
                    })()}
                  </div>
                );
              }) : (
                <div style={{ fontSize: 13, color: 'var(--ink-muted)', fontStyle: 'italic' }}>
                  {task.ticket_type_id ? 'No workflow history yet.' : 'Activity log is available for XLR8 tickets only.'}
                </div>
              )}
            </div>
          )}

          {task && tab === 'comments' && (() => {
            const topLevel = comments.filter((c: any) => !c.parent_id);
            const repliesOf = (id: number) => comments.filter((c: any) => c.parent_id === id);
            const fmtTime = (ts: any) => {
              try {
                const s = String(ts);
                const iso = s.includes('T') || s.includes('Z') || s.includes('+') ? s : s.replace(' ', 'T') + 'Z';
                return formatDistanceToNow(new Date(iso), { addSuffix: true });
              } catch { return ''; }
            };
            const canEditComment = (c: any) => String(c.user_id) === String(user?.id);
            const canDeleteComment = (c: any) => String(c.user_id) === String(user?.id);

            const renderComment = (text: string) => <>{renderMentions(text, mentionPeople)}</>;

            const postComment = async (text: string, parentId?: number) => {
              if (!text.trim()) return;
              const r = await tasksApi.addComment(taskId, text.trim(), parentId);
              setComments(prev => [...prev, r.data]);
            };

            const saveEdit = async (c: any) => {
              if (!editText.trim()) return;
              await tasksApi.updateComment(taskId, c.id, editText.trim());
              setComments(prev => prev.map(x => x.id === c.id ? { ...x, comment: editText.trim() } : x));
              setEditingComment(null);
            };

            const deleteC = async (c: any) => {
              if (!confirm('Delete this comment?')) return;
              await tasksApi.deleteComment(taskId, c.id);
              setComments(prev => prev.filter(x => x.id !== c.id && x.parent_id !== c.id));
            };

            const CommentCard = ({ c, isReply = false }: { c: any; isReply?: boolean }) => (
              <div style={{ display: 'flex', gap: 10, marginBottom: isReply ? 10 : 0 }}>
                <div style={{ flexShrink: 0, paddingTop: 2 }}>
                  <MiniAvatar name={c.user_name || '?'} color={c.avatar_color || '#94a3b8'} avatarUrl={c.avatar_url} size={isReply ? 24 : 30} fontSize={isReply ? 10 : 12} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>{c.user_name}</span>
                    <span style={{ fontSize: 10, color: 'var(--ink-muted)' }}>{fmtTime(c.created_at)}</span>
                    {c.updated_at && <span style={{ fontSize: 9, color: 'var(--ink-muted)', fontStyle: 'italic' }}>edited</span>}
                  </div>
                  {editingComment === c.id ? (
                    <div style={{ marginTop: 6 }}>
                      <MentionField
                        multiline
                        people={mentionPeople}
                        value={editText}
                        onChange={setEditText}
                        autoFocus
                        rows={2}
                        style={{ width: '100%', fontSize: 12, padding: '6px 8px', borderRadius: 7, border: '1.5px solid var(--blue, #2563eb)', background: 'var(--surface)', color: 'var(--ink)', outline: 'none', resize: 'vertical', boxSizing: 'border-box' }}
                      />
                      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                        <button onClick={() => saveEdit(c)} style={{ fontSize: 11, padding: '3px 10px', borderRadius: 6, border: 'none', background: 'var(--blue, #2563eb)', color: '#fff', cursor: 'pointer', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 3 }}><Check size={11} /> Save</button>
                        <button onClick={() => setEditingComment(null)} style={{ fontSize: 11, padding: '3px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--ink-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3 }}><X size={11} /> Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <p style={{ fontSize: 13, color: 'var(--ink)', margin: '4px 0 6px', lineHeight: 1.5, wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}>{renderComment(c.comment)}</p>
                  )}
                  {editingComment !== c.id && (
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      {!isReply && (
                        <button onClick={() => { setReplyingTo(replyingTo === c.id ? null : c.id); setReplyText(''); }} style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-muted)', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, padding: 0 }}>
                          <CornerDownRight size={12} /> Reply
                        </button>
                      )}
                      {canEditComment(c) && (
                        <button onClick={() => { setEditingComment(c.id); setEditText(c.comment); setReplyingTo(null); }} style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-muted)', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, padding: 0 }}>
                          <Pencil size={11} /> Edit
                        </button>
                      )}
                      {canDeleteComment(c) && (
                        <button onClick={() => deleteC(c)} style={{ fontSize: 11, fontWeight: 600, color: '#ef4444', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, padding: 0 }}>
                          <Trash2 size={11} /> Delete
                        </button>
                      )}
                    </div>
                  )}
                  {/* Replies */}
                  {repliesOf(c.id).length > 0 && (
                    <div style={{ marginTop: 12, paddingLeft: 12, borderLeft: '2px solid var(--border, #e5e7eb)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {repliesOf(c.id).map((r: any) => <CommentCard key={r.id} c={r} isReply />)}
                    </div>
                  )}
                  {/* Reply input */}
                  {replyingTo === c.id && (
                    <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'flex-start' }}>
                      <MiniAvatar name={user?.name || '?'} color={user?.avatar_color || '#94a3b8'} size={24} fontSize={10} />
                      <div style={{ flex: 1, position: 'relative' }}>
                        <MentionField
                          people={mentionPeople}
                          ref={replyInputRef}
                          autoFocus
                          value={replyText}
                          onChange={setReplyText}
                          onKeyDown={async e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); await postComment(replyText, c.id); setReplyText(''); setReplyingTo(null); } }}
                          placeholder={`Reply to ${c.user_name?.split(' ')[0]}…`}
                          style={{ width: '100%', fontSize: 12, padding: '7px 10px', borderRadius: 7, border: '1.5px solid var(--blue, #2563eb)', background: 'var(--surface)', color: 'var(--ink)', outline: 'none', boxSizing: 'border-box' }}
                        />
                        <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                          <button onClick={async () => { await postComment(replyText, c.id); setReplyText(''); setReplyingTo(null); }} disabled={!replyText.trim()} style={{ fontSize: 11, padding: '3px 10px', borderRadius: 6, border: 'none', background: 'var(--blue, #2563eb)', color: '#fff', cursor: 'pointer', fontWeight: 700, opacity: replyText.trim() ? 1 : 0.4 }}>Reply</button>
                          <button onClick={() => setReplyingTo(null)} style={{ fontSize: 11, padding: '3px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--ink-muted)', cursor: 'pointer' }}>Cancel</button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                {/* New comment input */}
                <div style={{ display: 'flex', gap: 10, marginBottom: 20, alignItems: 'flex-start' }}>
                  <div style={{ flexShrink: 0, paddingTop: 2 }}>
                    <MiniAvatar name={user?.name || '?'} color={(user as any)?.avatar_color || '#94a3b8'} size={30} fontSize={12} />
                  </div>
                  <div style={{ flex: 1, position: 'relative' }}>
                    <MentionField
                      multiline
                      people={mentionPeople}
                      ref={commentInputRef}
                      value={commentText}
                      onChange={setCommentText}
                      onKeyDown={async e => {
                        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!commentText.trim() || submittingComment) return; setSubmittingComment(true); try { await postComment(commentText); setCommentText(''); } finally { setSubmittingComment(false); } }
                      }}
                      placeholder="Add a comment… type @ to mention someone (Enter to post)"
                      rows={2}
                      style={{ width: '100%', fontSize: 13, padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border, #e5e7eb)', background: 'var(--surface)', color: 'var(--ink)', outline: 'none', resize: 'vertical', boxSizing: 'border-box', transition: 'border-color 0.15s' }}
                      onFocus={e => { e.target.style.borderColor = 'var(--blue, #2563eb)'; }}
                      onBlur={e => { e.target.style.borderColor = 'var(--border, #e5e7eb)'; }}
                    />
                    {commentText.trim() && (
                      <div style={{ display: 'flex', gap: 6, marginTop: 6, position: 'relative', zIndex: 0 }}>
                        <button
                          onClick={async () => { if (submittingComment) return; setSubmittingComment(true); try { await postComment(commentText); setCommentText(''); } finally { setSubmittingComment(false); } }}
                          disabled={submittingComment}
                          style={{ fontSize: 12, padding: '5px 14px', borderRadius: 7, border: 'none', background: 'var(--blue, #2563eb)', color: '#fff', cursor: 'pointer', fontWeight: 700 }}
                        >{submittingComment ? 'Posting…' : 'Post'}</button>
                        <button onClick={() => setCommentText('')} style={{ fontSize: 12, padding: '5px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'transparent', color: 'var(--ink-muted)', cursor: 'pointer' }}>Cancel</button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Comment count */}
                {topLevel.length > 0 && (
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)', marginBottom: 16, paddingBottom: 10, borderBottom: '1px solid var(--border, #e5e7eb)' }}>
                    {comments.length} Comment{comments.length !== 1 ? 's' : ''}
                  </div>
                )}

                {/* Comments list */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                  {topLevel.length === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--ink-muted)', fontStyle: 'italic', textAlign: 'center', padding: '20px 0' }}>No comments yet. Be the first to comment.</div>
                  ) : (
                    topLevel.map((c: any) => <CommentCard key={c.id} c={c} />)
                  )}
                </div>
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}

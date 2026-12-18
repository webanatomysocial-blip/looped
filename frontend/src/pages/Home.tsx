import { isPastDue, isOverdue } from '../utils/taskStatus';
import { ProfileSetupBanner } from '../components/Employees/ProfileSetupPrompt';
import { useEffect, useState, useCallback, useRef } from 'react';
import { forCurrentStage } from '../components/UI/ChecklistEditor';
import { format } from 'date-fns';
import { Play, Pause, Check, CheckSquare, AlertTriangle, Clock, ArrowUpRight, XCircle, CheckCircle, X, CheckCircle2, RefreshCw, MinusCircle, Circle, StopCircle, Paperclip, Link2, Lock } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { UserX, ShieldCheck, Eye, Inbox, CornerUpLeft, Flame, ArrowUp, AlarmClock, Hourglass } from 'lucide-react';
import Layout from '../components/Layout/Layout';
import Avatar, { MiniAvatar } from '../components/UI/Avatar';
import TaskViewDrawer from '../components/UI/TaskViewDrawer';
import { ReviewAlert } from '../components/UI/ReviewAlert';
import UrgentTaskAlert from '../components/UI/UrgentTaskAlert';
import { useAuth } from '../contexts/AuthContext';
import { capacityApi, tasksApi, projectsApi, approvalsApi, xlr8Api, regularisationApi, calendarApi } from '../services/api';
import { CapacityData, CapacityTask, Project } from '../types';
import '../css/pages/Home.css';
import AttachmentMeta from '../components/UI/AttachmentMeta';
import ClockCard from '../components/UI/ClockCard';
import { MyStagePlan } from '../components/UI/StagePlan';
import TeamPulse from '../components/UI/TeamPulse';
import { fmtDate } from '../utils/date';



function fmtSeconds(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtHrs(sec: number): string {
  return (sec / 3600).toFixed(1);
}

function fmtEstimated(hours: number): string {
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

function getDeadlineInfo(due_date: string | null, due_time: string | null): { label: string; urgent: boolean; overdue: boolean } | null {
  if (!due_date) return null;
  const deadline = new Date(`${due_date}T${due_time || '23:59'}:00`);
  const now = new Date();
  const diffMs = deadline.getTime() - now.getTime();
  const diffHrs = diffMs / 3600000;
  if (diffMs < 0) return { label: 'Overdue', urgent: true, overdue: true };
  if (diffHrs < 1) return { label: `Due in ${Math.round(diffHrs * 60)}m`, urgent: true, overdue: false };
  if (diffHrs < 3) return { label: `Due in ${diffHrs.toFixed(1)}h`, urgent: true, overdue: false };
  if (diffHrs < 24) {
    const h = Math.floor(diffHrs);
    const m = Math.round((diffHrs - h) * 60);
    return { label: `Due in ${h}h${m > 0 ? ` ${m}m` : ''}`, urgent: false, overdue: false };
  }
  const dateStr = fmtDate(deadline);
  const timeStr = due_time ? ` at ${deadline.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : '';
  return { label: `Due ${dateStr}${timeStr}`, urgent: false, overdue: false };
}

// "Needs your attention": the kinds of thing that can be waiting, their label and colour
type AttnKind = 'declined' | 'approve' | 'regularise' | 'review' | 'accept' | 'returned' | 'urgent' | 'high' | 'overdue' | 'ready' | 'rejected';
const ATTN: Record<AttnKind, { label: string; tone: 'red' | 'amber' | 'blue' | 'violet' | 'green' }> = {
  declined: { label: 'Declined stage', tone: 'red' }, approve: { label: 'Permission', tone: 'amber' }, review: { label: 'Review work', tone: 'violet' },
  accept: { label: 'To accept', tone: 'blue' }, returned: { label: 'Sent back', tone: 'red' }, urgent: { label: 'Urgent', tone: 'red' },
  high: { label: 'High priority', tone: 'amber' }, overdue: { label: 'Overdue', tone: 'red' }, ready: { label: 'Ready to start', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' }, regularise: { label: 'More time', tone: 'amber' },
};
// The categories the attention card is split into, in the order they are shown
const ATTN_GROUPS: { key: string; label: string; kinds: AttnKind[] }[] = [
  // Permission (may this ticket go ahead?) and review (is the finished work good?) are different jobs: kept apart
  { key: 'approvals', label: 'Permission requests', kinds: ['approve'] },
  { key: 'reviews', label: 'Work to review', kinds: ['review'] },
  { key: 'time', label: 'More time', kinds: ['regularise'] },
  { key: 'declined', label: 'Declined stages', kinds: ['declined'] },
  { key: 'accept', label: 'To accept', kinds: ['accept', 'returned'] },
  { key: 'todo', label: 'Do now', kinds: ['urgent', 'high', 'overdue', 'ready'] },
  { key: 'updates', label: 'Updates', kinds: ['rejected'] },
];
const ATTN_SHOW = 6;
const ATTN_ICON: Record<AttnKind, typeof Eye> = {
  declined: UserX, approve: ShieldCheck, regularise: Hourglass, review: Eye, accept: Inbox, returned: CornerUpLeft,
  urgent: Flame, high: ArrowUp, overdue: AlarmClock, ready: Play, rejected: XCircle,
};

export default function Home() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<CapacityData | null>(null);
  // elapsed counts seconds since the last API fetch — added on top of the
  // already-baked tracked_seconds values so nothing is counted twice.
  const [elapsed, setElapsed] = useState(0);
  const [taskFilter, setTaskFilter] = useState<'all' | 'pending' | 'accepted' | 'overdue'>('all');
  const [toast, setToast] = useState<string | null>(null);
  const [attnGroup, setAttnGroup] = useState<string | null>(null);   // the 'Needs your attention' category tab
  const [regs, setRegs] = useState<any[]>([]);   // time-extension requests waiting for a manager / admin
  const [attnAll, setAttnAll] = useState(false);
  const [declineModal, setDeclineModal] = useState<{ task: CapacityTask } | null>(null);
  const [declineComment, setDeclineComment] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [priorityPage, setPriorityPage] = useState(1);
  const PAGE_SIZE = 5;
  const [approvedTasks, setApprovedTasks] = useState<{ id: number; task_title: string; project_name: string; final_approved_at: string }[]>([]);
  const [dismissedUrgentIds, setDismissedUrgentIds] = useState<Set<number>>(
    () => new Set(JSON.parse(localStorage.getItem('dismissed_urgent_ids') || '[]'))
  );
  const [dismissedApprovedIds, setDismissedApprovedIds] = useState<Set<number>>(
    () => new Set(JSON.parse(localStorage.getItem('dismissed_approved_ids') || '[]'))
  );
  const [dismissedRejectedIds, setDismissedRejectedIds] = useState<Set<number>>(
    () => new Set(JSON.parse(localStorage.getItem('dismissed_rejected_ids') || '[]'))
  );
  const [clockSlide, setClockSlide] = useState(0); // 0 = task list, 1 = flip clock
  const [doneConfirmTask, setDoneConfirmTask] = useState<CapacityTask | null>(null);
  const [regulariseTask, setRegulariseTask] = useState<CapacityTask | null>(null);
  const [regulariseReason, setRegulariseReason] = useState('');
  const [regulariseLoading, setRegulariseLoading] = useState(false);
  const [doneModalChecklist, setDoneModalChecklist] = useState<{ id: number; text: string; completed: boolean }[]>([]);
  const [doneDeliverables, setDoneDeliverables] = useState<{ id: number; type: string; name: string; url: string }[]>([]);
  const [doneLinkInput, setDoneLinkInput] = useState('');
  const [doneNote, setDoneNote] = useState('');   // saved as a ticket comment so the reviewer sees it
  const [doneUploading, setDoneUploading] = useState(false);
  const [viewTask, setViewTask] = useState<number | null>(null);
  const [declinedStages, setDeclinedStages] = useState<any[]>([]);
  const [reviewDeliverables, setReviewDeliverables] = useState<Record<number, { deliverables: any[]; checklist: any[] }>>({});
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const touchStartX = useRef<number | null>(null);

  // Managers see their pod's requests, admins all
  const loadRegs = () => regularisationApi.list().then((r) => setRegs((r.data as any[]).filter((x) => x.status === 'pending' && (user?.role === 'admin' || !x.pod || x.pod === user?.pod)))).catch(() => {});

  const openTaskView = (taskId: number) => {
    setViewTask(taskId);
  };

  const isCapacityRole = user?.role === 'admin' || user?.role === 'manager' || user?.role === 'employee';

  const load = useCallback(async () => {
    if (!isCapacityRole) return;
    try {
      const res = await capacityApi.daily();
      setData(res.data);
      setElapsed(0);
      if (res.data.active_task_id) setClockSlide(1);
    } catch { /* silent */ }
  }, [isCapacityRole]);

  useEffect(() => {
    load();
    const poll = setInterval(load, 30000);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    window.addEventListener('wd:new-notification', load);
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(poll); window.removeEventListener('wd:new-notification', load); document.removeEventListener('visibilitychange', onVisible); };
  }, [load]);

  useEffect(() => {
    projectsApi.list().then((r) => setProjects(r.data)).catch(() => {});
    if (user?.role === 'admin' || user?.role === 'manager') {
      capacityApi.declinedStages().then((r) => setDeclinedStages(r.data)).catch(() => {});
      loadRegs();
    }
    approvalsApi.list().then((r) => {
      const approved = (r.data as any[])
        .filter(a => a.status === 'approved')
        .sort((a, b) => new Date(b.final_approved_at).getTime() - new Date(a.final_approved_at).getTime())
        .slice(0, 5);
      setApprovedTasks(approved);
    }).catch(() => {});
  }, []);

  // Tick elapsed +1 every second only when a session is active
  useEffect(() => {
    if (tickRef.current) clearInterval(tickRef.current);
    if (data?.active_task_id) {
      tickRef.current = setInterval(() => setElapsed((s) => s + 1), 1000);
    }
    return () => { if (tickRef.current) clearInterval(tickRef.current); };
  }, [data?.active_task_id]);

  const handleAccept = async (task: CapacityTask, action: 'accept' | 'decline') => {
    if (action === 'decline') {
      setDeclineModal({ task });
      setDeclineComment('');
      return;
    }
    // Tickets go through the stage accept, which covers every member of the current or a later stage
    // (the plain task accept only marks the row and never starts the ticket)
    if (task.ticket_type_id) {
      try { await xlr8Api.stagePreAccept(task.id, (task as any).future_stage ? (task as any).my_stage_idx : undefined); }
      catch (e: any) { alert(e?.response?.data?.error || 'Could not accept ticket'); return; }
    } else {
      try { await tasksApi.accept(task.id, action); } catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); return; }
    }
    // If accepting a high/urgent task, pause any currently running timer
    if (['high', 'urgent'].includes(task.priority ?? '')) {
      const running = (data?.tasks ?? []).find((t: any) => t.timer_running);
      if (running) await tasksApi.timer(running.id, 'pause').catch(() => {});
    }
    load();
  };

  const submitDecline = async () => {
    if (!declineModal) return;
    const { task } = declineModal;
    // XLR8 current-stage assignee: decline → revert to pending_manager
    // XLR8 pre-assigned future stage: use stage-pre-decline so comment is logged and managers notified
    // Non-XLR8: generic accept/decline
    try {
      if (task.ticket_type_id && !(task as any).future_stage && task.xlr8_status === 'pending_assignee' && (task.xlr8_assignee_id == null || Number(task.xlr8_assignee_id) === user?.id)) {
        await xlr8Api.employeeDecline(task.id, declineComment);
      } else if (task.ticket_type_id) {
        await xlr8Api.stagePreDecline(task.id, declineComment, (task as any).my_stage_idx);
      } else {
        await tasksApi.accept(task.id, 'decline');
      }
    } catch (e: any) { alert(e?.response?.data?.error || 'Could not decline'); return; }
    setDeclineModal(null);
    setDeclineComment('');
    setToast('Ticket declined');
    setTimeout(() => setToast(null), 3000);
    load();
    if (user?.role === 'admin' || user?.role === 'manager') {
      capacityApi.declinedStages().then((r) => setDeclinedStages(r.data)).catch(() => {});
    }
  };

  const handleTimer = async (taskId: number, action: 'start' | 'pause' | 'done', taskObj?: CapacityTask) => {
    if (action === 'done' && taskObj) {
      setDoneConfirmTask(taskObj);
      setDoneModalChecklist([]);
      setDoneDeliverables([]);
      setDoneLinkInput('');
      try {
        const [full, delivs] = await Promise.all([tasksApi.get(taskId), tasksApi.getDeliverables(taskId)]);
        setDoneModalChecklist(forCurrentStage<any>(full.data.checklist || [], full.data).filter((i: any) => i.text?.trim()).map((i: any) => ({ ...i, completed: !!i.completed })));
        setDoneDeliverables(delivs.data || []);
      } catch { /* show modal without checklist */ }
      return;
    }
    if (action === 'start') {
      // Block starting a non-urgent/high task if an urgent/high accepted task exists
      const urgentBlocking = (data?.tasks ?? []).filter((t: any) =>
        t.id !== taskId &&
        ['high', 'urgent'].includes(t.priority) &&
        t.my_acceptance_status === 'accepted' &&
        !['completed', 'in_review'].includes(t.status)
      );
      const thisTask = (data?.tasks ?? []).find((t: any) => t.id === taskId);
      if (urgentBlocking.length > 0 && !['high', 'urgent'].includes(thisTask?.priority ?? '')) {
        const names = urgentBlocking.map((t: any) => `"${t.title}" (${t.priority})`).join(', ');
        if (!window.confirm(`You have urgent/high priority ticket(s) pending: ${names}.\n\nAre you sure you want to work on a lower-priority ticket instead?`)) return;
      }
    }
    // Auto-accept returned XLR8 tasks when employee hits Start
    if (action === 'start') {
      const t = (data?.tasks ?? []).find((t: any) => t.id === taskId);
      if (t?.ticket_type_id && t?.rejection_log && t?.acceptance_status === 'pending') {
        try { await xlr8Api.employeeAccept(taskId); } catch { /* ignore — timer will still start */ }
      }
    }
    try { await tasksApi.timer(taskId, action); }
    catch (e: any) { if (e?.response?.status !== 409) alert(e?.response?.data?.error || `Couldn't ${action} the timer — please try again`); load(); return; }
    if (action === 'start') setClockSlide(1);
    if (action === 'pause') setClockSlide(0);
    load();
  };

  const toggleDoneItem = async (idx: number) => {
    const item = doneModalChecklist[idx];
    const newCompleted = !item.completed;
    setDoneModalChecklist(prev => prev.map((it, i) => i === idx ? { ...it, completed: newCompleted } : it));
    try { await tasksApi.updateChecklist(doneConfirmTask!.id, item.id, newCompleted); }
    catch { setDoneModalChecklist(prev => prev.map((it, i) => i === idx ? { ...it, completed: !newCompleted } : it)); }
  };

  const confirmDone = async () => {
    if (!doneConfirmTask) return;
    if (doneLinkInput.trim()) {
      try { const r = await tasksApi.addDeliverableLink(doneConfirmTask.id, doneLinkInput.trim()); setDoneDeliverables(prev => [...prev, r.data]); } catch {}
      setDoneLinkInput('');
    }
    if (doneNote.trim()) {
      try { await tasksApi.addComment(doneConfirmTask.id, `Submission note: ${doneNote.trim()}`); setDoneNote(''); }
      catch { alert("Couldn't save your note. Please try again."); return; }
    }
    try {
      if (doneConfirmTask.ticket_type_id) await xlr8Api.markDone(doneConfirmTask.id);
      else await tasksApi.timer(doneConfirmTask.id, 'done');
    } catch (err: any) { alert(err?.response?.data?.error || "Couldn't mark this as done"); return; }
    setDoneConfirmTask(null);
    setDoneModalChecklist([]);
    setDoneDeliverables([]);
    setDoneLinkInput('');
    load();
  };

  // Total tracked today = server snapshot + seconds ticked since last fetch
  const totalTrackedSec = data ? data.tracked_seconds + elapsed : 0;

  const trackedPct = data ? Math.min(100, (totalTrackedSec / data.capacity_seconds) * 100) : 0;
  const isOverCapacity = trackedPct >= 100;
  const isApproaching = trackedPct >= 80 && !isOverCapacity;
  const barClass = isOverCapacity ? 'over' : isApproaching ? 'warn' : 'ok';
  const statusText = isOverCapacity
    ? 'Overtime — past 7 hr limit'
    : isApproaching
    ? 'Status: Approaching capacity limit'
    : 'Status: On track';

  // Tickets waiting on your review live in "Needs your attention", not in your own work
  const allTasksRaw = [...(data?.tasks ?? [])].filter((t) => t.acceptance_status !== 'review').sort((a, b) => b.id - a.id);
  // Local date (not UTC), so early mornings in India don't count as yesterday
  const today = new Date().toLocaleDateString('en-CA');
  const liveSeconds = (t: CapacityTask) => t.tracked_seconds_today + (t.timer_running ? elapsed : 0);
  const effectiveEst = (t: CapacityTask) => (t.stage_est_hours ?? t.estimated_hours ?? 0) * 3600;
  const allTasks = allTasksRaw.filter(t => t.status !== 'completed' && t.status !== 'pending_approval');
  // Overdue = past the deadline (date, and time when one is set). Going over the estimate is not a missed deadline.
  // Only work that is with you now: a later stage you've pre-accepted isn't late on your side
  const overdueTasks  = allTasks.filter(t => isOverdue(t) && (t.acceptance_status as string) !== 'upcoming' && !(t as any).future_stage);
  // Pending = waiting for you to accept, or sent back to you; the same tickets as "To accept" above. Everything else is Accepted.
  const isPending = (t: any) => (t.acceptance_status === 'pending' && !Array.isArray(t.waiting_on)) || t.acceptance_status == null || (!!t.rejection_log && t.acceptance_status !== 'review');
  const pendingTasks  = allTasks.filter(isPending);
  const acceptedTasks = allTasks.filter(t => !isPending(t));

  const visibleApproved = approvedTasks.filter(a => !dismissedApprovedIds.has(a.id));
  const visibleRejected = allTasksRaw.filter(t => t.has_rejected_approval && !dismissedRejectedIds.has(t.id));

  const dismissApproved = () => {
    const next = new Set([...dismissedApprovedIds, ...visibleApproved.map(a => a.id)]);
    setDismissedApprovedIds(next);
    localStorage.setItem('dismissed_approved_ids', JSON.stringify([...next]));
  };
  const dismissRejected = () => {
    const next = new Set([...dismissedRejectedIds, ...visibleRejected.map(t => t.id)]);
    setDismissedRejectedIds(next);
    localStorage.setItem('dismissed_rejected_ids', JSON.stringify([...next]));
  };

  const visibleTasks =
    taskFilter === 'pending'  ? pendingTasks  :
    taskFilter === 'accepted' ? acceptedTasks :
    taskFilter === 'overdue'  ? overdueTasks  :
    allTasks;

  const priorityTotalPages = Math.max(1, Math.ceil(visibleTasks.length / PAGE_SIZE));
  const paginatedPriority  = visibleTasks.slice((priorityPage - 1) * PAGE_SIZE, priorityPage * PAGE_SIZE);

  const activeTask = data?.tasks.find((t) => t.timer_running);

  // Per-task live seconds: server snapshot + elapsed (only for the running task)
  const taskLiveSeconds = (task: CapacityTask): number => {
    if (!task.timer_running) return task.tracked_seconds_today;
    return task.tracked_seconds_today + elapsed;
  };

  if (!isCapacityRole) {
    return (
      <Layout>
        <div className="page-wrap">
          <ProfileSetupBanner />
          <h2 className="page-title">Home</h2>
          <p className="page-subtitle" style={{ marginTop: 8 }}>Welcome back, {user?.name?.split(' ')[0]}.</p>
          <div style={{ marginTop: 16 }}><ClockCard /></div>
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div style={{ padding: '0 0 4px' }}><ProfileSetupBanner /></div>
      {toast && (
        <div style={{
          position: 'fixed', bottom: 28, left: '50%', transform: 'translateX(-50%)',
          zIndex: 9999, background: '#1f2937', color: '#fff',
          padding: '10px 20px', borderRadius: 10, fontSize: 13, fontWeight: 500,
          boxShadow: '0 4px 20px rgba(0,0,0,0.25)',
          display: 'flex', alignItems: 'center', gap: 8,
          animation: 'fadeInUp 0.2s ease',
        }}>
          ✓ {toast}
        </div>
      )}
      <div className="page-wrap">
        {/* One line: hello and the date, clock in/out on the right */}
        <div className="dash-hello">
          <div>
            <h2 className="page-title">{(() => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; })()}, {user?.name?.split(' ')[0]}</h2>
            <p className="page-subtitle">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          </div>
          {user?.role !== 'admin' && <ClockCard compact />}
        </div>

        {/* Admins lead with the team; everyone else with their own day */}
        {user?.role === 'admin' && <TeamPulse />}

        {/* At a glance: four small numbers; the two that need action filter "My work" */}
        {user?.role !== 'admin' && (() => {
          const todays = allTasksRaw.filter(t => t.due_date === today || t.tracked_seconds_today > 0);
          const doneToday = todays.filter(t => t.status === 'completed').length;
          const show = (f: 'pending' | 'overdue') => { setTaskFilter(f); setPriorityPage(1); document.getElementById('dash-work')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
          return (
            <div className="dash-kpis">
              <div className="dash-kpi">
                <span className="dash-kpi__label">Tracked today</span>
                <span className="dash-kpi__value">{fmtHrs(totalTrackedSec)}<small> / {Math.round((data?.capacity_seconds ?? 25200) / 3600)}h</small></span>
                <div className="cap-bar-track dash-kpi__bar"><div className={`cap-bar-fill cap-bar-fill--${barClass}`} style={{ width: `${Math.min(trackedPct, 100)}%` }} /></div>
                <span className={`dash-kpi__hint dash-kpi__hint--${barClass}`}>{statusText}</span>
              </div>
              <button type="button" className="dash-kpi dash-kpi--btn" onClick={() => show('pending')}>
                <span className="dash-kpi__label">Waiting for you</span>
                <span className="dash-kpi__value" style={pendingTasks.length ? { color: 'var(--blue)' } : undefined}>{pendingTasks.length}</span>
                <span className="dash-kpi__hint">tickets to accept</span>
              </button>
              <button type="button" className="dash-kpi dash-kpi--btn" onClick={() => show('overdue')}>
                <span className="dash-kpi__label">Overdue</span>
                <span className="dash-kpi__value" style={overdueTasks.length ? { color: 'var(--red, #e53e3e)' } : undefined}>{overdueTasks.length}</span>
                <span className="dash-kpi__hint">past their deadline</span>
              </button>
              <div className="dash-kpi">
                <span className="dash-kpi__label">Done today</span>
                <span className="dash-kpi__value" style={{ color: todays.length && doneToday === todays.length ? '#16a34a' : undefined }}>{doneToday}<small> / {todays.length}</small></span>
                <span className="dash-kpi__hint">{todays.length ? 'tickets due or worked on today' : 'nothing due today'}</span>
              </div>
            </div>
          );
        })()}

        {/* Now tracking: only while a timer runs */}
        {activeTask && (
          <div className="dash-now">
            <span className="cap-active-banner__dot" />
            <span className="dash-now__label">Tracking</span>
            <span className="dash-now__title" onClick={() => openTaskView(activeTask.id)}>{activeTask.title}</span>
            {activeTask.project_name && <span className="dash-now__proj">{activeTask.project_name}</span>}
            <span className="dash-now__time">{fmtSeconds(Math.round(taskLiveSeconds(activeTask)))}</span>
            <button className="dash-now__btn" onClick={() => handleTimer(activeTask.id, 'pause')}><Pause size={12} /> Pause</button>
            {activeTask.acceptance_status !== 'review' && activeTask.status === 'in_progress' && <button className="dash-now__btn dash-now__btn--done" onClick={() => handleTimer(activeTask.id, 'done', activeTask)}><Check size={12} /> Done</button>}
          </div>
        )}

        {/* Everything that needs an action: one list, one line each, filter by type (hidden when empty) */}
        {(() => {
          type Item = { key: string; kind: AttnKind; title: string; taskId?: number; meta?: string[]; note?: string; actions?: React.ReactNode };
          const items: Item[] = [];
          // One line per ticket: a second reason (e.g. urgent and overdue) is added to the first line instead of a new one
          const add = (it: Item) => {
            const same = it.taskId ? items.find(x => x.taskId === it.taskId) : undefined;
            if (same) { same.meta = [...(same.meta ?? []), ATTN[it.kind].label]; return; }
            items.push(it);
          };
          const tasks = data?.tasks ?? [];
          const due = (t: any) => (t.due_date ? `Due ${fmtDate(t.due_date)}` : '');
          const isStaff = user?.role === 'admin' || user?.role === 'manager';
          const notAdmin = user?.role !== 'admin' && user?.role !== 'client';
          const AcceptBtns = ({ t }: { t: any }) => (<>
            <button className="attn-btn attn-btn--primary" onClick={() => handleAccept(t, 'accept')}>Accept</button>
            <button className="attn-btn attn-btn--quiet" onClick={() => handleAccept(t, 'decline')}>Decline</button>
          </>);
          // 1. Stages someone declined (admins and managers): reassign
          if (isStaff) for (const [i, d] of declinedStages.entries()) add({ key: `dec${i}`, kind: 'declined', title: d.title, taskId: d.task_id,
            meta: [`${d.declined_by} declined stage ${(d.stage_idx ?? 0) + 1}`], note: d.reason || undefined,
            actions: <button className="attn-btn" onClick={() => navigate('/tasks', { state: { reassignTaskId: d.task_id } })}>Reassign stage {(d.stage_idx ?? 0) + 1}</button> });
          // 1b. Requests for more time on a task (admins and managers)
          if (isStaff) for (const r of regs) add({ key: `reg${r.id}`, kind: 'regularise', title: r.task_title, taskId: r.task_id,
            meta: [r.user_name, r.project_name, r.estimated_hours ? `Estimate ${r.estimated_hours}h` : ''], note: r.reason || undefined,
            actions: (<>
              <button className="attn-btn attn-btn--primary" onClick={async () => {
                const h = window.prompt('New estimate in hours for this task:', String(r.estimated_hours ?? '')); if (h === null) return;
                try { await regularisationApi.review(r.id, 'approve', Number(h) || undefined); } catch (e: any) { alert(e.response?.data?.error || 'Could not approve'); } loadRegs(); load();
              }}>Approve</button>
              <button className="attn-btn attn-btn--quiet" onClick={async () => { try { await regularisationApi.review(r.id, 'reject'); } catch (e: any) { alert(e.response?.data?.error || 'Could not reject'); } loadRegs(); }}>Reject</button>
            </>) });
          // 2. Tickets waiting for this manager's / admin's approval
          if (isStaff) for (const t of tasks.filter((x: any) => x.status === 'pending_approval') as any[]) {
            let reasons: { pod: string; text: string }[] = [];
            try { reasons = t.crosspod_reasons ? JSON.parse(t.crosspod_reasons) : []; } catch { reasons = []; }
            const shown = user?.role === 'admin' ? reasons : reasons.filter(r => r.pod === user?.pod);
            add({ key: `apr${t.id}`, kind: 'approve', title: t.title, taskId: t.id,
              meta: [t.project_name, due(t), t.crosspod_pods ? `Request${t.created_by_name ? ` from ${t.created_by_name}` : ''}` : ''], note: shown.map(r => r.text).join(' · ') || undefined,
              actions: (<>
                <button className="attn-btn attn-btn--primary" onClick={async () => { try { await tasksApi.managerApprove(t.id, 'approve'); } catch (e: any) { alert(e.response?.data?.error || 'Could not approve'); } load(); }}>Approve</button>
                <button className="attn-btn attn-btn--quiet" onClick={async () => { const c = window.prompt('Reason for rejecting (sent to the creator):'); if (c === null) return; try { await tasksApi.managerApprove(t.id, 'reject', c); } catch (e: any) { alert(e.response?.data?.error || 'Could not reject'); } load(); }}>Reject</button>
              </>) });
          }
          // 3. Review stages waiting for this person
          for (const t of tasks.filter((x: any) => x.acceptance_status === 'review' && x.status !== 'pending_approval') as any[]) add({ key: `rev${t.id}`, kind: 'review', title: t.title, taskId: t.id,
            meta: [t.project_name, user?.role === 'admin' ? 'Admin review' : user?.role === 'manager' ? 'Manager review' : 'You are the reviewer'],
            actions: <button className="attn-btn attn-btn--primary" onClick={() => openTaskView(t.id)}>Review</button> });
          // 4. Tickets to accept: the current stage, later stages, and plain tasks; and tickets sent back to this person
          if (notAdmin) {
            const xlr8Pending = tasks.filter((t: any) => t.status !== 'pending_approval' && t.ticket_type_id && !t.timer_running && (
              (t.xlr8_status === 'pending_assignee' && t.acceptance_status === 'pending' && !Array.isArray(t.waiting_on) && !t.future_stage) ||
              (t.rejection_log && t.acceptance_status !== 'review' && t.status !== 'completed'))) as any[];
            const invites = tasks.filter((t: any) => t.status !== 'pending_approval' && t.acceptance_status === 'pending' &&
              (!t.ticket_type_id || t.future_stage || !['pending_assignee', 'pending_manager', 'pending_admin'].includes(t.xlr8_status))) as any[];
            const seen = new Set<number>();
            for (const t of [...xlr8Pending, ...invites]) {
              if (seen.has(t.id)) continue; seen.add(t.id);
              const returned = t.rejection_log;
              add({ key: `acc${t.id}`, kind: returned ? 'returned' : 'accept', title: t.title, taskId: t.id,
                meta: [t.project_name, due(t), t.stage_est_hours ? `${fmtEstimated(t.stage_est_hours)} for your stage` : '', t.future_stage || (t.xlr8_status && !['pending_assignee'].includes(t.xlr8_status) && !returned) ? 'Later stage' : '',
                  returned ? `Returned by ${returned.actor}${returned.to_stage ? ` to ${returned.to_stage}` : ''}` : ''],
                note: returned?.comment || undefined,
                actions: t.acceptance_status === 'pending' && !returned ? <AcceptBtns t={t} /> : <button className="attn-btn" onClick={() => openTaskView(t.id)}>Open</button> });
            }
          }
          // 5. Urgent / high priority work already accepted (dismissable)
          if (notAdmin) for (const t of tasks.filter((t: any) => ['high', 'urgent'].includes(t.priority) && t.acceptance_status === 'accepted' && !['completed', 'in_review'].includes(t.status) && !dismissedUrgentIds.has(t.id)) as any[])
            add({ key: `urg${t.id}`, kind: t.priority === 'urgent' ? 'urgent' : 'high', title: t.title, taskId: t.id, meta: [t.project_name, due(t)],
              actions: (<>
                <button className="attn-btn" onClick={() => openTaskView(t.id)}>Open</button>
                <button className="attn-x" title="Dismiss" onClick={() => { const next = new Set(dismissedUrgentIds).add(t.id); setDismissedUrgentIds(next); localStorage.setItem('dismissed_urgent_ids', JSON.stringify([...next])); }}><X size={13} /></button>
              </>) });
          // 6. Overdue work and an over-full day
          if (notAdmin) {
            const accepted = tasks.filter(t => t.acceptance_status === 'accepted');
            for (const t of overdueTasks.filter(t => t.acceptance_status === 'accepted'))
              add({ key: `ovd${t.id}`, kind: 'overdue', title: t.title, taskId: t.id, meta: [t.project_name, `Was due ${fmtDate(t.due_date)}`], actions: <button className="attn-btn" onClick={() => openTaskView(t.id)}>Open</button> });
            const todayHours = accepted.filter(t => t.due_date === today).reduce((s, t) => s + (Number(t.estimated_hours) || 0), 0);
            if (todayHours > 7) add({ key: 'cap', kind: 'overdue', title: `Today is over capacity (${todayHours.toFixed(1)}h of 7h planned)`, meta: ['Move or hand over some work'] });
          }
          // 7. Work that just became this person's turn, not started yet
          if (notAdmin) for (const t of tasks.filter((t: any) => t.ticket_type_id && t.xlr8_status === 'in_progress' && t.acceptance_status === 'accepted' && !t.timer_running && !t.rejection_log && t.tracked_seconds_today === 0) as any[])
            add({ key: `rdy${t.id}`, kind: 'ready', title: t.title, taskId: t.id,
              meta: [t.project_name, t.stage_approved_by ? `${t.stage_approved_by} approved the previous stage` : 'Previous stage done', t.stage_est_hours ? `${fmtEstimated(t.stage_est_hours)} for your stage` : ''],
              actions: <button className="attn-btn attn-btn--primary" onClick={() => handleTimer(t.id, 'start')}><Play size={11} /> Start</button> });
          // 8. Approvals that were rejected (dismissable)
          for (const t of visibleRejected) add({ key: `rej${t.id}`, kind: 'rejected', title: t.title, taskId: t.id, meta: [t.project_name],
            actions: (<>
              <button className="attn-btn" onClick={() => openTaskView(t.id)}>Open</button>
              <button className="attn-x" title="Dismiss" onClick={() => { const next = new Set([...dismissedRejectedIds, t.id]); setDismissedRejectedIds(next); localStorage.setItem('dismissed_rejected_ids', JSON.stringify([...next])); }}><X size={13} /></button>
            </>) });

          if (!items.length) return null;
          const groups = ATTN_GROUPS.map(g => ({ ...g, items: items.filter(i => g.kinds.includes(i.kind)) })).filter(g => g.items.length);
          const current = groups.find(g => g.key === attnGroup) ?? groups[0];
          const list = current.items;
          const visible = attnAll ? list : list.slice(0, ATTN_SHOW);
          return (
            <div className="dash-attn">
              <div className="dash-attn__top">
                <span className="dash-attn__head">Needs your attention <b>{items.length}</b></span>
              </div>
              <div className="attn-tabs" role="tablist">
                {groups.map(g => (
                  <button key={g.key} role="tab" aria-selected={g.key === current.key} className={`attn-tab ${g.key === current.key ? 'attn-tab--on' : ''}`} onClick={() => { setAttnGroup(g.key); setAttnAll(false); }}>
                    {g.label}<b>{g.items.length}</b>
                  </button>
                ))}
              </div>
              <div className="attn-list">
                {visible.map(i => {
                  const Icon = ATTN_ICON[i.kind];
                  const details = [...(i.meta ?? []), i.note ? `“${i.note}”` : ''].filter(Boolean);
                  return (
                    <div key={i.key} className="attn-item">
                      <span className={`attn-ico attn-ico--${ATTN[i.kind].tone}`}><Icon size={15} strokeWidth={2} /></span>
                      <div className="attn-item__main">
                        <div className={`attn-item__title ${i.taskId ? 'attn-item__title--link' : ''}`} onClick={() => i.taskId && openTaskView(i.taskId)}>{i.title}</div>
                        <div className="attn-item__sub">
                          <span className={`attn-item__type attn-item__type--${ATTN[i.kind].tone}`}>{ATTN[i.kind].label}</span>
                          {details.map((m, k) => <span key={k} className="attn-item__meta">{m}</span>)}
                        </div>
                      </div>
                      {i.actions && <div className="attn-item__actions">{i.actions}</div>}
                    </div>
                  );
                })}
              </div>
              {list.length > ATTN_SHOW && (
                <button className="attn-more" onClick={() => setAttnAll(!attnAll)}>{attnAll ? 'Show less' : `Show all ${list.length}`}</button>
              )}
            </div>
          );
        })()}

        {user?.role === 'manager' && <TeamPulse />}
        <MyStagePlan onOpen={openTaskView} />

        <div className="home-grid dash-grid">
          {/* Today's Priorities — swiper with flip-clock */}
          <div id="dash-work" className="home-section card dash-work">
            <div className="home-section__header">
              <div>
                <div className="home-section__title">My work</div>
                <div className="home-section__sub">Accept, track and finish your tickets</div>
              </div>
              <div className="home-section__filter">
                {([
                  { key: 'all',      label: 'All',      count: allTasks.length },
                  { key: 'pending',  label: 'Pending',  count: pendingTasks.length },
                  { key: 'accepted', label: 'Accepted', count: acceptedTasks.length },
                  { key: 'overdue',  label: 'Overdue',  count: overdueTasks.length },
                ] as const).map(({ key, label, count }) => (
                  <button
                    key={key}
                    className={`home-section__filter-btn${taskFilter === key ? ' active' : ''}`}
                    onClick={() => { setTaskFilter(key); setPriorityPage(1); }}
                  >
                    {label}
                    {count > 0 && (
                      <span style={{ marginLeft: 5, fontSize: 10, fontWeight: 700, opacity: taskFilter === key ? 0.75 : 0.5, color: key === 'overdue' ? '#ef4444' : undefined }}>
                        {count}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>

            <div className="cap-task-list">
              {visibleTasks.length === 0 && (
                <div className="empty-state" style={{ padding: '32px 20px' }}>
                  No tickets found
                </div>
              )}
              {paginatedPriority.map((task) => {
                const isRunning = task.timer_running;
                // Shown as the total across days: today's time plus earlier days'
                const liveSec = Math.round(task.timer_running ? taskLiveSeconds(task) : task.tracked_seconds_today) + ((task as any).tracked_seconds_before ?? 0);

                return (
                  <div key={task.id} className="cap-task-row" style={
                    task.priority === 'urgent' ? { background: '#fff1f2', borderLeft: '3px solid #dc2626' } :
                    task.priority === 'high'   ? { background: '#fff7ed', borderLeft: '3px solid #ea580c' } : undefined
                  }>
                    <div
                      className={`cap-task-row__check${task.status === 'in_review' ? ' cap-task-row__check--done' : ''}`}
                      onClick={() => task.status === 'in_progress' && handleTimer(task.id, 'done', task)}
                      title={task.status === 'in_progress' ? 'Mark done' : ''}
                    />

                    <div className="cap-task-row__info">
                      <div className="cap-task-row__title" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }} onClick={() => openTaskView(task.id)}>
                        {task.title}
                        {Array.isArray((task as any).waiting_on) && (
                          <span title={(task as any).waiting_on.length ? `Work starts once ${(task as any).waiting_on.join(', ')} accept` : 'Starting…'} style={{ fontSize: 9, fontWeight: 700, padding: '1px 6px', borderRadius: 4, textTransform: 'uppercase', letterSpacing: 0.5, background: 'rgba(245,158,11,0.10)', color: '#b45309', border: '1px solid rgba(245,158,11,0.3)' }}>
                            Accepted · waiting on {(task as any).waiting_on.join(', ') || 'others'}
                          </span>
                        )}
                        {(task.acceptance_status as string) === 'upcoming' && (
                          <span title="You accepted this stage — it starts when the earlier stages finish" style={{ fontSize: 9, fontWeight: 700, padding: '1px 6px', borderRadius: 4, textTransform: 'uppercase', letterSpacing: 0.5, background: 'rgba(59,130,246,0.08)', color: 'var(--blue)', border: '1px solid rgba(59,130,246,0.25)' }}>
                            Upcoming · Stage {((task as any).my_stage_idx ?? 0) + 1}
                          </span>
                        )}
                        {task.priority && (() => {
                          const p = task.priority as string;
                          const map: Record<string, { bg: string; color: string; border: string }> = {
                            urgent: { bg: '#fef2f2', color: '#dc2626', border: '#fca5a5' },
                            high:   { bg: '#fff7ed', color: '#ea580c', border: '#fed7aa' },
                            medium: { bg: '#fffbeb', color: '#b45309', border: '#fde68a' },
                            low:    { bg: '#f0fdf4', color: '#15803d', border: '#bbf7d0' },
                          };
                          const s = map[p];
                          if (!s) return null;
                          return (
                            <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 4, textTransform: 'uppercase', letterSpacing: 0.5, background: s.bg, color: s.color, border: `1px solid ${s.border}` }}>
                              {p} 
                            </span>
                          );
                        })()}
                        {effectiveEst(task) > 0 && ['accepted', 'review'].includes(task.acceptance_status) && liveSeconds(task) > effectiveEst(task) && (
                          <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 4, textTransform: 'uppercase', letterSpacing: 0.5, background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5' }}>
                            Over Est
                          </span>
                        )}
                      </div>
                      <div className="cap-task-row__meta">
                        <span>{task.project_name}</span>
                        {(() => {
                          const displayEst = task.ticket_type_id ? (task.stage_est_hours ?? null) : task.estimated_hours;
                          if (!displayEst) return null;
                          return <span>· <Clock size={10} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />{fmtEstimated(displayEst)} est.</span>;
                        })()}
                        {(() => {
                          const dl = getDeadlineInfo(task.due_date, task.due_time);
                          if (!dl) return null;
                          return (
                            <span style={{ color: dl.overdue ? 'var(--red, #e53e3e)' : dl.urgent ? 'var(--orange)' : undefined, fontWeight: dl.urgent ? 700 : undefined }}>
                              · {dl.label}
                            </span>
                          );
                        })()}
                      </div>
                    </div>

                    {task.acceptance_status === 'pending' && !(task.ticket_type_id && task.xlr8_status === 'pending_assignee') && (
                      <div className="cap-task-row__accept-btns">
                        <button className="cap-accept-btn cap-accept-btn--yes" onClick={() => handleAccept(task, 'accept')}>
                          Accept
                        </button>
                        <button className="cap-accept-btn cap-accept-btn--no" onClick={() => handleAccept(task, 'decline')}>
                          Decline
                        </button>
                      </div>
                    )}

                    {task.status === 'in_review' && (
                      <div className="cap-task-row__review-badge">
                        In Review
                      </div>
                    )}

                    {/* Regularise button — shown when tracked time exceeds estimated */}
                    {['accepted', 'review'].includes(task.acceptance_status) && effectiveEst(task) > 0 && !['completed','in_review'].includes(task.status) &&
                      (task.tracked_seconds_today > 0 || liveSec > 0) &&
                      liveSec > effectiveEst(task) && (
                      <button
                        onClick={() => { setRegulariseTask(task); setRegulariseReason(''); }}
                        style={{ fontSize: 11, fontWeight: 700, padding: '4px 10px', borderRadius: 6, border: '1.5px solid #f59e0b', background: '#fffbeb', color: '#b45309', cursor: 'pointer', whiteSpace: 'nowrap', marginLeft: 4 }}
                        title="Request time extension">
                        <Clock size={12} /> Regularise
                      </button>
                    )}

                    {(task.acceptance_status === 'accepted' || task.assignee_role === 'review' || (task.ticket_type_id && task.rejection_log)) && task.status !== 'in_review' && (
                      <div className="cap-task-row__timer">
                        {task.assignee_role === 'review' && (
                          <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--blue)', background: 'rgba(59,130,246,0.08)', padding: '2px 7px', borderRadius: 10, marginRight: 4 }}>Reviewing</span>
                        )}
                        {liveSec > 0 && (
                          <span className={`cap-timer-time${isRunning ? ' cap-timer-time--running' : ''}`}>
                            {fmtSeconds(liveSec)}
                          </span>
                        )}
                        {isRunning ? (
                          <button
                            className="cap-timer-btn cap-timer-btn--pause"
                            title="Pause"
                            onClick={() => handleTimer(task.id, 'pause')}
                          >
                            <Pause size={12} />
                          </button>
                        ) : task.assignee_role === 'employee' || task.assignee_role == null ? (
                          <button
                            className="cap-timer-btn cap-timer-btn--start"
                            title="Start"
                            onClick={() => handleTimer(task.id, 'start')}
                          >
                            <Play size={12} />
                          </button>
                        ) : null}
                        {task.status === 'in_progress' && task.acceptance_status !== 'review' && (
                          <button
                            className="cap-timer-btn cap-timer-btn--done"
                            title="Done"
                            onClick={() => handleTimer(task.id, 'done', task)}
                          >
                            <Check size={12} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {priorityTotalPages > 1 && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 20px', borderTop: '1px solid var(--bg-sand-lt)' }}>
                <button
                  onClick={() => setPriorityPage(p => Math.max(1, p - 1))}
                  disabled={priorityPage === 1}
                  style={{ background: 'none', border: '1px solid var(--sand-border)', borderRadius: 6, padding: '3px 10px', fontSize: 12, cursor: priorityPage === 1 ? 'default' : 'pointer', opacity: priorityPage === 1 ? 0.4 : 1 }}
                >‹</button>
                <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{priorityPage} / {priorityTotalPages}</span>
                <button
                  onClick={() => setPriorityPage(p => Math.min(priorityTotalPages, p + 1))}
                  disabled={priorityPage === priorityTotalPages}
                  style={{ background: 'none', border: '1px solid var(--sand-border)', borderRadius: 6, padding: '3px 10px', fontSize: 12, cursor: priorityPage === priorityTotalPages ? 'default' : 'pointer', opacity: priorityPage === priorityTotalPages ? 0.4 : 1 }}
                >›</button>
              </div>
            )}
          </div>{/* end My work */}

          {/* Right column */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>

            {/* Recurring Tasks Timer */}
            {(data?.recurringTasks ?? []).length > 0 && (
              <div className="card dash-side">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <div>
                    <div className="home-section__title">Recurring today</div>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {(data?.recurringTasks ?? []).map((rt) => {
                    const liveSec = rt.tracked_seconds_today + (rt.timer_running ? elapsed : 0);
                    const estSec = rt.estimated_hours * 3600;
                    const pct = estSec > 0 ? Math.min(100, (liveSec / estSec) * 100) : 0;
                    return (
                      <div key={rt.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', background: 'var(--bg-sand)', borderRadius: 10 }}>
                        <RefreshCw size={13} color="#818cf8" style={{ flexShrink: 0 }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rt.title}{(rt as any).overdue_date && <span style={{ color: 'var(--red, #e53e3e)', fontWeight: 600, fontSize: 11 }}> · Overdue (was due {fmtDate((rt as any).overdue_date)})</span>}</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                            <div style={{ flex: 1, height: 3, background: '#e0ddd8', borderRadius: 99 }}>
                              <div style={{ width: `${pct}%`, height: '100%', background: pct >= 100 ? '#22c55e' : '#818cf8', borderRadius: 99, transition: 'width 1s linear' }} />
                            </div>
                            <span className={`cap-timer-time${rt.timer_running ? ' cap-timer-time--running' : ''}`} style={{ fontSize: 12, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: rt.timer_running ? '#818cf8' : 'var(--ink-muted)', minWidth: 52 }}>
                              {fmtSeconds(Math.round(liveSec))}
                            </span>
                          </div>
                        </div>
                        {(rt as any).recurring_task_id && (user?.role === 'admin' || user?.role === 'manager' || (rt as any).created_by === user?.id) && (
                          <button className="cap-timer-btn" title="Stop repeating" aria-label="Stop repeating" onClick={async () => { if (await calendarApi.stopRecurring((rt as any).recurring_task_id)) load(); }}><StopCircle size={12} /></button>
                        )}
                        {rt.timer_running ? (
                          <button className="cap-timer-btn cap-timer-btn--pause" onClick={() => tasksApi.timer(rt.id, 'pause').then(load)} title="Pause"><Pause size={12} /></button>
                        ) : (
                          <button className="cap-timer-btn cap-timer-btn--start" onClick={() => tasksApi.timer(rt.id, 'start').then(load).catch((err: any) => alert(err?.response?.data?.error || "Couldn't start this"))} title="Start"><Play size={12} /></button>
                        )}
                        {/* Done is always offered: a recurring task can be finished without running the timer */}
                        <button className="cap-timer-btn cap-timer-btn--done" onClick={() => tasksApi.timer(rt.id, 'done').then(load).catch((err: any) => alert(err?.response?.data?.error || "Couldn't mark this as done"))} title="Done" aria-label="Mark as done"><Check size={12} /></button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Approved tasks */}
            {visibleApproved.length > 0 && (
              <div className="card dash-side">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                  <span className="home-section__title">Recently approved</span>
                  <button onClick={dismissApproved} style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex', alignItems: 'center', color: 'var(--ink-muted)' }} title="Dismiss">
                    <X size={14} />
                  </button>
                </div>
                {visibleApproved.slice(0, 3).map(a => (
                  <Link key={a.id} to="/approvals" style={{ textDecoration: 'none', display: 'flex', alignItems: 'center', gap: 10, padding: '7px 0', borderBottom: '1px solid var(--bg-sand)' }}>
                    <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#16a34a', flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.task_title}</div>
                      <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 1 }}>{a.project_name}</div>
                    </div>
                    <ArrowUpRight size={13} color="var(--ink-muted)" style={{ flexShrink: 0 }} />
                  </Link>
                ))}
                
              </div>
            )}

            {/* Your Active Projects */}
            <div className="card dash-side">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <div className="home-section__title">Active projects</div>
                <Link to="/projects" style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}>
                  View all <ArrowUpRight size={11} />
                </Link>
              </div>
              {projects.filter(p => p.status === 'active' || p.status === 'in_review').length === 0 && (
                <p style={{ fontSize: 13, color: 'var(--ink-muted)' }}>No active projects</p>
              )}
              {projects.filter(p => p.status === 'active' || p.status === 'in_review').slice(0, 5).map((p) => (
                <div key={p.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid var(--bg-sand)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: p.status === 'in_review' ? 'var(--blue)' : 'var(--yellow)', flexShrink: 0 }} />
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>{p.name}</div>
                      {p.client_name && <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{p.client_name}</div>}
                    </div>
                  </div>
                  <div style={{ display: 'flex' }}>
                    {(p.members || []).slice(0, 3).map((m) => (
                      <div key={m.user_id} style={{ marginLeft: -6 }}>
                        <Avatar name={m.name} color={m.avatar_color} avatarUrl={m.avatar_url} size="sm" />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

          </div>
        </div>
      </div>

      {/* ── Done confirmation modal ── */}
      {doneConfirmTask && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 900,
          display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
          paddingTop: '8vh',
        }}>
          <div style={{
            position: 'absolute', inset: 0,
            background: 'rgba(26,26,26,0.4)', backdropFilter: 'blur(3px)',
          }} onClick={() => { setDoneConfirmTask(null); setDoneModalChecklist([]); setDoneDeliverables([]); setDoneLinkInput(''); setDoneNote(''); }} />
          <div style={{
            position: 'relative', background: '#fff', borderRadius: 20,
            width: '90%', maxWidth: 460, zIndex: 901,
            boxShadow: '0 20px 60px rgba(0,0,0,0.2)',
            display: 'flex', flexDirection: 'column', maxHeight: '80vh',
          }}>
            <div style={{ padding: '20px 24px 16px', borderBottom: '1px solid #e8e3da' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#888', marginBottom: 4 }}>
                {doneModalChecklist.length > 0 ? 'Ticket Checklist' : 'Mark as Done'}
              </div>
              <div style={{ fontSize: 16, fontWeight: 800, color: '#1a1a1a', marginBottom: 2 }}>{doneConfirmTask.title}</div>
              {doneModalChecklist.length > 0 && (() => {
                const checkedCount = doneModalChecklist.filter(i => i.completed).length;
                const total = doneModalChecklist.length;
                const allDone = checkedCount === total;
                return (
                  <div style={{ fontSize: 12, color: allDone ? '#4caf7d' : '#f47326', fontWeight: 600 }}>
                    {checkedCount}/{total} items completed {allDone ? '✓ All done!' : '— please check everything before marking done'}
                  </div>
                );
              })()}
              {doneModalChecklist.length === 0 && (
                <div style={{ fontSize: 13, color: '#888', marginTop: 4 }}>
                  Have you completed everything for this ticket?
                </div>
              )}
            </div>
            {doneModalChecklist.length > 0 && (
              <div style={{ flex: 1, overflowY: 'auto', padding: '12px 24px' }}>
                {doneModalChecklist.map((item, idx) => (
                  <div
                    key={item.id}
                    onClick={() => toggleDoneItem(idx)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10,
                      padding: '9px 12px', marginBottom: 4, borderRadius: 10, cursor: 'pointer',
                      background: item.completed ? 'rgba(76,175,125,0.07)' : '#f8f6f2',
                      border: `1.5px solid ${item.completed ? 'rgba(76,175,125,0.3)' : '#e8e3da'}`,
                    }}
                  >
                    <CheckSquare size={16} style={{ color: item.completed ? '#4caf7d' : '#ccc', flexShrink: 0 }} />
                    <span style={{
                      fontSize: 13, flex: 1,
                      color: item.completed ? '#888' : '#1a1a1a',
                    }}>{item.text}</span>
                  </div>
                ))}
              </div>
            )}
            {/* Deliverables */}
            <div style={{ padding: '12px 24px', borderTop: '1px solid #e8e3da' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#888', marginBottom: 10 }}>
                Attach Deliverables <span style={{ fontWeight: 400, textTransform: 'none' }}>(optional)</span>
              </div>
              {doneDeliverables.map(d => (
                <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, padding: '6px 10px', background: '#f8f7f4', borderRadius: 8, border: '1px solid #e8e3da' }}>
                  <span style={{ fontSize: 11 }}>{d.type === 'file' ? <Paperclip size={12} /> : <Link2 size={12} />}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <a href={d.url} target="_blank" rel="noreferrer" style={{ display: 'block', fontSize: 12, color: '#1a1a1a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</a>
                    <AttachmentMeta d={d} />
                  </div>
                  <button onClick={async () => { await tasksApi.deleteDeliverable(doneConfirmTask!.id, d.id); setDoneDeliverables(prev => prev.filter(x => x.id !== d.id)); }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#aaa', fontSize: 16 }}>×</button>
                </div>
              ))}
              <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                <input style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1px solid #e8e3da', fontSize: 12, outline: 'none' }}
                  placeholder="Paste a link (Google Drive, Figma, URL…)"
                  value={doneLinkInput}
                  onChange={e => setDoneLinkInput(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === 'Enter' && doneLinkInput.trim()) {
                      const res = await tasksApi.addDeliverableLink(doneConfirmTask!.id, doneLinkInput.trim());
                      setDoneDeliverables(prev => [...prev, res.data]);
                      setDoneLinkInput('');
                    }
                  }}
                />
                <button onClick={async () => {
                  if (!doneLinkInput.trim()) return;
                  const res = await tasksApi.addDeliverableLink(doneConfirmTask!.id, doneLinkInput.trim());
                  setDoneDeliverables(prev => [...prev, res.data]);
                  setDoneLinkInput('');
                }} style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid #e8e3da', background: '#f8f7f4', cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap' }}>
                  + Link
                </button>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12, color: '#888', padding: '8px 12px', border: '1.5px dashed #e8e3da', borderRadius: 8, justifyContent: 'center' }}>
                <Paperclip size={13} /> {doneUploading ? 'Uploading…' : 'Upload a file'}
                <input type="file" style={{ display: 'none' }} disabled={doneUploading}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setDoneUploading(true);
                    try {
                      const res = await tasksApi.addDeliverableFile(doneConfirmTask!.id, file);
                      setDoneDeliverables(prev => [...prev, res.data]);
                    } finally { setDoneUploading(false); e.target.value = ''; }
                  }}
                />
              </label>
              <textarea aria-label="Notes for the reviewer" placeholder="Notes for the reviewer (optional)" rows={3} maxLength={2000} value={doneNote} onChange={(e) => setDoneNote(e.target.value)}
                style={{ width: '100%', boxSizing: 'border-box', marginTop: 8, padding: '8px 12px', border: '1.5px solid #e8e3da', borderRadius: 8, font: 'inherit', fontSize: 13, resize: 'vertical' }} />
            </div>

            <div style={{ padding: '16px 24px', borderTop: '1px solid #e8e3da', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {doneModalChecklist.length > 0 && !doneModalChecklist.every(i => i.completed) && (
                <div style={{ fontSize: 12, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd34d', borderRadius: 8, padding: '8px 12px', textAlign: 'center' }}>
                  Complete all checklist items before marking as done.
                </div>
              )}
              <button
                className="drawer-submit"
                onClick={confirmDone}
                disabled={doneModalChecklist.length > 0 && !doneModalChecklist.every(i => i.completed)}
                style={{ background: '#4caf7d', opacity: (doneModalChecklist.length > 0 && !doneModalChecklist.every(i => i.completed)) ? 0.4 : 1, cursor: (doneModalChecklist.length > 0 && !doneModalChecklist.every(i => i.completed)) ? 'not-allowed' : 'pointer' }}
              >
                <Check size={15} /> Yes, mark as complete
              </button>
              <button className="drawer-cancel" onClick={() => { setDoneConfirmTask(null); setDoneModalChecklist([]); setDoneDeliverables([]); setDoneLinkInput(''); setDoneNote(''); }}>
                Go back
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Decline comment modal */}
      {declineModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)' }}>
          <div style={{ background: '#ffffff', borderRadius: 14, padding: 28, width: 380, boxShadow: '0 16px 48px rgba(0,0,0,0.25)', border: '1px solid #e2e8f0' }}>
            <h3 style={{ margin: '0 0 6px', fontSize: 16, fontWeight: 700, color: '#0f172a' }}>Decline Ticket</h3>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: '#64748b' }}>
              <strong style={{ color: '#0f172a' }}>{declineModal.task.title}</strong> — please provide a reason for declining.
            </p>
            <textarea
              autoFocus
              placeholder="Reason for declining…"
              value={declineComment}
              onChange={(e) => setDeclineComment(e.target.value)}
              style={{ width: '100%', minHeight: 90, borderRadius: 8, border: '1.5px solid #e2e8f0', padding: '10px 12px', fontSize: 13, color: '#0f172a', background: '#f8fafc', resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit', outline: 'none' }}
            />
            <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
              <button style={{ padding: '8px 18px', borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', cursor: 'pointer', fontSize: 13, color: '#64748b', fontWeight: 500 }} onClick={() => setDeclineModal(null)}>Cancel</button>
              <button style={{ padding: '8px 18px', borderRadius: 8, border: 'none', background: '#ef4444', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 600 }} onClick={submitDecline}>Decline</button>
            </div>
          </div>
        </div>
      )}

      {/* Regularise modal */}
      {regulariseTask && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)' }}>
          <div style={{ background: '#ffffff', borderRadius: 14, padding: 28, width: 400, boxShadow: '0 16px 48px rgba(0,0,0,0.25)', border: '1px solid #e2e8f0' }}>
            <h3 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 700, color: '#0f172a' }}>Request Regularisation</h3>
            <p style={{ margin: '0 0 6px', fontSize: 13, color: '#64748b' }}>
              <strong style={{ color: '#0f172a' }}>{regulariseTask.title}</strong>
            </p>
            <div style={{ display: 'flex', gap: 16, marginBottom: 14, padding: '10px 12px', background: '#fff7ed', borderRadius: 8, border: '1px solid #fed7aa' }}>
              <div style={{ fontSize: 12, color: '#92400e' }}>
                <div style={{ fontWeight: 700 }}>Est. time</div>
                <div>{regulariseTask.estimated_hours ? `${(regulariseTask.estimated_hours * 60).toFixed(0)} min` : '—'}</div>
              </div>
              <div style={{ fontSize: 12, color: '#92400e' }}>
                <div style={{ fontWeight: 700 }}>Tracked today</div>
                <div>{fmtSeconds(Math.round(regulariseTask.timer_running ? taskLiveSeconds(regulariseTask) : regulariseTask.tracked_seconds_today))}</div>
              </div>
              <div style={{ fontSize: 12, color: '#92400e' }}>
                <div style={{ fontWeight: 700 }}>Buffer (20%)</div>
                <div>{regulariseTask.estimated_hours ? `${(regulariseTask.estimated_hours * 0.2 * 60).toFixed(0)} min` : '—'}</div>
              </div>
            </div>
            <textarea
              autoFocus
              placeholder="Reason (optional) — e.g. ticket was more complex than expected…"
              value={regulariseReason}
              onChange={(e) => setRegulariseReason(e.target.value)}
              style={{ width: '100%', minHeight: 80, borderRadius: 8, border: '1.5px solid #e2e8f0', padding: '10px 12px', fontSize: 13, color: '#0f172a', background: '#f8fafc', resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit', outline: 'none' }}
            />
            <p style={{ margin: '10px 0 0', fontSize: 11, color: '#94a3b8' }}>Your request will be sent to the admin and pod manager for approval.</p>
            <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
              <button style={{ padding: '8px 18px', borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', cursor: 'pointer', fontSize: 13, color: '#64748b', fontWeight: 500 }} onClick={() => setRegulariseTask(null)}>Cancel</button>
              <button disabled={regulariseLoading} style={{ padding: '8px 18px', borderRadius: 8, border: 'none', background: '#f59e0b', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}
                onClick={async () => {
                  setRegulariseLoading(true);
                  try {
                    const liveSec = Math.round(regulariseTask.timer_running ? taskLiveSeconds(regulariseTask) : regulariseTask.tracked_seconds_today);
                    await regularisationApi.request(regulariseTask.id, regulariseReason || undefined, liveSec);
                    setRegulariseTask(null);
                    alert('Regularisation request sent!');
                  } catch (e: any) {
                    alert(e?.response?.data?.error || 'Error sending request');
                  } finally { setRegulariseLoading(false); }
                }}>
                {regulariseLoading ? 'Sending…' : 'Send Request'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Task view canvas */}
      {viewTask && <TaskViewDrawer taskId={viewTask} onClose={() => setViewTask(null)} onChanged={load} />}
    </Layout>
  );
}

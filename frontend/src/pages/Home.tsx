import { ask, confirmBox } from '../components/UI/dialogs';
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
import { haltReasonLabel } from '../components/UI/HaltBar';
import { useAuth } from '../contexts/AuthContext';
import { capacityApi, tasksApi, projectsApi, approvalsApi, xlr8Api, regularisationApi, calendarApi } from '../services/api';
import { CapacityData, CapacityTask, Project } from '../types';
import { RollTime, TimeRing } from '../components/UI/Timer';
import Knot from '../components/Brand/Knot';
import '../css/pages/Home.css';
import DoneDialog from '../components/UI/DoneDialog';
import Modal from '../components/UI/Modal';
import WorkTracker from '../components/UI/WorkTracker';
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
type AttnKind = 'halt' | 'declined' | 'approve' | 'regularise' | 'review' | 'accept' | 'returned' | 'urgent' | 'high' | 'overdue' | 'ready' | 'rejected';
const ATTN: Record<AttnKind, { label: string; tone: 'red' | 'amber' | 'blue' | 'violet' | 'green' }> = {
  halt: { label: 'Halt request', tone: 'red' },
  declined: { label: 'Declined stage', tone: 'red' }, approve: { label: 'Permission', tone: 'amber' }, review: { label: 'Review work', tone: 'violet' },
  accept: { label: 'To accept', tone: 'blue' }, returned: { label: 'Sent back', tone: 'red' }, urgent: { label: 'Urgent', tone: 'red' },
  high: { label: 'High priority', tone: 'amber' }, overdue: { label: 'Overdue', tone: 'red' }, ready: { label: 'Ready to start', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' }, regularise: { label: 'More time', tone: 'amber' },
};
// The categories the attention card is split into, in the order they are shown
const ATTN_GROUPS: { key: string; label: string; kinds: AttnKind[] }[] = [
  // Permission (may this ticket go ahead?) and review (is the finished work good?) are different jobs: kept apart
  // A halt waits on this person's decision: kept first and apart so it never sinks among ordinary tasks
  { key: 'halts', label: 'Halt requests', kinds: ['halt'] },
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
  halt: Pause,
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
  const [halts, setHalts] = useState<any[]>([]);   // halt requests waiting for this manager / admin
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
  const [doneConfirmTask, setDoneConfirmTask] = useState<CapacityTask | null>(null);
  const [regulariseTask, setRegulariseTask] = useState<CapacityTask | null>(null);
  const [regulariseReason, setRegulariseReason] = useState('');
  const [regulariseLoading, setRegulariseLoading] = useState(false);
  const [doneModalChecklist, setDoneModalChecklist] = useState<{ id: number; text: string; completed: boolean }[]>([]);
  const [doneDeliverables, setDoneDeliverables] = useState<{ id: number; type: string; name: string; url: string }[]>([]);
  const [doneLinkInput, setDoneLinkInput] = useState('');
  const [doneNote, setDoneNote] = useState('');   // saved as a ticket comment so the reviewer sees it
  const [viewTask, setViewTask] = useState<number | null>(null);
  const [declinedStages, setDeclinedStages] = useState<any[]>([]);
  const [reviewDeliverables, setReviewDeliverables] = useState<Record<number, { deliverables: any[]; checklist: any[] }>>({});
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);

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
      xlr8Api.halts().then((r) => setHalts((r.data as any[]).filter((t) => { try { const st = JSON.parse(t.halt).state; return st === 'requested' || (st === 'halted' && (user?.role === 'admin' || Number(t.xlr8_assignee_id) === user?.id)); } catch { return false; } }))).catch(() => {});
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
        if (!(await confirmBox(`You have urgent/high priority ticket(s) pending: ${names}.\n\nAre you sure you want to work on a lower-priority ticket instead?`))) return;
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
  const statusText = isOverCapacity
    ? 'Over your daily limit'
    : isApproaching
    ? 'Close to your daily limit'
    : 'On track';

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
  // Offered in the tracker when nothing is running: same rule as the Start button in "My work", nearest deadline first
  const nextTask = [...allTasks].filter((t) => t.acceptance_status === 'accepted' && t.status !== 'in_review' && (t.assignee_role === 'employee' || t.assignee_role == null))
    .sort((a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999'))[0];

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
      <div className="ps-wrap"><ProfileSetupBanner /></div>
      {toast && (
        <div style={{
          position: 'fixed', bottom: 28, left: '50%', transform: 'translateX(-50%)',
          zIndex: 9999, background: '#000', color: '#fff',
          padding: '10px 20px', borderRadius: 12, fontSize: 13, fontWeight: 500,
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
          <div className="dash-hello__text">
            <h2 className="page-title">{(() => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; })()}, {user?.name?.split(' ')[0]}</h2>
            <p className="page-subtitle">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          </div>
          {/* Staff see the hours since clock-in; admins do not clock in and see the mark */}
          {user?.role !== 'admin' ? <ClockCard compact /> : <Knot className="dash-hello__knot" size={230} colors={['#ffdd00', '#fff', '#878787']} draw tickets={3} />}
        </div>

        {(user?.role !== 'admin' || activeTask) && (
          <WorkTracker tickets={data?.tasks ?? []} next={nextTask} seconds={taskLiveSeconds} estimate={effectiveEst} total={totalTrackedSec}
            capacity={data?.capacity_seconds ?? 25200} status={statusText} canFinish={activeTask?.acceptance_status !== 'review' && activeTask?.status === 'in_progress'} onTimer={handleTimer} onOpen={openTaskView} />
        )}

        {/* Admins lead with the team; everyone else with their own day */}
        {user?.role === 'admin' && <TeamPulse />}

        {/* At a glance: three small numbers; the two that need action filter "My work" */}
        {user?.role !== 'admin' && (() => {
          const todays = allTasksRaw.filter(t => t.due_date === today || t.tracked_seconds_today > 0);
          const doneToday = todays.filter(t => t.status === 'completed').length;
          const show = (f: 'pending' | 'overdue') => { setTaskFilter(f); setPriorityPage(1); document.getElementById('dash-work')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
          return (
            <div className="dash-kpis">
              <button type="button" className="dash-kpi dash-kpi--btn" onClick={() => show('pending')}>
                <span className="dash-kpi__label">Waiting for you</span>
                <span className="dash-kpi__value" style={pendingTasks.length ? { color: 'var(--blue)' } : undefined}>{pendingTasks.length}</span>
                <span className="dash-kpi__hint">tickets to accept</span>
              </button>
              <button type="button" className="dash-kpi dash-kpi--btn" onClick={() => show('overdue')}>
                <span className="dash-kpi__label">Overdue</span>
                <span className="dash-kpi__value" style={overdueTasks.length ? { color: 'var(--red, #c62828)' } : undefined}>{overdueTasks.length}</span>
                <span className="dash-kpi__hint">past their deadline</span>
              </button>
              <div className="dash-kpi dash-kpi--ring" style={{ ['--done' as any]: todays.length ? doneToday / todays.length : 0 }}>
                <span className="dash-kpi__label">Tickets for today</span>
                <span className="dash-kpi__value" style={{ color: todays.length && doneToday === todays.length ? '#1f7a4d' : undefined }}>{doneToday}<small> / {todays.length}</small></span>
                <span className="dash-kpi__hint">{todays.length ? `${Math.round((doneToday / todays.length) * 100)}% done${trackedPct > 100 ? ' · over daily capacity' : ''}` : 'nothing due today'}</span>
              </div>
            </div>
          );
        })()}

        {/* Everything that needs an action: one list, one line each, filter by type (hidden when empty) */}
        {(() => {
          type Item = { key: string; kind: AttnKind; title: string; taskId?: number; meta?: string[]; note?: string; actions?: React.ReactNode };
          const items: Item[] = [];
          // One line per ticket: a second reason (e.g. urgent and overdue) is added to the first line instead of a new one
          const add = (it: Item) => {
            const same = it.taskId ? items.find(x => x.taskId === it.taskId) : undefined;
            if (same) { same.meta = [...(same.meta ?? []), ATTN[it.kind].label]; return; }
            // Work handed over from another pod (its manager is away) is marked so it is not mistaken for this pod's own
            const pod = it.taskId && user?.pod && user.role === 'manager' ? podOf.get(it.taskId) : null;
            if (pod && pod !== user?.pod) it.meta = [`${String(pod).replace(/^pod\s*/i, 'Pod ')} work`, ...(it.meta ?? [])];
            items.push(it);
          };
          const tasks = data?.tasks ?? [];
          const podOf = new Map<number, string>([...tasks, ...halts].map((t: any) => [t.id, t.project_pod]));
          const due = (t: any) => (t.due_date ? `Due ${fmtDate(t.due_date)}` : '');
          const isStaff = user?.role === 'admin' || user?.role === 'manager';
          const notAdmin = user?.role !== 'admin' && user?.role !== 'client';
          // Halts first, so a halted ticket shows here and not again under Do now
          for (const t of halts) {
            let h: any = {}; try { h = JSON.parse(t.halt); } catch { /* old value */ }
            add({ key: `halt${t.id}`, kind: 'halt', title: t.title, taskId: t.id, meta: [t.project_name, h.state === 'halted' ? `Halted ${Math.max(0, Math.floor((Date.now() - Number(h.approved_at || h.at)) / 86_400_000))}d · resume when it can go ahead` : '', h.by_name ? `Asked by ${h.by_name}` : ''].filter(Boolean),
              note: [h.reason && haltReasonLabel(h.reason), h.note].filter(Boolean).join(' — ') || undefined,
              actions: <button className="attn-btn attn-btn--primary" onClick={() => openTaskView(t.id)}>{h.state === 'halted' ? 'Resume' : 'Decide'}</button> });
          }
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
                const h = await ask({ title: 'New estimate for this task', text: 'In hours.', confirm: 'Approve', input: { value: String(r.estimated_hours ?? '') } }); if (h === null) return;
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
                <button className="attn-btn attn-btn--quiet" onClick={async () => { const c = await ask({ title: 'Reason for rejecting', text: 'This is sent to the creator.', confirm: 'Reject', danger: true, input: { multiline: true } }); if (c === null) return; try { await tasksApi.managerApprove(t.id, 'reject', c); } catch (e: any) { alert(e.response?.data?.error || 'Could not reject'); } load(); }}>Reject</button>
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

          // Managers and admins always see these three tabs, even when empty
          const ALWAYS = isStaff ? ['reviews', 'halts', 'approvals'] : [];
          if (!items.length && !ALWAYS.length) return null;
          const groups = ATTN_GROUPS.map(g => ({ ...g, items: items.filter(i => g.kinds.includes(i.kind)) })).filter(g => g.items.length || ALWAYS.includes(g.key));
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
                  <button key={g.key} role="tab" aria-selected={g.key === current.key} className={`filter-tab${g.key === current.key ? ' active' : ''}`} onClick={() => { setAttnGroup(g.key); setAttnAll(false); }}>
                    {g.label}<span className="filter-tab__count">{g.items.length}</span>
                  </button>
                ))}
              </div>
              <div className="attn-list">
                {!visible.length && <p className="rec-muted" style={{ padding: '12px 16px', margin: 0 }}>Nothing waiting here.</p>}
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
          {/* Today's Priorities */}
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
                      <span style={{ marginLeft: 5, fontSize: 11, fontWeight: 700, opacity: taskFilter === key ? 0.75 : 0.5, color: key === 'overdue' ? '#c62828' : undefined }}>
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
                    task.priority === 'urgent' ? { background: '#f8f8f8', borderLeft: '3px solid #c62828' } :
                    task.priority === 'high'   ? { background: '#f8f8f8', borderLeft: '3px solid #ffdd00' } : undefined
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
                          <span title={(task as any).waiting_on.length ? `Work starts once ${(task as any).waiting_on.join(', ')} accept` : 'Starting…'} style={{ fontSize: 11, fontWeight: 700, padding: '1px 6px', borderRadius: 8, textTransform: 'capitalize', background: 'rgba(255,221,0,0.10)', color: '#000', border: '1px solid rgba(255,221,0,0.3)' }}>
                            Accepted · waiting on {(task as any).waiting_on.join(', ') || 'others'}
                          </span>
                        )}
                        {(task.acceptance_status as string) === 'upcoming' && (
                          <span title="You accepted this stage — it starts when the earlier stages finish" style={{ fontSize: 11, fontWeight: 700, padding: '1px 6px', borderRadius: 8, textTransform: 'capitalize', background: 'rgba(0,0,0,0.08)', color: 'var(--blue)', border: '1px solid rgba(0,0,0,0.25)' }}>
                            Upcoming · Stage {((task as any).my_stage_idx ?? 0) + 1}
                          </span>
                        )}
                        {task.priority && (() => {
                          const p = task.priority as string;
                          const map: Record<string, { bg: string; color: string; border: string }> = {
                            urgent: { bg: '#f8f8f8', color: '#c62828', border: '#f3b8b3' },
                            high:   { bg: '#f8f8f8', color: '#000', border: '#ffee80' },
                            medium: { bg: '#f2f2f2', color: '#000', border: '#ffee80' },
                            low:    { bg: '#f8f8f8', color: '#1f7a4d', border: '#a9d3ba' },
                          };
                          const s = map[p];
                          if (!s) return null;
                          return (
                            <span style={{ fontSize: 11, fontWeight: 700, padding: '1px 5px', borderRadius: 8, textTransform: 'capitalize', background: s.bg, color: s.color, border: `1px solid ${s.border}` }}>
                              {p} 
                            </span>
                          );
                        })()}
                        {effectiveEst(task) > 0 && ['accepted', 'review'].includes(task.acceptance_status) && liveSeconds(task) > effectiveEst(task) && (
                          <span style={{ fontSize: 11, fontWeight: 700, padding: '1px 5px', borderRadius: 8, textTransform: 'capitalize', background: '#f8f8f8', color: '#c62828', border: '1px solid #f3b8b3' }}>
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
                            <span style={{ color: dl.overdue ? 'var(--red, #c62828)' : dl.urgent ? 'var(--ink)' : undefined, fontWeight: dl.urgent ? 700 : undefined }}>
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
                        className="btn-secondary btn-sm" style={{ whiteSpace: 'nowrap', marginLeft: 4 }}
                        title="Request time extension">
                        <Clock size={12} /> Regularise
                      </button>
                    )}

                    {(task.acceptance_status === 'accepted' || task.assignee_role === 'review' || (task.ticket_type_id && task.rejection_log)) && task.status !== 'in_review' && (
                      <div className="cap-task-row__timer">
                        {task.assignee_role === 'review' && (
                          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--blue)', background: 'rgba(0,0,0,0.08)', padding: '2px 7px', borderRadius: 12, marginRight: 4 }}>Reviewing</span>
                        )}
                        {liveSec > 0 && (
                          <span className={`cap-timer-time${isRunning ? ' cap-timer-time--running' : ''}`}>
                            <RollTime text={fmtSeconds(liveSec)} running={isRunning} />
                          </span>
                        )}
                        {isRunning ? (
                          <TimeRing part={effectiveEst(task) > 0 ? liveSec / effectiveEst(task) : 0}><button
                            className="cap-timer-btn cap-timer-btn--pause"
                            title="Pause"
                            onClick={() => handleTimer(task.id, 'pause')}
                          >
                            <Pause size={12} />
                          </button></TimeRing>
                        ) : task.assignee_role === 'employee' || task.assignee_role == null ? (
                          <TimeRing part={effectiveEst(task) > 0 ? liveSec / effectiveEst(task) : 0}><button
                            className="cap-timer-btn cap-timer-btn--start"
                            title="Start"
                            onClick={() => handleTimer(task.id, 'start')}
                          >
                            <Play size={12} />
                          </button></TimeRing>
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
                  className="btn-secondary btn-sm"
                >‹</button>
                <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{priorityPage} / {priorityTotalPages}</span>
                <button
                  onClick={() => setPriorityPage(p => Math.min(priorityTotalPages, p + 1))}
                  disabled={priorityPage === priorityTotalPages}
                  className="btn-secondary btn-sm"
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
                      <div key={rt.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', background: 'var(--bg-sand)', borderRadius: 12 }}>
                        <RefreshCw size={13} color="#ccc" style={{ flexShrink: 0 }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rt.title}{(rt as any).overdue_date && <span style={{ color: 'var(--red, #c62828)', fontWeight: 600, fontSize: 12 }}> · Overdue (was due {fmtDate((rt as any).overdue_date)})</span>}</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                            <div style={{ flex: 1, height: 3, background: '#ccc', borderRadius: 99 }}>
                              <div style={{ width: `${pct}%`, height: '100%', background: pct >= 100 ? '#1f7a4d' : '#ccc', borderRadius: 99, transition: 'width 1s linear' }} />
                            </div>
                            <span className={`cap-timer-time${rt.timer_running ? ' cap-timer-time--running' : ''}`} style={{ fontSize: 12, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: rt.timer_running ? '#ccc' : 'var(--ink-muted)', minWidth: 52 }}>
                              <RollTime text={fmtSeconds(Math.round(liveSec))} running={rt.timer_running} />
                            </span>
                          </div>
                        </div>
                        {(rt as any).recurring_task_id && (user?.role === 'admin' || user?.role === 'manager' || (rt as any).created_by === user?.id) && (
                          <button className="cap-timer-btn" title="Stop repeating" aria-label="Stop repeating" onClick={async () => { if (await calendarApi.stopRecurring((rt as any).recurring_task_id)) load(); }}><StopCircle size={12} /></button>
                        )}
                        {rt.timer_running ? (
                          <TimeRing part={estSec > 0 ? liveSec / estSec : 0}><button className="cap-timer-btn cap-timer-btn--pause" onClick={() => tasksApi.timer(rt.id, 'pause').then(load)} title="Pause"><Pause size={12} /></button></TimeRing>
                        ) : (
                          <TimeRing part={estSec > 0 ? liveSec / estSec : 0}><button className="cap-timer-btn cap-timer-btn--start" onClick={() => tasksApi.timer(rt.id, 'start').then(load).catch((err: any) => alert(err?.response?.data?.error || "Couldn't start this"))} title="Start"><Play size={12} /></button></TimeRing>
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
                    <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#1f7a4d', flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.task_title}</div>
                      <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 1 }}>{a.project_name}</div>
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
                <Link to="/projects" style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}>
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
                      {p.client_name && <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{p.client_name}</div>}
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
        <DoneDialog task={doneConfirmTask} checklist={doneModalChecklist} onToggle={toggleDoneItem} files={doneDeliverables} setFiles={setDoneDeliverables}
          link={doneLinkInput} setLink={setDoneLinkInput} note={doneNote} setNote={setDoneNote} onConfirm={confirmDone}
          onClose={() => { setDoneConfirmTask(null); setDoneModalChecklist([]); setDoneDeliverables([]); setDoneLinkInput(''); setDoneNote(''); }} />
      )}
      {/* Decline comment modal */}
      {declineModal && (
        <Modal label="Decline ticket" title={declineModal.task.title} dismissible={false} onClose={() => setDeclineModal(null)}
          footer={<><button className="btn-secondary" onClick={() => setDeclineModal(null)}>Cancel</button><button className="btn-danger" onClick={submitDecline}>Decline</button></>}>
          <label className="form-label" htmlFor="decline-why">Why are you declining it?</label>
          <textarea id="decline-why" autoFocus className="form-input" rows={4} placeholder="Reason for declining" value={declineComment} onChange={(e) => setDeclineComment(e.target.value)} />
        </Modal>
      )}

      {/* Regularise modal */}
      {regulariseTask && (
        <Modal label="Request regularisation" title={regulariseTask.title} dismissible={false} onClose={() => setRegulariseTask(null)}
          footer={<>
            <button className="btn-secondary" onClick={() => setRegulariseTask(null)}>Cancel</button>
            <button className="btn-primary" disabled={regulariseLoading}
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
              {regulariseLoading ? 'Sending…' : 'Send request'}
            </button>
          </>}>
          <div className="fact-row">
            <div><small>Estimate</small><b>{regulariseTask.estimated_hours ? `${(regulariseTask.estimated_hours * 60).toFixed(0)} min` : '—'}</b></div>
            <div><small>Tracked today</small><b>{fmtSeconds(Math.round(regulariseTask.timer_running ? taskLiveSeconds(regulariseTask) : regulariseTask.tracked_seconds_today))}</b></div>
            <div><small>Buffer (20%)</small><b>{regulariseTask.estimated_hours ? `${(regulariseTask.estimated_hours * 0.2 * 60).toFixed(0)} min` : '—'}</b></div>
          </div>
          <label className="form-label" htmlFor="reg-why">Reason <small>(optional)</small></label>
          <textarea id="reg-why" autoFocus className="form-input" rows={3} placeholder="For example, the ticket was more complex than expected" value={regulariseReason} onChange={(e) => setRegulariseReason(e.target.value)} />
          <p className="modal-hint">Your request goes to the admin and pod manager for approval.</p>
        </Modal>
      )}

      {/* Task view canvas */}
      {viewTask && <TaskViewDrawer taskId={viewTask} onClose={() => setViewTask(null)} onChanged={load} />}
    </Layout>
  );
}

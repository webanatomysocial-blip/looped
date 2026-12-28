// Display stage for a task: Waiting → Accepted → Working → Submitted → Approved, or Rework after a rejection.
// Labels only — the stored task statuses are unchanged. Same words everywhere: Pending, Working, In review, Rework, Overdue, Completed.
export type TaskStage = 'pending_approval' | 'draft' | 'rejected' | 'waiting' | 'accepted' | 'working' | 'submitted' | 'rework' | 'overdue' | 'approved';

export const TASK_STAGE_LABELS: Record<TaskStage | 'all', string> = {
  all: 'All',
  pending_approval: 'Awaiting approval',
  draft: 'Draft',
  rejected: 'Request rejected',
  waiting: 'Not accepted',
  accepted: 'Accepted',
  working: 'Working',
  submitted: 'In review',
  rework: 'Rework',
  overdue: 'Overdue',
  approved: 'Completed',
};

// The ticket tabs, in the order a ticket moves. Same words as the dashboard and the WhatsApp reports; the row badge
// keeps the finer detail (e.g. "Not accepted" vs "Accepted" inside Pending).
export const TASK_TABS: { key: string; label: string; stages: TaskStage[] }[] = [
  { key: 'requests', label: 'Requests', stages: ['pending_approval', 'draft', 'rejected'] },
  { key: 'pending', label: 'Pending', stages: ['waiting', 'accepted'] },
  { key: 'working', label: 'Working', stages: ['working'] },
  { key: 'in_review', label: 'In review', stages: ['submitted'] },
  { key: 'rework', label: 'Rework', stages: ['rework'] },
  { key: 'overdue', label: 'Overdue', stages: ['overdue'] },
  { key: 'completed', label: 'Completed', stages: ['approved'] },
];

// Reuse the existing badge colours
export const TASK_STAGE_BADGE: Record<TaskStage, string> = {
  pending_approval: 'pending_approval',
  draft: 'draft',
  rejected: 'overdue',
  waiting: 'todo',
  accepted: 'pending_manager',
  working: 'in_progress',
  submitted: 'in_review',
  rework: 'overdue',
  overdue: 'overdue',
  approved: 'completed',
};

// Past its deadline: the due time, or 7 pm (end of the work day) when none is set, in India time — the same rule the
// server uses for WhatsApp alerts and reports, so the dashboard, Reports and messages agree
export function isPastDue(t: any, now = Date.now()): boolean {
  if (!t.due_date) return false;
  const d = String(t.due_date).slice(0, 10);
  const end = Date.parse(`${d}T${t.due_time ? String(t.due_time).slice(0, 5) : '19:00'}:00+05:30`);
  return Number.isFinite(end) && now > end;
}
// Overdue for counting: still open and past its deadline. In review counts as handed in, not late
export const isOverdue = (t: any) => !['completed', 'cancelled', 'draft', 'pending_approval', 'in_review'].includes(t.status) && isPastDue(t);

export function taskStage(t: any): TaskStage {
  if (t.status === 'completed') return 'approved';
  // A request a manager turned down comes back as a draft carrying the reason
  if (t.status === 'draft') return t.crosspod_note ? 'rejected' : 'draft';
  if (t.status === 'pending_approval') return 'pending_approval';
  // Sent back after a rejection and not yet resubmitted
  if (t.in_rework || t.has_rejected_approval) return 'rework';
  if (t.status === 'in_review') return 'submitted';
  if (t.status === 'overdue' || isPastDue(t)) return 'overdue';
  if (t.status === 'in_progress') return 'working';
  // To Do: still waiting for the person to accept, or accepted but not started
  const waiting = t.ticket_type_id
    ? t.xlr8_status === 'pending_assignee'
    : (t.assignees || []).some((a: any) => a.assignee_role === 'employee' && a.acceptance_status === 'pending');
  return waiting ? 'waiting' : 'accepted';
}

// Same rework rule as the task list, from a ticket's log: latest step is a rejection
const STEP_ACTIONS = ['manager_declined', 'admin_declined', 'work_done', 'next_stage', 'sent_to_admin', 'manager_approved', 'admin_approved', 'completed'];
export function reworkFromLog(log: { action?: string }[] = []): boolean {
  const last = [...log].reverse().find((e) => STEP_ACTIONS.includes(e.action || ''));
  return last?.action === 'manager_declined' || last?.action === 'admin_declined';
}

import React, { useEffect, useRef, useState } from 'react';
import SendBackStagePicker from '../components/UI/SendBackStagePicker';
import { taskStage, TASK_STAGE_LABELS, TASK_STAGE_BADGE, TASK_TABS } from '../utils/taskStatus';
import { fmtDateTime, toDate } from '../utils/date';
import { useLocation, useNavigate } from 'react-router-dom';

const URL_RE_G = /https?:\/\/[^\s<>"]+|(?<![a-zA-Z0-9@])([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,6}(\/[^\s<>"]*)?(?=[^a-zA-Z0-9]|$)/g;
function parseTs(s: any): Date {
  if (!s) return new Date(NaN);
  const str = String(s);
  const iso = str.includes('T') || str.includes('Z') || str.includes('+') ? str : str.replace(' ', 'T') + 'Z';
  return new Date(Number(str) || iso);
}
function linkifyHtml(text: string) {
  return text.replace(URL_RE_G, url => {
    const href = /^https?:\/\//.test(url) ? url : `https://${url}`;
    return `<a href="${href}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;text-decoration:underline">${url}</a>`;
  });
}
function DescEditor({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const skipSync = useRef(false);
  useEffect(() => {
    if (!ref.current || skipSync.current) return;
    ref.current.innerHTML = value ? linkifyHtml(value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')) : '';
  }, [value]);
  return (
    <div
      ref={ref}
      contentEditable
      suppressContentEditableWarning
      data-placeholder={placeholder}
      onInput={() => { skipSync.current = true; onChange(ref.current?.innerText || ''); setTimeout(() => { skipSync.current = false; }, 0); }}
      onClick={e => { const a = (e.target as HTMLElement).closest('a'); if (a) { e.preventDefault(); window.open(a.getAttribute('href')!, '_blank', 'noopener,noreferrer'); } }}
      onPaste={e => {
        e.preventDefault();
        const text = e.clipboardData.getData('text/plain');
        const html = linkifyHtml(text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'));
        document.execCommand('insertHTML', false, html);
        skipSync.current = true; onChange(ref.current?.innerText || ''); setTimeout(() => { skipSync.current = false; }, 0);
      }}
      style={{ minHeight: 72, fontSize: 13, padding: '8px 10px', lineHeight: 1.6, wordBreak: 'break-word', whiteSpace: 'pre-wrap', outline: 'none', color: 'var(--ink)', cursor: 'text' }}
    />
  );
}
import { format } from 'date-fns';
import { Plus, CheckSquare, Send, X, Play, Pause, Check, Clock, AlertTriangle, Pencil, CheckCircle2, XCircle, RefreshCw, Circle, MinusCircle, Paperclip, Link2, Trash2, ExternalLink, ChevronDown, ChevronRight, StopCircle } from 'lucide-react';
import Layout from '../components/Layout/Layout';
import { getChecklistForCategory } from '../data/categoryChecklists';

const PAGE_SIZE = 1e9;   // one scrolling list, no pages

function fmtHours(h: number): string {
  const hrs = Math.floor(h);
  const mins = Math.round((h - hrs) * 60);
  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}
import Badge from '../components/UI/Badge';
import Avatar, { MiniAvatar } from '../components/UI/Avatar';
import IdCardModal from '../components/UI/IdCardModal';
import AttachmentMeta from '../components/UI/AttachmentMeta';
import Drawer from '../components/UI/Drawer';
import { useAuth } from '../contexts/AuthContext';
import { tasksApi, projectsApi, usersApi, approvalsApi, capacityApi, xlr8Api, calendarApi, categoriesApi } from '../services/api';
import { Task, Project, User } from '../types';
import TaskViewDrawer from '../components/UI/TaskViewDrawer';
import { StagePlanPreview } from '../components/UI/StagePlan';
import CustomStagesModal, { CustomStages } from '../components/UI/CustomStagesModal';
import ReviewAttachments from '../components/UI/ReviewAttachments';
import StageChecklist from '../components/UI/StageChecklist';
import ChecklistEditor, { CheckItem, cleanItems, forCurrentStage, StageTag } from '../components/UI/ChecklistEditor';

// Stages customised in the form live here (not in the template list) until the ticket is submitted
const CUSTOM_TYPE_ID = -1;
import '../css/pages/Tasks.css';

export default function Tasks() {
  const { user } = useAuth();
  const [tasks, setTasks]       = useState<Task[]>([]);
  // "New ▾" menu: Task / Recurring task; closes on outside click
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!newMenuOpen) return;
    const close = (e: MouseEvent) => { if (!newMenuRef.current?.contains(e.target as Node)) setNewMenuOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setNewMenuOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [newMenuOpen]);
  const location = useLocation();
  const navigate = useNavigate();
  const [projects, setProjects] = useState<Project[]>([]);
  // Every project, for the create form; picking another pod's project needs that pod manager's approval
  const [allProjects, setAllProjects] = useState<Project[]>([]);
  const [resubmitOf, setResubmitOf] = useState<number | null>(null);
  const [shownPods, setShownPods] = useState<string[]>([]);
  const [users, setUsers]       = useState<User[]>([]);
  const [loading, setLoading]   = useState(true);
  const [showModal, setShowModal]               = useState(false);

  const [roleTab, setRoleTab]                   = useState<'admin'|'manager'|'employee'>('employee');
  const [assignCategoryTab, setAssignCategoryTab] = useState<number | 'all'>('all');
  const [approvalFlow, setApprovalFlow]         = useState<User[]>([]);
  const [flowRoleTab, setFlowRoleTab]           = useState<'admin'|'manager'|'employee'|'client'>('employee');
  const [flowCategoryTab, setFlowCategoryTab]   = useState<number | 'all'>('all');
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [selectedTask, setSelectedTask]         = useState<Task | null>(null);
  const [approvalTitle, setApprovalTitle]       = useState('');
  const [filterStatus, setFilterStatus]         = useState('all');
  const [clientFilter, setClientFilter]         = useState<number | 'all'>('all');
  // Admins/managers open on their own tickets; they can switch to everyone or one employee (view only)
  const [employeeFilter, setEmployeeFilter]     = useState<number | 'all' | 'mine'>('mine');
  const [openGroups, setOpenGroups]             = useState<Set<number>>(new Set());
  const [editTask, setEditTask]                 = useState<Task | null>(null);
  const [editTab, setEditTab]                   = useState<'edit' | 'history'>('edit');
  const [taskLog, setTaskLog]                   = useState<any[]>([]);
  const [expandedTaskId, setExpandedTaskId]     = useState<number | null>(null);
  const [expandedLog, setExpandedLog]           = useState<Record<number, any[]>>({});
  const [editForm, setEditForm]                 = useState({ title: '', description: '', due_date: '', due_time: '', est_hours: '', est_minutes: '0', working_person_id: '', task_manager_id: '', priority: 'medium', project_id: '' });
  const [editChecklist, setEditChecklist]       = useState<{ id: number; text: string; completed: boolean; was: boolean; stage_name?: string | null }[]>([]);
  const [editStageAssignments, setEditStageAssignments] = useState<Record<number, { user_ids: number[]; est_hours: string; est_minutes: string }>>({});
  const [editStageSearchOpen, setEditStageSearchOpen] = useState<Record<number, boolean>>({});
  const [editStageSearchTerm, setEditStageSearchTerm] = useState<Record<number, string>>({});

  const [editRoleTab, setEditRoleTab]           = useState<'admin'|'manager'|'employee'>('employee');
  const [viewTask, setViewTask]                 = useState<number | null>(null);

  const [form, setForm] = useState({
    title: '', description: '', project_id: '',
    working_person_id: '', task_manager_id: '',
    due_date: '', due_time: '18:00',
    checklist: [{ text: '', checked: false }] as { text: string; checked: boolean }[],
    est_hours: '', est_minutes: '0',
    ticket_type_id: '', priority: 'medium',
  });
  // Per ticket: leave out the final admin approval and/or the client review
  const [skipFinal, setSkipFinal] = useState({ admin: false, client: false });
  const [ticketTypes, setTicketTypes] = useState<{ id: number; name: string; stages: any[]; checklist: { text: string; checked: boolean }[]; is_custom?: boolean | number; final_approval?: any }[]>([]);
  const [customStagesOpen, setCustomStagesOpen] = useState<'new' | 'edit' | null>(null);
  const setFormCustomStages = (c: CustomStages | null) => setTicketTypes(prev => [
    ...prev.filter(t => t.id !== CUSTOM_TYPE_ID),
    ...(c ? [{ id: CUSTOM_TYPE_ID, name: c.name, stages: c.stages, checklist: [], is_custom: true, final_approval: c.final_approval }] : []),
  ]);
  const formCustomStages = (): CustomStages | null => {
    if (String(form.ticket_type_id) !== String(CUSTOM_TYPE_ID)) return null;
    const t = ticketTypes.find(x => x.id === CUSTOM_TYPE_ID);
    return t ? { name: t.name, stages: t.stages, final_approval: t.final_approval } : null;
  };
  // stageAssignments[stage_idx] = { user_ids, est_hours, est_minutes, skipped, is_reviewer }
  const [stageAssignments, setStageAssignments] = useState<Record<number, { user_ids: number[]; est_hours: string; est_minutes: string; skipped?: boolean; is_reviewer?: boolean; cross_pod?: boolean; checklist?: CheckItem[]; skip_checklist?: boolean; stage_due?: string }>>({});
  const [stageChecklistOpen, setStageChecklistOpen] = useState<Record<number, boolean>>({});
  const [stageSearchOpen, setStageSearchOpen] = useState<Record<number, boolean>>({});
  // Inline "+ add stage" between stages: which gap is open, and the category picked there
  const [categories, setCategories] = useState<{ id: number; name: string }[]>([]);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [insertCat, setInsertCat] = useState('');
  // Insert a stage at position `at`. The ticket switches to its own copy of the stages
  // (the ticket type template is untouched); picks for later stages move down with them.
  const insertStage = (at: number, catValue: string) => {
    const tt = ticketTypes.find(t => String(t.id) === String(form.ticket_type_id));
    if (!tt) return;
    const cat = categories.find(c => String(c.id) === catValue);
    const stage = catValue === 'admin' ? { type: 'admin' as const }
      : cat ? { type: 'employee' as const, category_id: cat.id, category_name: cat.name } : null;
    if (!stage) return;
    const stages = [...tt.stages.slice(0, at), stage, ...tt.stages.slice(at)];
    setFormCustomStages({
      name: tt.is_custom ? tt.name : `${tt.name} (edited)`,
      stages,
      final_approval: { adminRequired: true, adminSkippable: true, clientOptional: true, ...(tt.final_approval || {}) },
    });
    const shift = <T,>(rec: Record<number, T>): Record<number, T> =>
      Object.fromEntries(Object.entries(rec).map(([k, v]) => [Number(k) >= at ? Number(k) + 1 : Number(k), v]));
    setStageAssignments(prev => shift(prev));
    setStageChecklistOpen(prev => shift(prev));
    setStageSearchOpen(prev => shift(prev));
    setForm(f => ({ ...f, ticket_type_id: String(CUSTOM_TYPE_ID) }));
    setInsertAt(null);
    setInsertCat('');
  };
  const [stageSearchTerm, setStageSearchTerm] = useState<Record<number, string>>({});
  // XLR8 ticket workflow modal
  const [ticketActionTask, setTicketActionTask] = useState<any>(null);
  const [ticketEligible, setTicketEligible] = useState<any[] | null>(null);
  const [ticketActionLoading, setTicketActionLoading] = useState(false);
  const [ticketDeclineComment, setTicketDeclineComment] = useState('');
  const [showTicketDecline, setShowTicketDecline] = useState(false);
  const [ticketReturnIdx, setTicketReturnIdx] = useState<number | null>(null);
  const [doneConfirmTask, setDoneConfirmTask] = useState<Task | null>(null);
  const [doneModalChecklist, setDoneModalChecklist] = useState<{ id: number; text: string; completed: boolean }[]>([]);
  const [doneDeliverables, setDoneDeliverables] = useState<{ id: number; type: string; name: string; url: string }[]>([]);
  const [doneLinkInput, setDoneLinkInput] = useState('');
  const [doneUploading, setDoneUploading] = useState(false);
  const [capacityWarnings, setCapacityWarnings] = useState<string[]>([]);

  const canCreate = user?.role !== 'client';
  const [showRecurringModal, setShowRecurringModal] = useState(false);
  const [recurringForm, setRecurringForm] = useState({ title: '', description: '', doc_link: '', recurrence_type: 'weekly', recurrence_days: [] as number[], day_of_month: '1', estimated_hours: '1', estimated_minutes: '0', project_id: '', assigned_to: '', end_date: '' });
  const [podTab, setPodTab] = useState<'all' | 'pod1' | 'pod2'>('all');

  const load = async (pod?: string) => {
    setLoading(true);
    const podParam = user?.role === 'admin' ? (pod === 'all' ? undefined : pod) : user?.role === 'manager' ? (user?.pod ?? undefined) : undefined;
    const [t, p] = await Promise.allSettled([tasksApi.list(undefined, podParam), projectsApi.list()]);
    if (t.status === 'fulfilled') setTasks(t.value.data);
    if (p.status === 'fulfilled') setProjects(p.value.data);
    setLoading(false);
    if (canCreate) {
      try { const u = await usersApi.list(); setUsers(u.data); } catch {}
      try { const ap = await projectsApi.listAll(); setAllProjects(ap.data); } catch {}
    }
  };

  useEffect(() => { load(podTab); }, [podTab]);

  // Loaded with the page and again whenever the form needs it while the list is empty: one failed request (e.g. during a
  // server restart) used to leave the Ticket Type list empty until a full page reload
  const [typesError, setTypesError] = useState(false);
  const loadTypes = () => xlr8Api.getTicketTypes().then((r) => { setTicketTypes(r.data); setTypesError(false); }).catch(() => setTypesError(true));
  useEffect(() => { if (canCreate && form.project_id && !ticketTypes.length) loadTypes(); }, [form.project_id]);
  useEffect(() => {
    if (canCreate) loadTypes();
    if (canCreate) categoriesApi.list().then((r) => setCategories(r.data || [])).catch(() => {});
  }, [canCreate]);

  useEffect(() => {
    const refresh = () => load(podTab);
    window.addEventListener('wd:new-notification', refresh);
    return () => window.removeEventListener('wd:new-notification', refresh);
  }, [podTab]);


  const [creating, setCreating] = useState(false);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    try { await submitNew(e); } finally { setCreating(false); }
  };
  // The ticket form's stages as the server takes them (also used for the live stage plan)
  const formStageAssignments = (tt: any) => (tt?.stages || []).map((stg: any, idx: number) => {
      const v = stageAssignments[idx] || { user_ids: [], est_hours: '', est_minutes: '0' };
      const dec = (v.est_hours ? Number(v.est_hours) : 0) + (v.est_minutes ? Number(v.est_minutes) / 60 : 0);
      const isReviewer = v.is_reviewer || stg?.type === 'manager' || stg?.type === 'admin' || stg?.reviewer === true;
      // Each stage's own checklist (edited here, or the type's default); skip_checklist = this stage gets none
      return { stage_idx: idx, user_ids: v.skipped ? [] : v.user_ids, est_hours: v.skipped ? 0 : dec, skipped: !!v.skipped, is_reviewer: !!isReviewer, checklist: cleanItems(v.checklist ?? stg?.checklist), skip_checklist: !!v.skip_checklist, ...(v.stage_due && !v.skipped ? { stage_due: v.stage_due } : {}) };
    })
    .filter((s: any) => s.user_ids.length > 0 || s.est_hours > 0 || s.skipped || s.checklist.length > 0 || s.skip_checklist);
  const planBody = (() => {
    if (!showModal || !form.ticket_type_id) return null;
    const tt = ticketTypes.find(t => String(t.id) === String(form.ticket_type_id));
    if (!tt) return null;
    const sa = formStageAssignments(tt).map(({ stage_idx, user_ids, est_hours, skipped, stage_due }: any) => ({ stage_idx, user_ids, est_hours, skipped, stage_due }));
    if (!sa.some((s: any) => s.user_ids.length || s.est_hours > 0)) return null;
    return { ...(formCustomStages() ? { custom_stages: formCustomStages() } : { ticket_type_id: Number(form.ticket_type_id) }), due_date: form.due_date || null, due_time: form.due_time || null, priority: form.priority || 'medium', stage_assignments: sa };
  })();

  const submitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    const isXlr8 = !!form.ticket_type_id;

    if (isXlr8) {
      if (!form.ticket_type_id) { alert('Please select a Ticket Type.'); return; }
      if (!form.due_date) { alert('Please set a Due date.'); return; }
      if (!form.description?.trim()) { alert('Please add a Description.'); return; }
      // Validate each employee stage has at least one person assigned
      const tt = ticketTypes.find(t => String(t.id) === String(form.ticket_type_id));
      if (tt) {
        for (let i = 0; i < tt.stages.length; i++) {
          const stage = tt.stages[i];
          if (stage.type === 'manager' || stage.type === 'admin') continue;
          const sa = stageAssignments[i];
          if (sa?.skipped) continue;
          if (!sa || sa.user_ids.length === 0) {
            alert(`Please assign at least one employee to Stage ${i + 1} (${stage.category_name}).`);
            return;
          }
        }
      }
      // Require est_hours for every stage
      const tt2 = ticketTypes.find(t => String(t.id) === String(form.ticket_type_id));
      if (tt2) {
        for (let i = 0; i < tt2.stages.length; i++) {
          const sa = stageAssignments[i];
          if (sa?.skipped) continue;
          const stageMin = (Number(sa?.est_hours) || 0) * 60 + (Number(sa?.est_minutes) || 0);
          if (stageMin === 0) {
            alert(`Please set an estimated time for Stage ${i + 1} (${tt2.stages[i].category_name || tt2.stages[i].type}).`);
            return;
          }
        }
      }
      // Block if stage est hours exceed total est hours
      const totalMin = (Number(form.est_hours) || 0) * 60 + (Number(form.est_minutes) || 0);
      const allocMin = Object.values(stageAssignments).reduce((sum, v) => sum + (v.skipped ? 0 : (Number(v.est_hours) || 0) * 60 + (Number(v.est_minutes) || 0)), 0);
      if (totalMin > 0 && allocMin > totalMin) {
        alert('Stage estimated hours exceed the total estimated time. Please reduce stage hours or increase the total.');
        return;
      }
      try {
        const sa = formStageAssignments(tt2);
        const r = await xlr8Api.createTicket({
          title: form.title,
          description: form.description || null,
          project_id: Number(form.project_id),
          ...(formCustomStages() ? { custom_stages: formCustomStages() } : { ticket_type_id: Number(form.ticket_type_id) }),
          due_date: form.due_date || null,
          due_time: form.due_time || null,
          stage_assignments: sa,
          priority: form.priority || 'medium',
          replaces_id: resubmitOf,
          skip_admin: skipFinal.admin, skip_client: skipFinal.client,
        });
        setShowModal(false);
        setResubmitOf(null);
        if (r.data?.crosspod_pending?.length) alert(`Sent to the ${r.data.crosspod_pending.map(podName).join(' & ')} manager for approval. The ticket starts once they approve.`);
        load();
      } catch (err: any) { alert(err.response?.data?.error || 'Error'); }
      return;
    }

    if (approvalFlow.length === 0) {
      alert('Please add at least one approver in the Approvers (Sequential) section.');
      return;
    }
    try {
      const estHrs = form.est_hours ? Number(form.est_hours) + Number(form.est_minutes) / 60 : null;
      const res = await tasksApi.create({
        title: form.title,
        description: form.description || null,
        project_id: Number(form.project_id),
        working_person_id: form.working_person_id ? Number(form.working_person_id) : null,
        task_manager_id: form.task_manager_id ? Number(form.task_manager_id) : null,
        due_date: form.due_date || null,
        due_time: form.due_time || null,
        checklist: form.checklist.filter(i => i.text),
        estimated_hours: estHrs,
        priority: form.priority || 'medium',
        approval_flow: approvalFlow.map(u => u.id),
        replaces_id: resubmitOf,
      });
      if (res.data.warnings?.length) setCapacityWarnings(res.data.warnings);
      setShowModal(false);
      setResubmitOf(null);
      if (res.data?.crosspod_pending?.length) alert(`Sent to the ${res.data.crosspod_pending.map(podName).join(' & ')} manager for approval. The ticket starts once they approve.`);
      load();
    } catch (err: any) { alert(err.response?.data?.error || 'Error'); }
  };

  const handleDraft = async () => {
    if (!form.title.trim()) { alert('Please enter a title.'); return; }
    if (!form.project_id) { alert('Please select a project.'); return; }
    const isXlr8 = !!form.ticket_type_id;
    const draftExtra = { draft_form: JSON.stringify({ form, stageAssignments, approvalFlow, customStages: formCustomStages(), skipFinal }), replaces_id: resubmitOf };
    try {
      if (isXlr8) {
        await xlr8Api.createTicket({
          ...draftExtra,
          title: form.title, description: form.description || null,
          project_id: Number(form.project_id),
          ...(formCustomStages() ? { custom_stages: formCustomStages() } : { ticket_type_id: form.ticket_type_id ? Number(form.ticket_type_id) : undefined }),
          due_date: form.due_date || null,
          draft: true,
        } as any);
      } else {
        await tasksApi.create({
          title: form.title, description: form.description || null,
          project_id: Number(form.project_id),
          due_date: form.due_date || null,
          due_time: form.due_time || null,
          checklist: form.checklist.filter(i => i.text),
          draft: true,
          ...draftExtra,
        } as any);
      }
      setShowModal(false);
      setResubmitOf(null);
      load();
    } catch (err: any) { alert(err.response?.data?.error || 'Error'); }
  };

  // ── XLR8 ticket workflow actions ─────────────────────────────────────────
  const openTicketAction = async (task: any) => {
    setTicketActionTask(task); setTicketEligible(null); setShowTicketDecline(false); setTicketDeclineComment('');
    // For assignment (no assignee yet), immediately fetch eligible employees
    if (!task.xlr8_assignee_id) {
      try {
        const r = await xlr8Api.acceptTicket(task.id);
        if (r.data.auto_assigned) { setTicketActionTask(null); load(); return; }
        setTicketEligible(r.data.eligible);
      } catch (err: any) {
        setTicketActionTask(null);
        load(); // Reload to get fresh state — ticket may have been assigned already
      }
    }
  };

  const ticketAccept = async () => {
    if (!ticketActionTask) return;
    setTicketActionLoading(true);
    try {
      const r = await xlr8Api.acceptTicket(ticketActionTask.id);
      if (r.data.auto_assigned) { setTicketActionTask(null); load(); }
      else setTicketEligible(r.data.eligible);
    } catch (err: any) {
      setTicketActionTask(null);
      load();
    } finally { setTicketActionLoading(false); }
  };

  const ticketAssign = async (assigneeId: number) => {
    if (!ticketActionTask) return;
    setTicketActionLoading(true);
    try { await xlr8Api.assignTicket(ticketActionTask.id, assigneeId); setTicketActionTask(null); load(); }
    finally { setTicketActionLoading(false); }
  };

  const ticketReview = async (action: 'approve' | 'decline', comment?: string, skip_admin?: boolean) => {
    if (!ticketActionTask) return;
    setTicketActionLoading(true);
    try { await xlr8Api.reviewTicket(ticketActionTask.id, action, comment, skip_admin, action === 'decline' ? ticketReturnIdx : undefined); setTicketActionTask(null); setShowTicketDecline(false); load(); }
    finally { setTicketActionLoading(false); }
  };

  const ticketEmployeeAccept = async (taskId: number) => {
    setTicketActionLoading(true);
    try {
      await xlr8Api.employeeAccept(taskId);
      load();
    } catch (e: any) {
      const msg = e?.response?.data?.error || 'Could not accept ticket';
      alert(msg);
    } finally {
      setTicketActionLoading(false);
    }
  };

  const ticketEmployeeDeclineInline = async (taskId: number) => {
    try { await xlr8Api.employeeDecline(taskId); load(); }
    catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); }
  };

  const ticketMarkDone = async (taskId: number) => {
    try { await xlr8Api.markDone(taskId); load(); }
    catch (err: any) { alert(err?.response?.data?.error || "Couldn't mark this as done"); }
  };
  // ─────────────────────────────────────────────────────────────────────────

  const checkCapacity = async () => {
    const estHrs = form.est_hours ? Number(form.est_hours) + Number(form.est_minutes) / 60 : 0;
    if (!estHrs) return;
    const idsToCheck = [form.working_person_id].filter(Boolean).map(Number);
    if (!idsToCheck.length) return;

    // Scale capacity by task duration (7h per working day)
    let capacityDays = 1;
    if (form.due_date) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const due = new Date(form.due_date + 'T00:00:00');
      const diffDays = Math.round((due.getTime() - today.getTime()) / 86_400_000);
      if (diffDays > 1) capacityDays = diffDays;
    }
    const capacityHours = capacityDays * 7;

    try {
      const warns: string[] = [];
      for (const uid of idsToCheck) {
        const res = await capacityApi.check(uid, form.due_date || undefined);
        const total = res.data.estimated_hours_assigned + estHrs;
        if (total > capacityHours) {
          const assignee = users.find((u) => u.id === uid);
          const limitLabel = capacityDays > 1 ? `${capacityDays} days × 7h = ${capacityHours}h` : '7h';
          warns.push(`${assignee?.name || 'Assignee'} will be over capacity — ${res.data.estimated_hours_assigned.toFixed(1)}h already assigned + ${estHrs.toFixed(1)}h this ticket = ${total.toFixed(1)} / ${limitLabel}`);
        }
      }
      setCapacityWarnings(warns);
    } catch { /* silent */ }
  };

  const handleAccept = async (taskId: number, action: 'accept' | 'decline') => {
    try { await tasksApi.accept(taskId, action); } catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); }
    load();
  };

  const handleTimer = async (taskId: number, action: 'start' | 'pause' | 'done', taskObj?: Task) => {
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
    tasksApi.timer(taskId, action).then(() => load()).catch((e: any) => { if (e?.response?.status !== 409) alert(e?.response?.data?.error || `Couldn't ${action} the timer — please try again`); load(); });
  };

  const toggleDoneItem = async (idx: number) => {
    const item = doneModalChecklist[idx];
    const newCompleted = !item.completed;
    // Optimistic update
    setDoneModalChecklist(prev => prev.map((it, i) => i === idx ? { ...it, completed: newCompleted } : it));
    try { await tasksApi.updateChecklist(doneConfirmTask!.id, item.id, newCompleted); }
    catch { setDoneModalChecklist(prev => prev.map((it, i) => i === idx ? { ...it, completed: !newCompleted } : it)); }
  };

  const confirmDone = async () => {
    if (!doneConfirmTask) return;
    // Auto-save any link the user typed but forgot to click + Link
    if (doneLinkInput.trim()) {
      try { const r = await tasksApi.addDeliverableLink(doneConfirmTask.id, doneLinkInput.trim()); setDoneDeliverables(prev => [...prev, r.data]); } catch {}
      setDoneLinkInput('');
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

  const handleDelete = async (id: number) => {
    if (!confirm('Move this ticket to Deleted? You can restore it from the Deleted tab.')) return;
    try { await tasksApi.delete(id); load(); }
    catch (err: any) { alert(err.response?.data?.error || 'Delete failed'); }
  };

  const openEdit = async (task: Task) => {
    const estH = task.estimated_hours ?? 0;
    const employeeAssignee = task.assignees?.find(a => a.assignee_role === 'employee' || a.assignee_role === 'worker' as any);
    const managerAssignee  = task.assignees?.find(a => a.assignee_role === 'manager');
    setEditTask(task);
    setEditTab('edit');
    setEditRoleTab('employee');
    setEditForm({
      title:             task.title,
      description:       (task as any).description ?? '',
      due_date:          task.due_date ?? '',
      due_time:          task.due_time ?? '',
      est_hours:         estH > 0 ? String(Math.floor(estH)) : '',
      est_minutes:       estH > 0 ? String(Math.round((estH % 1) * 60)) : '0',
      working_person_id: employeeAssignee ? String(employeeAssignee.user_id) : '',
      task_manager_id:   managerAssignee  ? String(managerAssignee.user_id)  : '',
      priority:          (task as any).priority ?? 'medium',
      project_id:        (task as any).project_id ? String((task as any).project_id) : '',
    });
    // Load existing checklist items and stage assignments
    setEditStageAssignments({});
    try {
      const res = await tasksApi.get(task.id);
      setEditChecklist((res.data.checklist || []).map((c: any) => ({ id: c.id, text: c.text, completed: !!c.completed, was: !!c.completed, stage_name: c.stage_name })));
      // Build editStageAssignments from task_assignees grouped by stage_idx
      const saMap: Record<number, { user_ids: number[]; est_hours: string; est_minutes: string }> = {};
      for (const sa of (res.data.stage_assignees || [])) {
        const idx = sa.stage_idx ?? 0;
        if (!saMap[idx]) {
          const h = sa.est_hours ? Math.floor(Number(sa.est_hours)) : 0;
          const m = sa.est_hours ? Math.round((Number(sa.est_hours) % 1) * 60) : 0;
          saMap[idx] = { user_ids: [], est_hours: h > 0 ? String(h) : '', est_minutes: m > 0 ? String(m) : '0' };
        }
        // Someone who declined isn't pre-filled: the stage opens empty so the manager picks who goes there
        // (re-picking the same person asks them again)
        if (sa.user_id != null && sa.acceptance_status !== 'declined' && saMap[idx].user_ids.length === 0) saMap[idx].user_ids.push(sa.user_id);
      }
      setEditStageAssignments(saMap);
    } catch { setEditChecklist([]); }
    // Load workflow history for ticket tasks
    setTaskLog([]);
    if (task.ticket_type_id) {
      try { const r = await xlr8Api.getTicketLog(task.id); setTaskLog(r.data); } catch { /* ignore */ }
    }
  };

  // Dashboard "Reassign" sends us here with the task to fix; open its edit form once tasks load
  useEffect(() => {
    const id = (location.state as any)?.reassignTaskId;
    if (!id || !tasks.length) return;
    const t = tasks.find(x => Number(x.id) === Number(id));
    navigate(location.pathname, { replace: true, state: null });
    if (t) openEdit(t);
  }, [tasks, location.state]);

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTask) return;
    const estHrs = editForm.est_hours
      ? Number(editForm.est_hours) + Number(editForm.est_minutes) / 60
      : null;
    // For XLR8 tickets, total est is derived from stages — skip the top-level total vs stages check
    try {
      // Save stage assignments for XLR8 tickets
      if (editTask.ticket_type_id && Object.keys(editStageAssignments).length > 0) {
        const sa = Object.entries(editStageAssignments)
          .map(([idx, v]) => {
            const dec = (v.est_hours ? Number(v.est_hours) : 0) + (v.est_minutes ? Number(v.est_minutes) / 60 : 0);
            return { stage_idx: Number(idx), user_ids: v.user_ids, est_hours: dec };
          });
        await xlr8Api.updateStageAssignments(editTask.id, sa);
      }
      await tasksApi.update(editTask.id, {
        title:               editForm.title,
        description:         editForm.description || null,
        due_date:            editForm.due_date || null,
        due_time:            editForm.due_time || null,
        estimated_hours:     estHrs,
        working_person_id: editForm.working_person_id || null,
        task_manager_id:   editForm.task_manager_id   || null,
        priority:          editForm.priority,
        // Only admins may move a ticket to another project
        ...(user?.role === 'admin' && editForm.project_id && Number(editForm.project_id) !== Number((editTask as any).project_id) ? { project_id: Number(editForm.project_id) } : {}),
      });
      // Save any checklist item completions toggled during edit
      await Promise.all(
        editChecklist.filter(item => item.completed !== item.was).map(item => tasksApi.updateChecklist(editTask.id, item.id, item.completed))
      );
      setEditTask(null);
      load();
    } catch (err: any) { alert(err.response?.data?.error || 'Error'); }
  };

  const submitApproval = async () => {
    if (!selectedTask) return;
    try {
      await approvalsApi.submit({ task_id: selectedTask.id, title: approvalTitle });
      setShowApprovalModal(false);
      load();
    } catch (err: any) { alert(err.response?.data?.error || 'Error'); }
  };

  const addItem = () => setForm((f) => ({ ...f, checklist: [...f.checklist, { text: '', checked: false }] }));
  const updItem = (i: number, v: string) => { const c = [...form.checklist]; c[i] = { ...c[i], text: v }; setForm((f) => ({ ...f, checklist: c })); };
  const togItem = (i: number) => { const c = [...form.checklist]; c[i] = { ...c[i], checked: !c[i].checked }; setForm((f) => ({ ...f, checklist: c })); };
  const delItem = (i: number) => setForm((f) => ({ ...f, checklist: f.checklist.filter((_, idx) => idx !== i) }));

  const applyEmployeeChecklist = (userId: string) => {
    if (!userId) return;
    const emp = users.find(u => String(u.id) === userId);
    if (!emp?.categories?.length) return;
    const items: { text: string; checked: boolean }[] = [];
    for (const cat of emp.categories) {
      const tpl = getChecklistForCategory(cat.name);
      if (tpl) items.push(...tpl.items.map(i => ({ text: i.text, checked: i.checked })));
    }
    if (items.length) setForm((f) => ({ ...f, checklist: items }));
  };

  // Auto-assign pod manager when employee is selected
  const podManagerFor = (employeeId: string) => {
    if (!employeeId) return '';
    const emp = users.find(u => String(u.id) === employeeId);
    if (!emp?.pod) return '';
    const mgr = users.find(u => u.role === 'manager' && u.pod === emp.pod);
    return mgr ? String(mgr.id) : '';
  };

  const pickerProjects = allProjects.length ? allProjects : projects;
  const uniqUsers = <T extends { id: number }>(list: T[]) => [...new Map(list.map(u => [u.id, u])).values()];
  const podName = (pod?: string | null) => pod === 'pod1' ? 'Pod 1' : pod === 'pod2' ? 'Pod 2' : (pod || '');

  // Mirrors backend crossPodsFor: other pods touched by the chosen project or assigned employees
  const crossPodsPreview = (): string[] => {
    if (user?.role === 'admin' || !user?.pod) return [];
    const pods = new Set<string>();
    if (user.role === 'employee' && ticketTypes.find(t => String(t.id) === String(form.ticket_type_id))?.is_custom) pods.add(user.pod);
    const proj = pickerProjects.find(p => String(p.id) === String(form.project_id));
    if (proj?.pod && proj.pod !== user.pod) pods.add(proj.pod);
    const ids = form.ticket_type_id
      ? Object.values(stageAssignments).filter(v => !v.skipped).flatMap(v => v.user_ids)
      : [Number(form.working_person_id)].filter(Boolean);
    for (const id of ids) {
      const u = users.find(x => x.id === id);
      if ((u?.role === 'employee' || u?.role === 'manager') && u.pod && u.pod !== user.pod) pods.add(u.pod);
    }
    return [...pods];
  };

  // Manager can act on a cross-pod request only if it's waiting on their pod
  const canDecide = (task: any) => {
    if (user?.role === 'admin') return true;
    if (user?.role !== 'manager') return false;
    if (!task.crosspod_pods) return true;
    try { return (JSON.parse(task.crosspod_pods) as string[]).includes(user.pod ?? ''); } catch { return true; }
  };

  const decide = async (task: any, action: 'approve' | 'reject') => {
    let comment: string | undefined;
    if (action === 'reject') {
      const c = window.prompt('Reason for rejecting (sent to the creator):');
      if (c === null) return;
      comment = c;
    }
    try {
      const r = await tasksApi.managerApprove(task.id, action, comment);
      if (r.data?.crosspod_pending?.length) alert(`Approved. Still waiting on ${r.data.crosspod_pending.map(podName).join(', ')} manager.`);
    } catch (err: any) { alert(err.response?.data?.error || 'Could not update ticket'); }
    load(podTab);
  };

  // Reopen the create form with a rejected cross-pod task so the creator can fix and resend it
  const openDraft = (task: any) => {
    let saved: any = null;
    try { saved = task.draft_form ? JSON.parse(task.draft_form) : null; } catch { saved = null; }
    if (!saved?.form) { openResubmit(task); return; }
    setFormCustomStages(saved.customStages || null);
    setForm(saved.form);
    setStageAssignments(saved.stageAssignments || {});
    setApprovalFlow(saved.approvalFlow || []);
    setSkipFinal(saved.skipFinal || { admin: false, client: false });
    setCapacityWarnings([]);
    setResubmitOf(task.id);
    setShowModal(true);
  };

  const openResubmit = async (task: any) => {
    const full = (await tasksApi.get(task.id)).data;
    const isTemplate = ticketTypes.some(t => t.id === full.ticket_type_id && !t.is_custom);
    if (full.ticket_type_id && !isTemplate) {
      const tk = (await xlr8Api.getTicket(task.id)).data;
      setFormCustomStages({ name: tk.ticket_type_name || 'Custom stages', stages: tk.stages || [], final_approval: tk.final_approval });
    } else setFormCustomStages(null);
    setSkipFinal({ admin: !!Number(full.skip_admin), client: !!Number(full.skip_client) });
    const sa: Record<number, { user_ids: number[]; est_hours: string; est_minutes: string; skipped?: boolean; checklist?: CheckItem[]; skip_checklist?: boolean }> = {};
    const stageItems = ((full.checklist ?? []) as any[]).filter(c => c.stage_idx != null);
    if (full.ticket_type_id) for (const i of [...new Set(stageItems.map(c => Number(c.stage_idx)))]) {
      sa[i] = { user_ids: [], est_hours: '', est_minutes: '0', checklist: stageItems.filter(c => Number(c.stage_idx) === i).map(c => ({ text: c.text })) };
    }
    for (const a of (full.stage_assignees ?? task.assignees ?? []) as any[]) {
      if (a.stage_idx == null) continue;
      const i = Number(a.stage_idx);
      const h = Number(a.est_hours) || 0;
      if (!sa[i] || sa[i].est_hours === '') sa[i] = { user_ids: sa[i]?.user_ids ?? [], checklist: sa[i]?.checklist, est_hours: String(Math.floor(h)), est_minutes: String(Math.round((h % 1) * 60)) };
      if (a.skipped) sa[i].skipped = true;
      if (a.user_id && sa[i].user_ids.length === 0) sa[i].user_ids.push(a.user_id);
    }
    const est = Number(full.estimated_hours) || 0;
    setForm({
      title: full.title, description: full.description || '', project_id: String(full.project_id),
      working_person_id: full.assigned_to && !full.ticket_type_id ? String(full.assigned_to) : '', task_manager_id: '',
      due_date: full.due_date ? String(full.due_date).slice(0, 10) : '', due_time: full.due_time || '18:00',
      checklist: (full.checklist ?? []).some((c: any) => c.stage_idx == null) ? full.checklist.filter((c: any) => c.stage_idx == null).map((c: any) => ({ text: c.text, checked: !!c.completed })) : [{ text: '', checked: false }],
      est_hours: est ? String(Math.floor(est)) : '', est_minutes: est ? String(Math.round((est % 1) * 60)) : '0',
      ticket_type_id: !full.ticket_type_id ? '' : isTemplate ? String(full.ticket_type_id) : String(CUSTOM_TYPE_ID), priority: full.priority || 'medium',
    });
    setStageAssignments(sa);
    setApprovalFlow([]);
    setCapacityWarnings([]);
    setResubmitOf(task.id);
    setShowModal(true);
  };

  const [page, setPage] = useState(1);
  // "Added on" filter: any time, today, this week (Mon–Sun), this month, or a custom from–to range
  const [dateRange, setDateRange] = useState<'all' | 'today' | 'week' | 'month' | 'custom'>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dateBounds = ((): [string, string] | null => {
    const now = new Date();
    if (dateRange === 'today') return [ymd(now), ymd(now)];
    if (dateRange === 'week') {
      const mon = new Date(now); mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
      const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
      return [ymd(mon), ymd(sun)];
    }
    if (dateRange === 'month') return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
    if (dateRange === 'custom' && (customFrom || customTo)) return [customFrom || '0000-01-01', customTo || '9999-12-31'];
    return null;
  })();
  // Dashboard "Open task" sends us here: show the task's page, highlight its row, open its drawer
  const [highlightId, setHighlightId] = useState<number | null>(null);
  useEffect(() => {
    const id = Number((location.state as any)?.openTaskId);
    if (!id || !tasks.length) return;
    navigate(location.pathname, { replace: true, state: null });
    const idx = tasks.findIndex(x => Number(x.id) === id);
    if (idx >= 0) {
      setFilterStatus('all');
      setDateRange('all');
      setClientFilter('all'); setEmployeeFilter('all');
      // Grouped view: open the ticket's project row and go to that project's page
      const pid = Number(tasks[idx].project_id);
      const projIds = [...new Map(tasks.filter((t) => t.project_id).map((t) => [Number(t.project_id), t.project_name || ''])).entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([id]) => id);
      setOpenGroups((s) => new Set(s).add(pid));
      setPage(Math.floor(Math.max(0, projIds.indexOf(pid)) / PAGE_SIZE) + 1);
      setHighlightId(id);
      setTimeout(() => document.getElementById(`task-row-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
      setTimeout(() => setHighlightId(h => (h === id ? null : h)), 4000);
    }
    setViewTask(id);
  }, [tasks, location.state]);
  const [previewUser, setPreviewUser] = useState<{ name: string; role?: string; avatar_url: string } | null>(null);

  const statuses = ['all', ...TASK_TABS.map((t) => t.key), ...((user?.role === 'admin' || user?.role === 'manager') ? ['deleted'] : [])];
  const tabOf = (key: string) => TASK_TABS.find((t) => t.key === key);
  // Deleted tab: tickets in the recycle bin, with Restore (and Delete forever for admins)
  const [deletedRows, setDeletedRows] = useState<any[] | null>(null);
  const loadDeleted = () => tasksApi.listDeleted().then(r => setDeletedRows(r.data)).catch(() => setDeletedRows([]));
  useEffect(() => { if (filterStatus === 'deleted') { setDeletedRows(null); loadDeleted(); } }, [filterStatus]);
  const restoreDeleted = async (row: any) => {
    try { await tasksApi.restoreDeleted(row.id); loadDeleted(); load(podTab); }
    catch (err: any) { alert(err.response?.data?.error || 'Could not restore this ticket'); }
  };
  const purgeDeleted = async (row: any) => {
    if (!confirm(`Delete "${row.title}" forever? This can't be undone.`)) return;
    try { await tasksApi.purgeDeleted(row.id); loadDeleted(); }
    catch (err: any) { alert(err.response?.data?.error || 'Could not delete'); }
  };
  // Projects that have tickets, A–Z; the dropdown and tabs both pick from these
  // Work with no project (e.g. recurring tasks) gets its own group (id 0) at the end instead of being dropped
  const pidOf = (t: any) => Number(t.project_id) || 0;
  const ticketProjects = [...new Map(tasks.map((t) => [pidOf(t), pidOf(t) ? (t.project_name || 'Untitled project') : 'Recurring'])).entries()]
    .sort((a, b) => (a[0] === 0 ? 1 : b[0] === 0 ? -1 : a[1].localeCompare(b[1])));
  const activeProject = clientFilter;
  const projectKey = ticketProjects.map(([id]) => id).join(',');
  useEffect(() => {
    if (loading) return;
    const ids = new Set(ticketProjects.map(([id]) => id));
    if (clientFilter !== 'all' && !ids.has(clientFilter)) setClientFilter('all');
  }, [projectKey, loading]);
  const pickProject = (set: (v: number | 'all') => void, v: number | 'all') => { set(v); setPage(1); };
  // Employees on the tickets in view, A–Z, for the Employee filter
  // Employees on the tickets in view, A–Z; with Pod 1 / Pod 2 picked, only that pod's people
  const podOf = new Map(users.map((u: any) => [Number(u.id), String(u.pod ?? '').toLowerCase().replace(/\s+/g, '')]));
  const ticketEmployees = [...new Map(tasks.flatMap((t) => (t.assignees ?? []).filter((a: any) => a.assignee_role === 'employee').map((a: any) => [Number(a.user_id), String(a.name ?? 'Employee')] as [number, string]))).entries()]
    .filter(([id]) => podTab === 'all' || podOf.get(id) === podTab)
    .sort((a, b) => a[1].localeCompare(b[1]));
  const employeeKey = ticketEmployees.map(([id]) => id).join(',');
  // A picked employee who is not in the chosen pod: back to My tickets
  useEffect(() => { if (typeof employeeFilter === 'number' && !ticketEmployees.some(([id]) => id === employeeFilter)) setEmployeeFilter('mine'); }, [employeeKey]);
  // Every filter but the status tab: the tabs count from this, so each tab shows what clicking it would list
  const otherFilters = (t: any) => {
    // Mine: on the ticket in any role (assignee, reviewer, manager) or created it
    if (employeeFilter === 'mine' && user?.role !== 'employee' && !(t as any).awaiting_my_review && !([t.created_by, t.xlr8_assignee_id, (t as any).task_manager_id, (t as any).working_person_id].some((id) => Number(id) === user?.id) || (t.assignees ?? []).some((a: any) => Number(a.user_id) === user?.id))) return false;
    if (typeof employeeFilter === 'number' && !(t.assignees ?? []).some((a: any) => Number(a.user_id) === employeeFilter && a.assignee_role === 'employee')) return false;
    if (dateBounds) {
      const created = t.created_at ? ymd(toDate(t.created_at) ?? new Date(NaN)) : '';
      if (!created || created.startsWith('NaN') || created < dateBounds[0] || created > dateBounds[1]) return false;
    }
    return activeProject === 'all' || pidOf(t) === activeProject;
  };
  const inTab = (t: any, key: string) => key === 'all' || !!tabOf(key)?.stages.includes(taskStage(t));
  const tabCount = (key: string) => tasks.filter((t) => otherFilters(t) && inTab(t, key)).length;
  const beforeProject = tasks.filter((t) => inTab(t, filterStatus) && otherFilters(t));
  const filtered = activeProject === 'all' ? beforeProject : beforeProject.filter((t) => pidOf(t) === activeProject);
  // No client picked: one row per project, expandable to its tickets; pages count projects, not tickets
  const groupedView = clientFilter === 'all';
  const groups = ticketProjects
    .map(([id, name]) => { const ts = filtered.filter((t) => pidOf(t) === id); return { id, name, tasks: ts, overdue: ts.filter((t) => t.status === 'overdue').length }; })
    .filter((g) => g.tasks.length > 0);
  const toggleGroup = (id: number) => setOpenGroups((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const totalPages  = Math.max(1, Math.ceil((groupedView ? groups.length : filtered.length) / PAGE_SIZE));
  const paginated   = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const pagedGroups = groups.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const renderTicket = (task: Task) => (
                <React.Fragment key={task.id}>
                <tr id={`task-row-${task.id}`} style={highlightId === task.id ? { background: 'rgba(124,58,237,0.10)', boxShadow: 'inset 3px 0 0 #7c3aed', transition: 'background 0.4s' } : { transition: 'background 0.4s' }}>
                  <td>
                    <div className="task-cell-main" style={{ cursor: 'pointer' }} onClick={() => setViewTask(task.id)}>
                      <div className={`task-status-dot task-status-dot--${task.status}`} />
                      <div>
                        <p className="task-cell-title">{task.title}</p>
                        {task.client_name && <p className="task-cell-sub">{task.client_name}</p>}
                      </div>
                    </div>
                  </td>
                  <td>
                    {(() => {
                      const p = task.priority || 'medium';
                      const colors: Record<string, { color: string; bg: string }> = {
                        urgent: { color: '#dc2626', bg: '#fef2f2' },
                        high:   { color: '#ea580c', bg: '#fff7ed' },
                        medium: { color: '#2563eb', bg: '#eff6ff' },
                        low:    { color: '#6b7280', bg: '#f9fafb' },
                      };
                      const c = colors[p] || colors.medium;
                      return <span style={{ fontSize: 10, fontWeight: 700, color: c.color, background: c.bg, borderRadius: 99, padding: '2px 8px', textTransform: 'capitalize', whiteSpace: 'nowrap' }}>{p}</span>;
                    })()}
                  </td>
                  <td className="task-cell-sub">{task.project_name}</td>
                  <td>
                    {(task.assignees?.length ?? 0) > 0
                      ? <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {task.assignees.map((a) => {
                            const isWorking = task.active_runner_ids?.includes(a.user_id);
                            const isMe = a.user_id === user?.id;
                            const hasAnyMe = task.assignees.some((x: any) => x.user_id === user?.id);
                            const ar = a.assignee_role ?? 'employee';
                            const arColor = ar === 'manager' ? 'var(--orange)' : 'var(--green)';
                            const arLabel = ar === 'manager' ? 'M' : 'E';
                            const arFull  = ar === 'manager' ? 'Manager' : 'Employee';
                            return (
                              <div key={a.user_id} style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 2, opacity: hasAnyMe && !isMe ? 0.35 : 1, transition: 'opacity 0.15s' }}>
                                <div style={{ position: 'relative', cursor: a.avatar_url ? 'pointer' : 'default' }} onClick={() => a.avatar_url && setPreviewUser({ name: a.name, role: a.designation ?? arFull, avatar_url: a.avatar_url })}>
                                  <Avatar name={a.name} color={a.avatar_color} avatarUrl={a.avatar_url} size="sm" title={`${a.name} · ${arFull}`} />
                                  {isWorking && (
                                    <span style={{ position: 'absolute', bottom: -1, right: -1, width: 7, height: 7, background: 'var(--green)', borderRadius: '50%', border: '1.5px solid #fff' }} title="Working now" />
                                  )}
                                </div>
                                <span style={{ fontSize: 9, fontWeight: 800, color: arColor, lineHeight: 1 }}>{arLabel}</span>
                              </div>
                            );
                          })}
                        </div>
                      : <span style={{ color: 'var(--sand-border)' }}>—</span>}
                  </td>
                  <td>
                    <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      {task.created_by_name || '—'}
                      {task.created_at && <span style={{ display: 'block', fontSize: 11, color: 'var(--ink-muted)', opacity: 0.7 }}>{String(task.created_at).slice(0, 10)}</span>}
                    </span>
                  </td>
                  <td>
                    <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      {(() => {
                        const s = task.xlr8_status;
                        const managerName = task.assignees?.find((a: any) => a.assignee_role === 'manager')?.name;
                        if (s === 'pending_manager') return task.xlr8_assignee_id ? `${managerName ? managerName + ' · ' : ''}Manager (review)` : `${managerName ? managerName + ' · ' : ''}Manager (assign)`;
                        if (s === 'pending_assignee') return task.xlr8_assignee_name || task.assignees?.find((a: any) => a.assignee_role === 'employee')?.name || 'Employee';
                        if (s === 'pending_admin') return task.xlr8_assignee_name || 'Admin';
                        if (s === 'pending_client') return task.client_name || 'Client';
                        if (s === 'completed') return '—';
                        if (s === 'in_progress') return task.xlr8_assignee_name || task.assignees?.find((a: any) => a.stage_idx === task.xlr8_stage_idx)?.name || 'Employee';
                        return '—';
                      })()}
                    </span>
                  </td>
                  <td>
                    {task.due_date
                      ? <span className={`task-date${task.status === 'overdue' ? ' task-date--over' : ''}`}>
                          {format(new Date(task.due_date + 'T00:00:00'), 'dd-MM-yyyy')}
                        </span>
                      : <span style={{ color: 'var(--sand-border)' }}>—</span>}
                  </td>
                  <td>
                    {(() => {
                      // For XLR8 tickets show the current stage's est_hours, not the whole-task total
                      if (task.ticket_type_id) {
                        const currentIdx = (task as any).xlr8_stage_idx ?? 0;
                        const currentRoleAssignee = task.assignees?.find((a: any) => a.stage_idx === currentIdx);
                        const isReviewStage = ['admin', 'manager'].includes(currentRoleAssignee?.assignee_role ?? '');
                        const stageAssignee = isReviewStage
                          ? task.assignees?.slice().reverse().find((a: any) => a.stage_idx < currentIdx && a.assignee_role === 'employee' && a.est_hours > 0)
                          : task.assignees?.find((a: any) => a.stage_idx === currentIdx && a.est_hours > 0);
                        const h = stageAssignee?.est_hours ?? null;
                        return h
                          ? <span style={{ fontSize: 12, color: 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 3 }}><Clock size={11} />{fmtHours(Number(h))}</span>
                          : <span style={{ color: 'var(--sand-border)' }}>—</span>;
                      }
                      return task.estimated_hours
                        ? <span style={{ fontSize: 12, color: 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 3 }}><Clock size={11} />{fmtHours(Number(task.estimated_hours))}</span>
                        : <span style={{ color: 'var(--sand-border)' }}>—</span>;
                    })()}
                  </td>
                  <td>
                    {task.status === 'pending_approval'
                      ? <Badge status="pending_approval" />
                      : task.ticket_type_id && user?.role === 'employee' && task.xlr8_assignee_id !== user?.id && task.xlr8_status !== 'completed'
                        ? <Badge status="stage_done" />
                        : <span className={`badge badge--${TASK_STAGE_BADGE[taskStage(task)]}`}>{TASK_STAGE_LABELS[taskStage(task)]}</span>}
                  </td>
                  <td>
                    {task.checklist_total > 0
                      ? <span className="task-checklist-badge">{task.checklist_done}/{task.checklist_total}</span>
                      : <span style={{ color: 'var(--sand-border)' }}>—</span>}
                  </td>
                  <td>
                    <div className="task-actions" style={{ opacity: 1 }}>
                      {/* XLR8 ticket workflow buttons */}
                      {task.ticket_type_id && (() => {
                        const s = task.xlr8_status;
                        const isAssignee = task.xlr8_assignee_id === user?.id;
                        const isManager = user?.role === 'admin' || user?.role === 'manager';
                        const isManagerOnly = user?.role === 'manager';
                        const needsAssign = s === 'pending_manager' && !task.xlr8_assignee_id;
                        const needsReview = s === 'pending_manager' && !!task.xlr8_assignee_id;
                        if (needsAssign && isManager) return (
                          <button className="ticket-pill ticket-pill--green" onClick={() => openTicketAction(task)}>
                            ＋ Accept &amp; Assign
                          </button>
                        );
                        // Employee reviewer stages are reviewed by that employee, not the manager.
                        // Reviewing itself happens in the task drawer (click the task), not from the row.
                        const empReviewer = (task as any).xlr8_assignee_role === 'employee';
                        if (needsReview && empReviewer && isManagerOnly) return (
                          <span className="ticket-pill ticket-pill--muted" title={(task as any).times_sent_back ? `Sent back ${(task as any).times_sent_back} time(s) and re-submitted: waiting for the review of the changes` : undefined}>
                            Awaiting {(task as any).xlr8_assignee_name?.split(' ')[0] || 'reviewer'}'s {(task as any).times_sent_back ? `re-review · sent back ${(task as any).times_sent_back}×` : 'review'}
                          </span>
                        );
                        // Everyone on the ticket must accept before work starts; say who is still missing
                        const waiting: string[] | undefined = (task as any).waiting_on;
                        const iAccepted = task.assignees?.some((a: any) => a.user_id === user?.id && a.stage_idx === ((task as any).xlr8_stage_idx ?? 0) && a.acceptance_status === 'accepted');
                        const waitPill = waiting && waiting.length > 0 && (
                          <span className="ticket-pill ticket-pill--muted" title={`Work starts once ${waiting.join(', ')} accept`}>Waiting for {waiting.join(', ')} to accept</span>
                        );
                        if (s === 'pending_assignee' && isAssignee && iAccepted && waitPill) return waitPill;
                        if (s === 'pending_assignee' && ((user?.role === 'employee' && (isAssignee || !task.xlr8_assignee_id)) || (user?.role === 'manager' && isAssignee))) return (
                          <div style={{ display: 'flex', gap: 5 }}>
                            <button className="ticket-icon-btn ticket-icon-btn--green" title="Accept ticket" onClick={() => ticketEmployeeAccept(task.id)}><Check size={11} /></button>
                            {task.xlr8_assignee_id && <button className="ticket-icon-btn ticket-icon-btn--red" title="Decline ticket" onClick={() => ticketEmployeeDeclineInline(task.id)}><X size={11} /></button>}
                          </div>
                        );
                        if (s === 'pending_assignee' && isManager) return waitPill || (
                          <span className="ticket-pill ticket-pill--muted">Awaiting acceptance</span>
                        );
                        if (s === 'pending_admin' && user?.role === 'admin') return (
                          <button className="ticket-pill ticket-pill--purple" onClick={async () => { await xlr8Api.adminApprove(task.id); load(); }}>
                            ✓ Final Approve
                          </button>
                        );
                        if (s === 'pending_client') return (
                          <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                            <span className="ticket-pill ticket-pill--muted">Awaiting client</span>
                            {isManager && <button className="ticket-pill ticket-pill--green" onClick={async () => { if (confirm('Close without client sign-off?')) { try { await xlr8Api.closeTicket(task.id); load(); } catch (e: any) { alert(e.response?.data?.error || (e.response?.status === 404 ? 'Close is not available on this server yet — redeploy the backend' : `Could not close ticket (${e.response?.status ?? e.message})`)); } } }}>Close</button>}
                          </div>
                        );
                        return null;
                      })()}
                      {/* Pre-accept / Pre-decline for future XLR8 stages */}
                      {task.ticket_type_id && (user?.role === 'employee' || user?.role === 'manager') && (() => {
                        const myAssignment = task.assignees?.find((a: any) => a.user_id === user.id && a.assignee_role === 'employee');
                        const currentIdx = (task as any).xlr8_stage_idx ?? 0;
                        return myAssignment && myAssignment.stage_idx !== currentIdx && (myAssignment.acceptance_status === 'pending' || myAssignment.acceptance_status == null);
                      })() && (
                        <div style={{ display: 'flex', gap: 5 }}>
                          <button className="ticket-icon-btn ticket-icon-btn--green" title="Pre-accept stage" onClick={async () => { try { await xlr8Api.stagePreAccept(task.id); } catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); } load(); }}><Check size={11} /></button>
                          <button className="ticket-icon-btn ticket-icon-btn--red" title="Decline stage" onClick={async () => { try { await xlr8Api.stagePreDecline(task.id); } catch (e: any) { alert(e?.response?.data?.error || 'Something went wrong — please try again'); } load(); }}><X size={11} /></button>
                        </div>
                      )}
                      {/* Accept / Decline for employee assigned tasks */}
                      {!task.ticket_type_id && (user?.role === 'employee' || user?.role === 'manager') && task.my_acceptance_status === 'pending' && (
                        <>
                          <button
                            className="icon-action"
                            title="Accept ticket"
                            style={{ background: 'rgba(76,175,125,0.12)', color: 'var(--green)' }}
                            onClick={() => handleAccept(task.id, 'accept')}
                          ><Check size={12} /></button>
                          <button
                            className="icon-action danger"
                            title="Decline ticket"
                            onClick={() => handleAccept(task.id, 'decline')}
                          ><X size={12} /></button>
                        </>
                      )}
                      {/* In Review badge */}
                      {task.status === 'in_review' && (
                        <span style={{
                          fontSize: 11, fontWeight: 700, letterSpacing: '0.04em',
                          padding: '3px 10px', borderRadius: 99,
                          background: 'rgba(155,89,182,0.12)', color: 'var(--purple)',
                          border: '1px solid rgba(155,89,182,0.22)', whiteSpace: 'nowrap',
                        }}>In review</span>
                      )}
                      {/* Timer controls — regular accepted tasks OR XLR8 in_progress tickets */}
                      {(user?.role === 'employee' || !!task.ticket_type_id) && task.status !== 'completed' &&
                        (task.ticket_type_id
                          ? task.xlr8_status === 'in_progress' && task.xlr8_assignee_id === user?.id
                          : task.status !== 'in_review' && task.my_acceptance_status === 'accepted') && (
                        <>
                          {task.timer_running ? (
                            <button className="icon-action" title="Pause" style={{ background: 'rgba(244,115,38,0.12)', color: 'var(--orange)' }} onClick={() => handleTimer(task.id, 'pause')}>
                              <Pause size={12} />
                            </button>
                          ) : (
                            <button className="icon-action" title="Start timer" style={{ background: 'rgba(76,175,125,0.12)', color: 'var(--green)' }} onClick={() => handleTimer(task.id, 'start')}>
                              <Play size={12} />
                            </button>
                          )}
                          {(task.status === 'in_progress' || task.xlr8_status === 'in_progress') && (
                            <button className="icon-action" title="Mark done" style={{ background: 'var(--ink)', color: '#fff' }}
                              onClick={() => handleTimer(task.id, 'done', task)}>
                              <Check size={12} />
                            </button>
                          )}
                        </>
                      )}
                      {/* Approve / Reject for pending_approval tasks */}
                      {(task as any).crosspod_pods && (
                        <span title={(() => { try { return (JSON.parse((task as any).crosspod_reasons || '[]') as { text: string }[]).map(r => '• ' + r.text).join('\n') || 'Waiting for manager approval'; } catch { return 'Waiting for manager approval'; } })()} style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 99, whiteSpace: 'nowrap', background: 'rgba(245,158,11,0.12)', color: '#b45309', border: '1px solid rgba(245,158,11,0.3)' }}>
                          Awaiting {(() => { try { return (JSON.parse((task as any).crosspod_pods) as string[]).map(podName).join(' & '); } catch { return ''; } })()} manager
                        </span>
                      )}
                      {(task as any).crosspod_pods && task.status === 'pending_approval' && user?.role !== 'employee' && canDecide(task) && (
                        <button title="Change the request, then create it" onClick={(e) => { e.stopPropagation(); openResubmit(task); }}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 99, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'pointer', border: '1.5px solid var(--sand-border)', background: 'transparent', color: 'var(--ink)' }}>
                          <Pencil size={10} /> Edit &amp; create
                        </button>
                      )}
                      {task.status === 'draft' && !(task as any).crosspod_note && (task as any).created_by === user?.id && (
                        <button title="Open this draft to finish it or create the ticket" onClick={(e) => { e.stopPropagation(); openDraft(task); }}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 99, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'pointer', border: '1.5px solid rgba(244,115,38,0.3)', background: 'rgba(244,115,38,0.08)', color: 'var(--orange)' }}>
                          <Pencil size={10} /> Continue draft
                        </button>
                      )}
                      {task.status === 'draft' && (task as any).crosspod_note && (
                        <>
                          <span title={(task as any).crosspod_note} style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 99, whiteSpace: 'nowrap', maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', background: 'rgba(220,38,38,0.08)', color: 'var(--red)', border: '1px solid rgba(220,38,38,0.25)' }}>
                            Rejected — {(task as any).crosspod_note}
                          </span>
                          {(task as any).created_by === user?.id && (
                            <button title="Edit and send again for approval" onClick={(e) => { e.stopPropagation(); openResubmit(task); }}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 99, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'pointer', border: '1.5px solid rgba(244,115,38,0.3)', background: 'rgba(244,115,38,0.08)', color: 'var(--orange)' }}>
                              <Send size={10} /> Edit &amp; resend
                            </button>
                          )}
                        </>
                      )}
                      {task.status === 'pending_approval' && canDecide(task) && (
                        <>
                          <button
                            title="Approve ticket"
                            onClick={async (e) => { e.stopPropagation(); await decide(task, 'approve'); }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 99, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'pointer', border: '1.5px solid rgba(22,163,74,0.3)', background: 'rgba(22,163,74,0.08)', color: 'var(--green)' }}
                          >✓ Approve</button>
                          <button
                            title="Reject ticket"
                            onClick={async (e) => { e.stopPropagation(); await decide(task, 'reject'); }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 99, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'pointer', border: '1.5px solid rgba(220,38,38,0.3)', background: 'rgba(220,38,38,0.08)', color: 'var(--red)' }}
                          >✕ Reject</button>
                        </>
                      )}
                      {/* Re-assign when employee declined */}
                      {canCreate && user?.role !== 'employee' && task.assignees?.some(a => a.acceptance_status === 'declined') && task.status !== 'completed' && (
                        <button
                          title="Assignee declined — reassign ticket"
                          onClick={(e) => {
                            e.stopPropagation();
                            if ((task as any).ticket_type_id && (task as any).xlr8_status === 'pending_manager' && (task as any).xlr8_assignee_id) {
                              openTicketAction(task).then(() => setShowTicketDecline(true));
                            } else openEdit(task);
                          }}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 99, fontSize: 11, fontWeight: 700, letterSpacing: '0.03em', whiteSpace: 'nowrap', cursor: 'pointer', border: '1.5px solid rgba(231,76,60,0.3)', background: 'rgba(231,76,60,0.08)', color: 'var(--red)' }}
                        >
                          <Send size={10} /> Reassign
                        </button>
                      )}
                      {/* Send Again for rejected approvals */}
                      {canCreate && task.status !== 'completed' && task.has_rejected_approval && (
                        <button
                          title="Approval rejected — resubmit"
                          onClick={() => { setSelectedTask(task); setApprovalTitle(task.title); setShowApprovalModal(true); }}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 99, fontSize: 11, fontWeight: 700, letterSpacing: '0.03em', whiteSpace: 'nowrap', cursor: 'pointer', border: '1.5px solid rgba(244,115,38,0.3)', background: 'rgba(244,115,38,0.08)', color: 'var(--orange)' }}
                        >
                          <Send size={10} /> Send Again
                        </button>
                      )}
                      {(task as any).recurring_task_id && (user?.role === 'admin' || user?.role === 'manager' || task.created_by === user?.id) && (
                        <button className="icon-action" title="Edit recurring task" aria-label="Edit recurring task"
                          onClick={() => navigate('/calendar', { state: { editRecurring: (task as any).recurring_task_id } })}>
                          <Pencil size={11} />
                        </button>
                      )}
                      {!(task as any).recurring_task_id && (user?.role === 'admin' || user?.role === 'manager') && task.status !== 'completed' && (
                        <button className="icon-action" title="Edit ticket" onClick={() => openEdit(task)}>
                          <Pencil size={11} />
                        </button>
                      )}
                      {(task as any).recurring_task_id && (user?.role === 'admin' || user?.role === 'manager' || task.created_by === user?.id) && (
                        <button className="icon-action" title="Stop repeating" aria-label="Stop repeating"
                          onClick={async () => { if (await calendarApi.stopRecurring((task as any).recurring_task_id)) load(); }}>
                          <StopCircle size={14} />
                        </button>
                      )}
                      {(user?.role === 'admin' || user?.role === 'manager' || (task.status === 'draft' && (task as any).created_by === user?.id)) && (
                        <button className="icon-action danger" title="Delete ticket" aria-label="Delete ticket" onClick={() => handleDelete(task.id)}>
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              </React.Fragment>
  );

  return (
    <>
    <Layout>
      <div className="page-wrap">
        <div className="tasks-top">
          <div>
            <h2 className="page-title">{user?.role === 'employee' ? 'My Tickets' : 'All Tickets'}</h2>
            <p className="page-subtitle">
              {filtered.length} ticket{filtered.length !== 1 ? 's' : ''}
              {filtered.filter((t) => t.status === 'overdue').length > 0 &&
                ` · ${filtered.filter((t) => t.status === 'overdue').length} overdue`}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between', width: '100%' }}>
            {/* Left: filters */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', width: '100%', justifyContent: 'space-between' }}>
              {user?.role === 'admin' && (
                <div className="filter-bar">
                  {(['all', 'pod1', 'pod2'] as const).map((p) => (
                    <button
                      key={p}
                      className={`filter-tab${podTab === p ? ' active' : ''}`}
                      onClick={() => setPodTab(p)}
                    >
                      {p === 'all' ? 'All' : p === 'pod1' ? 'Pod 1' : 'Pod 2'}
                    </button>
                  ))}
                </div>
              )}
              <div className="filter-bar">
                {statuses.map((s) => (
                  <button key={s} onClick={() => { setFilterStatus(s); setPage(1); }} className={`filter-tab${filterStatus === s ? ' active' : ''}`}>
                    {s === 'deleted' ? 'Deleted' : s === 'all' ? 'All' : tabOf(s)?.label ?? s}
                    {s !== 'deleted' && <span className="filter-tab__count">{tabCount(s)}</span>}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 10, color: 'var(--ink-muted)', fontWeight: 600, paddingLeft: 2 }}>Clients</span>
                  <select className="form-input" aria-label="Clients" style={{ width: 170, fontSize: 12, padding: '7px 12px' }}
                    value={clientFilter} onChange={(e) => pickProject(setClientFilter, e.target.value === 'all' ? 'all' : Number(e.target.value))}>
                    <option value="all">All clients</option>
                    {ticketProjects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                  </select>
                </div>
                {user?.role !== 'employee' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontSize: 10, color: 'var(--ink-muted)', fontWeight: 600, paddingLeft: 2 }}>Employee</span>
                    <select className="form-input" aria-label="Employee" style={{ width: 170, fontSize: 12, padding: '7px 12px' }}
                      value={employeeFilter} onChange={(e) => { setEmployeeFilter(e.target.value === 'all' || e.target.value === 'mine' ? e.target.value : Number(e.target.value)); setPage(1); }}>
                      <option value="mine">My tickets</option>
                      <option value="all">All employees</option>
                      {ticketEmployees.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                    </select>
                  </div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 10, color: 'var(--ink-muted)', fontWeight: 600, paddingLeft: 2 }}>Added on</span>
                  <select className="form-input" aria-label="Added on" style={{ width: 150, fontSize: 12, padding: '7px 12px' }}
                    value={dateRange} onChange={(e) => { setDateRange(e.target.value as any); setPage(1); }}>
                    <option value="all">Any time</option>
                    <option value="today">Today</option>
                    <option value="week">This week</option>
                    <option value="month">This month</option>
                    <option value="custom">Custom range…</option>
                  </select>
                </div>
                {dateRange === 'custom' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 18 }}>
                    <input type="date" className="form-input" aria-label="From" title="From" style={{ width: 140, fontSize: 12, padding: '7px 10px' }}
                      value={customFrom} max={customTo || undefined} onChange={(e) => { setCustomFrom(e.target.value); setPage(1); }} />
                    <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>to</span>
                    <input type="date" className="form-input" aria-label="To" title="To" style={{ width: 140, fontSize: 12, padding: '7px 10px' }}
                      value={customTo} min={customFrom || undefined} onChange={(e) => { setCustomTo(e.target.value); setPage(1); }} />
                  </div>
                )}
                {dateRange !== 'all' && (
                  <button
                    className="filter-tab"
                    title="Clear date filter"
                    style={{ padding: '7px 10px', fontSize: 11, marginTop: 18 }}
                    onClick={() => { setDateRange('all'); setCustomFrom(''); setCustomTo(''); setPage(1); }}
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>
            {/* Right: actions */}
            {canCreate && (
              <div ref={newMenuRef} style={{ position: 'relative', flexShrink: 0 }}>
                <button className="btn-primary" aria-haspopup="menu" aria-expanded={newMenuOpen} onClick={() => setNewMenuOpen(o => !o)}>
                  <Plus size={14} /> Create ticket <ChevronDown size={14} />
                </button>
                {newMenuOpen && (
                  <div role="menu" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 50, minWidth: 190, background: '#fff', border: '1px solid var(--sand-border)', borderRadius: 10, boxShadow: '0 10px 30px rgba(0,0,0,0.12)', padding: 4 }}>
                    {[
                      { label: 'Ticket', hint: 'One-off ticket', icon: <Plus size={14} />, run: () => { setForm({ title: '', description: '', project_id: '', working_person_id: '', task_manager_id: '', due_date: '', due_time: '18:00', checklist: [{ text: '', checked: false }], est_hours: '', est_minutes: '0', ticket_type_id: '', priority: 'medium' }); setCapacityWarnings([]); setApprovalFlow([]); setStageAssignments({}); setResubmitOf(null); setFormCustomStages(null); setShownPods([]); setSkipFinal({ admin: false, client: false }); setShowModal(true); } },
                      { label: 'Recurring ticket', hint: 'Repeats on a schedule', icon: <RefreshCw size={13} />, run: () => { setRecurringForm({ title: '', description: '', doc_link: '', recurrence_type: 'weekly', recurrence_days: [], day_of_month: '1', estimated_hours: '1', estimated_minutes: '0', project_id: '', assigned_to: String(user?.id || ''), end_date: '' }); setShowRecurringModal(true); } },
                    ].map(item => (
                      <button key={item.label} type="button" role="menuitem" onClick={() => { setNewMenuOpen(false); item.run(); }}
                        style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', padding: '8px 10px', border: 'none', background: 'none', borderRadius: 8, cursor: 'pointer', color: 'var(--ink)' }}
                        onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-sand)')} onMouseLeave={e => (e.currentTarget.style.background = 'none')}>
                        {item.icon}
                        <span><span style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>{item.label}</span><span style={{ display: 'block', fontSize: 11, color: 'var(--ink-muted)' }}>{item.hint}</span></span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {loading && <p className="page-subtitle">Loading…</p>}


        {filterStatus === 'deleted' ? (
          <div className="tasks-table-wrap">
            <table className="data-table">
              <thead><tr>{['Ticket', 'Project', 'Deleted by', 'Deleted on', ''].map(h => <th key={h}>{h}</th>)}</tr></thead>
              <tbody>
                {deletedRows === null && <tr><td colSpan={5} className="empty-state">Loading…</td></tr>}
                {deletedRows?.length === 0 && <tr><td colSpan={5} className="empty-state">No deleted tickets</td></tr>}
                {deletedRows?.map(row => (
                  <tr key={row.id}>
                    <td><p className="task-cell-title">{row.title}</p></td>
                    <td>{row.project_name || '—'}</td>
                    <td>{row.deleted_by_name || '—'}</td>
                    <td>{fmtDateTime(row.deleted_at)}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button className="ticket-pill ticket-pill--green" onClick={() => restoreDeleted(row)}>↺ Restore</button>
                        {user?.role === 'admin' && (
                          <button className="icon-action danger" title="Delete forever" aria-label="Delete forever" onClick={() => purgeDeleted(row)}><Trash2 size={14} /></button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (<>
        <div className="tasks-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                {['Ticket', 'Priority', 'Project', 'Assigned to', 'Created by', 'Ticket with', 'Due', 'Est.', 'Status', 'Checklist', ''].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groupedView ? pagedGroups.map((g) => {
                // A status/date filter shows its matches straight away; otherwise projects start collapsed
                const open = openGroups.has(g.id) !== (filterStatus !== 'all' || dateRange !== 'all');
                return (
                  <React.Fragment key={`grp-${g.id}`}>
                    <tr className="project-group-row" onClick={() => toggleGroup(g.id)} style={{ cursor: 'pointer', background: open ? 'rgba(148,163,184,0.10)' : undefined }}>
                      <td colSpan={11}>
                        <button type="button" aria-expanded={open} onClick={(e) => { e.stopPropagation(); toggleGroup(g.id); }}
                          style={{ display: 'flex', alignItems: 'center', gap: 10, background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--ink)', font: 'inherit' }}>
                          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                          <span style={{ fontSize: 14, fontWeight: 700 }}>{g.name}</span>
                          <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{g.tasks.length} ticket{g.tasks.length === 1 ? '' : 's'}</span>
                          {g.overdue > 0 && <span style={{ fontSize: 11, fontWeight: 700, color: '#dc2626' }}>· {g.overdue} overdue</span>}
                        </button>
                      </td>
                    </tr>
                    {open && g.tasks.map(renderTicket)}
                  </React.Fragment>
                );
              }) : paginated.map(renderTicket)}
              {filtered.length === 0 && !loading && (
                <tr><td colSpan={10} className="empty-state">No tickets found</td></tr>
              )}
            </tbody>
          </table>
        </div>
        </>)}
      </div>

      {/* ── Task View Canvas ── */}
      {viewTask && <TaskViewDrawer taskId={viewTask} onClose={() => setViewTask(null)} showApproval onChanged={() => load(podTab)} />}

      {showModal && (
        <div className="drawer-overlay">
          <div className="drawer-backdrop" onClick={() => setShowModal(false)} />
          <div className="drawer-panel">
            <form onSubmit={handleSubmit} style={{ display: 'contents' }}>

              {/* Header */}
              <div className="drawer-header">
                <div className="drawer-header__label">New Ticket</div>
                <div className="drawer-header__row">
                  <input
                    className="drawer-title-input"
                    placeholder="Ticket title…"
                    value={form.title}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                    required
                    autoFocus
                  />
                  <button type="button" className="drawer-close" onClick={() => setShowModal(false)}>×</button>
                </div>
              </div>

              {/* Body */}
              <div className="drawer-body">

                {/* Info card — Project + Due date */}
                <div className="drawer-info-card">
                  <div className="drawer-info-field">
                    <div className="drawer-info-label">Project *</div>
                    {(() => {
                      // Own pod (and pod-less) projects first; other pods stay folded until asked for
                      const myPod = user?.pod;
                      const isOther = (p: any) => !!myPod && !!p.pod && p.pod !== myPod;
                      const mine = pickerProjects.filter(p => !isOther(p)).sort((a: any, b: any) => Number(!!b.is_adhoc) - Number(!!a.is_adhoc)); // Adhoc first
                      const otherPods = [...new Set(pickerProjects.filter(isOther).map((p: any) => p.pod as string))];
                      const selectedIsOther = pickerProjects.some(p => String(p.id) === String(form.project_id) && isOther(p));
                      return (
                        <select className="form-input" style={{ fontSize: 12 }} value={form.project_id} required
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v.startsWith('__showpod:')) { setShownPods(prev => [...prev, v.slice(10)]); return; }
                            setForm({ ...form, project_id: v, ticket_type_id: '' });
                          }}>
                          <option value="">Select…</option>
                          {myPod ? (
                            <optgroup label={`${podName(myPod)} projects`}>
                              {mine.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </optgroup>
                          ) : mine.map((p) => <option key={p.id} value={p.id}>{p.name}{p.pod ? ` · ${podName(p.pod)}` : ''}</option>)}
                          {otherPods.map(pod => {
                            const list = pickerProjects.filter((p: any) => p.pod === pod);
                            const open = shownPods.includes(pod) || (selectedIsOther && list.some(p => String(p.id) === String(form.project_id)));
                            return open ? (
                              <optgroup key={pod} label={`${podName(pod)} projects — need ${podName(pod)} manager approval`}>
                                {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                              </optgroup>
                            ) : (
                              <option key={pod} value={`__showpod:${pod}`}>＋ Show {podName(pod)} projects ({list.length})…</option>
                            );
                          })}
                        </select>
                      );
                    })()}
                  </div>
                  {form.project_id && (
                      <div className="drawer-info-field">
                        <div className="drawer-info-label">Ticket Type <span style={{ fontWeight: 400, color: 'var(--ink-muted)' }}>(optional)</span></div>
                        <select className="form-input" style={{ fontSize: 12 }} value={form.ticket_type_id} onChange={(e) => {
                          if (e.target.value === '__custom__') { setCustomStagesOpen('new'); return; }
                          const tt = ticketTypes.find(t => String(t.id) === e.target.value);
                          setStageAssignments({});
                          setStageChecklistOpen({});
                          setForm({ ...form, ticket_type_id: e.target.value, checklist: tt ? [] : [{ text: '', checked: false }] });
                        }} required>
                          <option value="">{typesError && !ticketTypes.length ? 'Could not load ticket types — pick the project again or refresh' : 'Select type…'}</option>
                          {ticketTypes.filter(t => !t.is_custom || String(t.id) === String(form.ticket_type_id)).map((t) => <option key={t.id} value={t.id}>{t.is_custom ? 'Custom: ' : ''}{t.name} ({t.stages.length} stage{t.stages.length !== 1 ? 's' : ''})</option>)}
                          <option value="__custom__">＋ Customise stages…</option>
                        </select>
                        {ticketTypes.find(t => String(t.id) === String(form.ticket_type_id))?.is_custom ? (
                          <button type="button" onClick={() => setCustomStagesOpen('edit')}
                            style={{ marginTop: 4, fontSize: 11, fontWeight: 600, background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--accent, #2563eb)' }}>
                            Edit custom stages
                          </button>
                        ) : null}
                      </div>
                  )}
                  <div className="drawer-info-field">
                    <div className="drawer-info-label">Due date</div>
                    <input type="date" className="form-input" style={{ fontSize: 12 }} value={form.due_date} onChange={(e) => { setForm({ ...form, due_date: e.target.value }); setTimeout(checkCapacity, 0); }} />
                  </div>
                  <div className="drawer-info-field">
                    <div className="drawer-info-label">Due time</div>
                    <input type="time" min="09:00" max="19:00" title="Between 9:00 am and 7:00 pm" className="form-input" style={{ fontSize: 12 }} value={form.due_time} onChange={(e) => setForm({ ...form, due_time: e.target.value })} />
                  </div>
                  <div className="drawer-info-field">
                    <div className="drawer-info-label">Est. time</div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input type="number" min="0" max="999" placeholder="0h" className="form-input" style={{ fontSize: 12, flex: 1 }} value={form.est_hours} onChange={(e) => setForm({ ...form, est_hours: e.target.value })} onBlur={checkCapacity} />
                      <input type="number" min="0" max="59" placeholder="0m" className="form-input" style={{ fontSize: 12, flex: 1 }} value={form.est_minutes} onChange={(e) => setForm({ ...form, est_minutes: e.target.value })} onBlur={checkCapacity} />
                    </div>
                  </div>
                  
                  <div className="drawer-info-field">
                    <div className="drawer-info-label">Priority</div>
                    <select className="form-input" style={{ fontSize: 12 }} value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}>
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                      <option value="urgent">Urgent</option>
                    </select>
                  </div>
                </div>

                {/* Description */}
                <div className="drawer-section">
                  <div className="drawer-section-title">Description</div>
                  <div className="form-input desc-editor-wrap">
                    <DescEditor value={form.description} onChange={v => setForm(f => ({ ...f, description: v }))} placeholder="Add a description…" />
                  </div>
                </div>

                {/* XLR8 Stages panel — shown when a ticket type is selected */}
                {(() => {
                  const selProj = pickerProjects.find(p => String(p.id) === String(form.project_id));
                  if (!form.ticket_type_id) return null;
                  const tt = ticketTypes.find(t => String(t.id) === String(form.ticket_type_id));
                  if (!tt || tt.stages.length === 0) return null;
                  // If project has no pod, infer from its manager member
                  const projPod = selProj?.pod || (() => {
                    const mgr = selProj?.members?.find((m: any) => m.role === 'manager');
                    return mgr?.pod || (mgr ? users.find(u => u.id === mgr.user_id)?.pod : null);
                  })();
                  // Anyone who can do stage work: employees and managers
                  const employees = users.filter(u => ['employee', 'manager'].includes(u.role) && (!projPod || u.pod === projPod));

                  // Allocation tracker
                  const totalMin = (Number(form.est_hours) || 0) * 60 + (Number(form.est_minutes) || 0);
                  const allocMin = Object.values(stageAssignments).reduce((sum, v) => sum + (v.skipped ? 0 : (Number(v.est_hours) || 0) * 60 + (Number(v.est_minutes) || 0)), 0);
                  const remMin = totalMin - allocMin;
                  const fmtMin = (m: number) => { const abs = Math.abs(m); return `${m < 0 ? '-' : ''}${Math.floor(abs / 60)}h ${abs % 60}m`; };

                  const autoSplit = () => {
                    if (!totalMin) return;
                    const REVIEW_MIN = 2;
                    const isReviewStageType = (s: any) => s.type === 'manager' || s.type === 'admin' || s.reviewer === true;
                    // Skipped stages get no time; split only across the stages that will run
                    const live = (i: number) => !(stageAssignments[i] as any)?.skipped;
                    const reviewCount = tt.stages.filter((st: any, i: number) => live(i) && isReviewStageType(st)).length;
                    const empIndices = tt.stages.map((_: any, i: number) => i).filter((i: number) => live(i) && !isReviewStageType(tt.stages[i]));
                    const empTotal = Math.floor(totalMin * 0.8) - reviewCount * REVIEW_MIN;
                    const empCount = empIndices.length;
                    const perEmpMin = empCount > 0 ? Math.floor(empTotal / empCount) : 0;
                    const empRem = empCount > 0 ? empTotal % empCount : 0;
                    setStageAssignments(prev => {
                      const next = { ...prev };
                      tt.stages.forEach((s: any, i: number) => {
                        const isReview = isReviewStageType(s);
                        const m = !live(i) ? 0 : isReview ? REVIEW_MIN : perEmpMin + (empIndices[0] === i ? empRem : 0);
                        next[i] = { ...(next[i] || { user_ids: [] }), est_hours: String(Math.floor(m / 60)), est_minutes: String(m % 60) };
                      });
                      return next;
                    });
                  };

                  // "+" between stages; opens a category picker for a new stage at that position
                  const inserter = (at: number) => insertAt === at ? (
                    <div key={`ins-${at}`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 8, border: '1px dashed var(--sand-border)', background: 'var(--surface)' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-muted)', whiteSpace: 'nowrap' }}>New stage {at + 1}</span>
                      <select className="form-input" autoFocus value={insertCat} onChange={e => { if (e.target.value) insertStage(at, e.target.value); }}
                        aria-label={`Category for new stage ${at + 1}`} style={{ flex: 1, fontSize: 12, marginBottom: 0, padding: '4px 8px' }}>
                        <option value="">Pick a category…</option>
                        {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        <option value="admin">Admin Review</option>
                      </select>
                      <button type="button" onClick={() => { setInsertAt(null); setInsertCat(''); }}
                        style={{ fontSize: 11, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--sand-border)', background: 'none', cursor: 'pointer', color: 'var(--ink-muted)' }}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div key={`ins-${at}`} style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '-4px 0' }}>
                      <div style={{ flex: 1, height: 1, background: 'var(--sand-border)' }} />
                      <button type="button" onClick={() => { setInsertAt(at); setInsertCat(''); }}
                        title={at === tt.stages.length ? 'Add a stage at the end' : `Add a stage before stage ${at + 1}`}
                        aria-label={at === tt.stages.length ? 'Add a stage at the end' : `Add a stage before stage ${at + 1}`}
                        style={{ width: 22, height: 22, borderRadius: 99, border: '1px solid var(--sand-border)', background: 'var(--surface)', color: 'var(--ink-muted)', cursor: 'pointer', fontSize: 14, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
                        +
                      </button>
                      <div style={{ flex: 1, height: 1, background: 'var(--sand-border)' }} />
                    </div>
                  );

                  return (
                    <div className="drawer-section">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                        <div className="drawer-section-title" style={{ marginBottom: 0 }}>Stages</div>
                        {totalMin > 0 && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {(() => { const bufferMin = totalMin - Math.floor(totalMin * 0.8); const inBuffer = remMin >= 0 && allocMin > Math.floor(totalMin * 0.8); return (
                            <span style={{ fontSize: 11, color: remMin < 0 ? 'var(--red)' : 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                              {fmtMin(allocMin)} / {fmtMin(totalMin)}
                              {remMin > 0 && !inBuffer && <span style={{ background: 'rgba(234,179,8,0.15)', color: '#92400e', borderRadius: 99, padding: '1px 7px', fontWeight: 700, fontSize: 10, marginLeft: 2 }}>{fmtMin(remMin)} buffer</span>}
                              {inBuffer && <span style={{ background: 'rgba(234,179,8,0.25)', color: '#92400e', borderRadius: 99, padding: '1px 7px', fontWeight: 700, fontSize: 10, marginLeft: 2 }}>{fmtMin(bufferMin - remMin)} into buffer — {fmtMin(remMin)} left</span>}
                              {remMin < 0 && <span style={{ background: '#dc2626', color: '#fff', borderRadius: 99, padding: '1px 7px', fontWeight: 700, fontSize: 10, marginLeft: 2 }}>{fmtMin(remMin)} over</span>}
                            </span>
                            ); })()}
                            <button type="button" onClick={autoSplit} style={{ fontSize: 11, padding: '2px 8px', background: 'none', border: '1px solid var(--sand-border)', borderRadius: 6, cursor: 'pointer', color: 'var(--ink-muted)' }}>
                              Split equally
                            </button>
                          </div>
                        )}
                        {totalMin === 0 && tt.stages.length > 0 && (
                          <button type="button" disabled title="Set Est. time above to split it across the stages"
                            style={{ fontSize: 11, padding: '2px 8px', background: 'none', border: '1px dashed var(--sand-border)', borderRadius: 6, cursor: 'not-allowed', color: 'var(--ink-muted)' }}>
                            Split equally · set Est. time first
                          </button>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {tt.stages.map((s: any, idx: number) => {
                          const sa = stageAssignments[idx] || { user_ids: [], est_hours: '', est_minutes: '0' };
                          const isManager = s.type === 'manager';
                          const isAdmin = s.type === 'admin';
                          const isEmpReviewer = s.reviewer === true;
                          const isReviewer = isManager || isAdmin;
                          const projectMemberIds = new Set((selProj?.members || []).map((m: any) => m.user_id));
                          const podManagers = users.filter(u => u.role === 'manager' && (!projPod || u.pod === projPod));
                          // Cross Pod: employees from OTHER pods
                          const otherPod = projPod === 'pod1' ? 'pod2' : projPod === 'pod2' ? 'pod1' : null;
                          const crossPodEmployees = users.filter(u => ['employee', 'manager'].includes(u.role) && (otherPod ? u.pod === otherPod : u.pod !== projPod) &&
                            u.categories?.some((c: any) => c.name.toLowerCase() === (s.category_name || '').toLowerCase())
                          );
                          const isCrossPod = !isReviewer && !!sa.cross_pod && !!projPod;
                          const catEmployees = isReviewer ? [] : uniqUsers([
                            ...employees.filter(u =>
                              u.categories?.some((c: any) => c.name.toLowerCase() === (s.category_name || '').toLowerCase()) ||
                              (u.role === 'employee' && projectMemberIds.has(u.id) && (!u.categories || u.categories.length === 0))
                            ),
                            ...(((s.category_name || '').trim().toLowerCase() === 'manager') ? podManagers : []),
                          ]);
                          const reviewPool = isAdmin
                            ? users.filter(u => u.role === 'admin')
                            : isManager
                              ? users.filter(u => u.role === 'manager' && (!projPod || u.pod === projPod))
                              : [];
                          const pool = isReviewer ? reviewPool : isCrossPod ? crossPodEmployees : catEmployees;
                          const selectedUsers = users.filter(u => sa.user_ids.includes(u.id));
                          const unselectedUsers = pool.filter(u => !sa.user_ids.includes(u.id));
                          const updateSa = (patch: Partial<{ user_ids: number[]; est_hours: string; est_minutes: string; skipped?: boolean; is_reviewer?: boolean; cross_pod?: boolean; checklist?: CheckItem[]; skip_checklist?: boolean; stage_due?: string }>) =>
                            setStageAssignments(prev => ({ ...prev, [idx]: { ...(prev[idx] || { user_ids: [], est_hours: '', est_minutes: '0' }), ...patch } }));
                          const bgColor = isAdmin ? 'rgba(234,88,12,0.05)' : isManager ? 'rgba(74,144,226,0.05)' : isEmpReviewer ? 'rgba(34,197,94,0.05)' : 'var(--surface-raised, #f8f8f8)';
                          const labelColor = isAdmin ? 'var(--orange, #ea580c)' : isManager ? 'var(--blue, #1a5fa0)' : isEmpReviewer ? '#16a34a' : 'var(--ink)';
                          const label = isAdmin ? 'Admin Review' : isManager ? 'Manager Review' : s.category_name;
                          const isSkipped = !!sa.skipped;
                          const showReviewBadge = (isReviewer || isEmpReviewer || sa.is_reviewer) && !isSkipped;
                          return (
                            <React.Fragment key={idx}>
                            {idx > 0 && inserter(idx)}
                            <div style={{ padding: '10px 12px', borderRadius: 8, border: `1px solid ${isSkipped ? '#d1d5db' : 'var(--sand-border)'}`, background: isSkipped ? 'rgba(0,0,0,0.02)' : bgColor, opacity: isSkipped ? 0.55 : 1, transition: 'opacity 0.15s' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: isSkipped ? 0 : 8 }}>
                                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-muted)', width: 18, textAlign: 'center', flexShrink: 0 }}>{idx + 1}</span>
                                <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: isSkipped ? 'var(--ink-muted)' : labelColor, display: 'flex', alignItems: 'center', gap: 5 }}>
                                  {label}
                                  {showReviewBadge && <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: isAdmin ? 'rgba(234,88,12,0.1)' : isManager ? 'rgba(59,130,246,0.1)' : 'rgba(34,197,94,0.12)', color: labelColor }}>Review</span>}
                                </span>
                                {/* Cross Pod toggle — only for employee stages when project has a pod */}
                                {!isReviewer && !isAdmin && !isSkipped && !!projPod && (
                                  <button type="button"
                                    onClick={() => updateSa({ cross_pod: !sa.cross_pod })}
                                    title={isCrossPod ? `Showing ${otherPod === 'pod1' ? 'Pod 1' : 'Pod 2'} employees — click to revert` : `Pull employees from ${otherPod === 'pod1' ? 'Pod 1' : 'Pod 2'}`}
                                    style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 99, border: `1.5px solid ${isCrossPod ? '#f59e0b' : 'var(--sand-border)'}`, background: isCrossPod ? 'rgba(245,158,11,0.1)' : 'transparent', color: isCrossPod ? '#b45309' : 'var(--ink-muted)', cursor: 'pointer', flexShrink: 0, transition: 'all 0.15s' }}>
                                    {isCrossPod ? `✓ ${otherPod === 'pod1' ? 'Pod 1' : 'Pod 2'}` : 'Cross Pod'}
                                  </button>
                                )}
                                {/* Skip toggle */}
                                <button type="button" onClick={() => updateSa({ skipped: !sa.skipped })}
                                  title={isSkipped ? 'Stage skipped — click to include' : 'Click to skip this stage for this ticket'}
                                  style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 99, border: `1.5px solid ${isSkipped ? '#ef4444' : 'var(--sand-border)'}`, background: isSkipped ? 'rgba(239,68,68,0.1)' : 'transparent', color: isSkipped ? '#ef4444' : 'var(--ink-muted)', cursor: 'pointer', flexShrink: 0, transition: 'all 0.15s' }}>
                                  {isSkipped ? '✕ Skipped' : 'Skip'}
                                </button>
                                {!isSkipped && <input
                                  type="number" min="0" max="99" placeholder="0h"
                                  value={sa.est_hours}
                                  onChange={e => updateSa({ est_hours: e.target.value })}
                                  className="form-input"
                                  style={{ width: 48, marginBottom: 0, fontSize: 12, textAlign: 'center', border: '1.5px solid var(--sand-border)', background: 'var(--surface)', color: 'var(--ink)', padding: '6px 4px' }}
                                  title="Hours"
                                />}
                                {!isSkipped && <input
                                  type="number" min="0" max="59" placeholder="0m"
                                  value={sa.est_minutes === '0' ? '' : sa.est_minutes}
                                  onChange={e => updateSa({ est_minutes: e.target.value || '0' })}
                                  className="form-input"
                                  style={{ width: 48, marginBottom: 0, fontSize: 12, textAlign: 'center', border: '1.5px solid var(--sand-border)', background: 'var(--surface)', color: 'var(--ink)', padding: '6px 4px' }}
                                  title="Minutes"
                                />}
                                {!isSkipped && <input
                                  type="datetime-local" value={sa.stage_due ?? ''}
                                  max={form.due_date ? `${form.due_date}T${form.due_time || '19:00'}` : undefined}
                                  onChange={e => updateSa({ stage_due: e.target.value })}
                                  className="form-input" aria-label="Stage finish by (optional)"
                                  style={{ width: 170, marginBottom: 0, fontSize: 11, border: '1.5px solid var(--sand-border)', background: 'var(--surface)', color: sa.stage_due ? 'var(--ink)' : 'var(--ink-muted)', padding: '6px 4px' }}
                                  title="Finish by (optional). Empty: Loop works it out from the ticket deadline"
                                />}
                              </div>
                              {!isSkipped && (() => {
                                const items: CheckItem[] = sa.checklist ?? (s.checklist || []);
                                const open = !!stageChecklistOpen[idx];
                                const count = cleanItems(items).length;
                                return (
                                  <div style={{ paddingLeft: 26, marginBottom: 8 }}>
                                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                                      <button type="button" aria-expanded={open} disabled={!!sa.skip_checklist}
                                        onClick={() => setStageChecklistOpen(p => ({ ...p, [idx]: !open }))}
                                        title="Checklist only the person on this stage sees and ticks"
                                        style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 99, border: `1.5px solid ${count && !sa.skip_checklist ? '#6366f1' : 'var(--sand-border)'}`, background: open ? 'rgba(99,102,241,0.08)' : 'transparent', color: sa.skip_checklist ? 'var(--ink-muted)' : count ? '#4f46e5' : 'var(--ink-muted)', cursor: sa.skip_checklist ? 'default' : 'pointer', opacity: sa.skip_checklist ? 0.5 : 1 }}>
                                        Checklist{count ? ` (${count})` : ''}
                                      </button>
                                      <button type="button" onClick={() => updateSa({ skip_checklist: !sa.skip_checklist })}
                                        title={sa.skip_checklist ? 'This stage has no checklist — click to use one' : 'Optional: no checklist for this stage'}
                                        style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 99, border: `1.5px solid ${sa.skip_checklist ? '#ef4444' : 'var(--sand-border)'}`, background: sa.skip_checklist ? 'rgba(239,68,68,0.1)' : 'transparent', color: sa.skip_checklist ? '#ef4444' : 'var(--ink-muted)', cursor: 'pointer' }}>
                                        {sa.skip_checklist ? '✕ Checklist skipped' : 'Skip checklist'}
                                      </button>
                                    </div>
                                    {open && !sa.skip_checklist && (
                                      <div style={{ marginTop: 8 }}>
                                        <ChecklistEditor items={items} onChange={c => updateSa({ checklist: c })} label={label || `Stage ${idx + 1}`} />
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}
                              {!isSkipped && <div style={{ paddingLeft: 26 }}>
                                {selectedUsers.length > 0 && (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
                                    {selectedUsers.map(u => (
                                      <span key={u.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--surface)', border: '1px solid var(--green)', borderRadius: 99, padding: '3px 8px 3px 4px', fontSize: 11 }}>
                                        <MiniAvatar name={u.name} color={u.avatar_color} avatarUrl={u.avatar_url} size={18} fontSize={8} />
                                        <span style={{ fontWeight: 600 }}>{u.name.split(' ')[0]}</span>
                                        <button type="button" onClick={() => updateSa({ user_ids: sa.user_ids.filter(id => id !== u.id) })} style={{ background: 'none', border: 'none', cursor: 'pointer', lineHeight: 1, color: 'var(--ink-muted)', padding: 0, fontSize: 12 }}>×</button>
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {unselectedUsers.length > 0 && (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                    {unselectedUsers.map(u => (
                                      <button key={u.id} type="button"
                                        onClick={() => updateSa({ user_ids: [u.id] })}
                                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: '1px dashed var(--sand-border)', borderRadius: 99, padding: '3px 8px 3px 4px', fontSize: 11, cursor: 'pointer', color: 'var(--ink-muted)' }}>
                                        <MiniAvatar name={u.name} color={u.avatar_color} avatarUrl={u.avatar_url} size={18} fontSize={8} />
                                        <span>{u.name.split(' ')[0]}</span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                                {!isReviewer && !stageSearchOpen[idx] && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: pool.length > 0 ? 6 : 0 }}>
                                    {pool.length === 0 && !isCrossPod && <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>No employees in this category — manager will assign</span>}
                                    {pool.length === 0 && isCrossPod && <span style={{ fontSize: 11, color: '#b45309' }}>No {otherPod === 'pod1' ? 'Pod 1' : 'Pod 2'} employees in this category</span>}
                                    <button
                                      type="button"
                                      onClick={() => setStageSearchOpen(prev => ({ ...prev, [idx]: true }))}
                                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', fontSize: 11, background: 'var(--surface)', border: `1px solid ${isCrossPod ? '#f59e0b' : 'var(--sand-border)'}`, borderRadius: 6, cursor: 'pointer', color: isCrossPod ? '#b45309' : 'inherit' }}
                                    >
                                      Search All Employees
                                    </button>
                                  </div>
                                )}
                                {!isReviewer && stageSearchOpen[idx] && (
                                  <div style={{ marginTop: 8 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                                      <input
                                        type="text"
                                        placeholder="Search employees & managers..."
                                        value={stageSearchTerm[idx] || ''}
                                        onChange={e => setStageSearchTerm(prev => ({ ...prev, [idx]: e.target.value }))}
                                        className="form-input"
                                        style={{ fontSize: 12, padding: '4px 8px', width: '100%', maxWidth: 200, marginBottom: 0 }}
                                        autoFocus
                                      />
                                      <button type="button" onClick={() => { setStageSearchOpen(prev => ({ ...prev, [idx]: false })); setStageSearchTerm(prev => ({ ...prev, [idx]: '' })); }} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--ink-muted)' }}>Close</button>
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                      {stageSearchTerm[idx] && uniqUsers([...users.filter(u => ['employee', 'manager'].includes(u.role)), ...(((s.category_name || '').trim().toLowerCase() === 'manager') ? podManagers : [])])
                                        .filter(u => u.name.toLowerCase().includes(stageSearchTerm[idx].toLowerCase()))
                                        .filter(u => !sa.user_ids.includes(u.id))
                                        .map(u => (
                                          <button key={u.id} type="button"
                                            title={u.pod && projPod && u.pod !== projPod ? `${u.name} — ${podName(u.pod)} (cross pod, needs their manager's approval)` : u.name}
                                            onClick={() => updateSa({ user_ids: [u.id], ...(u.role === 'employee' && u.pod && projPod && u.pod !== projPod ? { cross_pod: true } : {}) })}
                                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: '1px dashed var(--sand-border)', borderRadius: 99, padding: '3px 8px 3px 4px', fontSize: 11, cursor: 'pointer', color: 'var(--ink-muted)' }}>
                                            <span style={{ width: 18, height: 18, borderRadius: '50%', background: u.avatar_color, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 8, fontWeight: 700, color: '#fff', flexShrink: 0 }}>
                                              {u.name.split(' ').map((n: string) => n[0]).join('').toUpperCase().slice(0, 2)}
                                            </span>
                                            <span>{u.name.split(' ')[0]}</span>
                                            {u.pod && projPod && u.pod !== projPod && <span style={{ fontSize: 9, fontWeight: 700, color: '#b45309' }}>{podName(u.pod)}</span>}
                                          </button>
                                      ))}
                                      {!stageSearchTerm[idx] && <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>Type a name to search...</span>}
                                      {employees.length === 0 && (
                                        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>No employees in this project.</span>
                                      )}
                                    </div>
                                  </div>
                                )}
                                {pool.length === 0 && isReviewer && <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>Any {isAdmin ? 'admin' : 'manager'} can review</span>}
                              </div>}
                            </div>
                            </React.Fragment>
                          );
                        })}
                        {inserter(tt.stages.length)}
                        {(() => {
                          const fa = { adminRequired: true, adminSkippable: true, clientOptional: true, ...(tt.final_approval || {}) };
                          const steps = [
                            fa.adminRequired && { key: 'admin' as const, label: 'Admin final approval' },
                            fa.clientOptional && { key: 'client' as const, label: 'Client review' },
                          ].filter(Boolean) as { key: 'admin' | 'client'; label: string }[];
                          if (!steps.length) return null;
                          return steps.map(st => {
                            const off = skipFinal[st.key];
                            return (
                              <div key={st.key} style={{ padding: '8px 12px', borderRadius: 8, border: `1px solid ${off ? '#d1d5db' : 'var(--sand-border)'}`, opacity: off ? 0.55 : 1, display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: off ? 'var(--ink-muted)' : 'var(--ink)' }}>{st.label}{off ? ' (skipped)' : ''}</span>
                                <button type="button" onClick={() => setSkipFinal(p => ({ ...p, [st.key]: !p[st.key] }))}
                                  title={off ? 'Skipped. Click to include' : 'Click to skip this step for this ticket'}
                                  style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 99, border: `1.5px solid ${off ? '#ef4444' : 'var(--sand-border)'}`, background: off ? 'rgba(239,68,68,0.1)' : 'transparent', color: off ? '#ef4444' : 'var(--ink-muted)', cursor: 'pointer' }}>
                                  {off ? '✕ Skipped' : 'Skip'}
                                </button>
                              </div>
                            );
                          });
                        })()}
                        {insertAt != null && user?.role === 'employee' && (
                          <div style={{ fontSize: 11, color: '#92400e' }}>Tickets with edited stages go to your pod manager for approval first.</div>
                        )}
                      </div>
                    </div>
                  );
                })()}


                {(() => {
                  const pods = crossPodsPreview();
                  if (!pods.length) return null;
                  return (
                    <div style={{ fontSize: 12, color: '#92400e', background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: 8, padding: '8px 12px' }}>
                      <strong>Needs approval:</strong> the {pods.map(podName).join(' & ')} manager has to approve this before it starts. They can also edit it. If they reject it, it comes back to you to edit and resend.
                    </div>
                  );
                })()}

                {/* Stage plan: when each person should work, from their free time */}
                <StagePlanPreview body={planBody} />

                {/* Capacity warnings */}
                {capacityWarnings.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {capacityWarnings.map((w, i) => (
                      <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'rgba(244,115,38,0.10)', border: '1.5px solid rgba(244,115,38,0.25)', borderRadius: 'var(--r)', fontSize: 12, color: 'var(--orange)', fontWeight: 600 }}>
                        <AlertTriangle size={13} />{w}
                      </div>
                    ))}
                  </div>
                )}

                {/* Checklist — plain tasks only; tickets have one per stage */}
                {!form.ticket_type_id && <div className="drawer-section">
                  <div className="drawer-section-title" style={{ justifyContent: 'space-between' }}>
                    <span>Checklist Goals <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--ink-muted)' }}>({form.checklist.filter(i => i.checked && i.text).length}/{form.checklist.filter(i => i.text).length} pre-checked)</span></span>
                    <button type="button" onClick={addItem} className="checklist-add-btn"><Plus size={11} /> Add item</button>
                  </div>
                  <div className="drawer-checklist">
                    {form.checklist.map((item, i) => (
                      <div key={i} className="drawer-checklist-row">
                        <button
                          type="button"
                          onClick={() => togItem(i)}
                          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0, display: 'flex', alignItems: 'center' }}
                          title={item.checked ? 'Uncheck (not required)' : 'Pre-check (required by default)'}
                        >
                          <CheckSquare size={14} style={{ color: item.checked ? 'var(--green)' : 'var(--sand-border)' }} />
                        </button>
                        <input
                          className="form-input"
                          style={{ padding: '8px 12px', fontSize: 13, textDecoration: item.checked ? 'none' : undefined }}
                          placeholder={`Goal ${i + 1}`}
                          value={item.text}
                          onChange={(e) => updItem(i, e.target.value)}
                        />
                        <button type="button" onClick={() => delItem(i)} className="icon-action danger" style={{ flexShrink: 0 }}>×</button>
                      </div>
                    ))}
                  </div>
                </div>}

              </div>

              {/* Footer */}
              <div className="drawer-footer">
                <button type="submit" className="drawer-submit" disabled={creating}>
                  <Plus size={15} /> {creating ? 'Creating…' : 'Create Task'}
                </button>
                <button type="button" className="drawer-cancel" onClick={handleDraft} style={{ color: 'var(--ink-muted)' }}>Save Draft</button>
                <button type="button" className="drawer-cancel" onClick={() => setShowModal(false)}>Cancel</button>
              </div>

            </form>
          </div>
        </div>
      )}

      {showApprovalModal && selectedTask && (
        <Drawer
          label="Submit for Approval"
          title={selectedTask.title}
          onClose={() => setShowApprovalModal(false)}
        >
          <div className="drawer-body">
            <p style={{ fontSize: 13, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
              This will send <strong style={{ color: 'var(--ink)' }}>{selectedTask.title}</strong> to the manager for review.
            </p>
            <div>
              <label className="form-label">Approval title</label>
              <input
                className="form-input"
                value={approvalTitle}
                onChange={(e) => setApprovalTitle(e.target.value)}
                placeholder="e.g. Final design review…"
                autoFocus
              />
            </div>
          </div>
          <div className="drawer-footer">
            <button onClick={submitApproval} className="drawer-submit">Submit for approval</button>
            <button onClick={() => setShowApprovalModal(false)} className="drawer-cancel">Cancel</button>
          </div>
        </Drawer>
      )}

      {/* ── Edit Task Drawer ── */}
      {editTask && (
        <div className="drawer-overlay">
          <div className="drawer-backdrop" onClick={() => setEditTask(null)} />
          <div className="drawer-panel">
            <form onSubmit={handleEditSubmit} style={{ display: 'contents' }}>

              <div className="drawer-header">
                <div className="drawer-header__label">Edit Ticket</div>
                <div className="drawer-header__row">
                  <input
                    className="drawer-title-input"
                    value={editForm.title}
                    onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                    required
                    autoFocus
                  />
                  <button type="button" className="drawer-close" onClick={() => setEditTask(null)}>×</button>
                </div>
                <div style={{ display: 'flex', marginTop: 14, gap: 0, borderBottom: '1.5px solid var(--bg-sand)', marginBottom: -18 }}>
                  {(['edit', 'history'] as const).map(t => (
                    <button key={t} type="button" onClick={() => setEditTab(t)} style={{
                      background: 'none', border: 'none', cursor: 'pointer',
                      padding: '6px 16px 10px',
                      fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em',
                      color: editTab === t ? 'var(--ink)' : 'var(--ink-muted)',
                      borderBottom: editTab === t ? '2px solid var(--ink)' : '2px solid transparent',
                      marginBottom: -1.5,
                    }}>
                      {t === 'edit' ? 'Edit' : 'History'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="drawer-body">

              {editTab === 'history' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 0' }}>
                  {taskLog.length > 0 ? taskLog.map((entry: any, i: number) => {
                    const actionLabels: Record<string, string> = {
                      created: 'Created', assigned: 'Assigned to employee', employee_accepted: 'Accepted', employee_declined: 'Declined',
                      work_done: 'Marked done', manager_approved: 'Manager approved', manager_declined: 'Returned to employee', sent_back: 'Sent back to an earlier stage',
                      next_stage: 'Moved to next stage', sent_to_admin: 'Sent to admin', admin_approved: 'Admin approved',
                      admin_skip_client: 'Skipped client, completed', admin_skipped: 'Admin skipped', client_approved: 'Client approved', completed: 'Completed',
                      stage_pre_declined: 'Pre-declined stage', needs_reassignment: 'Needs reassignment',
                    };
                    const isDanger = entry.action.includes('declined') || entry.action.includes('reject');
                    return (
                      <div key={i} style={{ fontSize: 12, padding: '8px 12px', borderRadius: 7, background: isDanger ? 'rgba(239,68,68,0.06)' : 'rgba(76,175,125,0.06)', border: `1px solid ${isDanger ? 'rgba(239,68,68,0.2)' : 'rgba(76,175,125,0.2)'}`, color: 'var(--ink)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <span><strong>{entry.actor_name}</strong> · <span style={{ color: 'var(--ink-muted)' }}>{actionLabels[entry.action] || entry.action}</span></span>
                          <span style={{ fontSize: 10, color: 'var(--ink-muted)', whiteSpace: 'nowrap' }}>{format(parseTs(entry.created_at), 'dd-MM-yyyy, h:mm a')}</span>
                        </div>
                        {entry.comment && <div style={{ fontSize: 11, color: 'var(--ink-muted)', fontStyle: 'italic', marginTop: 3 }}>"{entry.comment}"</div>}
                      </div>
                    );
                  }) : (
                    <div style={{ fontSize: 13, color: 'var(--ink-muted)', fontStyle: 'italic' }}>No history yet.</div>
                  )}
                </div>
              )}

              {editTab === 'edit' && <>

                {/* Info card */}
                <div className="drawer-info-card">
                  <div className="drawer-info-field">
                    <div className="drawer-info-label">Due date</div>
                    <input type="date" className="form-input" style={{ fontSize: 12 }} value={editForm.due_date} onChange={(e) => setEditForm({ ...editForm, due_date: e.target.value })} />
                  </div>
                  <div className="drawer-info-field">
                    <div className="drawer-info-label">Due time</div>
                    <input type="time" min="09:00" max="19:00" title="Between 9:00 am and 7:00 pm" className="form-input" style={{ fontSize: 12 }} value={editForm.due_time} onChange={(e) => setEditForm({ ...editForm, due_time: e.target.value })} />
                  </div>
                  <div className="drawer-info-field" style={{ gridColumn: '1 / -1' }}>
                    <div className="drawer-info-label">Estimated time (Capacity hours)</div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <div style={{ flex: 1 }}>
                        <input
                          type="number" min="0" max="999" placeholder="0"
                          className="form-input" style={{ fontSize: 12 }}
                          value={editForm.est_hours}
                          onChange={(e) => setEditForm({ ...editForm, est_hours: e.target.value })}
                        />
                        <div style={{ fontSize: 10, color: 'var(--ink-muted)', marginTop: 3, textAlign: 'center' }}>Hours</div>
                      </div>
                      <div style={{ flex: 1 }}>
                        <input
                          type="number" min="0" max="59" placeholder="0"
                          className="form-input" style={{ fontSize: 12 }}
                          value={editForm.est_minutes}
                          onChange={(e) => setEditForm({ ...editForm, est_minutes: e.target.value })}
                        />
                        <div style={{ fontSize: 10, color: 'var(--ink-muted)', marginTop: 3, textAlign: 'center' }}>Minutes</div>
                      </div>
                      {(editForm.est_hours || editForm.est_minutes !== '0') && (
                        <div style={{ fontSize: 12, color: 'var(--ink-muted)', fontWeight: 600, whiteSpace: 'nowrap', paddingBottom: 14 }}>
                          = {Math.floor(Number(editForm.est_hours || 0))}h {Math.round(Number(editForm.est_minutes || 0))}m
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Current stats */}
                {(editTask.estimated_hours || editTask.due_date || editTask.ticket_type_id) && (
                  <div style={{ background: 'var(--bg-sand)', borderRadius: 12, padding: '12px 16px', display: 'flex', gap: 20 }}>
                    <div>
                      <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--ink-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 2 }}>Project</div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>{editTask.project_name}</div>
                    </div>
                    {(() => {
                      const dispH = editTask.ticket_type_id
                        ? (editTask.assignees?.find((a: any) => a.stage_idx === ((editTask as any).xlr8_stage_idx ?? 0) && a.est_hours > 0)?.est_hours ?? null)
                        : editTask.estimated_hours;
                      return dispH ? (
                      <div>
                        <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--ink-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 2 }}>Current Est.</div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>{fmtHours(Number(dispH))}</div>
                      </div>
                      ) : null;
                    })()}
                    <div>
                      <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--ink-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 2 }}>Status</div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)', textTransform: 'capitalize' }}>{editTask.status.replace('_', ' ')}</div>
                    </div>
                  </div>
                )}

                {/* Priority, and (admins) project */}
                <div className="drawer-section" style={{ display: 'grid', gridTemplateColumns: user?.role === 'admin' ? '1fr 1fr' : '1fr', gap: 12 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span className="drawer-section-title">Priority</span>
                    <select className="form-input" value={editForm.priority} onChange={e => setEditForm(f => ({ ...f, priority: e.target.value }))}>
                      {['low', 'medium', 'high', 'urgent'].map(p => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
                    </select>
                  </label>
                  {user?.role === 'admin' && (
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span className="drawer-section-title">Project</span>
                      <select className="form-input" value={editForm.project_id} onChange={e => setEditForm(f => ({ ...f, project_id: e.target.value }))}>
                        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </label>
                  )}
                </div>

                {/* Description */}
                <div className="drawer-section">
                  <div className="drawer-section-title">Description</div>
                  <div className="form-input desc-editor-wrap">
                    <DescEditor value={editForm.description} onChange={v => setEditForm(f => ({ ...f, description: v }))} placeholder="Add a description…" />
                  </div>
                </div>

                {/* Checklist */}
                {editChecklist.length > 0 && (
                  <div className="drawer-section">
                    <div className="drawer-section-title" style={{ justifyContent: 'space-between' }}>
                      <span>
                        Checklist Goals{' '}
                        <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--ink-muted)' }}>
                          ({editChecklist.filter(i => i.completed).length}/{editChecklist.length} pre-checked)
                        </span>
                      </span>
                    </div>
                    <div className="drawer-checklist">
                      {editChecklist.map((item, i) => (
                        <div key={item.id} className="drawer-checklist-row">
                          <button
                            type="button"
                            onClick={() => {
                              const c = [...editChecklist];
                              c[i] = { ...c[i], completed: !c[i].completed };
                              setEditChecklist(c);
                            }}
                            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0, display: 'flex', alignItems: 'center' }}
                            title={item.completed ? 'Uncheck' : 'Check'}
                          >
                            <CheckSquare size={14} style={{ color: item.completed ? 'var(--green)' : 'var(--sand-border)' }} />
                          </button>
                          <span style={{ fontSize: 13, flex: 1, color: item.completed ? 'var(--ink-muted)' : 'var(--ink)' }}>
                            {item.text}
                          </span>
                          <StageTag name={item.stage_name} />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* XLR8 Stages panel in Edit */}
                {(() => {
                  if (!editTask?.ticket_type_id) return null;
                  const tt = ticketTypes.find(t => String(t.id) === String(editTask.ticket_type_id));
                  if (!tt || tt.stages.length === 0) return null;
                  const proj = projects.find(p => String(p.id) === String(editTask.project_id));
                  const projPod = proj?.pod || (() => {
                    const mgr = proj?.members?.find((m: any) => m.role === 'manager');
                    return mgr?.pod || (mgr ? users.find(u => u.id === mgr.user_id)?.pod : null);
                  })();
                  const empPool = users.filter(u => ['employee', 'manager'].includes(u.role) && (!projPod || u.pod === projPod));

                  const totalMinE = (Number(editForm.est_hours) || 0) * 60 + (Number(editForm.est_minutes) || 0);
                  const allocMinE = Object.values(editStageAssignments).reduce((sum, v: any) => sum + (v.skipped ? 0 : (Number(v.est_hours) || 0) * 60 + (Number(v.est_minutes) || 0)), 0);
                  const remMinE = totalMinE - allocMinE;
                  const fmtMinE = (m: number) => { const abs = Math.abs(m); return `${m < 0 ? '-' : ''}${Math.floor(abs / 60)}h ${abs % 60}m`; };

                  const autoSplitE = () => {
                    if (!totalMinE) return;
                    const REVIEW_MIN = 2;
                    const isReviewStageTypeE = (s: any) => s.type === 'manager' || s.type === 'admin' || s.reviewer === true;
                    // Skipped stages get no time; split only across the stages that will run
                    const live = (i: number) => !(editStageAssignments[i] as any)?.skipped;
                    const reviewCount = tt.stages.filter((st: any, i: number) => live(i) && isReviewStageTypeE(st)).length;
                    const empIndices = tt.stages.map((_: any, i: number) => i).filter((i: number) => live(i) && !isReviewStageTypeE(tt.stages[i]));
                    const empTotal = Math.floor(totalMinE * 0.8) - reviewCount * REVIEW_MIN;
                    const empCount = empIndices.length;
                    const perEmpMin = empCount > 0 ? Math.floor(empTotal / empCount) : 0;
                    const empRem = empCount > 0 ? empTotal % empCount : 0;
                    setEditStageAssignments(prev => {
                      const next = { ...prev };
                      tt.stages.forEach((s: any, i: number) => {
                        const isReview = isReviewStageTypeE(s);
                        const m = !live(i) ? 0 : isReview ? REVIEW_MIN : perEmpMin + (empIndices[0] === i ? empRem : 0);
                        next[i] = { ...(next[i] || { user_ids: [] }), est_hours: String(Math.floor(m / 60)), est_minutes: String(m % 60) };
                      });
                      return next;
                    });
                  };

                  return (
                    <div className="drawer-section">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                        <div className="drawer-section-title" style={{ marginBottom: 0 }}>Stages</div>
                        {totalMinE > 0 && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {(() => { const bufferMinE = totalMinE - Math.floor(totalMinE * 0.8); const inBufferE = remMinE >= 0 && allocMinE > Math.floor(totalMinE * 0.8); return (
                            <span style={{ fontSize: 11, color: remMinE < 0 ? 'var(--red)' : 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                              {fmtMinE(allocMinE)} / {fmtMinE(totalMinE)}
                              {remMinE > 0 && !inBufferE && <span style={{ background: 'rgba(234,179,8,0.15)', color: '#92400e', borderRadius: 99, padding: '1px 7px', fontWeight: 700, fontSize: 10, marginLeft: 2 }}>{fmtMinE(remMinE)} buffer</span>}
                              {inBufferE && <span style={{ background: 'rgba(234,179,8,0.25)', color: '#92400e', borderRadius: 99, padding: '1px 7px', fontWeight: 700, fontSize: 10, marginLeft: 2 }}>{fmtMinE(bufferMinE - remMinE)} into buffer — {fmtMinE(remMinE)} left</span>}
                              {remMinE < 0 && <span style={{ background: '#dc2626', color: '#fff', borderRadius: 99, padding: '1px 7px', fontWeight: 700, fontSize: 10, marginLeft: 2 }}>{fmtMinE(remMinE)} over</span>}
                            </span>
                            ); })()}
                            <button type="button" onClick={autoSplitE} style={{ fontSize: 11, padding: '2px 8px', background: 'none', border: '1px solid var(--sand-border)', borderRadius: 6, cursor: 'pointer', color: 'var(--ink-muted)' }}>
                              Split equally
                            </button>
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {tt.stages.map((s: any, idx: number) => {
                          const sa = editStageAssignments[idx] || { user_ids: [], est_hours: '', est_minutes: '0' };
                          const isManager = s.type === 'manager';
                          const isAdmin = s.type === 'admin';
                          const isEmpReviewer = s.reviewer === true;
                          const isReviewer = isManager || isAdmin;
                          const editProjMemberIds = new Set((proj?.members || []).map((m: any) => m.user_id));
                          const podManagers2 = users.filter(u => u.role === 'manager' && (!projPod || u.pod === projPod));
                          const catEmployees = isReviewer ? [] : uniqUsers([
                            ...empPool.filter(u =>
                              u.categories?.some((c: any) => c.name.toLowerCase() === (s.category_name || '').toLowerCase()) ||
                              (editProjMemberIds.has(u.id) && (!u.categories || u.categories.length === 0))
                            ),
                            ...(((s.category_name || '').trim().toLowerCase() === 'manager') ? podManagers2 : []),
                          ]);
                          const reviewPool = isAdmin
                            ? users.filter(u => u.role === 'admin')
                            : isManager
                              ? users.filter(u => u.role === 'manager' && (!projPod || u.pod === projPod))
                              : [];
                          const pool2 = isReviewer ? reviewPool : catEmployees;
                          const selectedUsers = users.filter(u => sa.user_ids.includes(u.id));
                          const unselectedUsers = pool2.filter(u => !sa.user_ids.includes(u.id));
                          const updateSa = (patch: Partial<{ user_ids: number[]; est_hours: string; est_minutes: string }>) =>
                            setEditStageAssignments(prev => ({ ...prev, [idx]: { ...(prev[idx] || { user_ids: [], est_hours: '', est_minutes: '0' }), ...patch } }));
                          const bgColor = isAdmin ? 'rgba(234,88,12,0.05)' : isManager ? 'rgba(74,144,226,0.05)' : isEmpReviewer ? 'rgba(34,197,94,0.05)' : 'var(--surface-raised, #f8f8f8)';
                          const labelColor = isAdmin ? 'var(--orange, #ea580c)' : isManager ? 'var(--blue, #1a5fa0)' : isEmpReviewer ? '#16a34a' : 'var(--ink)';
                          const label = isAdmin ? 'Admin Review' : isManager ? 'Manager Review' : s.category_name;
                          return (
                            <div key={idx} style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--sand-border)', background: bgColor }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-muted)', width: 18, textAlign: 'center', flexShrink: 0 }}>{idx + 1}</span>
                                <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: labelColor, display: 'flex', alignItems: 'center', gap: 5 }}>
                                  {label}
                                  {(isReviewer || isEmpReviewer) && <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: isAdmin ? 'rgba(234,88,12,0.1)' : isManager ? 'rgba(59,130,246,0.1)' : 'rgba(34,197,94,0.12)', color: labelColor }}>Review</span>}
                                </span>
                                <input
                                  type="number" min="0" max="99" placeholder="0h"
                                  value={sa.est_hours}
                                  onChange={e => updateSa({ est_hours: e.target.value })}
                                  className="form-input"
                                  style={{ width: 48, marginBottom: 0, fontSize: 12, textAlign: 'center', border: '1.5px solid var(--sand-border)', background: 'var(--surface)', color: 'var(--ink)', padding: '6px 4px' }}
                                  title="Hours"
                                />
                                <input
                                  type="number" min="0" max="59" placeholder="0m"
                                  value={sa.est_minutes === '0' ? '' : sa.est_minutes}
                                  onChange={e => updateSa({ est_minutes: e.target.value || '0' })}
                                  className="form-input"
                                  style={{ width: 48, marginBottom: 0, fontSize: 12, textAlign: 'center', border: '1.5px solid var(--sand-border)', background: 'var(--surface)', color: 'var(--ink)', padding: '6px 4px' }}
                                  title="Minutes"
                                />
                              </div>
                              <div style={{ paddingLeft: 26 }}>
                                {selectedUsers.length > 0 && (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
                                    {selectedUsers.map(u => (
                                      <span key={u.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--surface)', border: '1px solid var(--green)', borderRadius: 99, padding: '3px 8px 3px 4px', fontSize: 11 }}>
                                        <MiniAvatar name={u.name} color={u.avatar_color} avatarUrl={u.avatar_url} size={18} fontSize={8} />
                                        <span style={{ fontWeight: 600 }}>{u.name.split(' ')[0]}</span>
                                        <button type="button" onClick={() => updateSa({ user_ids: sa.user_ids.filter(id => id !== u.id) })} style={{ background: 'none', border: 'none', cursor: 'pointer', lineHeight: 1, color: 'var(--ink-muted)', padding: 0, fontSize: 12 }}>×</button>
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {unselectedUsers.length > 0 && (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                    {unselectedUsers.map(u => (
                                      <button key={u.id} type="button"
                                        onClick={() => updateSa({ user_ids: [u.id] })}
                                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: '1px dashed var(--sand-border)', borderRadius: 99, padding: '3px 8px 3px 4px', fontSize: 11, cursor: 'pointer', color: 'var(--ink-muted)' }}>
                                        <MiniAvatar name={u.name} color={u.avatar_color} avatarUrl={u.avatar_url} size={18} fontSize={8} />
                                        <span>{u.name.split(' ')[0]}</span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                                {!isReviewer && !editStageSearchOpen[idx] && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: pool2.length > 0 ? 6 : 0 }}>
                                    {pool2.length === 0 && <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>No employees in this category — manager will assign</span>}
                                    <button
                                      type="button"
                                      onClick={() => setEditStageSearchOpen(prev => ({ ...prev, [idx]: true }))}
                                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', fontSize: 11, background: 'var(--surface)', border: '1px solid var(--sand-border)', borderRadius: 6, cursor: 'pointer' }}
                                    >
                                      Search Project Employees
                                    </button>
                                  </div>
                                )}
                                {!isReviewer && editStageSearchOpen[idx] && (
                                  <div style={{ marginTop: 8 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                                      <input
                                        type="text"
                                        placeholder="Search employees & managers..."
                                        value={editStageSearchTerm[idx] || ''}
                                        onChange={e => setEditStageSearchTerm(prev => ({ ...prev, [idx]: e.target.value }))}
                                        className="form-input"
                                        style={{ fontSize: 12, padding: '4px 8px', width: '100%', maxWidth: 200, marginBottom: 0 }}
                                        autoFocus
                                      />
                                      <button type="button" onClick={() => { setEditStageSearchOpen(prev => ({ ...prev, [idx]: false })); setEditStageSearchTerm(prev => ({ ...prev, [idx]: '' })); }} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--ink-muted)' }}>Close</button>
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                      {editStageSearchTerm[idx] && uniqUsers(users.filter(u => ['employee', 'manager'].includes(u.role)))
                                        .filter(u => u.name.toLowerCase().includes(editStageSearchTerm[idx].toLowerCase()))
                                        .filter(u => !sa.user_ids.includes(u.id))
                                        .map(u => (
                                          <button key={u.id} type="button"
                                            onClick={() => updateSa({ user_ids: [u.id] })}
                                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: '1px dashed var(--sand-border)', borderRadius: 99, padding: '3px 8px 3px 4px', fontSize: 11, cursor: 'pointer', color: 'var(--ink-muted)' }}>
                                            <span style={{ width: 18, height: 18, borderRadius: '50%', background: u.avatar_color, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 8, fontWeight: 700, color: '#fff', flexShrink: 0 }}>
                                              {u.name.split(' ').map((n: string) => n[0]).join('').toUpperCase().slice(0, 2)}
                                            </span>
                                            <span>{u.name.split(' ')[0]}</span>
                                          </button>
                                      ))}
                                      {!editStageSearchTerm[idx] && <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>Type a name to search...</span>}
                                      {empPool.length === 0 && (
                                        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>No employees in this project.</span>
                                      )}
                                    </div>
                                  </div>
                                )}
                                {pool2.length === 0 && isReviewer && <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>Any {isAdmin ? 'admin' : 'manager'} can review</span>}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                {/* Assignment — hidden when task has stages */}
                {!editTask?.ticket_type_id && (() => {
                  const editProj = projects.find(p => String(p.id) === String(editTask?.project_id));
                  const editProjPod = editProj?.pod;
                  const pool = users.filter(u => ['admin','manager','employee'].includes(u.role) && (!editProjPod || u.role === 'admin' || u.pod === editProjPod));
                  const selectedId = editForm.working_person_id;
                  const selectedUser = pool.find(u => String(u.id) === selectedId);
                  const autoManagerId = podManagerFor(selectedId);
                  const autoManager = autoManagerId ? users.find(u => String(u.id) === autoManagerId) : null;
                  const availableRoles = (['admin','manager','employee'] as const);
                  const activeRole = availableRoles.includes(editRoleTab) ? editRoleTab : availableRoles[0];

                  return (
                    <div className="drawer-section">
                      <div className="drawer-section-title">Assignment</div>

                      {/* Auto-manager info */}
                      {autoManager && (
                        <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 5 }}>
                          <MiniAvatar name={autoManager.name} color={autoManager.avatar_color} avatarUrl={autoManager.avatar_url} size={18} fontSize={8} />
                          <span>Manager: <strong style={{ color: 'var(--ink)' }}>{autoManager.name}</strong> (auto-assigned)</span>
                        </div>
                      )}

                      <div className="ap-slot">
                        {selectedUser && (
                          <div className="ap-selected" style={{ borderColor: 'var(--green)' }}>
                                            <MiniAvatar name={selectedUser.name} color={selectedUser.avatar_color} avatarUrl={selectedUser.avatar_url} size={36} fontSize={13} />
                            <div style={{ flex: 1 }}>
                              <div className="ap-selected__name">{selectedUser.name}</div>
                              <div className="ap-selected__role">{selectedUser.role}</div>
                            </div>
                            <button type="button" className="ap-slot__clear"
                              onClick={() => setEditForm({ ...editForm, working_person_id: '', task_manager_id: '' })}>× Clear</button>
                          </div>
                        )}
                        <div className="ap-role-tabs">
                          {availableRoles.map(r => (
                            <button key={r} type="button"
                              className={`ap-role-tab${activeRole === r ? ' ap-role-tab--active' : ''}`}
                              onClick={() => setEditRoleTab(r)}
                            >
                              {r.charAt(0).toUpperCase() + r.slice(1)}
                              <span className="ap-role-tab__count">{pool.filter(u => u.role === r).length}</span>
                            </button>
                          ))}
                        </div>
                        <div className="ap-group__chips" style={{ marginTop: 8 }}>
                          {pool.filter(u => u.role === activeRole).map(u => {
                            const isSelected = String(u.id) === selectedId;
                            return (
                              <button key={u.id} type="button"
                                className={`ap-chip${isSelected ? ' ap-chip--selected' : ''}`}
                                style={isSelected ? { '--ap-accent': 'var(--green)' } as any : undefined}
                                onClick={() => {
                                  const newId = isSelected ? '' : String(u.id);
                                  const mgr = newId ? podManagerFor(newId) : '';
                                  setEditForm({ ...editForm, working_person_id: newId, task_manager_id: mgr });
                                }}
                                title={u.name}
                              >
                                <MiniAvatar name={u.name} color={u.avatar_color} avatarUrl={u.avatar_url} size={28} fontSize={10} />
                                <span className="ap-chip__name">{u.name.split(' ')[0]}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })()}

              </>}{/* end editTab === 'edit' */}

              </div>

              {editTab === 'edit' && (
                <div className="drawer-footer">
                  <button type="submit" className="drawer-submit">
                    <Check size={15} /> Save Changes
                  </button>
                  <button type="button" className="drawer-cancel" onClick={() => setEditTask(null)}>Cancel</button>
                </div>
              )}

            </form>
          </div>
        </div>
      )}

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
          }} onClick={() => { setDoneConfirmTask(null); setDoneModalChecklist([]); setDoneDeliverables([]); setDoneLinkInput(''); }} />
          <div style={{
            position: 'relative', background: '#fff', borderRadius: 20, padding: 0,
            width: '90%', maxWidth: 460, zIndex: 901,
            boxShadow: '0 20px 60px rgba(0,0,0,0.2)',
            display: 'flex', flexDirection: 'column', maxHeight: '80vh',
          }}>
            {/* Header */}
            <div style={{ padding: '20px 24px 16px', borderBottom: '1px solid var(--sand-border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--ink-muted)', marginBottom: 4 }}>
                {doneModalChecklist.length > 0 ? 'Ticket Checklist' : 'Mark as Done'}
              </div>
              <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--ink)', marginBottom: 2 }}>{doneConfirmTask.title}</div>
              {doneModalChecklist.length > 0 && (() => {
                const checkedCount = doneModalChecklist.filter(i => i.completed).length;
                const total = doneModalChecklist.length;
                const allDone = checkedCount === total;
                return (
                  <div style={{ fontSize: 12, color: allDone ? 'var(--green)' : 'var(--orange)', fontWeight: 600 }}>
                    {checkedCount}/{total} items completed {allDone ? '✓ All done!' : '— please check everything before marking done'}
                  </div>
                );
              })()}
              {doneModalChecklist.length === 0 && (
                <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 4 }}>
                  Have you completed everything for this ticket?
                </div>
              )}
            </div>

            {/* Checklist items (only if task has checklist) */}
            {doneModalChecklist.length > 0 && (
              <div style={{ flex: 1, overflowY: 'auto', padding: '12px 24px' }}>
                {doneModalChecklist.map((item, idx) => (
                  <div
                    key={item.id}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10,
                      padding: '9px 12px', marginBottom: 4, borderRadius: 10,
                      background: item.completed ? 'rgba(76,175,125,0.07)' : 'var(--bg-sand)',
                      border: `1.5px solid ${item.completed ? 'rgba(76,175,125,0.3)' : 'var(--sand-border)'}`,
                      transition: 'all 0.15s',
                    }}
                  >
                    <span style={{ fontSize: 13, flex: 1, color: item.completed ? 'var(--ink-muted)' : 'var(--ink)' }}>{item.text}</span>
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        onClick={() => !item.completed && toggleDoneItem(idx)}
                        style={{ padding: '3px 12px', borderRadius: 6, fontSize: 12, fontWeight: 700, border: 'none', cursor: item.completed ? 'default' : 'pointer', background: item.completed ? 'var(--green)' : 'var(--sand-border)', color: item.completed ? '#fff' : 'var(--ink-muted)', transition: 'all 0.15s' }}
                      >Yes</button>
                      <button
                        type="button"
                        onClick={() => item.completed && toggleDoneItem(idx)}
                        style={{ padding: '3px 12px', borderRadius: 6, fontSize: 12, fontWeight: 700, border: 'none', cursor: !item.completed ? 'default' : 'pointer', background: !item.completed ? '#ef4444' : 'var(--sand-border)', color: !item.completed ? '#fff' : 'var(--ink-muted)', transition: 'all 0.15s' }}
                      >No</button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Deliverables */}
            <div style={{ padding: '12px 24px', borderTop: '1px solid var(--sand-border)' }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--ink-muted)', marginBottom: 10 }}>
                Attach Deliverables <span style={{ fontWeight: 400, textTransform: 'none' }}>(optional)</span>
              </div>

              {/* Existing deliverables */}
              {doneDeliverables.map(d => (
                <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, padding: '6px 10px', background: 'var(--bg-sand)', borderRadius: 8, border: '1px solid var(--sand-border)' }}>
                  {d.type === 'file' ? <Paperclip size={13} style={{ color: 'var(--ink-muted)', flexShrink: 0 }} /> : <Link2 size={13} style={{ color: 'var(--ink-muted)', flexShrink: 0 }} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <a href={d.url} target="_blank" rel="noreferrer" style={{ display: 'block', fontSize: 12, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</a>
                    <AttachmentMeta d={d} />
                  </div>
                  <ExternalLink size={11} style={{ color: 'var(--ink-muted)', flexShrink: 0 }} />
                  <button onClick={async () => { await tasksApi.deleteDeliverable(doneConfirmTask!.id, d.id); setDoneDeliverables(prev => prev.filter(x => x.id !== d.id)); }} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: 'var(--ink-muted)' }}><Trash2 size={13} /></button>
                </div>
              ))}

              {/* Link input */}
              <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                <input
                  className="form-input"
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
                  style={{ flex: 1, fontSize: 12 }}
                />
                <button className="btn-secondary" style={{ fontSize: 12, padding: '0 12px', whiteSpace: 'nowrap' }}
                  onClick={async () => {
                    if (!doneLinkInput.trim()) return;
                    const res = await tasksApi.addDeliverableLink(doneConfirmTask!.id, doneLinkInput.trim());
                    setDoneDeliverables(prev => [...prev, res.data]);
                    setDoneLinkInput('');
                  }}>
                  <Link2 size={12} /> Add Link
                </button>
              </div>

              {/* File upload */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12, color: 'var(--ink-muted)', padding: '6px 10px', border: '1.5px dashed var(--sand-border)', borderRadius: 8, justifyContent: 'center' }}>
                <Paperclip size={13} />
                {doneUploading ? 'Uploading…' : 'Upload a file'}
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
            </div>

            {/* Footer */}
            <div style={{ padding: '16px 24px', borderTop: '1px solid var(--sand-border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {doneModalChecklist.some(i => !i.completed) && (
                <div role="status" style={{ fontSize: 12, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd34d', borderRadius: 8, padding: '8px 12px', textAlign: 'center' }}>
                  Tick all {doneModalChecklist.filter(i => !i.completed).length} remaining checklist item{doneModalChecklist.filter(i => !i.completed).length > 1 ? 's' : ''} to mark this as done.
                </div>
              )}
              <button className="drawer-submit" onClick={confirmDone} disabled={doneModalChecklist.some(i => !i.completed)}
                style={{ background: 'var(--green)', opacity: doneModalChecklist.some(i => !i.completed) ? 0.4 : 1, cursor: doneModalChecklist.some(i => !i.completed) ? 'not-allowed' : 'pointer' }}>
                <Check size={15} /> Yes, mark as complete
              </button>
              <button className="drawer-cancel" onClick={() => { setDoneConfirmTask(null); setDoneModalChecklist([]); setDoneDeliverables([]); setDoneLinkInput(''); }}>
                Go back
              </button>
            </div>
          </div>
        </div>
      )}
      {/* XLR8 Ticket Action Modal */}
      {customStagesOpen && (() => {
        const current = customStagesOpen === 'edit' ? formCustomStages() : null;
        return (
          <CustomStagesModal
            existing={current}
            needsApproval={user?.role === 'employee'}
            onClose={() => setCustomStagesOpen(null)}
            onSaved={(c) => {
              setFormCustomStages(c);
              // Keep people already picked for stages that still exist
              setStageAssignments(prev => customStagesOpen === 'edit'
                ? Object.fromEntries(Object.entries(prev).filter(([i]) => Number(i) < c.stages.length))
                : {});
              setForm(f => ({ ...f, ticket_type_id: String(CUSTOM_TYPE_ID) }));
              setCustomStagesOpen(null);
            }}
          />
        );
      })()}

      {ticketActionTask && (
        <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) setTicketActionTask(null); }}>
          <div className="modal" style={{ width: '100%', maxWidth: 440 }}>
            <div className="modal-header">
              <div>
                <h3 className="modal-title">{ticketActionTask.title}</h3>
                <p style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
                  {ticketActionTask.xlr8_assignee_id ? 'Review completed work' : 'Accept & assign this ticket'}
                </p>
              </div>
            </div>
            <div style={{ padding: '16px 24px' }}>
              {!ticketActionTask.xlr8_assignee_id && !ticketEligible && (
                <p style={{ fontSize: 13, marginBottom: 16, color: 'var(--ink-muted)' }}>
                  Accepting will find the right employee for this ticket type's current stage and assign them.
                </p>
              )}
              {ticketEligible && (
                <div>
                  <p style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Pick an assignee:</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {ticketEligible.map((e: any) => (
                      <button key={e.id} className="btn-ghost" style={{ justifyContent: 'flex-start', gap: 8 }} onClick={() => ticketAssign(e.id)}>
                        <MiniAvatar name={e.name} color={e.avatar_color} avatarUrl={e.avatar_url} size={28} fontSize={11} />
                        {e.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {ticketActionTask.xlr8_assignee_id && <ReviewAttachments taskId={ticketActionTask.id} />}
              {ticketActionTask.xlr8_assignee_id && <StageChecklist taskId={ticketActionTask.id} />}
              {ticketActionTask.xlr8_assignee_id && !showTicketDecline && (
                <p style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                  Open the attachments above, then approve to move forward or decline to send it back.
                </p>
              )}
              {showTicketDecline && (
                <div>
                  <SendBackStagePicker ticketId={ticketActionTask.id} value={ticketReturnIdx} onChange={setTicketReturnIdx} />
                  <label className="form-label">Reason for declining</label>
                  <textarea className="form-input" rows={3} value={ticketDeclineComment} onChange={(e) => setTicketDeclineComment(e.target.value)} placeholder="What needs to be changed?" />
                </div>
              )}
            </div>
            <div className="modal-actions">
              <button className="btn-ghost" onClick={() => { setTicketActionTask(null); setShowTicketDecline(false); }}>Cancel</button>
              {!ticketActionTask.xlr8_assignee_id && !ticketEligible &&
                <button className="btn-primary" onClick={ticketAccept} disabled={ticketActionLoading}>{ticketActionLoading ? 'Accepting…' : 'Accept & Assign'}</button>
              }
              {ticketActionTask.xlr8_assignee_id && !showTicketDecline && (() => {
                const tt = ticketTypes.find((t) => t.id === ticketActionTask.ticket_type_id);
                const isFinal = tt ? (ticketActionTask.xlr8_stage_idx ?? 0) + 1 >= tt.stages.length : true;
                return (
                  <>
                    <button className="btn-ghost" onClick={() => setShowTicketDecline(true)}>Decline</button>
                    {isFinal ? (
                      <>
                        <button className="btn-ghost" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }} onClick={() => ticketReview('approve', undefined, true)} disabled={ticketActionLoading}>
                          {ticketActionLoading ? '…' : 'Approve → Client'}
                        </button>
                        <button className="btn-primary" onClick={() => ticketReview('approve')} disabled={ticketActionLoading}>
                          {ticketActionLoading ? '…' : 'Approve → Admin'}
                        </button>
                      </>
                    ) : (
                      <button className="btn-primary" onClick={() => ticketReview('approve')} disabled={ticketActionLoading}>{ticketActionLoading ? '…' : 'Approve'}</button>
                    )}
                  </>
                );
              })()}
              {showTicketDecline &&
                <button className="btn-primary" style={{ background: 'var(--red)', borderColor: 'var(--red)' }} onClick={() => ticketReview('decline', ticketDeclineComment)} disabled={ticketActionLoading}>
                  {ticketActionLoading ? '…' : 'Decline'}
                </button>
              }
            </div>
          </div>
        </div>
      )}

      {/* Recurring Task Modal */}
      {showRecurringModal && (
        <div className="drawer-overlay">
          <div className="drawer-backdrop" onClick={() => setShowRecurringModal(false)} />
          <div className="drawer-panel">
            <div className="drawer-header">
              <div className="drawer-header__label">New Recurring Ticket</div>
              <div className="drawer-header__row">
                <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--ink)', flex: 1 }}>{recurringForm.title.trim() || 'Repeats on a schedule'}</div>
                <button type="button" className="drawer-close" onClick={() => setShowRecurringModal(false)}>×</button>
              </div>
            </div>
            <div className="drawer-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label className="form-label">Title *</label>
                <input className="form-input" value={recurringForm.title} onChange={e => setRecurringForm(f => ({ ...f, title: e.target.value }))} placeholder="e.g. Weekly report every Monday" autoFocus />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: (user?.role === 'admin' || user?.role === 'manager') ? '1fr 1fr' : '1fr', gap: 12 }}>
                {(user?.role === 'admin' || user?.role === 'manager') && (
                  <div>
                    <label className="form-label">Assign To</label>
                    <select className="form-input" value={recurringForm.assigned_to} onChange={e => setRecurringForm(f => ({ ...f, assigned_to: e.target.value }))}>
                      <option value={String(user?.id)}>Me ({user?.name})</option>
                      {users.filter(u => u.id !== user?.id && u.role !== 'client').map(u => (
                        <option key={u.id} value={String(u.id)}>{u.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label className="form-label">Project</label>
                  <select className="form-input" value={recurringForm.project_id} onChange={e => setRecurringForm(f => ({ ...f, project_id: e.target.value }))}>
                    <option value="">None</option>
                    {projects.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="form-label">Recurrence</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  {(['daily','weekly','monthly'] as const).map(t => (
                    <button key={t} type="button" onClick={() => setRecurringForm(f => ({ ...f, recurrence_type: t }))}
                      style={{ flex: 1, padding: '7px 0', borderRadius: 8, fontSize: 12, fontWeight: 600, background: recurringForm.recurrence_type === t ? 'var(--ink)' : 'var(--bg-sand)', color: recurringForm.recurrence_type === t ? '#fff' : 'var(--ink-muted)', border: `1px solid ${recurringForm.recurrence_type === t ? 'var(--ink)' : 'var(--sand-border)'}`, cursor: 'pointer' }}>
                      {t.charAt(0).toUpperCase() + t.slice(1)}
                    </button>
                  ))}
                </div>
              </div>
              {recurringForm.recurrence_type === 'weekly' && (
                <div>
                  <label className="form-label">Repeat on</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {['Su','Mo','Tu','We','Th','Fr','Sa'].map((d, i) => (
                      <button key={i} type="button"
                        onClick={() => setRecurringForm(f => ({ ...f, recurrence_days: f.recurrence_days.includes(i) ? f.recurrence_days.filter(x => x !== i) : [...f.recurrence_days, i] }))}
                        style={{ flex: 1, padding: '6px 0', borderRadius: 8, fontSize: 11, fontWeight: 700, background: recurringForm.recurrence_days.includes(i) ? 'var(--ink)' : 'var(--bg-sand)', color: recurringForm.recurrence_days.includes(i) ? '#fff' : 'var(--ink-muted)', border: `1px solid ${recurringForm.recurrence_days.includes(i) ? 'var(--ink)' : 'var(--sand-border)'}`, cursor: 'pointer' }}>
                        {d}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                <div>
                  <label className="form-label">Est. Time</label>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input type="number" min="0" step="1" className="form-input" style={{ width: '60%' }} placeholder="h" value={recurringForm.estimated_hours} onChange={e => setRecurringForm(f => ({ ...f, estimated_hours: e.target.value }))} />
                    <input type="number" min="0" max="59" step="1" className="form-input" style={{ width: '40%' }} placeholder="min" value={recurringForm.estimated_minutes} onChange={e => setRecurringForm(f => ({ ...f, estimated_minutes: e.target.value }))} />
                  </div>
                </div>
                <div>
                  <label className="form-label">Priority</label>
                  <select className="form-input" value={(recurringForm as any).priority || 'medium'} onChange={e => setRecurringForm(f => ({ ...f, priority: e.target.value }))}>
                    {(['low','medium','high','urgent'] as const).map(p => <option key={p} value={p}>{p.charAt(0).toUpperCase() + p.slice(1)}</option>)}
                  </select>
                </div>
                <div>
                  <label className="form-label">End Date <span style={{ fontWeight: 400, textTransform: 'none' }}>(optional)</span></label>
                  <input type="date" className="form-input" value={recurringForm.end_date} onChange={e => setRecurringForm(f => ({ ...f, end_date: e.target.value }))} />
                </div>
              </div>
              <div>
                <label className="form-label">Description <span style={{ fontWeight: 400, textTransform: 'none' }}>(optional)</span></label>
                <textarea className="form-input" rows={3} style={{ resize: 'vertical' }} value={recurringForm.description} onChange={e => setRecurringForm(f => ({ ...f, description: e.target.value }))} placeholder="What needs to be done each time…" />
              </div>
              <div>
                <label className="form-label">Doc Link <span style={{ fontWeight: 400, textTransform: 'none' }}>(optional)</span></label>
                <input type="url" className="form-input" value={recurringForm.doc_link} onChange={e => setRecurringForm(f => ({ ...f, doc_link: e.target.value }))} placeholder="https://docs.google.com/…" />
              </div>
            </div>
            <div className="drawer-footer">
              <button type="button" className="drawer-submit" disabled={!recurringForm.title.trim()} onClick={async () => {
                try {
                  await calendarApi.createRecurring({
                    ...recurringForm,
                    assigned_to: recurringForm.assigned_to ? Number(recurringForm.assigned_to) : undefined,
                    project_id: recurringForm.project_id ? Number(recurringForm.project_id) : null,
                    recurrence_days: recurringForm.recurrence_type === 'weekly' ? recurringForm.recurrence_days : [],
                    day_of_month: recurringForm.recurrence_type === 'monthly' ? Number(recurringForm.day_of_month) : null,
                    end_date: recurringForm.end_date || null,
                    estimated_hours: (Number(recurringForm.estimated_hours) || 0) + (Number(recurringForm.estimated_minutes) || 0) / 60,
                    description: recurringForm.description || null,
                    doc_link: recurringForm.doc_link || null,
                    start_date: new Date().toISOString().slice(0, 10),
                  });
                  setShowRecurringModal(false);
                  load(podTab);
                } catch (err: any) { alert(err.response?.data?.error || 'Error'); }
              }}><Plus size={15} /> Create Recurring Ticket</button>
              <button type="button" className="drawer-cancel" onClick={() => setShowRecurringModal(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </Layout>

    {previewUser && (
      <IdCardModal name={previewUser.name} role={previewUser.role} avatarUrl={previewUser.avatar_url} onClose={() => setPreviewUser(null)} />
    )}
    </>
  );
}

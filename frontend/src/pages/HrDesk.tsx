// HR desk (ported from HRMS Announcements, Documents, Expenses and Help Desk). Files are downloaded through the
// signed-in API only; nothing here is a public link.
import PageIcon from '../components/Layout/PageIcon';
import { KYC_DOCS } from '../components/Employees/ProfileSetup';
import { fmtDate, fmtDateTime } from '../utils/date';
import { useEffect, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { notify, confirmBox } from '../components/UI/dialogs';
import { useAuth } from '../contexts/AuthContext';
import { hrSelfApi, usersApi } from '../services/api';
import '../css/admin/UserManagement.css';
import '../css/pages/Hr.css';
import { Megaphone, FileText, Receipt, LifeBuoy, Pencil, Trash2, Download } from 'lucide-react';

type Tab = 'announcements' | 'documents' | 'expenses' | 'tickets';
const errText = (e: any, d: string) => e?.response?.data?.error || d;
const COLOUR: Record<string, string> = { pending: 'var(--orange)', verified: 'var(--green)', approved: 'var(--green)', rejected: 'var(--red)', open: 'var(--orange)', in_progress: 'var(--blue)', resolved: 'var(--green)', closed: 'var(--ink-muted)', low: 'var(--ink-muted)', medium: 'var(--blue)', high: 'var(--orange)', urgent: 'var(--red)' };
const tint = (c: string, p = 14) => `color-mix(in srgb, ${c} ${p}%, transparent)`;
const Badge = ({ s }: { s: string }) => <span className="hr-tag" style={{ background: tint(COLOUR[s] ?? 'var(--ink-muted)'), color: COLOUR[s] ?? 'var(--ink-muted)' }}>{s.replace('_', ' ')}</span>;
const day = (v: string) => fmtDate(v, '');
const when = (v: string) => fmtDateTime(v, '');
const CATEGORY: Record<string, string> = { personal: 'Personal', employment: 'Employment', it_declaration: 'IT declaration' };

export default function HrDesk({ initialTab = 'announcements' }: { initialTab?: Tab }) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const canManage = isAdmin || user?.role === 'manager';
  const mayActOn = (role?: string) => isAdmin || (user?.role === 'manager' && role === 'employee');
  const [tab, setTab] = useState<Tab>(initialTab);
  const [announcements, setAnnouncements] = useState<any[]>([]);
  const [documents, setDocuments] = useState<any[]>([]);
  const [expenses, setExpenses] = useState<any[]>([]);
  const [tickets, setTickets] = useState<any[]>([]);
  const [people, setPeople] = useState<any[]>([]);
  const [thread, setThread] = useState<null | { ticket: any; messages: any[]; reply: string }>(null);
  const [form, setForm] = useState<null | Record<string, any>>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    hrSelfApi.announcements().then((r) => setAnnouncements(r.data)).catch(() => setAnnouncements([]));
    hrSelfApi.documents().then((r) => setDocuments(r.data)).catch(() => setDocuments([]));
    hrSelfApi.expenses().then((r) => setExpenses(r.data)).catch(() => setExpenses([]));
    hrSelfApi.tickets().then((r) => setTickets(r.data)).catch(() => setTickets([]));
  };
  useEffect(load, []);
  useEffect(() => { if (canManage) usersApi.list().then((r) => setPeople(r.data.filter((u: any) => ['admin', 'manager', 'employee'].includes(u.role) && mayActOn(u.role)))).catch(() => {}); }, [canManage]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); notify(ok, 'good'); load(); return true; }
    catch (e) { notify(errText(e, 'Something went wrong'), 'bad'); return false; }
    finally { setBusy(false); }
  };
  const get = (path: string, name: string) => hrSelfApi.download(path, name).catch((e) => notify(errText(e, 'Could not download the file'), 'bad'));
  const set = (k: string, v: any) => setForm((f) => ({ ...f!, [k]: v }));
  const field = (k: string, label: string, type = 'text') => (
    <label key={k} className="form-label">{label}<input className="form-input" type={type} value={form?.[k] ?? ''} onChange={(e) => set(k, e.target.value)} /></label>
  );
  const openThread = (t: any) => hrSelfApi.messages(t.id).then((r) => setThread({ ticket: t, messages: r.data, reply: '' })).catch((e) => notify(errText(e, 'Could not open the ticket'), 'bad'));
  const sendReply = async () => {
    const t = thread!;
    if (await run(() => hrSelfApi.reply(t.ticket.id, t.reply), 'Reply sent')) openThread(t.ticket);
  };
  const submit = async () => {
    const { kind, file, ...f } = form!; let ok = false;
    const fd = () => { const d = new FormData(); Object.entries(f).forEach(([k, v]) => v !== '' && v != null && d.append(k, String(v))); if (file) d.append('file', file); return d; };
    if (kind === 'announcement') ok = await run(() => hrSelfApi.saveAnnouncement({ title: f.title, content: f.content }, f.id), 'Announcement saved');
    if (kind === 'document') ok = await run(() => hrSelfApi.uploadDocument(fd()), 'Document uploaded');
    if (kind === 'expense') ok = await run(() => hrSelfApi.submitExpense(fd()), 'Expense submitted');
    if (kind === 'ticket') ok = await run(() => hrSelfApi.createTicket(f), 'Ticket raised');
    if (ok) setForm(null);
  };
  const action: Record<Tab, [string, () => void] | null> = {
    announcements: canManage ? ['Post announcement', () => setForm({ kind: 'announcement', title: '', content: '' })] : null,
    documents: ['Upload document', () => setForm({ kind: 'document', document_type: '', user_id: '', file: null })],
    expenses: isAdmin ? null : ['Submit expense', () => setForm({ kind: 'expense', title: '', amount: '', date: new Date().toISOString().slice(0, 10), file: null })],
    tickets: isAdmin ? null : ['Raise a ticket', () => setForm({ kind: 'ticket', subject: '', description: '', priority: 'medium', category: 'general' })],
  };
  const cur = action[tab];

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top page-head">
          <PageIcon />
          <div><h1 className="page-title">HR desk</h1><p className="page-subtitle">Announcements, your documents, expense claims and help</p></div>
          {cur && <button className="btn-primary" onClick={cur[1]}>{cur[0]}</button>}
        </div>
        <div className="hr-stats">
          {[
            { t: 'announcements' as Tab, icon: <Megaphone size={22} />, c: 'var(--blue)', v: announcements.length, l: 'Announcements' },
            { t: 'documents' as Tab, icon: <FileText size={22} />, c: 'var(--purple)', v: documents.length, l: 'Documents', h: `${documents.filter((d) => d.status === 'pending').length} waiting for verification` },
            { t: 'expenses' as Tab, icon: <Receipt size={22} />, c: 'var(--green)', v: expenses.filter((x) => x.status === 'pending').length, l: 'Expenses pending', h: `${expenses.filter((x) => x.status === 'pending').reduce((n, x) => n + Number(x.amount || 0), 0).toFixed(2)} in pending claims` },
            { t: 'tickets' as Tab, icon: <LifeBuoy size={22} />, c: 'var(--orange)', v: tickets.filter((t) => t.status === 'open' || t.status === 'in_progress').length, l: 'Open help tickets' },
          ].map((x) => (
            <button key={x.l} type="button" className="card hr-stat" style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', outline: tab === x.t ? '2px solid var(--ink)' : undefined }} onClick={() => setTab(x.t)}>
              <div className="hr-stat__icon" style={{ background: tint(x.c), color: x.c }}>{x.icon}</div>
              <div className="hr-stat__value">{x.v}</div>
              <div className="hr-stat__label">{x.l}</div>
              {x.h && <div className="hr-stat__hint">{x.h}</div>}
            </button>
          ))}
        </div>
        <div className="hr-tabs"><div className="filter-bar" role="tablist">
          {([['announcements', 'Announcements'], ['documents', 'Documents'], ['expenses', 'Expenses'], ['tickets', 'Help desk']] as [Tab, string][]).map(([t, label]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={`filter-tab${tab === t ? ' active' : ''}`} onClick={() => setTab(t)}>{label}</button>
          ))}</div>
        </div>

        <section className="card hr-section">
          {tab === 'announcements' && (announcements.length ? <div className="hr-list">{announcements.map((a) => (
            <article key={a.id} className="hr-item" style={{ alignItems: 'flex-start' }}>
              <div className="hr-item__main">
                <div className="hr-stat__icon" style={{ background: tint('var(--blue)'), color: 'var(--blue)', marginBottom: 0 }}><Megaphone size={18} /></div>
                <div style={{ minWidth: 0 }}>
                  <div className="hr-item__title" style={{ marginTop: 0 }}>{a.title}</div>
                  <div className="hr-item__meta">{a.author_name ? `${a.author_name} · ` : ''}{when(a.created_at)}</div>
                  <p style={{ whiteSpace: 'pre-wrap', margin: '8px 0 0', fontSize: 14 }}>{a.content}</p>
                </div>
              </div>
              {canManage && <div className="hr-item__side">
                <button className="btn-secondary" aria-label="Edit" title="Edit" onClick={() => setForm({ kind: 'announcement', id: a.id, title: a.title, content: a.content })}><Pencil size={14} /></button>
                <button className="btn-secondary" aria-label="Delete" title="Delete" disabled={busy} onClick={async () => await confirmBox('Delete this announcement?') && run(() => hrSelfApi.deleteAnnouncement(a.id), 'Announcement deleted')}><Trash2 size={14} /></button>
              </div>}
            </article>
          ))}</div> : <p className="hr-empty">No announcements.</p>)}

          {tab === 'documents' && (documents.length ? <div className="hr-list">{documents.map((d) => (
            <div key={d.id} className="hr-item">
              <div className="hr-item__main">
                <div className="hr-stat__icon" style={{ background: tint('var(--purple)'), color: 'var(--purple)', marginBottom: 0 }}><FileText size={18} /></div>
                <div style={{ minWidth: 0 }}>
                  <div className="hr-item__title" style={{ marginTop: 0 }}>{d.document_type}{canManage && d.user_name ? ` · ${d.user_name}` : ''}</div>
                  <div className="hr-item__meta"><span>{CATEGORY[d.category] ?? d.category}</span><span>{d.filename}{!d.has_file && ' (file not brought over)'}</span><span>Uploaded {day(d.uploaded_at)}</span></div>
                </div>
              </div>
              <div className="hr-item__side">
                <Badge s={d.status} />{d.verified_by_name && <small className="hr-item__meta">by {d.verified_by_name}</small>}
                {d.has_file && <button className="btn-secondary" aria-label="Download" title="Download" onClick={() => get(`documents/${d.id}/file`, d.filename)}><Download size={14} /></button>}
                {mayActOn(d.user_role) && d.status === 'pending' && (isAdmin || !KYC_DOCS.includes(d.document_type)) && <button className="btn-secondary" disabled={busy} onClick={() => run(() => hrSelfApi.updateDocument(d.id, { status: 'verified' }), 'Document verified')}>Verify</button>}
                {(mayActOn(d.user_role) || (d.user_id === user?.id && d.status !== 'verified')) &&
                  <button className="btn-secondary" aria-label="Delete" title="Delete" disabled={busy} onClick={async () => await confirmBox(`Delete ${d.filename}?`) && run(() => hrSelfApi.deleteDocument(d.id), 'Document deleted')}><Trash2 size={14} /></button>}
              </div>
            </div>
          ))}</div> : <p className="hr-empty">No documents.</p>)}

          {tab === 'expenses' && (expenses.length ? <div className="hr-list">{expenses.map((x) => (
            <div key={x.id} className="hr-item">
              <div className="hr-item__main">
                <div className="hr-item__box"><b style={{ fontSize: 17 }}>{x.amount.toFixed(2)}</b><small>Amount</small></div>
                <div style={{ minWidth: 0 }}>
                  <div className="hr-item__title">{x.title}{isAdmin && x.user_name ? ` · ${x.user_name}` : ''}</div>
                  <div className="hr-item__meta"><span>{day(x.date)}</span></div>
                </div>
              </div>
              <div className="hr-item__side">
                <Badge s={x.status} />
                {x.has_file && <button className="btn-secondary" onClick={() => get(`expenses/${x.id}/file`, x.filename ?? 'receipt')}>Receipt</button>}
                {isAdmin && x.status === 'pending' && <><button className="btn-secondary" disabled={busy} onClick={() => run(() => hrSelfApi.decideExpense(x.id, 'approved'), 'Approved')}>Approve</button>
                  <button className="btn-secondary" disabled={busy} onClick={() => run(() => hrSelfApi.decideExpense(x.id, 'rejected'), 'Rejected')}>Reject</button></>}
                {(isAdmin || (x.user_id === user?.id && x.status !== 'approved')) &&
                  <button className="btn-secondary" aria-label="Delete" title="Delete" disabled={busy} onClick={async () => await confirmBox('Delete this expense claim?') && run(() => hrSelfApi.deleteExpense(x.id), 'Expense deleted')}><Trash2 size={14} /></button>}
              </div>
            </div>
          ))}</div> : <p className="hr-empty">No expense claims.</p>)}

          {tab === 'tickets' && (tickets.length ? <div className="hr-list">{tickets.map((t) => (
            <div key={t.id} className="hr-item">
              <div className="hr-item__main">
                <div className="hr-stat__icon" style={{ background: tint(COLOUR[t.priority] ?? 'var(--orange)'), color: COLOUR[t.priority] ?? 'var(--ink)', marginBottom: 0 }}><LifeBuoy size={18} /></div>
                <div style={{ minWidth: 0 }}>
                  <div className="hr-tags"><Badge s={t.priority} /></div>
                  <div className="hr-item__title">{t.subject}</div>
                  <div className="hr-item__meta">{canManage && t.user_name ? <span>From {t.user_name}</span> : null}<span>Raised {day(t.created_at)}</span></div>
                </div>
              </div>
              <div className="hr-item__side">
                {canManage ? <select className="form-input" style={{ width: 'auto' }} value={t.status} aria-label="Status"
                  onChange={(e) => run(() => hrSelfApi.setTicketStatus(t.id, e.target.value), 'Status updated')}>
                  {['open', 'in_progress', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select> : <Badge s={t.status} />}
                <button className="btn-secondary" onClick={() => openThread(t)}>Open</button>
                {isAdmin && <button className="btn-secondary" aria-label="Delete" title="Delete" disabled={busy} onClick={async () => await confirmBox('Delete this ticket and its messages?') && run(() => hrSelfApi.deleteTicket(t.id), 'Ticket deleted')}><Trash2 size={14} /></button>}
              </div>
            </div>
          ))}</div> : <p className="hr-empty">No tickets.</p>)}
        </section>
      </div>

      {thread && (
        <Modal title={thread.ticket.subject} onClose={() => setThread(null)} size="lg">
          <p style={{ whiteSpace: 'pre-wrap' }}>{thread.ticket.description}</p>
          {thread.messages.map((m) => (
            <div key={m.id} className="card" style={{ padding: 10, margin: '8px 0' }}>
              <small className="page-subtitle">{m.sender_name} · {when(m.created_at)}</small>
              <p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{m.message}</p>
            </div>
          ))}
          <label className="form-label">Reply<textarea className="form-input" value={thread.reply} onChange={(e) => setThread({ ...thread, reply: e.target.value })} /></label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
            <button className="btn-primary" disabled={busy || !thread.reply.trim()} onClick={sendReply}>Send</button>
          </div>
        </Modal>
      )}

      {form && (
        <Modal title={{ announcement: form.id ? 'Edit announcement' : 'Post announcement', document: 'Upload document', expense: 'Submit expense', ticket: 'Raise a help desk ticket' }[form.kind as string] ?? ''} onClose={() => setForm(null)} dismissible={false}>
          {form.kind === 'announcement' && <>{field('title', 'Title *')}<label className="form-label">Content *<textarea className="form-input" rows={6} value={form.content} onChange={(e) => set('content', e.target.value)} /></label></>}
          {form.kind === 'document' && <>
            {canManage && <label className="form-label">For
              <select className="form-input" value={form.user_id} onChange={(e) => set('user_id', e.target.value)}>
                <option value="">Myself</option>{people.filter((p) => p.id !== user?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></label>}
            {field('document_type', 'Document type * (e.g. PAN card, offer letter)')}
          </>}
          {form.kind === 'expense' && <>{field('title', 'Title *')}{field('amount', 'Amount *', 'number')}{field('date', 'Date *', 'date')}</>}
          {(form.kind === 'document' || form.kind === 'expense') && <label className="form-label">{form.kind === 'document' ? 'File *' : 'Receipt'} (max 10 MB)
            <input className="form-input" type="file" onChange={(e) => set('file', e.target.files?.[0] ?? null)} /></label>}
          {form.kind === 'ticket' && <>{field('subject', 'Subject *')}
            <label className="form-label">Priority<select className="form-input" value={form.priority} onChange={(e) => set('priority', e.target.value)}>
              {['low', 'medium', 'high', 'urgent'].map((p) => <option key={p}>{p}</option>)}</select></label>
            <label className="form-label">Description *<textarea className="form-input" rows={5} value={form.description} onChange={(e) => set('description', e.target.value)} /></label></>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
            <button className="btn-secondary" onClick={() => setForm(null)}>Cancel</button>
            <button className="btn-primary" onClick={submit} disabled={busy
              || (form.kind === 'announcement' && (!form.title?.trim() || !form.content?.trim()))
              || (form.kind === 'document' && (!form.document_type?.trim() || !form.file))
              || (form.kind === 'expense' && (!form.title?.trim() || !(Number(form.amount) > 0) || !form.date))
              || (form.kind === 'ticket' && (!form.subject?.trim() || !form.description?.trim()))}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </Modal>
      )}
    </Layout>
  );
}

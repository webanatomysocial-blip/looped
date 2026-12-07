// HR desk (ported from HRMS Announcements, Documents, Expenses and Help Desk). Files are downloaded through the
// signed-in API only; nothing here is a public link.
import { useEffect, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { notify } from '../components/UI/dialogs';
import { useAuth } from '../contexts/AuthContext';
import { hrSelfApi, usersApi } from '../services/api';
import '../css/admin/UserManagement.css';

type Tab = 'announcements' | 'documents' | 'expenses' | 'tickets';
const errText = (e: any, d: string) => e?.response?.data?.error || d;
const COLOUR: Record<string, string> = { pending: '#b45309', verified: '#15803d', approved: '#15803d', rejected: '#b91c1c', open: '#b45309', in_progress: '#0e7490', resolved: '#15803d', closed: '#64748b' };
const Badge = ({ s }: { s: string }) => <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: '#fff', background: COLOUR[s] ?? '#64748b' }}>{s.replace('_', ' ')}</span>;
const when = (v: string) => (v ? new Date(v).toLocaleString() : '');
const CATEGORY: Record<string, string> = { personal: 'Personal', employment: 'Employment', it_declaration: 'IT declaration' };

export default function HrDesk() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const canManage = isAdmin || user?.role === 'manager';
  const mayActOn = (role?: string) => isAdmin || (user?.role === 'manager' && role === 'employee');
  const [tab, setTab] = useState<Tab>('announcements');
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
    expenses: ['Submit expense', () => setForm({ kind: 'expense', title: '', amount: '', date: new Date().toISOString().slice(0, 10), file: null })],
    tickets: ['Raise a ticket', () => setForm({ kind: 'ticket', subject: '', description: '', priority: 'medium', category: 'general' })],
  };
  const cur = action[tab];

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top">
          <div><h1 className="page-title">HR desk</h1><p className="page-subtitle">Announcements, your documents, expense claims and help</p></div>
          {cur && <button className="btn-primary" onClick={cur[1]}>{cur[0]}</button>}
        </div>
        <div style={{ display: 'flex', gap: 8, margin: '8px 0 12px', flexWrap: 'wrap' }} role="tablist">
          {([['announcements', 'Announcements'], ['documents', 'Documents'], ['expenses', 'Expenses'], ['tickets', 'Help desk']] as [Tab, string][]).map(([t, label]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab(t)}>{label}</button>
          ))}
        </div>

        {tab === 'announcements' && (announcements.length ? announcements.map((a) => (
          <article key={a.id} className="card" style={{ padding: 14, marginBottom: 10 }}>
            <strong>{a.title}</strong> <small className="page-subtitle">{a.author_name ? `${a.author_name} · ` : ''}{when(a.created_at)}</small>
            <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0' }}>{a.content}</p>
            {canManage && <div style={{ marginTop: 8 }}>
              <button className="btn-secondary" onClick={() => setForm({ kind: 'announcement', id: a.id, title: a.title, content: a.content })}>Edit</button>{' '}
              <button className="btn-secondary" disabled={busy} onClick={() => window.confirm('Delete this announcement?') && run(() => hrSelfApi.deleteAnnouncement(a.id), 'Announcement deleted')}>Delete</button>
            </div>}
          </article>
        )) : <p className="page-subtitle">No announcements.</p>)}

        {tab === 'documents' && (
          <table className="data-table">
            <thead><tr>{canManage && <th>Person</th>}<th>Type</th><th>Category</th><th>File</th><th>Status</th><th>Uploaded</th><th /></tr></thead>
            <tbody>
              {documents.map((d) => (
                <tr key={d.id}>
                  {canManage && <td>{d.user_name}</td>}<td>{d.document_type}</td><td>{CATEGORY[d.category] ?? d.category}</td>
                  <td>{d.has_file ? <button className="btn-secondary" onClick={() => get(`documents/${d.id}/file`, d.filename)}>{d.filename}</button> : <small>{d.filename} (file not brought over)</small>}</td>
                  <td><Badge s={d.status} />{d.verified_by_name && <small> by {d.verified_by_name}</small>}</td><td>{when(d.uploaded_at)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {mayActOn(d.user_role) && d.status === 'pending' && <button className="btn-secondary" disabled={busy} onClick={() => run(() => hrSelfApi.updateDocument(d.id, { status: 'verified' }), 'Document verified')}>Verify</button>}{' '}
                    {(mayActOn(d.user_role) || (d.user_id === user?.id && d.status !== 'verified')) &&
                      <button className="btn-secondary" disabled={busy} onClick={() => window.confirm(`Delete ${d.filename}?`) && run(() => hrSelfApi.deleteDocument(d.id), 'Document deleted')}>Delete</button>}
                  </td>
                </tr>
              ))}
              {!documents.length && <tr><td colSpan={7} className="page-subtitle">No documents.</td></tr>}
            </tbody>
          </table>
        )}

        {tab === 'expenses' && (
          <table className="data-table">
            <thead><tr>{isAdmin && <th>Person</th>}<th>Date</th><th>Title</th><th>Amount</th><th>Receipt</th><th>Status</th><th /></tr></thead>
            <tbody>
              {expenses.map((x) => (
                <tr key={x.id}>
                  {isAdmin && <td>{x.user_name}</td>}<td>{x.date}</td><td>{x.title}</td><td>{x.amount.toFixed(2)}</td>
                  <td>{x.has_file ? <button className="btn-secondary" onClick={() => get(`expenses/${x.id}/file`, x.filename ?? 'receipt')}>View</button> : '—'}</td>
                  <td><Badge s={x.status} /></td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {isAdmin && x.status === 'pending' && <><button className="btn-secondary" disabled={busy} onClick={() => run(() => hrSelfApi.decideExpense(x.id, 'approved'), 'Approved')}>Approve</button>{' '}
                      <button className="btn-secondary" disabled={busy} onClick={() => run(() => hrSelfApi.decideExpense(x.id, 'rejected'), 'Rejected')}>Reject</button>{' '}</>}
                    {(isAdmin || (x.user_id === user?.id && x.status !== 'approved')) &&
                      <button className="btn-secondary" disabled={busy} onClick={() => window.confirm('Delete this expense claim?') && run(() => hrSelfApi.deleteExpense(x.id), 'Expense deleted')}>Delete</button>}
                  </td>
                </tr>
              ))}
              {!expenses.length && <tr><td colSpan={7} className="page-subtitle">No expense claims.</td></tr>}
            </tbody>
          </table>
        )}

        {tab === 'tickets' && (
          <table className="data-table">
            <thead><tr>{canManage && <th>From</th>}<th>Subject</th><th>Priority</th><th>Status</th><th>Raised</th><th /></tr></thead>
            <tbody>
              {tickets.map((t) => (
                <tr key={t.id}>
                  {canManage && <td>{t.user_name}</td>}<td>{t.subject}</td><td>{t.priority}</td><td><Badge s={t.status} /></td><td>{when(t.created_at)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn-secondary" onClick={() => openThread(t)}>Open</button>{' '}
                    {canManage && <select className="form-input" style={{ width: 'auto', display: 'inline-block' }} value={t.status} aria-label="Status"
                      onChange={(e) => run(() => hrSelfApi.setTicketStatus(t.id, e.target.value), 'Status updated')}>
                      {['open', 'in_progress', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>}{' '}
                    {isAdmin && <button className="btn-secondary" disabled={busy} onClick={() => window.confirm('Delete this ticket and its messages?') && run(() => hrSelfApi.deleteTicket(t.id), 'Ticket deleted')}>Delete</button>}
                  </td>
                </tr>
              ))}
              {!tickets.length && <tr><td colSpan={6} className="page-subtitle">No tickets.</td></tr>}
            </tbody>
          </table>
        )}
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

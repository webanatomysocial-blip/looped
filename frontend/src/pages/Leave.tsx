// Leave (ported from HRMS Leaves): requests with two-stage approval, balances, comp-off and month adjustments.
// Everyone requests and sees their own; managers decide employees' requests first, admins give final approval.
import PageIcon from '../components/Layout/PageIcon';
import { fmtDate } from '../utils/date';
import { useEffect, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { notify, confirmBox } from '../components/UI/dialogs';
import { useAuth } from '../contexts/AuthContext';
import { leaveApi, usersApi } from '../services/api';
import '../css/admin/UserManagement.css';
import '../css/pages/Hr.css';
import { Calendar, AlertCircle, Clock, CheckCircle, Trash2, Pencil } from 'lucide-react';

type Tab = 'requests' | 'balances' | 'compoff' | 'adjustments';
const TYPE_LABEL: Record<string, string> = { sick: 'Sick', personal: 'Casual', vacation: 'Paid / vacation', comp_off: 'Comp-off' };
const STATUS_LABEL: Record<string, string> = { pending: 'Pending', manager_approved: 'Manager approved', approved: 'Approved', rejected: 'Rejected' };
const STATUS_COLOUR: Record<string, string> = { pending: '#ffdd00', manager_approved: '#000', approved: '#1f7a4d', rejected: '#c62828' };
const errText = (e: any, d: string) => e?.response?.data?.error || d;
const Badge = ({ s }: { s: string }) => <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 12, fontWeight: 700, color: '#fff', background: STATUS_COLOUR[s] ?? '#878787' }}>{STATUS_LABEL[s] ?? s}</span>;
const tint = (c: string, p = 14) => `color-mix(in srgb, ${c} ${p}%, transparent)`;
const STATUS_VAR: Record<string, string> = { pending: 'var(--ink)', manager_approved: 'var(--blue)', approved: 'var(--green)', rejected: 'var(--red)' };
const TYPE_VAR: Record<string, string> = { sick: 'var(--red)', vacation: 'var(--green)', personal: 'var(--purple)', comp_off: 'var(--blue)' };
const short = (d: string, _y = false) => fmtDate(String(d).slice(0, 10));   // the app's one date format
const KINDS = [['sl', 'Sick'], ['cl', 'Casual'], ['pl', 'Paid'], ['lop', 'LOP'], ['co', 'Comp-off']] as const;
const thisYear = new Date().getFullYear();

export default function Leave() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const canManage = isAdmin || user?.role === 'manager';
  const mayActOn = (role?: string) => isAdmin || (user?.role === 'manager' && role === 'employee');
  const [tab, setTab] = useState<Tab>('requests');
  const [year, setYear] = useState(thisYear);
  const [requests, setRequests] = useState<any[] | null>(null);
  const [balances, setBalances] = useState<any[]>([]);
  const [grants, setGrants] = useState<any[]>([]);
  const [adjustments, setAdjustments] = useState<any[]>([]);
  const [people, setPeople] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<null | Record<string, any>>(null);

  const load = () => {
    leaveApi.requests().then((r) => setRequests(r.data)).catch((e) => { setRequests([]); notify(errText(e, 'Could not load leave'), 'bad'); });
    leaveApi.balances(year).then((r) => setBalances(r.data)).catch(() => setBalances([]));
    leaveApi.compOff().then((r) => setGrants(r.data)).catch(() => setGrants([]));
    if (canManage) leaveApi.adjustments(year).then((r) => setAdjustments(r.data)).catch(() => setAdjustments([]));
  };
  useEffect(load, [year, canManage]);
  useEffect(() => { if (canManage) usersApi.list().then((r) => setPeople(r.data.filter((u: any) => ['admin', 'manager', 'employee'].includes(u.role) && mayActOn(u.role)))).catch(() => {}); }, [canManage]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); notify(ok, 'good'); load(); return true; }
    catch (e) { notify(errText(e, 'Something went wrong'), 'bad'); return false; }
    finally { setBusy(false); }
  };
  const set = (k: string, v: any) => setForm((f) => ({ ...f!, [k]: v }));
  const field = (k: string, label: string, type = 'text') => (
    <label key={k} className="form-label">{label}<input className="form-input" type={type} value={form?.[k] ?? ''} onChange={(e) => set(k, e.target.value)} /></label>
  );
  const personPicker = () => (
    <label className="form-label">Person *
      <select className="form-input" value={form?.user_id ?? ''} onChange={(e) => set('user_id', Number(e.target.value) || '')}>
        <option value="">Choose…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
  );
  const submit = async () => {
    const { kind, ...f } = form!; let ok = false;
    if (kind === 'request') ok = await run(() => (f.id ? leaveApi.update(f.id, { type: f.type, start_date: f.start_date, end_date: f.end_date, reason: f.reason, is_unpaid: f.is_unpaid })
      : leaveApi.request({ ...f, end_date: f.is_half_day ? f.start_date : f.end_date })), f.id ? 'Leave request updated' : 'Leave requested');
    if (kind === 'compoff') ok = await run(() => leaveApi.grantCompOff({ ...f, days: Number(f.days) }), 'Comp-off granted');
    if (kind === 'adjustment') ok = await run(() => leaveApi.setAdjustment({ ...f, year, month: Number(f.month) }), 'Adjustment saved');
    if (kind === 'balance') ok = await run(() => leaveApi.setBalance({ ...f, year }), 'Balance saved');
    if (ok) setForm(null);
  };
  const decide = (id: number, s: 'approved' | 'rejected') => run(() => leaveApi.decide(id, s), s === 'approved' ? 'Approved' : 'Rejected');
  // Whether this viewer can act on the request at its current stage (the server re-checks everything)
  const canDecide = (l: any) => l.status === 'manager_approved' ? isAdmin : l.status === 'pending' && mayActOn(l.user_role) && (isAdmin || !l.manager_id || l.manager_id === user?.id);
  const pending = (requests ?? []).filter(canDecide).length;
  const mine = (b: any) => b.user_id === user?.id;

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top page-head">
          <PageIcon />
          <div>
            <h1 className="page-title">Leave</h1>
            <p className="page-subtitle">{pending ? `${pending} request(s) waiting for you` : 'Requests, balances and comp-off'}</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!isAdmin && <button className="btn-primary" onClick={() => setForm({ kind: 'request', type: 'personal', start_date: '', end_date: '', reason: '', is_unpaid: false, is_half_day: false, half_day_session: 'first_half' })}>Request leave</button>}
            {canManage && <button className="btn-secondary" onClick={() => setForm({ kind: 'compoff', user_id: '', work_date: '', days: '1', reason: '' })}>Grant comp-off</button>}
          </div>
        </div>

        {(() => {
          const b = balances.find(mine);
          const n = (v: any) => Number(v ?? 0);
          const paidLeft = b ? ['sl', 'cl', 'pl'].reduce((t, k) => t + n(b[`remaining_${k}`]), 0) : 0;
          const paidAll = b ? ['sl', 'cl', 'pl'].reduce((t, k) => t + n(b[k]), 0) : 0;
          const myReq = (requests ?? []).filter((l) => l.user_id === user?.id);
          const stats = [
            { icon: <Calendar size={22} />, c: 'var(--purple)', v: b ? `${paidLeft} / ${paidAll}` : '—', l: 'Paid leave left', h: b ? `Sick ${n(b.remaining_sl)} · Casual ${n(b.remaining_cl)} · Paid ${n(b.remaining_pl)} · Comp-off ${n(b.remaining_co)}` : '' },
            { icon: <AlertCircle size={22} />, c: 'var(--blue)', v: b ? `${n(b.remaining_lop)} / ${n(b.lop)}` : '—', l: 'LOP left', h: b ? `Used ${n(b.used_lop)} day(s)` : '' },
            { icon: <Clock size={22} />, c: 'var(--orange)', v: myReq.filter((l) => l.status === 'pending' || l.status === 'manager_approved').length, l: 'Waiting for approval', h: canManage && pending ? `${pending} from your team need you` : '' },
            { icon: <CheckCircle size={22} />, c: 'var(--green)', v: myReq.filter((l) => l.status === 'approved').length, l: 'Approved requests', h: '' },
          ];
          return (
            <div className="hr-stats">
              {stats.map((x) => (
                <div key={x.l} className="card hr-stat">
                  <div className="hr-stat__icon" style={{ background: tint(x.c), color: x.c }}>{x.icon}</div>
                  <div className="hr-stat__value">{x.v}</div>
                  <div className="hr-stat__label">{x.l}</div>
                  {x.h && <div className="hr-stat__hint">{x.h}</div>}
                </div>
              ))}
            </div>
          );
        })()}

        <div className="hr-tabs"><div className="filter-bar" role="tablist">
          {([['requests', 'Requests'], ['balances', 'Balances'], ['compoff', 'Comp-off'], ...(canManage ? [['adjustments', 'Adjustments']] : [])] as [Tab, string][]).map(([t, label]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={`filter-tab${tab === t ? ' active' : ''}`} onClick={() => setTab(t)}>{label}</button>
          ))}</div>
          {(tab === 'balances' || tab === 'adjustments') && <select className="form-input" style={{ width: 'auto' }} value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
            {[thisYear - 1, thisYear, thisYear + 1].map((y) => <option key={y}>{y}</option>)}</select>}
        </div>

        {tab === 'requests' && (
          <section className="card hr-section">
            <div className="hr-section__head"><h3><Calendar size={18} /> {canManage ? 'Leave requests' : 'Leave history'}</h3></div>
            {requests === null ? <p className="hr-empty is-loading">Loading…</p> : !requests.length ? <p className="hr-empty">No leave requests yet.</p> : (
              <div className="hr-list">
                {requests.map((l) => (
                  <div key={l.id} className="hr-item">
                    <div className="hr-item__main">
                      <div className="hr-item__box"><b>{l.days}</b><small>{Number(l.days) === 1 ? 'Day' : 'Days'}</small></div>
                      <div style={{ minWidth: 0 }}>
                        <div className="hr-tags">
                          <span className="hr-tag" style={{ background: tint(TYPE_VAR[l.type] ?? 'var(--ink-muted)'), color: TYPE_VAR[l.type] ?? 'var(--ink-muted)' }}>{TYPE_LABEL[l.type] ?? l.type}</span>
                          {l.is_half_day && <span className="hr-tag" style={{ background: tint('var(--blue)'), color: 'var(--blue)' }}>Half day</span>}
                          {l.is_unpaid && <span className="hr-tag" style={{ background: tint('var(--orange)'), color: 'var(--ink)' }}>Unpaid</span>}
                        </div>
                        <div className="hr-item__title">{canManage && l.user_name ? `${l.user_name}: ` : ''}{l.reason || 'No reason given'}</div>
                        <div className="hr-item__meta">
                          <span><Calendar size={13} />{l.is_half_day || l.start_date === l.end_date ? short(l.start_date, true) : `${short(l.start_date)} – ${short(l.end_date, true)}`}</span>
                          {l.approved_by_name && l.status !== 'pending' && <span><CheckCircle size={13} />{l.status === 'rejected' ? 'Rejected' : 'Approved'} by {l.approved_by_name}</span>}
                        </div>
                      </div>
                    </div>
                    <div className="hr-item__side">
                      <div className="hr-status" style={{ color: STATUS_VAR[l.status] }}>
                        {STATUS_LABEL[l.status] ?? l.status}{l.status_detail === 'auto_rejected_expired' && ' (expired)'}
                        {l.created_at && <small>Submitted {short(l.created_at, true)}</small>}
                      </div>
                      {canDecide(l) && <><button className="btn-secondary" disabled={busy} onClick={() => decide(l.id, 'approved')}>Approve</button>
                        <button className="btn-secondary" disabled={busy} onClick={() => decide(l.id, 'rejected')}>Reject</button></>}
                      {((l.status === 'pending' && l.user_id === user?.id) || (canManage && mayActOn(l.user_role))) && <>
                        <button className="btn-secondary" aria-label="Edit" title="Edit" disabled={busy} onClick={() => setForm({ kind: 'request', id: l.id, type: l.type, start_date: l.start_date, end_date: l.end_date, reason: l.reason, is_unpaid: l.is_unpaid, is_half_day: l.is_half_day })}><Pencil size={14} /></button>
                        <button className="btn-secondary" aria-label="Delete" title="Delete" disabled={busy} onClick={async () => await confirmBox('Delete this leave request?') && run(() => leaveApi.remove(l.id), 'Leave request deleted')}><Trash2 size={14} /></button></>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'balances' && (
          <section className="card hr-section"><div className="hr-section__head"><h3>Balances</h3></div><div style={{ overflowX: 'auto' }}><table className="data-table">
            <thead><tr><th>Person</th>{KINDS.map(([k, label]) => <th key={k}>{label} (used / allowed)</th>)}{canManage && <th />}</tr></thead>
            <tbody>
              {balances.map((b) => (
                <tr key={b.user_id}>
                  <td>{b.user_name}</td>{KINDS.map(([k]) => <td key={k}>{b[`used_${k}`]} / {b[k]}</td>)}
                  {canManage && <td>{mayActOn(b.user_role) && <button className="btn-secondary" onClick={() => setForm({ kind: 'balance', user_id: b.user_id, user_name: b.user_name,
                    ...Object.fromEntries(['sl', 'cl', 'pl', 'lop'].flatMap((k) => [[k, b[k]], [`used_${k}`, b[`used_${k}`]]])) })}>Edit</button>}</td>}
                </tr>
              ))}
              {!balances.length && <tr><td colSpan={7} className="page-subtitle">No balances.</td></tr>}
            </tbody>
          </table></div></section>
        )}

        {tab === 'compoff' && (
          <section className="card hr-section"><div className="hr-section__head"><h3>Comp-off granted</h3></div><div style={{ overflowX: 'auto' }}><table className="data-table">
            <thead><tr><th>Person</th><th>Worked on</th><th>Days</th><th>Reason</th><th>Granted by</th></tr></thead>
            <tbody>
              {grants.map((g) => <tr key={g.id}><td>{g.user_name}</td><td>{fmtDate(g.work_date)}</td><td>{g.days}</td><td>{g.reason || '—'}</td><td>{g.granted_by_name || '—'}</td></tr>)}
              {!grants.length && <tr><td colSpan={5} className="page-subtitle">No comp-off granted.</td></tr>}
            </tbody>
          </table></div></section>
        )}

        {tab === 'adjustments' && (
          <section className="card hr-section"><div className="hr-section__head"><h3>Adjustments {year}</h3></div>
            {isAdmin && <button className="btn-secondary" style={{ margin: '8px 0' }} onClick={() => setForm({ kind: 'adjustment', user_id: '', month: String(new Date().getMonth() + 1), lop_days: '', sl_days: '0', cl_days: '0', pl_days: '0', notes: '' })}>Add adjustment</button>}
            <p className="page-subtitle">Month-by-month corrections for {year}. Sick, casual and paid days change that year's used balance; LOP days are for payroll.</p>
            <table className="data-table">
              <thead><tr><th>Person</th><th>Month</th><th>LOP</th><th>Sick</th><th>Casual</th><th>Paid</th><th>Notes</th></tr></thead>
              <tbody>
                {adjustments.map((a) => <tr key={a.id}><td>{a.user_name}</td><td>{a.month}</td><td>{a.lop_days == null ? 'Calculated' : Number(a.lop_days)}</td><td>{Number(a.sl_days)}</td><td>{Number(a.cl_days)}</td><td>{Number(a.pl_days)}</td><td>{a.notes || '—'}</td></tr>)}
                {!adjustments.length && <tr><td colSpan={7} className="page-subtitle">No adjustments for {year}.</td></tr>}
              </tbody>
            </table>
          </section>
        )}
      </div>

      {form && (
        <Modal title={{ request: form.id ? 'Edit leave request' : 'Request leave', compoff: 'Grant comp-off', adjustment: `Leave adjustment, ${year}`, balance: `Balance ${year}: ${form.user_name}` }[form.kind as string] ?? ''} onClose={() => setForm(null)} dismissible={false}>
          {form.kind === 'request' && <>
            <label className="form-label">Type
              <select className="form-input" value={form.type} onChange={(e) => set('type', e.target.value)}>
                {Object.entries(TYPE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select></label>
            {!form.id && <label style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '8px 0' }}><input type="checkbox" checked={!!form.is_half_day} onChange={(e) => set('is_half_day', e.target.checked)} /> Half day</label>}
            {field('start_date', form.is_half_day ? 'Date *' : 'From *', 'date')}
            {!form.is_half_day && field('end_date', 'To *', 'date')}
            {form.is_half_day && <label className="form-label">Session
              <select className="form-input" value={form.half_day_session} onChange={(e) => set('half_day_session', e.target.value)}>
                <option value="first_half">First half</option><option value="second_half">Second half</option>
              </select></label>}
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '8px 0' }}><input type="checkbox" checked={!!form.is_unpaid} onChange={(e) => set('is_unpaid', e.target.checked)} /> Unpaid (LOP)</label>
            <label className="form-label">Reason *<textarea className="form-input" value={form.reason ?? ''} onChange={(e) => set('reason', e.target.value)} /></label>
          </>}
          {form.kind === 'compoff' && <>{personPicker()}{field('work_date', 'Day worked *', 'date')}
            <label className="form-label">Days<select className="form-input" value={form.days} onChange={(e) => set('days', e.target.value)}><option value="1">1</option><option value="0.5">0.5</option></select></label>
            {field('reason', 'Reason')}</>}
          {form.kind === 'adjustment' && <>{personPicker()}{field('month', 'Month (1–12) *', 'number')}{field('lop_days', 'LOP days (leave blank to calculate)', 'number')}{field('sl_days', 'Sick days', 'number')}
            {field('cl_days', 'Casual days', 'number')}{field('pl_days', 'Paid days', 'number')}{field('notes', 'Notes')}</>}
          {form.kind === 'balance' && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {['sl', 'cl', 'pl', 'lop'].flatMap((k) => [field(k, `${k.toUpperCase()} allowed`, 'number'), field(`used_${k}`, `${k.toUpperCase()} used`, 'number')])}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
            <button className="btn-secondary" onClick={() => setForm(null)}>Cancel</button>
            <button className="btn-primary" disabled={busy || (form.kind === 'request' && (!form.start_date || (!form.is_half_day && !form.end_date) || !form.reason?.trim()))
              || ((form.kind === 'compoff' || form.kind === 'adjustment') && !form.user_id)} onClick={submit}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </Modal>
      )}
    </Layout>
  );
}

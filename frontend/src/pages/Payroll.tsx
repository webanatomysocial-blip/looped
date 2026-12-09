// Payroll (ported from HRMS Payroll): CTC directory, monthly run, payslip requests and statements. Numbers come from the server.
import { fmtDate } from '../utils/date';
import { useEffect, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { notify, confirmBox } from '../components/UI/dialogs';
import { useAuth } from '../contexts/AuthContext';
import { hrPayrollApi } from '../services/api';
import '../css/admin/UserManagement.css';
import '../css/pages/Hr.css';
import PayrollInsights from '../components/UI/PayrollInsights';
import { IndianRupee, TrendingUp, Briefcase, Home, FileText, Calendar, Users, Printer, History, Trash2 } from 'lucide-react';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const inr = (v: number) => '₹' + Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const errText = (e: any, d: string) => e?.response?.data?.error || d;
const tint = (c: string, p = 14) => `color-mix(in srgb, ${c} ${p}%, transparent)`;
const COLOUR: Record<string, string> = { pending: 'var(--orange)', approved: 'var(--green)', rejected: 'var(--red)', released: 'var(--green)', draft: 'var(--ink-muted)' };
const Badge = ({ s }: { s: string }) => <span className="hr-tag" style={{ background: tint(COLOUR[s] ?? 'var(--ink-muted)'), color: COLOUR[s] ?? 'var(--ink-muted)' }}>{s}</span>;

// Completed months only, newest first (HRMS: the current month cannot be requested)
const pastMonths = () => {
  const d = new Date(); const out: { month: number; year: number }[] = [];
  for (let i = 1; i <= 12; i++) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); out.push({ month: x.getMonth() + 1, year: x.getFullYear() }); }
  return out;
};

export default function Payroll() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const canManage = isAdmin || user?.role === 'manager';
  const [salary, setSalary] = useState<any>(null);
  const [staff, setStaff] = useState<any[]>([]);
  const [slips, setSlips] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [slip, setSlip] = useState<any>(null);
  const [ctcForm, setCtcForm] = useState<null | Record<string, any>>(null);
  const [history, setHistory] = useState<null | { person: any; rows: any[] }>(null);
  const [period, setPeriod] = useState(() => pastMonths()[0]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => {
    hrPayrollApi.mySalary().then((r) => setSalary(r.data)).catch(() => setSalary(null));
    hrPayrollApi.payslips().then((r) => setSlips(r.data)).catch(() => setSlips([]));
    hrPayrollApi.requests().then((r) => setRequests(r.data)).catch(() => setRequests([]));
    if (canManage) hrPayrollApi.structures().then((r) => setStaff(r.data)).catch(() => setStaff([]));
  };
  useEffect(load, [canManage]);

  const run = async (fn: () => Promise<any>, ok?: string) => {
    setBusy(true);
    try { const r = await fn(); notify(r?.data?.message || ok || 'Done', 'good'); load(); return true; }
    catch (e) { notify(errText(e, 'Something went wrong'), 'bad'); return false; }
    finally { setBusy(false); }
  };
  const openHistory = (person: any) => hrPayrollApi.ctcHistory(person.user_id).then((r) => setHistory({ person, rows: r.data })).catch((e) => notify(errText(e, 'Could not load the history'), 'bad'));
  const saveCtc = async () => {
    const f = ctcForm!;
    if (await run(() => hrPayrollApi.setCtc({ employee_id: f.user_id, ctc: Number(f.ctc), effective_from_month: Number(f.month), effective_from_year: Number(f.year) }))) setCtcForm(null);
  };

  const pending = requests.filter((r) => r.status === 'pending');
  const withCtc = staff.filter((s) => s.ctc);
  const shown = staff.filter((s) => !search || `${s.name} ${s.department ?? ''} ${s.designation ?? ''}`.toLowerCase().includes(search.toLowerCase()));
  const periodPicker = (
    <select className="form-input" style={{ width: 'auto' }} aria-label="Month" value={`${period.year}-${period.month}`}
      onChange={(e) => { const [y, m] = e.target.value.split('-').map(Number); setPeriod({ year: y, month: m }); }}>
      {pastMonths().map((p) => <option key={`${p.year}-${p.month}`} value={`${p.year}-${p.month}`}>{MONTHS[p.month - 1]} {p.year}</option>)}
    </select>
  );

  const stats = isAdmin || canManage
    ? [
      { icon: <Users size={22} />, c: 'var(--blue)', v: withCtc.length, l: 'Salaries set', h: `${staff.length - withCtc.length} still pending` },
      { icon: <IndianRupee size={22} />, c: 'var(--green)', v: inr(withCtc.reduce((n, s) => n + s.ctc / 12, 0)), l: 'Monthly gross (all)' },
      { icon: <FileText size={22} />, c: 'var(--orange)', v: pending.length, l: 'Payslip requests waiting' },
      { icon: <Calendar size={22} />, c: 'var(--purple)', v: slips.length, l: 'Payslips on record' },
    ]
    : [
      { icon: <IndianRupee size={22} />, c: 'var(--blue)', v: inr(salary?.ctc), l: 'Annual CTC' },
      { icon: <TrendingUp size={22} />, c: 'var(--green)', v: inr((salary?.ctc ?? 0) / 12), l: 'Monthly gross' },
      { icon: <Briefcase size={22} />, c: 'var(--purple)', v: inr((salary?.basic ?? 0) / 12), l: 'Basic salary' },
      { icon: <Home size={22} />, c: 'var(--orange)', v: inr((salary?.hra ?? 0) / 12), l: 'HRA benefit' },
    ];

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top">
          <div><h1 className="page-title">Payroll</h1><p className="page-subtitle">{canManage ? 'Manage salary structures and monthly statements' : 'Your salary and monthly statements'}</p></div>
          {isAdmin && <button className="btn-secondary" disabled={busy} onClick={async () => await confirmBox('Recalculate this year\'s payslips for everyone with a salary?') && run(() => hrPayrollApi.sync())}>Sync payroll</button>}
        </div>

        <div className="hr-stats">
          {stats.map((x) => (
            <div key={x.l} className="card hr-stat">
              <div className="hr-stat__icon" style={{ background: tint(x.c), color: x.c }}>{x.icon}</div>
              <div className="hr-stat__value">{x.v}</div>
              <div className="hr-stat__label">{x.l}</div>
              {'h' in x && x.h && <div className="hr-stat__hint">{x.h}</div>}
            </div>
          ))}
        </div>
        {isAdmin && <PayrollInsights slips={slips} />}
        {!canManage && !salary?.ctc && <p className="hr-empty">Earnings are not available yet. Your salary has not been set up.</p>}

        {isAdmin && (
          <section className="card hr-section">
            <div className="hr-section__head"><h3>Pending payslip requests</h3><Badge s={`${pending.length} pending`} /></div>
            {pending.length ? <div className="hr-list">{pending.map((r) => (
              <div key={r.id} className="hr-item">
                <div className="hr-item__main">
                  <div className="hr-item__box"><b>{MONTHS[r.month - 1].slice(0, 3)}</b><small>{r.year}</small></div>
                  <div style={{ minWidth: 0 }}>
                    <div className="hr-item__title">{r.employee_name}</div>
                    <div className="hr-item__meta">{r.department && <span>{r.department}</span>}<span>Asked by {r.requested_by_name ?? '—'}</span></div>
                  </div>
                </div>
                <div className="hr-item__side">
                  <button className="btn-primary" disabled={busy} onClick={() => run(() => hrPayrollApi.approve(r.id))}>Approve and release</button>
                  <button className="btn-secondary" disabled={busy} onClick={() => { const notes = window.prompt('Reason for rejecting (optional)'); if (notes !== null) run(() => hrPayrollApi.reject(r.id, notes)); }}>Reject</button>
                </div>
              </div>
            ))}</div> : <p className="hr-empty">No requests waiting.</p>}
          </section>
        )}

        {canManage && (
          <section className="card hr-section">
            <div className="hr-section__head">
              <h3>Employee CTC directory</h3>
              <input className="form-input" style={{ maxWidth: 260 }} placeholder="Search people" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            {shown.length ? <div className="hr-list">{shown.map((s) => (
              <div key={s.user_id} className="hr-item">
                <div className="hr-item__main">
                  <div className="hr-item__box"><b style={{ fontSize: 15 }}>{s.ctc ? inr(s.ctc / 12).replace('.00', '') : '—'}</b><small>a month</small></div>
                  <div style={{ minWidth: 0 }}>
                    <div className="hr-item__title">{s.name}</div>
                    <div className="hr-item__meta">{s.designation && <span>{s.designation}</span>}{s.department && <span>{s.department}</span>}<span>{s.ctc ? `CTC ${inr(s.ctc)}` : 'Salary not set'}</span></div>
                  </div>
                </div>
                <div className="hr-item__side">
                  {!s.ctc && <Badge s="pending" />}
                  <button className="btn-secondary" onClick={() => setCtcForm({ user_id: s.user_id, name: s.name, ctc: s.ctc ?? '', month: new Date().getMonth() + 1, year: new Date().getFullYear() })}>{s.ctc ? 'Revise CTC' : 'Set CTC'}</button>
                  {s.ctc && <button className="btn-secondary" aria-label="CTC history" title="CTC history" onClick={() => openHistory(s)}><History size={14} /></button>}
                  {s.ctc && <button className="btn-secondary" disabled={busy} onClick={() => run(() => hrPayrollApi.generate({ employee_id: s.user_id, ...period }))}>Generate {MONTHS[period.month - 1].slice(0, 3)}</button>}
                </div>
              </div>
            ))}</div> : <p className="hr-empty">No one to show.</p>}
          </section>
        )}

        {isAdmin && (
          <section className="card hr-section">
            <div className="hr-section__head">
              <h3>Run monthly payroll</h3>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {periodPicker}
                <button className="btn-primary" disabled={busy} onClick={() => run(() => hrPayrollApi.run(period.month, period.year))}>Run payroll</button>
                <button className="btn-secondary" disabled={busy} onClick={async () => await confirmBox(`Release every payslip for ${MONTHS[period.month - 1]} ${period.year} to employees?`) && run(() => hrPayrollApi.release({ ...period, all: true }))}>Release all</button>
              </div>
            </div>
            <p className="page-subtitle" style={{ margin: 0 }}>Calculates the month for everyone with a salary. Employees see a payslip only after it is released.</p>
          </section>
        )}

        {!isAdmin && (
          <section className="card hr-section">
            <div className="hr-section__head">
              <h3>Request a payslip</h3>
              <div style={{ display: 'flex', gap: 8 }}>
                {periodPicker}
                <button className="btn-primary" disabled={busy} onClick={() => run(() => hrPayrollApi.request(period))}>Request</button>
              </div>
            </div>
            {requests.length ? <div className="hr-list">{requests.map((r) => (
              <div key={r.id} className="hr-item">
                <div className="hr-item__main">
                  <div className="hr-item__box"><b>{MONTHS[r.month - 1].slice(0, 3)}</b><small>{r.year}</small></div>
                  <div style={{ minWidth: 0 }}>
                    <div className="hr-item__title">{r.employee_name}</div>
                    <div className="hr-item__meta">{r.reviewed_by_name && <span>Reviewed by {r.reviewed_by_name}</span>}{r.admin_notes && <span>{r.admin_notes}</span>}</div>
                  </div>
                </div>
                <div className="hr-item__side"><Badge s={r.status} /></div>
              </div>
            ))}</div> : <p className="hr-empty">No requests yet.</p>}
          </section>
        )}

        <section className="card hr-section">
          <div className="hr-section__head"><h3>Payslips</h3><Badge s={`${slips.length} records`} /></div>
          {slips.length ? <div className="hr-list">{slips.map((s) => (
            <div key={s.id} className="hr-item">
              <div className="hr-item__main">
                <div className="hr-item__box"><b>{MONTHS[s.month - 1].slice(0, 3)}</b><small>{s.year}</small></div>
                <div style={{ minWidth: 0 }}>
                  <div className="hr-item__title">{isAdmin ? s.employee_name : `${MONTHS[s.month - 1]} ${s.year}`}</div>
                  <div className="hr-item__meta"><span>Gross {inr(s.monthly_gross)}</span><span>Deductions {inr(s.total_deductions)}</span><span><b>Net {inr(s.net_salary)}</b></span></div>
                </div>
              </div>
              <div className="hr-item__side">
                {s.frozen && <span title="Kept exactly as it was in HRMS"><Badge s="from HRMS" /></span>}
                {isAdmin && <Badge s={s.is_released ? 'released' : 'draft'} />}
                {isAdmin && !s.is_released && <button className="btn-secondary" disabled={busy} onClick={() => run(() => hrPayrollApi.release({ employee_id: s.user_id, month: s.month, year: s.year }))}>Release</button>}
                <button className="btn-secondary" onClick={() => setSlip(s)}>View</button>
              </div>
            </div>
          ))}</div> : <p className="hr-empty">Monthly statements appear here after payroll is run{isAdmin ? '' : ' and released'}.</p>}
        </section>
      </div>

      {slip && (
        <Modal title={`Earnings statement: ${MONTHS[slip.month - 1]} ${slip.year}`} onClose={() => setSlip(null)} size="lg">
          <div className="hr-item__meta" style={{ marginBottom: 12 }}>
            <span><b>{slip.employee_name}</b></span>{slip.employee_code && <span>{slip.employee_code}</span>}<span>{slip.position}</span><span>{slip.department}</span>
            {slip.joining_date && <span>Joined {fmtDate(slip.joining_date)}</span>}
          </div>
          <div className="hr-stats" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>
            {[['Present', slip.days_present], ['Weekly offs', slip.weekly_offs], ['Paid off', slip.paid_holidays], ['LOP', slip.lop_days], ['Absent', slip.absent_days], ['Late marks', slip.late_count]].map(([l, v]) => (
              <div key={l} className="card hr-stat" style={{ padding: 12 }}><div className="hr-stat__value" style={{ fontSize: 20 }}>{Number(v)}</div><div className="hr-stat__label">{l}</div></div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16, marginTop: 12 }}>
            {[
              ['Earnings', [['Basic', slip.basic_monthly], ['HRA', slip.hra_monthly], ['Conveyance', slip.conveyance], ['Medical', slip.medical], ['Other allowance', slip.other_allowance], ['Special allowance', slip.special_monthly], ['Reimbursement', slip.expense_reimbursement]], ['Gross', slip.monthly_gross + slip.expense_reimbursement]],
              ['Deductions', [['Loss of pay', slip.lop_deduction], ['Absent', slip.absent_deduction], ['Professional tax', slip.pt_monthly], ['PF', slip.pf_monthly]], ['Total', slip.total_deductions]],
            ].map(([title, rows, total]: any) => (
              <div key={title} className="card" style={{ padding: 14 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>{title}</h3>
                {rows.map(([l, v]: any) => <div key={l} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, padding: '4px 0' }}><span>{l}</span><span>{inr(v)}</span></div>)}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, borderTop: '1px solid var(--sand-border)', marginTop: 6, paddingTop: 6 }}><span>{total[0]}</span><span>{inr(total[1])}</span></div>
              </div>
            ))}
          </div>
          <div className="card" style={{ padding: 14, marginTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: tint('var(--green)', 10) }}>
            <span className="hr-stat__label">Net pay</span><b style={{ fontSize: 22, color: 'var(--green)' }}>{inr(slip.net_salary)}</b>
          </div>
          <div className="hr-item__meta" style={{ marginTop: 10 }}>
            <span>Leave balance: SL {slip.sl_balance} · CL {slip.cl_balance} · PL {slip.pl_balance} · LOP {slip.lop_balance} · Comp-off {slip.co_balance}</span>
            <span>Taken this month: SL {slip.sl_taken} · CL {slip.cl_taken} · PL {slip.pl_taken} · Comp-off {slip.co_taken}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}><button className="btn-secondary" onClick={() => window.print()}><Printer size={14} /> Print</button></div>
        </Modal>
      )}

      {ctcForm && (
        <Modal title={`${ctcForm.ctc ? 'Revise' : 'Set'} CTC · ${ctcForm.name}`} onClose={() => setCtcForm(null)}>
          <label className="form-label">Annual CTC (₹)<input className="form-input" type="number" min="1" value={ctcForm.ctc} onChange={(e) => setCtcForm({ ...ctcForm, ctc: e.target.value })} /></label>
          <div style={{ display: 'flex', gap: 8 }}>
            <label className="form-label" style={{ flex: 1 }}>Effective month<select className="form-input" value={ctcForm.month} onChange={(e) => setCtcForm({ ...ctcForm, month: e.target.value })}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>
            <label className="form-label" style={{ flex: 1 }}>Year<input className="form-input" type="number" value={ctcForm.year} onChange={(e) => setCtcForm({ ...ctcForm, year: e.target.value })} /></label>
          </div>
          {Number(ctcForm.ctc) > 0 && <p className="page-subtitle">Monthly gross {inr(Number(ctcForm.ctc) / 12)}. Payslips from the effective month are recalculated.</p>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}><button className="btn-primary" disabled={busy || !(Number(ctcForm.ctc) > 0)} onClick={saveCtc}>Save</button></div>
        </Modal>
      )}

      {history && (
        <Modal title={`CTC history · ${history.person.name}`} onClose={() => setHistory(null)}>
          {history.rows.length ? <div className="hr-list">{history.rows.map((h) => (
            <div key={h.id} className="hr-item">
              <div className="hr-item__main"><div style={{ minWidth: 0 }}><div className="hr-item__title">{inr(h.ctc)}</div><div className="hr-item__meta"><span>From {MONTHS[h.effective_from_month - 1]} {h.effective_from_year}</span></div></div></div>
              <div className="hr-item__side">
                <button className="btn-secondary" disabled={busy} onClick={() => { const v = window.prompt('New annual CTC', String(h.ctc)); if (v && Number(v) > 0) run(() => hrPayrollApi.updateHistory(h.id, { ctc: Number(v) })).then((ok) => { if (ok) openHistory(history.person); }); }}>Edit</button>
                <button className="btn-secondary" aria-label="Delete" title="Delete" disabled={busy} onClick={async () => await confirmBox('Delete this CTC entry? Payslips this year are recalculated.') && run(() => hrPayrollApi.deleteHistory(h.id)).then((ok) => { if (ok) openHistory(history.person); })}><Trash2 size={14} /></button>
              </div>
            </div>
          ))}</div> : <p className="hr-empty">No history.</p>}
        </Modal>
      )}
    </Layout>
  );
}

// Attendance (ported from HRMS Attendance, Regularisations and WFH): clock in/out, days, corrections and work from home.
// Everyone sees their own; admins and managers also see the team (not admins) and decide requests (managers: employees only).
import { useEffect, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { notify } from '../components/UI/dialogs';
import { useAuth } from '../contexts/AuthContext';
import { attendanceApi } from '../services/api';
import '../css/admin/UserManagement.css';

type Tab = 'days' | 'corrections' | 'wfh';
const STATUS_LABEL: Record<string, string> = { present: 'Present', late: 'Late', half_day: 'Half day', absent: 'Absent', pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };
const STATUS_COLOUR: Record<string, string> = { present: '#15803d', approved: '#15803d', late: '#b45309', pending: '#b45309', half_day: '#0e7490', absent: '#b91c1c', rejected: '#b91c1c' };
const errText = (e: any, d: string) => e?.response?.data?.error || d;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const hm = (t?: string | null) => (t ? t.slice(0, 5) : '—');
const Badge = ({ s }: { s: string }) => <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: '#fff', background: STATUS_COLOUR[s] ?? '#64748b' }}>{STATUS_LABEL[s] ?? s}</span>;

// Browser position if allowed within 8 s; without it the server falls back to the office network check (as HRMS)
const position = () => new Promise<{ latitude?: number; longitude?: number; accuracy?: number }>((resolve) => {
  if (!navigator.geolocation) return resolve({});
  navigator.geolocation.getCurrentPosition((p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
    () => resolve({}), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
});

export default function Attendance() {
  const { user } = useAuth();
  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const mayDecide = (role?: string) => user?.role === 'admin' || (user?.role === 'manager' && role === 'employee');
  const [tab, setTab] = useState<Tab>('days');
  const [today, setToday] = useState<any>(null);
  const [range, setRange] = useState({ from: iso(new Date(Date.now() - 30 * 86400000)), to: iso(new Date()) });
  const [days, setDays] = useState<any[] | null>(null);
  const [corrections, setCorrections] = useState<any[]>([]);
  const [wfh, setWfh] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<null | { kind: 'correction' | 'wfh' | 'day'; [k: string]: any }>(null);

  const loadToday = () => attendanceApi.today().then((r) => setToday(r.data)).catch(() => setToday(null));
  const loadDays = () => attendanceApi.days(range).then((r) => setDays(r.data)).catch((e) => { setDays([]); notify(errText(e, 'Could not load attendance'), 'bad'); });
  const loadRequests = () => {
    attendanceApi.corrections().then((r) => setCorrections(r.data)).catch(() => setCorrections([]));
    attendanceApi.wfh().then((r) => setWfh(r.data)).catch(() => setWfh([]));
  };
  useEffect(() => { loadToday(); loadRequests(); }, []);
  useEffect(() => { loadDays(); }, [range.from, range.to]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); notify(ok, 'good'); loadToday(); loadDays(); loadRequests(); return true; }
    catch (e: any) {
      notify(errText(e, 'Something went wrong'), 'bad');
      // Forgot to clock out yesterday: open the correction form for that date
      if (e?.response?.data?.code === 'OPEN_YESTERDAY') setForm({ kind: 'correction', date: e.response.data.date, first_clock_in: '09:30', last_clock_out: '18:30', reason: '' });
      return false;
    }
    finally { setBusy(false); }
  };
  const clock = async () => { const type = today?.clocked_in ? 'out' : 'in'; const pos = await position(); run(() => attendanceApi.clock(type, pos), type === 'in' ? 'Clocked in' : 'Clocked out'); };
  const submit = async () => {
    const f = form!; let ok = false;
    if (f.kind === 'correction') ok = await run(() => attendanceApi.requestCorrection({ date: f.date, first_clock_in: f.first_clock_in, last_clock_out: f.last_clock_out, reason: f.reason }), 'Correction requested');
    if (f.kind === 'wfh') ok = await run(() => attendanceApi.requestWfh({ start_date: f.start_date, end_date: f.end_date, reason: f.reason }), 'Work-from-home requested');
    if (f.kind === 'day') ok = await run(() => attendanceApi.setDay({ user_id: f.user_id, date: f.date, status: f.status, first_clock_in: f.first_clock_in || null, last_clock_out: f.last_clock_out || null, total_working_hours: Number(f.total_working_hours) || 0 }), 'Attendance updated');
    if (ok) setForm(null);
  };
  const set = (k: string, v: string) => setForm((f) => ({ ...f!, [k]: v }));
  const field = (k: string, label: string, type = 'text') => (
    <label key={k} className="form-label">{label}<input className="form-input" type={type} value={form?.[k] ?? ''} onChange={(e) => set(k, e.target.value)} /></label>
  );
  const Decide = ({ onDecide }: { onDecide: (s: 'approved' | 'rejected') => void }) => (
    <><button className="btn-secondary" disabled={busy} onClick={() => onDecide('approved')}>Approve</button>{' '}
      <button className="btn-secondary" disabled={busy} onClick={() => onDecide('rejected')}>Reject</button></>
  );
  const pendingCount = (list: any[]) => list.filter((r) => r.status === 'pending' && r.user_id !== user?.id).length;

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top">
          <div>
            <h1 className="page-title">Attendance</h1>
            <p className="page-subtitle">{today ? `Today, ${today.date}` : 'Loading…'}</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn-secondary" onClick={() => setForm({ kind: 'correction', date: '', first_clock_in: '09:30', last_clock_out: '18:30', reason: '' })}>Request correction</button>
            <button className="btn-secondary" onClick={() => setForm({ kind: 'wfh', start_date: '', end_date: '', reason: '' })}>Request work from home</button>
          </div>
        </div>

        <section className="card" style={{ padding: 16, display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <strong>{today?.clocked_in ? `Clocked in since ${hm(today.clock_in_time)}` : 'Not clocked in'}</strong>
            {today?.day && <p className="page-subtitle" style={{ margin: '4px 0 0' }}><Badge s={today.day.status} /> {Number(today.day.total_working_hours).toFixed(2)} h so far</p>}
            {!!today?.punches?.length && <p className="page-subtitle" style={{ margin: '4px 0 0' }}>{today.punches.map((p: any) => `${p.entry_type === 'in' ? 'In' : 'Out'} ${hm(p.time)}`).join(' · ')}</p>}
          </div>
          <button className="btn-primary" disabled={busy || !today} onClick={clock}>{busy ? 'Please wait…' : today?.clocked_in ? 'Clock out' : 'Clock in'}</button>
        </section>

        <div style={{ display: 'flex', gap: 8, margin: '16px 0 8px' }} role="tablist">
          {(['days', 'corrections', 'wfh'] as Tab[]).map((t) => {
            const n = canManage ? pendingCount(t === 'corrections' ? corrections : t === 'wfh' ? wfh : []) : 0;
            return <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab(t)}>
              {t === 'days' ? 'Days' : t === 'corrections' ? 'Corrections' : 'Work from home'}{n ? ` (${n} pending)` : ''}</button>;
          })}
        </div>

        {tab === 'days' && (
          <>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '8px 0' }}>
              <input className="form-input" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
              <input className="form-input" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
            </div>
            {days === null ? <p className="page-subtitle">Loading…</p> : (
              <table className="data-table">
                <thead><tr><th>Date</th>{canManage && <th>Person</th>}<th>Status</th><th>First in</th><th>Last out</th><th>Hours</th>{canManage && <th />}</tr></thead>
                <tbody>
                  {days.map((d) => (
                    <tr key={d.id}>
                      <td>{d.date}</td>{canManage && <td>{d.user_name}</td>}<td><Badge s={d.status} /></td>
                      <td>{hm(d.first_clock_in)}</td><td>{hm(d.last_clock_out)}</td><td>{d.total_working_hours.toFixed(2)}</td>
                      {canManage && <td>{mayDecide(d.user_role) && <button className="btn-secondary" onClick={() => setForm({ kind: 'day', user_id: d.user_id, user_name: d.user_name, date: d.date, status: d.status,
                        first_clock_in: hm(d.first_clock_in).replace('—', ''), last_clock_out: hm(d.last_clock_out).replace('—', ''), total_working_hours: String(d.total_working_hours) })}>Edit</button>}</td>}
                    </tr>
                  ))}
                  {!days.length && <tr><td colSpan={7} className="page-subtitle">No attendance in this period.</td></tr>}
                </tbody>
              </table>
            )}
          </>
        )}

        {tab === 'corrections' && (
          <table className="data-table">
            <thead><tr><th>Date</th>{canManage && <th>Person</th>}<th>In</th><th>Out</th><th>Hours</th><th>Reason</th><th>Status</th><th /></tr></thead>
            <tbody>
              {corrections.map((c) => (
                <tr key={c.id}>
                  <td>{c.date}</td>{canManage && <td>{c.user_name}</td>}<td>{hm(c.first_clock_in)}</td><td>{hm(c.last_clock_out)}</td><td>{c.total_working_hours.toFixed(2)}</td>
                  <td>{c.reason || '—'}</td><td><Badge s={c.status} />{c.decided_by_name && <small> by {c.decided_by_name}</small>}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{c.status === 'pending' && mayDecide(c.user_role) && <Decide onDecide={(s) => run(() => attendanceApi.decideCorrection(c.id, s), `Correction ${s}`)} />}</td>
                </tr>
              ))}
              {!corrections.length && <tr><td colSpan={8} className="page-subtitle">No correction requests.</td></tr>}
            </tbody>
          </table>
        )}

        {tab === 'wfh' && (
          <table className="data-table">
            <thead><tr><th>From</th><th>To</th>{canManage && <th>Person</th>}<th>Days</th><th>Reason</th><th>Status</th><th /></tr></thead>
            <tbody>
              {wfh.map((w) => (
                <tr key={w.id}>
                  <td>{w.start_date}</td><td>{w.end_date}</td>{canManage && <td>{w.user_name}</td>}<td>{w.days}</td><td>{w.reason || '—'}</td>
                  <td><Badge s={w.status} />{w.approved_by_name && w.status !== 'pending' && <small> by {w.approved_by_name}</small>}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {w.status === 'pending' && mayDecide(w.user_role) && <Decide onDecide={(s) => run(() => attendanceApi.decideWfh(w.id, s), `Request ${s}`)} />}{' '}
                    {((w.status === 'pending' && w.user_id === user?.id) || mayDecide(w.user_role)) &&
                      <button className="btn-secondary" disabled={busy} onClick={() => window.confirm('Delete this work-from-home request?') && run(() => attendanceApi.deleteWfh(w.id), 'Request deleted')}>Delete</button>}
                  </td>
                </tr>
              ))}
              {!wfh.length && <tr><td colSpan={7} className="page-subtitle">No work-from-home requests.</td></tr>}
            </tbody>
          </table>
        )}
      </div>

      {form && (
        <Modal title={form.kind === 'correction' ? 'Request an attendance correction' : form.kind === 'wfh' ? 'Request work from home' : `Edit attendance: ${form.user_name}, ${form.date}`} onClose={() => setForm(null)} dismissible={false}>
          {form.kind === 'correction' && <>{field('date', 'Date *', 'date')}{field('first_clock_in', 'Clock in', 'time')}{field('last_clock_out', 'Clock out', 'time')}</>}
          {form.kind === 'wfh' && <>{field('start_date', 'From *', 'date')}{field('end_date', 'To *', 'date')}</>}
          {form.kind === 'day' && <>
            <label className="form-label">Status
              <select className="form-input" value={form.status} onChange={(e) => set('status', e.target.value)}>
                {['present', 'late', 'half_day', 'absent'].map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </select></label>
            {field('first_clock_in', 'First in', 'time')}{field('last_clock_out', 'Last out', 'time')}{field('total_working_hours', 'Hours', 'number')}
            <p className="page-subtitle">Saving replaces that day's clock entries with this one in/out pair.</p>
          </>}
          {form.kind !== 'day' && <label className="form-label">Reason<textarea className="form-input" value={form.reason ?? ''} onChange={(e) => set('reason', e.target.value)} /></label>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
            <button className="btn-secondary" onClick={() => setForm(null)}>Cancel</button>
            <button className="btn-primary" disabled={busy || (form.kind === 'correction' && !form.date) || (form.kind === 'wfh' && (!form.start_date || !form.end_date))} onClick={submit}>{busy ? 'Saving…' : 'Submit'}</button>
          </div>
        </Modal>
      )}
    </Layout>
  );
}

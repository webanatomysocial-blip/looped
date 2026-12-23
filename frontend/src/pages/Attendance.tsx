// Attendance (ported from HRMS Attendance, Regularisations and WFH): clock in/out, days, corrections and work from home.
// Everyone sees their own; admins and managers also see the team (not admins) and decide requests (managers: employees only).
import PageIcon from '../components/Layout/PageIcon';
import { fmtDate } from '../utils/date';
import { useEffect, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { notify, confirmBox } from '../components/UI/dialogs';
import { useAuth } from '../contexts/AuthContext';
import { attendanceApi, hrMastersApi, leaveApi, usersApi } from '../services/api';
import { position, useLiveHours } from '../components/UI/ClockCard';
import AttendanceInsights from '../components/UI/AttendanceInsights';
import '../css/admin/UserManagement.css';
import '../css/pages/Attendance.css';

type Tab = 'days' | 'corrections' | 'wfh';
const STATUS_LABEL: Record<string, string> = { present: 'Present', late: 'Late', half_day: 'Half day', absent: 'Absent', pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };
const STATUS_COLOUR: Record<string, string> = { present: '#1f7a4d', approved: '#1f7a4d', late: '#ffdd00', pending: '#ffdd00', half_day: '#878787', absent: '#c62828', rejected: '#c62828' };
const errText = (e: any, d: string) => e?.response?.data?.error || d;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const hm = (t?: string | null) => (t ? t.slice(0, 5) : '—');
const mins = (t?: string | null) => { if (!t) return null; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const dur = (h: number) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const dayLabel = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
const Badge = ({ s }: { s: string }) => <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 12, fontWeight: 700, color: STATUS_COLOUR[s] === '#ffdd00' ? '#000' : '#fff', background: STATUS_COLOUR[s] ?? '#666' }}>{STATUS_LABEL[s] ?? s}</span>;

// Calendar and count colours: Loop's palette
// One look per status, used by the day, its legend swatch and the totals, so they always match
const look = (background: string, borderColor: string, color: string) => ({ background, borderColor, color });
const CAL: Record<string, ReturnType<typeof look>> = {
  present: look('#d5e6dd', '#9cc3ae', '#1f7a4d'),
  late: look('#ffdd00', '#e0c200', '#000'),
  half_day: look('linear-gradient(135deg, #bdbdbd 50%, #fff 50%)', '#878787', '#000'),
  absent: look('#f6d9d9', '#dd9393', '#c62828'),
  wfh: look('#fff', '#222', '#222'),
  holiday: look('var(--dark)', '#222', '#fff'),
  leave: look('#ddd', '#bbb', '#333'),
};
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const pad = (n: number) => String(n).padStart(2, '0');
const prettyDate = (d: string) => fmtDate(d);

export default function Attendance() {
  const { user } = useAuth();
  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const mayDecide = (role?: string) => user?.role === 'admin' || (user?.role === 'manager' && role === 'employee');
  const [tab, setTab] = useState<Tab>('days');
  const [today, setToday] = useState<any>(null);
  const [range, setRange] = useState({ from: iso(new Date(Date.now() - 30 * 86400000)), to: iso(new Date()) });
  const [days, setDays] = useState<any[] | null>(null);
  const [person, setPerson] = useState('');   // managers/admins: one person's days
  const [people, setPeople] = useState<any[]>([]);
  useEffect(() => { if (canManage) usersApi.list().then((r) => setPeople((r.data as any[]).filter((u) => ['admin', 'manager', 'employee'].includes(u.role) && !u.deactivated_at).sort((a, b) => a.name.localeCompare(b.name)))).catch(() => {}); }, [canManage]);
  const [corrections, setCorrections] = useState<any[]>([]);
  const [wfh, setWfh] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<null | { kind: 'correction' | 'wfh' | 'day'; [k: string]: any }>(null);
  // This month, own days only (managers' day list includes the team)
  const now = new Date(); const year = now.getFullYear(); const month = now.getMonth();
  const monthStart = `${year}-${pad(month + 1)}-01`; const todayIso = `${year}-${pad(month + 1)}-${pad(now.getDate())}`;
  const [monthDays, setMonthDays] = useState<any[]>([]);
  const [holidays, setHolidays] = useState<any[]>([]);
  const [myLeave, setMyLeave] = useState<any[]>([]);
  const loadMonth = () => attendanceApi.days({ from: monthStart, to: todayIso }).then((r) => setMonthDays((r.data as any[]).filter((d) => !canManage || d.user_id === user?.id))).catch(() => setMonthDays([]));

  const loadToday = () => attendanceApi.today().then((r) => setToday(r.data)).catch(() => setToday(null));
  const loadDays = () => attendanceApi.days({ ...range, ...(person ? { user_id: person } : {}) } as any).then((r) => setDays(r.data)).catch((e) => { setDays([]); notify(errText(e, 'Could not load attendance'), 'bad'); });
  const loadRequests = () => {
    attendanceApi.corrections().then((r) => setCorrections(r.data)).catch(() => setCorrections([]));
    attendanceApi.wfh().then((r) => setWfh(r.data)).catch(() => setWfh([]));
  };
  useEffect(() => { loadToday(); loadRequests(); loadMonth(); }, []);
  useEffect(() => {
    hrMastersApi.holidays().then((r) => setHolidays(r.data)).catch(() => setHolidays([]));
    leaveApi.requests().then((r) => setMyLeave((r.data as any[]).filter((l) => l.user_id === user?.id && l.status === 'approved'))).catch(() => setMyLeave([]));
  }, []);
  useEffect(() => { loadDays(); }, [range.from, range.to, person]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); notify(ok, 'good'); loadToday(); loadDays(); loadRequests(); loadMonth(); return true; }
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
  const byDate = new Map(monthDays.map((d) => [String(d.date).slice(0, 10), d]));
  const myWfh = wfh.filter((w) => w.user_id === user?.id);
  const holidayOn = (ds: string) => holidays.find((h) => String(h.date).slice(0, 10) === ds);
  const leaveOn = (ds: string) => myLeave.find((l) => ds >= String(l.start_date).slice(0, 10) && ds <= String(l.end_date).slice(0, 10));
  const wfhOn = (ds: string) => myWfh.some((w) => w.status === 'approved' && ds >= w.start_date && ds <= w.end_date);
  const numDays = new Date(year, month + 1, 0).getDate();
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const cells = Array.from({ length: Math.ceil((offset + numDays) / 7) * 7 }, (_, i) => i - offset + 1);
  const statusOn = (day: number) => {
    const ds = `${year}-${pad(month + 1)}-${pad(day)}`;
    const dow = new Date(year, month, day).getDay();
    if (byDate.get(ds)) return { ds, status: byDate.get(ds).status as string };
    if (holidayOn(ds)) return { ds, status: 'holiday' };
    if (leaveOn(ds)) return { ds, status: 'leave' };
    if (ds > todayIso) return { ds, status: 'future' };
    if (wfhOn(ds)) return { ds, status: 'wfh' };
    return { ds, status: dow === 0 || dow === 6 ? 'weekend' : ds === todayIso ? 'future' : 'absent' };
  };
  const past = cells.filter((d) => d >= 1 && d <= numDays).map(statusOn);
  const count = (s: string) => past.filter((p) => p.status === s).length;
  const workingDays = past.filter((p) => p.status !== 'weekend' && p.status !== 'future').length;
  const worked = count('present') + count('late') + count('half_day') / 2 + count('wfh');
  const totalHours = monthDays.reduce((n, d) => n + Number(d.total_working_hours || 0), 0);
  const hoursToday = useLiveHours(today);
  const firstIn = today?.day?.first_clock_in ?? today?.clock_in_time ?? null;
  const yesterday = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; })();
  const myCorrections = corrections.filter((c) => c.user_id === user?.id).slice(0, 5);
  const openCorrection = (date: string) => setForm({ kind: 'correction', date, first_clock_in: '09:30', last_clock_out: '18:30', reason: '' });

  const pendingCount = (list: any[]) => list.filter((r) => r.status === 'pending' && r.user_id !== user?.id).length;

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top page-head">
          <PageIcon />
          <div>
            <h1 className="page-title">Attendance</h1>
            <p className="page-subtitle">{today ? `Today, ${fmtDate(today.date)}` : 'Loading…'}</p>
          </div>
        </div>

        {/* Admins don't clock in or request time off: they only see and manage others' attendance */}
        {user?.role !== 'admin' && (
        <div className="att-grid">
          <div className="att-col">
            <section className="card att-card">
              <div className="att-head">
                <div><h3>Today's attendance</h3><p>{now.toLocaleDateString('en-US', { weekday: 'long' })}, {fmtDate(now)}</p></div>
                <button className="att-chip" onClick={() => setForm({ kind: 'wfh', start_date: todayIso, end_date: todayIso, reason: '' })}>Request work from home</button>
              </div>
              <div className="att-stats">
                <div className="att-stat">
                  <div className="att-stat__label">Check in</div>
                  <div className="att-stat__value" style={{ color: firstIn ? 'var(--green)' : 'var(--ink-muted)' }}>{firstIn ? hm(firstIn) : '--:--'}</div>
                  <div className="att-stat__hint">{today?.day ? STATUS_LABEL[today.day.status] ?? 'Clocked in' : firstIn ? 'Clocked in' : 'Not started'}</div>
                </div>
                <div className="att-stat">
                  <div className="att-stat__label">Hours</div>
                  <div className="att-stat__value">{Math.floor(hoursToday)}h {String(Math.round((hoursToday % 1) * 60) % 60).padStart(2, '0')}m</div>
                  <div className="att-stat__hint">of 8h target</div>
                </div>
                <div className="att-stat">
                  <div className="att-stat__label">Progress</div>
                  <div className="att-stat__value" style={{ color: 'var(--blue)' }}>{Math.min(100, Math.round((hoursToday / 8) * 100))}%</div>
                  <div className="att-stat__hint">Day complete</div>
                </div>
              </div>
              <button className={`att-clock ${today?.clocked_in ? 'att-clock--out' : 'att-clock--in'}`} disabled={busy || !today} onClick={clock}>
                {busy ? 'Please wait…' : today?.clocked_in ? 'Clock out' : 'Clock in'}
              </button>
            </section>

            <section className="card att-card">
              <div className="att-head">
                <h3>{now.toLocaleString(undefined, { month: 'long' })} {year}</h3>
                <div className="att-legend">
                  {[['present', 'Present'], ['late', 'Late'], ['half_day', 'Half day'], ['absent', 'Absent'], ['wfh', 'Work from home'], ['holiday', 'Holiday'], ['leave', 'On leave']].map(([k, l]) => <span key={k}><i className="att-dot" style={CAL[k]} />{l}</span>)}
                </div>
              </div>
              <div className="att-cal">
                {DOW.map((d) => <div key={d} className="att-cal__dow">{d}</div>)}
                {cells.map((day, i) => {
                  if (day < 1 || day > numDays) return <div key={i} />;
                  const { ds, status } = statusOn(day);
                  const c = CAL[status];
                  const fixable = ['absent', 'late', 'half_day'].includes(status);
                  return (
                    <button key={i} type="button" disabled={!fixable}
                      className={`att-cal__cell att-cal__cell--day${fixable ? ' att-cal__cell--click' : ''}${ds === todayIso ? ' att-cal__cell--today' : ''}`}
                      style={c ?? (status === 'weekend' ? { opacity: 0.45 } : undefined)}
                      title={`${fmtDate(ds)}${status === 'holiday' ? `: ${holidayOn(ds)?.name}` : status === 'leave' ? ': on leave' : fixable ? `: ${STATUS_LABEL[status]} · click to request a correction` : ''}`}
                      onClick={() => fixable && openCorrection(ds)}>{day}</button>
                  );
                })}
              </div>
              <div className="att-counts">
                {[['present', 'Present'], ['late', 'Late'], ['absent', 'Absent'], ['wfh', 'Work from home']].map(([k, l]) => (
                  <div key={k} className="att-count" style={CAL[k]}><b>{count(k)}</b><small>{l}</small></div>
                ))}
              </div>
            </section>

            <section className="card att-card">
              <div className="att-head"><h3>Today's sessions</h3></div>
              {today?.punches?.length ? (
                <div className="att-list">
                  {today.punches.map((p: any, i: number) => (
                    <div key={i} className="att-row">
                      <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}><i className="att-dot" style={{ background: p.entry_type === 'in' ? 'var(--green)' : 'var(--red)' }} />{p.entry_type === 'in' ? 'Clocked in' : 'Clocked out'}</span>
                      <b>{hm(p.time)}</b>
                    </div>
                  ))}
                </div>
              ) : <p className="att-muted">No clock events today.</p>}
            </section>
          </div>

          <aside className="att-col">
            <section className="card att-card att-side att-alert">
              <h4>Missed a clock-in on {prettyDate(yesterday).replace(/,? \d{4}$/, '')}?</h4>
              <p>Raise a correction request for review.</p>
              <button className="btn-secondary" style={{ width: '100%' }} onClick={() => openCorrection(yesterday)}>Request correction</button>
            </section>

            {!!myCorrections.length && (
              <section className="card att-card att-side">
                <h4>My correction requests</h4>
                <div className="att-list">
                  {myCorrections.map((c) => (
                    <div key={c.id} className="att-row"><span>{prettyDate(c.date)}<small>{hm(c.first_clock_in)} – {hm(c.last_clock_out)}</small></span><Badge s={c.status} /></div>
                  ))}
                </div>
              </section>
            )}

            <section className="card att-card att-side">
              <h4>{now.toLocaleString(undefined, { month: 'long' })} {year}</h4>
              <div className="att-kv">Working days <b>{workingDays}</b></div>
              <div className="att-kv">Days worked <b style={{ color: 'var(--green)' }}>{worked}</b></div>
              <div className="att-kv">Late arrivals <b style={{ color: count('late') ? 'var(--ink)' : undefined }}>{count('late')}</b></div>
              <div className="att-kv">Absent <b style={{ color: count('absent') ? 'var(--red)' : undefined }}>{count('absent')}</b></div>
              <div className="att-kv">Total hours <b>{totalHours.toFixed(1)}h</b></div>
            </section>
          </aside>
        </div>
        )}

        {canManage && <AttendanceInsights people={people} />}

        <h3 style={{ margin: '28px 0 0', fontSize: 16, fontWeight: 700 }}>History and requests</h3>
        <div style={{ display: 'flex', gap: 8, margin: '16px 0 8px' }} role="tablist">
          {(['days', 'corrections', 'wfh'] as Tab[]).map((t) => {
            const n = canManage ? pendingCount(t === 'corrections' ? corrections : t === 'wfh' ? wfh : []) : 0;
            return <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab(t)}>
              {t === 'days' ? 'Days' : t === 'corrections' ? 'Corrections' : 'Work from home'}{n ? ` (${n} pending)` : ''}</button>;
          })}
        </div>

        {tab === 'days' && (
          <>
            {/* One compact filter bar: labelled fields of fixed width, the action on the right */}
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', margin: '12px 0 16px' }}>
              <label className="form-label" style={{ width: 170, margin: 0 }}>From
                <input className="form-input" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
              <label className="form-label" style={{ width: 170, margin: 0 }}>To
                <input className="form-input" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
              {canManage && <label className="form-label" style={{ width: 220, margin: 0 }}>Person
                <select className="form-input" value={person} onChange={(e) => setPerson(e.target.value)}>
                  <option value="">Everyone</option>
                  {people.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select></label>}
              {canManage && <button className="btn-primary" style={{ marginLeft: 'auto' }} onClick={() => setForm({ kind: 'day', user_id: person, user_name: '', date: todayIso, status: 'present', first_clock_in: '09:30', last_clock_out: '', total_working_hours: '0', adding: true })}>Add attendance</button>}
            </div>
            {days === null ? <p className="page-subtitle">Loading…</p> : (
              <>
              {/* Totals for what is listed: the quick answer before reading rows */}
              {days.length > 0 && (() => {
                const worked = days.filter((d) => ['present', 'late', 'half_day'].includes(d.status));
                const ins = worked.map((d) => mins(d.first_clock_in)).filter((m): m is number => m !== null);
                const avgIn = ins.length ? Math.round(ins.reduce((a, b) => a + b, 0) / ins.length) : null;
                return <div className="att-sum">
                  <div><span>Days present</span><b>{worked.length}</b></div>
                  <div><span>Late</span><b style={{ color: days.some((d) => d.status === 'late') ? 'var(--ink)' : undefined }}>{days.filter((d) => d.status === 'late').length}</b></div>
                  <div><span>Absent</span><b>{days.filter((d) => d.status === 'absent').length}</b></div>
                  <div><span>Average first in</span><b>{avgIn === null ? '—' : `${String(Math.floor(avgIn / 60)).padStart(2, '0')}:${String(avgIn % 60).padStart(2, '0')}`}</b></div>
                  <div><span>Total worked</span><b>{dur(days.reduce((n, d) => n + d.total_working_hours, 0))}</b></div>
                </div>;
              })()}
              <table className="data-table att-table">
                <thead><tr><th>Date</th>{canManage && !person && <th>Person</th>}<th>Status</th><th>In → Out</th><th>Worked</th>{canManage && <th />}</tr></thead>
                <tbody>
                  {days.map((d) => {
                    const a = mins(d.first_clock_in), b = mins(d.last_clock_out);
                    const away = a !== null && b !== null ? Math.max(0, (b - a) / 60 - d.total_working_hours) : 0;
                    const open = d.first_clock_in && !d.last_clock_out;
                    return (
                    <tr key={d.id}>
                      <td><b>{dayLabel(d.date)}</b></td>{canManage && !person && <td>{d.user_name}</td>}<td><Badge s={d.status} /></td>
                      <td className="att-mono">{hm(d.first_clock_in)} <span className="att-dim">→</span> {open ? <span className="att-dim">{d.date === todayIso ? 'still in' : 'no clock-out'}</span> : hm(d.last_clock_out)}</td>
                      <td><b>{open && d.date === todayIso ? '—' : dur(d.total_working_hours)}</b>{away >= 0.25 && <div className="att-dim">{dur(away)} on breaks</div>}</td>
                      {canManage && <td style={{ textAlign: 'right' }}>{mayDecide(d.user_role) && <button className="att-edit" onClick={() => setForm({ kind: 'day', user_id: d.user_id, user_name: d.user_name, date: d.date, status: d.status,
                        first_clock_in: hm(d.first_clock_in).replace('—', ''), last_clock_out: hm(d.last_clock_out).replace('—', ''), total_working_hours: String(d.total_working_hours) })}>Edit</button>}</td>}
                    </tr>);
                  })}
                  {!days.length && <tr><td colSpan={6} className="page-subtitle">No attendance in this period.</td></tr>}
                </tbody>
              </table>
              </>
            )}
          </>
        )}

        {tab === 'corrections' && (
          <table className="data-table">
            <thead><tr><th>Date</th>{canManage && <th>Person</th>}<th>In</th><th>Out</th><th>Hours</th><th>Reason</th><th>Status</th><th /></tr></thead>
            <tbody>
              {corrections.map((c) => (
                <tr key={c.id}>
                  <td>{fmtDate(c.date)}</td>{canManage && <td>{c.user_name}</td>}<td>{hm(c.first_clock_in)}</td><td>{hm(c.last_clock_out)}</td><td>{c.total_working_hours.toFixed(2)}</td>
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
                  <td>{fmtDate(w.start_date)}</td><td>{fmtDate(w.end_date)}</td>{canManage && <td>{w.user_name}</td>}<td>{w.days}</td><td>{w.reason || '—'}</td>
                  <td><Badge s={w.status} />{w.approved_by_name && w.status !== 'pending' && <small> by {w.approved_by_name}</small>}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {w.status === 'pending' && mayDecide(w.user_role) && <Decide onDecide={(s) => run(() => attendanceApi.decideWfh(w.id, s), `Request ${s}`)} />}{' '}
                    {((w.status === 'pending' && w.user_id === user?.id) || mayDecide(w.user_role)) &&
                      <button className="btn-secondary" disabled={busy} onClick={async () => await confirmBox('Delete this work-from-home request?') && run(() => attendanceApi.deleteWfh(w.id), 'Request deleted')}>Delete</button>}
                  </td>
                </tr>
              ))}
              {!wfh.length && <tr><td colSpan={7} className="page-subtitle">No work-from-home requests.</td></tr>}
            </tbody>
          </table>
        )}
      </div>

      {form && (
        <Modal title={form.kind === 'correction' ? 'Request an attendance correction' : form.kind === 'wfh' ? 'Request work from home' : form.adding ? 'Add attendance' : `Edit attendance: ${form.user_name}, ${fmtDate(form.date)}`} onClose={() => setForm(null)} dismissible={false}>
          {form.kind === 'correction' && <>{field('date', 'Date *', 'date')}{field('first_clock_in', 'Clock in', 'time')}{field('last_clock_out', 'Clock out', 'time')}</>}
          {form.kind === 'wfh' && <>{field('start_date', 'From *', 'date')}{field('end_date', 'To *', 'date')}</>}
          {form.kind === 'day' && <>
            {form.adding && <>
              <label className="form-label">Person *
                <select className="form-input" value={form.user_id} onChange={(e) => set('user_id', e.target.value)}>
                  <option value="">Choose…</option>
                  {people.filter((u) => mayDecide(u.role)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select></label>
              {field('date', 'Date *', 'date')}
            </>}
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

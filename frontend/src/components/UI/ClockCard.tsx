// Dashboard clock in/out card; the full history and requests live on /attendance.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { notify } from './dialogs';
import { attendanceApi } from '../../services/api';
import { FlipClock } from './Timer';
import '../../css/pages/Attendance.css';

const hm = (t?: string | null) => (t ? t.slice(0, 5) : '—');

// Browser position if allowed within 8 s; without it the server falls back to the office network check (as HRMS)
export const position = () => new Promise<{ latitude?: number; longitude?: number; accuracy?: number }>((resolve) => {
  if (!navigator.geolocation) return resolve({});
  navigator.geolocation.getCurrentPosition((p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
    () => resolve({}), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
});

// Hours so far today: finished sessions plus the open one, ticking each minute or faster (office time, Asia/Kolkata)
const officeSeconds = () => { const [h, m, sec] = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hourCycle: 'h23' }).split(':').map(Number); return h * 3600 + m * 60 + sec; };
export function useLiveHours(today: any, every = 60000) {
  const [, tick] = useState(0);
  useEffect(() => { if (!today?.clocked_in) return; const t = setInterval(() => tick((x) => x + 1), every); return () => clearInterval(t); }, [today?.clocked_in, every]);
  const done = Number(today?.day?.total_working_hours || 0);
  if (!today?.clocked_in || !today.clock_in_time) return done;
  const [h, m, sec] = String(today.clock_in_time).split(':').map(Number);
  return done + Math.max(0, officeSeconds() - (h * 3600 + m * 60 + (sec || 0))) / 3600;
}
const fmtHours = (v: number) => `${Math.floor(v)}h ${String(Math.round((v % 1) * 60) % 60).padStart(2, '0')}m`;

export default function ClockCard({ compact = false }: { compact?: boolean }) {
  const [today, setToday] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [openYesterday, setOpenYesterday] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);   // why the last clock-in/out did not go through; stays until the next try
  const load = () => attendanceApi.today().then((r) => setToday(r.data)).catch(() => setToday(null));
  useEffect(() => { load(); }, []);

  const clock = async () => {
    const type = today?.clocked_in ? 'out' : 'in';
    setBusy(true);
    try { await attendanceApi.clock(type, await position()); notify(type === 'in' ? 'Clocked in' : 'Clocked out', 'good'); setOpenYesterday(false); setProblem(null); load(); }
    catch (e: any) {
      const msg = e?.response?.data?.error || (e?.response ? 'Something went wrong. Please try again.' : 'Could not reach Loop. Check your internet and try again.');
      notify(msg, 'bad'); setProblem(msg); setOpenYesterday(e?.response?.data?.code === 'OPEN_YESTERDAY');
      if (/already clocked in|not clocked in/i.test(msg)) load();   // the card was out of date: show the real state
    }
    finally { setBusy(false); }
  };

  const hours = useLiveHours(today, compact ? 1000 : 60000);
  const firstIn = today?.day?.first_clock_in ?? today?.clock_in_time ?? null;
  const note = problem && (
    <div className="att-note att-note--bad" role="alert">
      <strong>Couldn’t clock {today?.clocked_in ? 'out' : 'in'}:</strong> {problem}
      {openYesterday && <> <Link to="/attendance">Request a correction</Link></>}
      <button type="button" className="att-note__x" aria-label="Dismiss" onClick={() => setProblem(null)}>×</button>
    </div>
  );
  if (compact) return (
    <div className="dash-live">
      <span className="dash-live__title"><i className={`clock-dot${today?.clocked_in ? ' clock-dot--on' : ''}`} aria-hidden />{today?.clocked_in ? 'Clocked in' : firstIn ? 'Clocked out' : 'Not clocked in'}</span>
      <span className="dash-live__sub">{firstIn ? `In at ${hm(firstIn)} · ${hours < 8 ? `${fmtHours(8 - hours)} left of 8h` : '8h day complete'}` : today ? 'Clock in by 9:15 am' : 'Loading…'}</span>
      <FlipClock seconds={hours * 3600} />
      <div className="dash-live__actions">
        <button className="btn-yellow" disabled={busy || !today} onClick={clock}>{busy ? 'Please wait…' : today?.clocked_in ? 'Clock out' : 'Clock in'}</button>
        <Link to="/attendance" className="btn-line">Attendance</Link>
      </div>
      {note}
    </div>
  );
  return (
    <section className="card att-card" style={{ marginBottom: 16 }}>
      <div className="att-head">
        <div><h3>{today?.clocked_in ? 'You are clocked in' : firstIn ? 'Clocked out' : 'Not clocked in yet'}</h3>
          <p className="att-status">{today?.clocked_in && today?.clock_in_time ? `Since ${hm(today.clock_in_time)} today. Remember to clock out before you leave.`
            : today?.day?.last_clock_out ? `Last clocked out at ${hm(today.day.last_clock_out)}. Clock in again if you are back at work.`
            : today ? 'Clock in by 9:15 am to be on time.' : 'Loading your attendance…'}</p></div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link to="/attendance" className="btn-secondary">Attendance</Link>
          <button className="btn-primary" disabled={busy || !today} onClick={clock}>{busy ? 'Please wait…' : today?.clocked_in ? 'Clock out' : 'Clock in'}</button>
        </div>
      </div>
      {problem && (
        <div className="att-note att-note--bad" role="alert">
          <strong>Couldn’t clock {today?.clocked_in ? 'out' : 'in'}:</strong> {problem}
          {openYesterday && <> <Link to="/attendance">Request a correction</Link></>}
          <button type="button" className="att-note__x" aria-label="Dismiss" onClick={() => setProblem(null)}>×</button>
        </div>
      )}
      <div className="att-stats" style={{ marginBottom: 0 }}>
        <div className="att-stat"><div className="att-stat__label">Check in</div><div className="att-stat__value" style={{ color: firstIn ? 'var(--green)' : 'var(--ink-muted)' }}>{firstIn ? hm(firstIn) : '--:--'}</div></div>
        <div className="att-stat"><div className="att-stat__label">Hours</div><div className="att-stat__value">{fmtHours(hours)}</div><div className="att-stat__hint">of 8h target</div></div>
        <div className="att-stat"><div className="att-stat__label">Progress</div><div className="att-stat__value" style={{ color: 'var(--blue)' }}>{Math.min(100, Math.round((hours / 8) * 100))}%</div></div>
      </div>
    </section>
  );
}

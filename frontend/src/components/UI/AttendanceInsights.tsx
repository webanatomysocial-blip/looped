// Team attendance at a glance for admins and managers, with its own filters: period, and company / pod / one employee.
import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Timer, UserX } from 'lucide-react';
import { capacityApi } from '../../services/api';
import { Kpis, StackedColumns, Donut, RankBars, Series } from './HrCharts';

const SERIES: Series[] = [
  { key: 'present', label: 'Present', color: 'var(--green)' },
  { key: 'late', label: 'Late', color: 'var(--orange)' },
  { key: 'half_day', label: 'Half day', color: 'var(--blue)' },
  { key: 'absent', label: 'Absent', color: 'var(--red)' },
  { key: 'leave', label: 'On leave', color: 'var(--ink-muted)' },
];
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (s: string) => new Date(`${s}T12:00:00`);
const short = (s: string) => at(s).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
const monthName = (s: string) => at(s).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
const hrs = (h: number) => `${Math.floor(h)}h ${String(Math.round((h % 1) * 60) % 60).padStart(2, '0')}m`;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const podLabel = (p: string) => p.toUpperCase().replace(/^POD\s*/, 'POD ');

type Period = 'week' | 'month' | 'last_month' | '30' | '90' | 'custom';
function periodRange(p: Period): { from: string; to: string } {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  if (p === 'week') { const d = new Date(now); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return { from: iso(d), to: iso(now) }; }
  if (p === 'month') return { from: iso(new Date(y, m, 1)), to: iso(now) };
  if (p === 'last_month') return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
  return { from: iso(new Date(now.getTime() - (p === '90' ? 89 : 29) * 86400000)), to: iso(now) };
}
// At most ~14 columns: days, then weeks (Monday start), then months
function bucketOf(date: string, span: number): { key: string; label: string } {
  if (span <= 14) return { key: date, label: short(date) };
  if (span <= 98) { const d = at(date); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); const k = iso(d); return { key: k, label: `wk ${short(k)}` }; }
  return { key: date.slice(0, 7), label: monthName(date) };
}

// One row per person per working day from the server (absent when they never clocked in, leave when approved);
// admins and deactivated people are not counted, so these match Team Capacity → Statistics
export default function AttendanceInsights({ people: everyone }: { people: { id: number; name: string; role?: string; pod?: string | null }[] }) {
  const people = everyone.filter((p) => p.role !== 'admin');
  const [period, setPeriod] = useState<Period>('month');
  const [range, setRange] = useState(() => periodRange('month'));
  const [scope, setScope] = useState('all');   // all | pod:<key> | user:<id>
  const [days, setDays] = useState<any[] | null>(null);
  useEffect(() => {
    setDays(null);
    capacityApi.performanceAttendance(range.from, range.to).then((r) => setDays(r.data)).catch(() => setDays([]));
  }, [range.from, range.to]);

  const pods = [...new Set(people.map((p) => (p.pod || '').trim().toLowerCase()).filter(Boolean))].sort();
  const rows = (days ?? []).filter((d) => scope === 'all' || (scope.startsWith('pod:') ? d.pod === scope.slice(4) : `user:${d.user_id}` === scope));
  const due = rows.filter((d) => d.status !== 'leave');   // working days they were expected in
  const span = Math.round((at(range.to).getTime() - at(range.from).getTime()) / 86400000) + 1;

  const count = (s: string) => rows.filter((d) => d.status === s).length;
  const attended = due.filter((d) => d.status !== 'absent');
  const worked = attended.filter((d) => Number(d.hours) > 0);
  const avgHours = worked.length ? worked.reduce((n, d) => n + Number(d.hours), 0) / worked.length : 0;
  const buckets = new Map<string, { label: string; values: Record<string, number> }>();
  for (const d of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    const b = bucketOf(d.date, span);
    const v = buckets.get(b.key) ?? { label: b.label, values: {} };
    v.values[d.status] = (v.values[d.status] || 0) + 1; buckets.set(b.key, v);
  }
  const per = new Map<string, { late: number; absent: number; hours: number; n: number }>();
  for (const d of rows) {
    const p = per.get(d.user_name) ?? { late: 0, absent: 0, hours: 0, n: 0 };
    if (d.status === 'late') p.late++;
    if (d.status === 'absent') p.absent++;
    if (Number(d.hours) > 0) { p.hours += Number(d.hours); p.n++; }
    per.set(d.user_name, p);
  }
  const top = (f: (p: { late: number; absent: number; hours: number; n: number }) => number) =>
    [...per].map(([label, p]) => ({ label, value: f(p) })).filter((r) => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 6);
  const scopeName = scope === 'all' ? 'Whole company' : scope.startsWith('pod:') ? podLabel(scope.slice(4)) : people.find((p) => `user:${p.id}` === scope)?.name;

  return (
    <section style={{ marginTop: 28 }}>
      <h3 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 700 }}>Team insights</h3>
      <div className="hrc-filters">
        <label>Period
          <select className="form-input" value={period} onChange={(e) => { const p = e.target.value as Period; setPeriod(p); if (p !== 'custom') setRange(periodRange(p)); }}>
            <option value="week">This week</option><option value="month">This month</option><option value="last_month">Last month</option>
            <option value="30">Last 30 days</option><option value="90">Last 3 months</option><option value="custom">Custom dates</option>
          </select></label>
        {period === 'custom' && <>
          <label>From<input className="form-input" type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} /></label>
          <label>To<input className="form-input" type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} /></label>
        </>}
        <label>Show
          <select className="form-input" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">Whole company</option>
            {pods.length > 0 && <optgroup label="Pod">{pods.map((p) => <option key={p} value={`pod:${p}`}>{podLabel(p)}</option>)}</optgroup>}
            <optgroup label="Employee">{people.map((p) => <option key={p.id} value={`user:${p.id}`}>{p.name}</option>)}</optgroup>
          </select></label>
      </div>
      <p className="page-subtitle" style={{ margin: '0 0 12px' }}>{scopeName} · {short(range.from)} – {short(range.to)} · {days == null ? 'Loading…' : `${per.size} ${per.size === 1 ? 'person' : 'people'} · ${due.length} working days`}</p>

      {days != null && !rows.length ? <p className="hrc-empty">No attendance recorded for this selection.</p> : <>
        <Kpis items={[
          { label: 'Attendance rate', value: pct(attended.length, due.length), hint: `${attended.length} of ${due.length} working days · ${count('leave')} on leave`, color: 'var(--green)', icon: <CheckCircle2 size={22} /> },
          { label: 'On time', value: pct(count('present'), attended.length), hint: `${count('late')} late arrivals`, color: 'var(--blue)', icon: <Clock size={22} /> },
          { label: 'Avg hours / day', value: hrs(avgHours), hint: 'on days with time recorded', color: 'var(--purple)', icon: <Timer size={22} /> },
          { label: 'Absences', value: String(count('absent')), hint: `${count('half_day')} half days`, color: 'var(--red)', icon: <UserX size={22} /> },
        ]} />
        <div className="hrc-grid">
          <div className="card hrc-panel" style={{ gridColumn: '1 / -1' }}>
            <h4>Attendance by {span <= 14 ? 'day' : span <= 98 ? 'week' : 'month'}</h4>
            <StackedColumns data={[...buckets.values()]} series={SERIES} />
          </div>
          <div className="card hrc-panel">
            <h4>Status mix</h4>
            <Donut center={pct(attended.length, due.length)} sub="attended" parts={SERIES.map((s) => ({ label: s.label, value: count(s.key), color: s.color }))} />
          </div>
          {!scope.startsWith('user:') && <>
            <div className="card hrc-panel"><h4>Most late arrivals</h4><RankBars rows={top((p) => p.late)} color="var(--orange)" empty="No late arrivals in this period" /></div>
            <div className="card hrc-panel"><h4>Most absences</h4><RankBars rows={top((p) => p.absent)} color="var(--red)" empty="No absences in this period" /></div>
            <div className="card hrc-panel"><h4>Average hours per day</h4>
              <RankBars rows={[...per].filter(([, p]) => p.n).map(([label, p]) => ({ label, value: p.hours / p.n })).sort((a, b) => b.value - a.value).slice(0, 8)} color="var(--purple)" format={hrs} /></div>
          </>}
        </div>
      </>}
    </section>
  );
}

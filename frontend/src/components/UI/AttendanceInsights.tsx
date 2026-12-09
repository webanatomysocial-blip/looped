// Team attendance at a glance for admins and managers, from the day rows the Attendance page already loads.
import { Kpis, StackedColumns, Donut, RankBars, Series } from './HrCharts';

const SERIES: Series[] = [
  { key: 'present', label: 'Present', color: 'var(--green)' },
  { key: 'late', label: 'Late', color: 'var(--orange)' },
  { key: 'half_day', label: 'Half day', color: 'var(--blue)' },
  { key: 'absent', label: 'Absent', color: 'var(--red)' },
];
const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
const hrs = (h: number) => `${Math.floor(h)}h ${String(Math.round((h % 1) * 60) % 60).padStart(2, '0')}m`;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

export default function AttendanceInsights({ days, from, to }: { days: any[]; from: string; to: string }) {
  if (!days.length) return null;
  const count = (s: string) => days.filter((d) => d.status === s).length;
  const attended = days.filter((d) => d.status !== 'absent');
  const worked = attended.filter((d) => Number(d.total_working_hours) > 0);
  const avgHours = worked.length ? worked.reduce((n, d) => n + Number(d.total_working_hours), 0) / worked.length : 0;

  // Per day, oldest first
  const byDate = new Map<string, Record<string, number>>();
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const v = byDate.get(d.date) ?? {}; v[d.status] = (v[d.status] || 0) + 1; byDate.set(d.date, v);
  }
  // Per person
  const people = new Map<string, { late: number; absent: number; hours: number; n: number }>();
  for (const d of days) {
    const p = people.get(d.user_name) ?? { late: 0, absent: 0, hours: 0, n: 0 };
    if (d.status === 'late') p.late++;
    if (d.status === 'absent') p.absent++;
    if (Number(d.total_working_hours) > 0) { p.hours += Number(d.total_working_hours); p.n++; }
    people.set(d.user_name, p);
  }
  const top = (f: (p: { late: number; absent: number; hours: number; n: number }) => number) =>
    [...people].map(([label, p]) => ({ label, value: f(p) })).filter((r) => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 6);

  return (
    <section style={{ marginTop: 28 }}>
      <h3 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 700 }}>Team insights</h3>
      <p className="page-subtitle" style={{ margin: '0 0 12px' }}>{short(from)} – {short(to)} · {people.size} people · {days.length} attendance days</p>
      <Kpis items={[
        { label: 'Attendance rate', value: pct(attended.length, days.length), hint: `${attended.length} of ${days.length} days attended`, color: 'var(--green)' },
        { label: 'On time', value: pct(count('present'), attended.length), hint: `${count('late')} late arrivals`, color: 'var(--blue)' },
        { label: 'Avg hours / day', value: hrs(avgHours), hint: 'on days with time recorded', color: 'var(--purple)' },
        { label: 'Absences', value: String(count('absent')), hint: `${count('half_day')} half days`, color: 'var(--red)' },
      ]} />
      <div className="hrc-grid">
        <div className="card hrc-panel" style={{ gridColumn: '1 / -1' }}>
          <h4>Daily attendance</h4>
          <StackedColumns data={[...byDate].map(([date, values]) => ({ label: short(date), values }))} series={SERIES} />
        </div>
        <div className="card hrc-panel">
          <h4>Status mix</h4>
          <Donut center={pct(attended.length, days.length)} sub="attended" parts={SERIES.map((s) => ({ label: s.label, value: count(s.key), color: s.color }))} />
        </div>
        <div className="card hrc-panel">
          <h4>Most late arrivals</h4>
          <RankBars rows={top((p) => p.late)} color="var(--orange)" empty="No late arrivals in this period" />
        </div>
        <div className="card hrc-panel">
          <h4>Most absences</h4>
          <RankBars rows={top((p) => p.absent)} color="var(--red)" empty="No absences in this period" />
        </div>
        <div className="card hrc-panel">
          <h4>Average hours per day</h4>
          <RankBars rows={[...people].filter(([, p]) => p.n).map(([label, p]) => ({ label, value: p.hours / p.n })).sort((a, b) => b.value - a.value).slice(0, 8)} color="var(--purple)" format={hrs} />
        </div>
      </div>
    </section>
  );
}

// Team Capacity → Statistics: every metric per person, pod and company, compared. Admins see everyone; managers see
// their own pod's people and only totals for other pods (the server decides who is in `people`).
import { useEffect, useMemo, useState, ReactNode } from 'react';
import { Activity, CheckCircle2, Clock, Gauge, RotateCcw, Timer } from 'lucide-react';
import { capacityApi } from '../../services/api';
import { Kpis, StackedColumns, RankBars } from './HrCharts';

type C = Record<string, number>;
type Metric = { key: string; label: string; group: string; value: (c: C) => number | null; fmt: (n: number) => string; better: 'high' | 'low'; hint: string };

const pct = (n: number) => `${Math.round(n * 100)}%`;
const num = (n: number) => (Math.round(n * 10) / 10).toLocaleString('en-IN');
const hrs = (n: number) => `${num(n)}h`;
const ratio = (a: number, b: number, min = 1) => (b >= min ? a / b : null);
// "Not enough data" below these sample sizes, so one late stage doesn't define a person
const MIN_STAGES = 3, MIN_DAYS = 3;

export const METRICS: Metric[] = [
  { key: 'stages', label: 'Stages finished', group: 'Output', value: (c) => c.stages_done, fmt: num, better: 'high', hint: 'Stages handed in' },
  { key: 'tickets', label: 'Tickets completed', group: 'Output', value: (c) => c.tickets_completed, fmt: num, better: 'high', hint: 'Tickets they worked on that were completed' },
  { key: 'per_day', label: 'Stages per day', group: 'Output', value: (c) => ratio(c.stages_done, c.days_present, MIN_DAYS), fmt: num, better: 'high', hint: 'Stages finished per day present' },
  { key: 'hours', label: 'Hours tracked', group: 'Output', value: (c) => c.hours, fmt: hrs, better: 'high', hint: 'Timer and manual entries' },
  { key: 'util', label: 'Utilisation', group: 'Output', value: (c) => (c.office_hours >= 8 ? c.hours / c.office_hours : null), fmt: pct, better: 'high', hint: 'Tracked work ÷ hours in office' },
  { key: 'on_time', label: 'On-time stages', group: 'Reliability', value: (c) => ratio(c.on_time, c.planned_done, MIN_STAGES), fmt: pct, better: 'high', hint: 'Finished by the plan\'s finish-by time' },
  { key: 'start', label: 'Started in window', group: 'Reliability', value: (c) => (c.start_known >= MIN_STAGES ? 1 - c.started_late / c.start_known : null), fmt: pct, better: 'high', hint: 'Started before the latest start' },
  { key: 'delay', label: 'Avg delay when late', group: 'Reliability', value: (c) => ratio(c.late_min / 60, c.planned_done - c.on_time), fmt: hrs, better: 'low', hint: 'Working hours past finish-by, on late stages' },
  { key: 'overdue', label: 'Overdue now', group: 'Reliability', value: (c) => c.overdue_now, fmt: num, better: 'low', hint: 'Open and past deadline today' },
  { key: 'ftr', label: 'First-time right', group: 'Quality', value: (c) => (c.stages_done >= MIN_STAGES ? Math.max(0, 1 - c.sent_back / c.stages_done) : null), fmt: pct, better: 'high', hint: 'Stages not sent back' },
  { key: 'sent_back', label: 'Sent back', group: 'Quality', value: (c) => c.sent_back, fmt: num, better: 'low', hint: 'Times their stage was sent back' },
  { key: 'estimate', label: 'Time vs estimate', group: 'Quality', value: (c) => ratio(c.actual_hours, c.est_hours, 1), fmt: (n) => `${n.toFixed(2)}×`, better: 'low', hint: 'Actual hours ÷ estimated (1.00× is exact)' },
  { key: 'escalations', label: 'Escalations', group: 'Quality', value: (c) => c.escalations, fmt: num, better: 'low', hint: 'Not rejected' },
  { key: 'attendance', label: 'Attendance', group: 'Attendance', value: (c) => ratio(c.days_present, c.days_present + c.days_absent, MIN_DAYS), fmt: pct, better: 'high', hint: 'Days present ÷ working days (holidays and approved leave left out; no clock-in counts as absent)' },
  { key: 'punctual', label: 'On-time arrival', group: 'Attendance', value: (c) => (c.days_present >= MIN_DAYS ? 1 - c.days_late / c.days_present : null), fmt: pct, better: 'high', hint: 'Clocked in by 9:15' },
  { key: 'office', label: 'Avg office hours', group: 'Attendance', value: (c) => ratio(c.office_hours, c.days_present, MIN_DAYS), fmt: hrs, better: 'high', hint: 'Per day present' },
  { key: 'leave', label: 'Leave days', group: 'Attendance', value: (c) => c.leave_days, fmt: num, better: 'low', hint: 'Approved, working days only' },
  { key: 'reviews', label: 'Reviews done', group: 'Reviewing', value: (c) => c.reviews, fmt: num, better: 'high', hint: 'Approvals and send-backs decided' },
  { key: 'review_back', label: 'Send-back rate', group: 'Reviewing', value: (c) => ratio(c.reviews_sent_back, c.reviews, MIN_STAGES), fmt: pct, better: 'low', hint: 'Share of reviews sent back' },
];
// Count metrics compared per day present, so part-timers and people on leave are judged fairly
const PER_DAY = new Set(['stages', 'tickets', 'hours', 'sent_back', 'escalations', 'reviews']);
const fairValue = (m: Metric, c: C) => { const v = m.value(c); if (v == null) return null; return PER_DAY.has(m.key) ? (c.days_present >= MIN_DAYS ? v / c.days_present : null) : v; };
const COMPARE = METRICS.filter((m) => !['overdue', 'leave'].includes(m.key));

// How much better (+) or worse (−) than the reference, as a share of the reference
function edge(m: Metric, mine: C, ref: C): number | null {
  const a = fairValue(m, mine), b = fairValue(m, ref);
  if (a == null || b == null) return null;
  if (b === 0) return a === 0 ? 0 : m.better === 'high' ? 1 : -1;
  const d = (a - b) / Math.abs(b);
  return m.better === 'high' ? d : -d;
}
const tone = (e: number | null) => (e == null ? 'transparent' : `color-mix(in srgb, ${e >= 0 ? 'var(--green)' : 'var(--red)'} ${Math.min(45, Math.round(Math.abs(e) * 60))}%, transparent)`);

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
type Period = 'week' | 'month' | 'last_month' | 'quarter' | 'year' | 'custom';
function periodRange(p: Period): [string, string] {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  if (p === 'week') { const d = new Date(now); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return [iso(d), iso(now)]; }
  if (p === 'month') return [iso(new Date(y, m, 1)), iso(now)];
  if (p === 'last_month') return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
  if (p === 'quarter') return [iso(new Date(y, m - 2, 1)), iso(now)];
  if (p === 'year') return [iso(new Date(y, 0, 1)), iso(now)];
  return [iso(new Date(y, m, 1)), iso(now)];
}
const podName = (p: string) => (p === 'none' ? 'No pod' : p.toUpperCase().replace(/^POD\s*/, 'POD '));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type View = 'overview' | 'people' | 'person' | 'leaders';

export default function PerformanceStats() {
  const [period, setPeriod] = useState<Period>('month');
  const [range, setRange] = useState<[string, string]>(periodRange('month'));
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [view, setView] = useState<View>('overview');
  const [personId, setPersonId] = useState<number | null>(null);
  const [trendScope, setTrendScope] = useState('company');
  const [trend, setTrend] = useState<any[] | null>(null);

  useEffect(() => {
    setData(null); setError('');
    capacityApi.performance(range[0], range[1]).then((r) => setData(r.data)).catch((e) => setError(e?.response?.data?.error || 'Could not load statistics'));
  }, [range[0], range[1]]);
  const scope = view === 'person' && personId ? `user:${personId}` : trendScope;
  useEffect(() => { setTrend(null); capacityApi.performanceTrend(scope).then((r) => setTrend(r.data)).catch(() => setTrend([])); }, [scope]);

  const people: any[] = data?.people ?? [];
  const company: C = data?.company?.counts ?? {};
  const pods: { pod: string; members: number; counts: C }[] = data?.pods ?? [];
  const podOf = (p: any) => pods.find((x) => x.pod === (p.pod ?? 'none'))?.counts ?? company;
  const person = people.find((p) => p.id === personId) ?? null;
  const openPerson = (id: number) => { setPersonId(id); setView('person'); };

  return (
    <section>
      <div className="hrc-filters">
        <label>Period
          <select className="form-input" value={period} onChange={(e) => { const p = e.target.value as Period; setPeriod(p); if (p !== 'custom') setRange(periodRange(p)); }}>
            <option value="week">This week</option><option value="month">This month</option><option value="last_month">Last month</option>
            <option value="quarter">Last 3 months</option><option value="year">This year</option><option value="custom">Custom dates</option>
          </select></label>
        {period === 'custom' && <>
          <label>From<input className="form-input" type="date" value={range[0]} max={range[1]} onChange={(e) => e.target.value && setRange([e.target.value, range[1]])} /></label>
          <label>To<input className="form-input" type="date" value={range[1]} min={range[0]} onChange={(e) => e.target.value && setRange([range[0], e.target.value])} /></label>
        </>}
        <div className="filter-bar" role="tablist" style={{ alignSelf: 'flex-end' }}>
          {([['overview', 'Overview'], ['people', 'People'], ['person', 'Profile'], ['leaders', 'Leaderboards']] as [View, string][]).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={view === k} className={`filter-tab${view === k ? ' active' : ''}`} onClick={() => { setView(k); if (k === 'person' && !personId && people[0]) setPersonId(people[0].id); }}>{l}</button>
          ))}
        </div>
      </div>
      {error && <p className="hrc-empty" style={{ color: 'var(--red)' }}>{error}</p>}
      {!data && !error && <p className="hrc-empty">Loading statistics…</p>}

      {data && view === 'overview' && <>
        <Kpis items={[
          { label: 'Stages finished', value: num(company.stages_done), hint: `${num(company.tickets_completed)} tickets completed`, color: 'var(--blue)', icon: <CheckCircle2 size={22} /> },
          { label: 'Hours tracked', value: hrs(company.hours), hint: company.office_hours ? `${pct(company.hours / company.office_hours)} of office hours` : undefined, color: 'var(--purple)', icon: <Timer size={22} /> },
          { label: 'On-time stages', value: company.planned_done ? pct(company.on_time / company.planned_done) : '—', hint: `${num(company.planned_done)} planned stages finished`, color: 'var(--green)', icon: <Clock size={22} /> },
          { label: 'First-time right', value: company.stages_done ? pct(Math.max(0, 1 - company.sent_back / company.stages_done)) : '—', hint: `${num(company.sent_back)} send-backs`, color: 'var(--orange)', icon: <RotateCcw size={22} /> },
        ]} />
        <div className="card hrc-panel" style={{ overflowX: 'auto' }}>
          <h4>Pods compared</h4>
          <p className="page-subtitle" style={{ margin: '0 0 8px' }}>Work counts everything done on the pod's projects, including help from the other pod. Attendance counts the pod's own people.</p>
          <table className="perf-table">
            <thead><tr><th>Metric</th>{pods.map((p) => <th key={p.pod}>{podName(p.pod)}<small>{p.members} people</small></th>)}<th>Company<small>{data.company.members} people</small></th></tr></thead>
            <tbody>{METRICS.map((m) => (
              <tr key={m.key}><td title={m.hint}>{m.label}<small>{m.group}</small></td>
                {pods.map((p) => { const v = m.value(p.counts); return <td key={p.pod} style={{ background: tone(p.members > 1 ? edge(m, p.counts, company) : null) }}>{v == null ? '—' : m.fmt(v)}</td>; })}
                <td><b>{(() => { const v = m.value(company); return v == null ? '—' : m.fmt(v); })()}</b></td></tr>
            ))}</tbody>
          </table>
          <p className="hrc-empty" style={{ marginTop: 8 }}>Green: better than the company, red: worse. Counts are compared per day present.</p>
        </div>
        <Trend trend={trend} title="Last 6 months" control={
          <select className="form-input" style={{ maxWidth: 180 }} value={trendScope} onChange={(e) => setTrendScope(e.target.value)}>
            <option value="company">Whole company</option>{pods.map((p) => <option key={p.pod} value={`pod:${p.pod}`}>{podName(p.pod)}</option>)}
          </select>} />
      </>}

      {data && view === 'people' && (
        <div className="card hrc-panel" style={{ overflowX: 'auto' }}>
          <h4>Everyone against the company <small style={{ fontWeight: 500, color: 'var(--ink-muted)' }}>· click a name for the full profile</small></h4>
          <table className="perf-table perf-table--people">
            <thead><tr><th>Person</th>{COMPARE.map((m) => <th key={m.key} title={m.hint}>{m.label}</th>)}</tr></thead>
            <tbody>{people.map((p) => (
              <tr key={p.id}>
                <td><button type="button" className="perf-link" onClick={() => openPerson(p.id)}>{p.name}</button><small>{podName(p.pod ?? 'none')} · {p.role}</small></td>
                {COMPARE.map((m) => { const v = m.value(p); return <td key={m.key} style={{ background: tone(edge(m, p, company)) }}>{v == null ? '—' : m.fmt(v)}</td>; })}
              </tr>
            ))}</tbody>
          </table>
          {!people.length && <p className="hrc-empty">Nobody in your view.</p>}
        </div>
      )}

      {data && view === 'person' && (
        <>
          <div className="hrc-filters">
            <label>Person
              <select className="form-input" value={personId ?? ''} onChange={(e) => setPersonId(Number(e.target.value))}>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></label>
          </div>
          {person ? <Profile p={person} pod={podOf(person)} company={company} trend={trend} /> : <p className="hrc-empty">Pick a person.</p>}
        </>
      )}

      {data && view === 'leaders' && (
        <div className="hrc-grid">
          {COMPARE.map((m) => {
            const rows = people.map((p) => ({ label: p.name, v: fairValue(m, p), raw: m.value(p) }))
              .filter((r) => r.v != null && r.raw != null).sort((a, b) => (m.better === 'high' ? b.v! - a.v! : a.v! - b.v!)).slice(0, 5);
            return (
              <div key={m.key} className="card hrc-panel"><h4 title={m.hint}>{m.better === 'high' ? 'Highest' : 'Lowest'} {m.label.toLowerCase()}{PER_DAY.has(m.key) ? ' (per day)' : ''}</h4>
                <RankBars rows={rows.map((r) => ({ label: r.label, value: PER_DAY.has(m.key) ? r.v! : r.raw! }))} color="var(--blue)" format={PER_DAY.has(m.key) ? num : m.fmt} empty="Not enough data yet" /></div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Profile({ p, pod, company, trend }: { p: any; pod: C; company: C; trend: any[] | null }) {
  const scored = COMPARE.map((m) => ({ m, e: edge(m, p, company), v: m.value(p) })).filter((x) => x.e != null && x.v != null);
  const strong = [...scored].filter((x) => x.e! > 0.05).sort((a, b) => b.e! - a.e!).slice(0, 4);
  const weak = [...scored].filter((x) => x.e! < -0.05).sort((a, b) => a.e! - b.e!).slice(0, 4);
  const line = (x: { m: Metric; v: number | null }) => { const c = x.m.value(company); return `${x.m.label}: ${x.m.fmt(x.v!)}${c == null ? '' : ` (company ${x.m.fmt(c)})`}`; };
  const stages = Object.entries(p.by_stage as Record<string, { done: number; on_time: number; est: number; actual: number }>).sort((a, b) => b[1].done - a[1].done);
  return (
    <>
      <Kpis items={[
        { label: 'Stages finished', value: num(p.stages_done), hint: `${num(p.tickets_completed)} tickets completed`, color: 'var(--blue)', icon: <CheckCircle2 size={22} /> },
        { label: 'On-time stages', value: p.planned_done >= MIN_STAGES ? pct(p.on_time / p.planned_done) : '—', hint: p.planned_done >= MIN_STAGES ? `${p.on_time} of ${p.planned_done}` : 'not enough planned stages yet', color: 'var(--green)', icon: <Clock size={22} /> },
        { label: 'First-time right', value: p.stages_done >= MIN_STAGES ? pct(Math.max(0, 1 - p.sent_back / p.stages_done)) : '—', hint: `${p.sent_back} sent back`, color: 'var(--orange)', icon: <RotateCcw size={22} /> },
        { label: 'Hours tracked', value: hrs(p.hours), hint: p.office_hours ? `${pct(p.hours / p.office_hours)} of office hours` : undefined, color: 'var(--purple)', icon: <Activity size={22} /> },
      ]} />
      <div className="hrc-grid">
        <div className="card hrc-panel"><h4>Strengths</h4>
          {strong.length ? <ul className="perf-list perf-list--good">{strong.map((x) => <li key={x.m.key}>{line(x)}</li>)}</ul> : <p className="hrc-empty">Nothing clearly above the company yet.</p>}</div>
        <div className="card hrc-panel"><h4>Needs work</h4>
          {weak.length ? <ul className="perf-list perf-list--bad">{weak.map((x) => <li key={x.m.key}>{line(x)}</li>)}</ul> : <p className="hrc-empty">Nothing clearly below the company.</p>}</div>
        <div className="card hrc-panel" style={{ gridColumn: '1 / -1', overflowX: 'auto' }}>
          <h4><Gauge size={14} style={{ verticalAlign: -2 }} /> Compared with their pod and the company</h4>
          <table className="perf-table">
            <thead><tr><th>Metric</th><th>{p.name}</th><th>Pod</th><th>Company</th></tr></thead>
            <tbody>{METRICS.map((m) => { const v = m.value(p), pv = m.value(pod), cv = m.value(company); return (
              <tr key={m.key}><td title={m.hint}>{m.label}<small>{m.group}</small></td>
                <td style={{ background: tone(COMPARE.includes(m) ? edge(m, p, company) : null) }}><b>{v == null ? '—' : m.fmt(v)}</b></td>
                <td>{pv == null ? '—' : m.fmt(pv)}</td><td>{cv == null ? '—' : m.fmt(cv)}</td></tr>); })}</tbody>
          </table>
          <p className="hrc-empty" style={{ marginTop: 8 }}>Pod and company show totals; colours compare per day present.</p>
        </div>
        <div className="card hrc-panel" style={{ gridColumn: '1 / -1', overflowX: 'auto' }}>
          <h4>By kind of work (planned stages)</h4>
          {stages.length ? <table className="perf-table">
            <thead><tr><th>Stage</th><th>Finished</th><th>On time</th><th>Time vs estimate</th></tr></thead>
            <tbody>{stages.map(([k, s]) => (
              <tr key={k}><td>{k}</td><td>{s.done}</td><td>{pct(s.on_time / s.done)}</td><td>{s.est ? `${(s.actual / s.est).toFixed(2)}×` : '—'}</td></tr>
            ))}</tbody></table> : <p className="hrc-empty">No planned stages finished in this period. Stage plans started on 9 Dec 2026.</p>}
        </div>
      </div>
      <Trend trend={trend} title={`${p.name} · last 6 months`} />
    </>
  );
}

function Trend({ trend, title, control }: { trend: any[] | null; title: string; control?: ReactNode }) {
  const label = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
  const t = useMemo(() => (trend ?? []).map((x) => ({ label: label(x.month), c: x.counts as C })), [trend]);
  return (
    <div className="hrc-grid">
      <div className="card hrc-panel" style={{ gridColumn: '1 / -1' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}><h4 style={{ margin: 0 }}>{title}</h4>{control}</div>
        {trend == null ? <p className="hrc-empty">Loading…</p> : <div className="hrc-grid" style={{ marginTop: 8 }}>
          <div><h4>Stages finished and sent back</h4><StackedColumns data={t.map((x) => ({ label: x.label, values: { ok: Math.max(0, x.c.stages_done - x.c.sent_back), back: x.c.sent_back } }))}
            series={[{ key: 'ok', label: 'Accepted', color: 'var(--green)' }, { key: 'back', label: 'Sent back', color: 'var(--red)' }]} height={140} /></div>
          <div><h4>Hours tracked</h4><StackedColumns data={t.map((x) => ({ label: x.label, values: { h: Math.round(x.c.hours) } }))} series={[{ key: 'h', label: 'Hours', color: 'var(--purple)' }]} height={140} /></div>
          <div><h4>Attendance days</h4><StackedColumns data={t.map((x) => ({ label: x.label, values: { on: x.c.days_present - x.c.days_late, late: x.c.days_late, abs: x.c.days_absent } }))}
            series={[{ key: 'on', label: 'On time', color: 'var(--green)' }, { key: 'late', label: 'Late', color: 'var(--orange)' }, { key: 'abs', label: 'Absent', color: 'var(--red)' }]} height={140} /></div>
        </div>}
      </div>
    </div>
  );
}

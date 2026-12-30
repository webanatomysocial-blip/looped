// Team Capacity analytics: the key numbers for a period, written insights, charts, leaderboards (overall and by
// category) and everyone side by side. All figures come from /capacity/performance (one row per person); pod and
// person filters only pick which rows are summed here.
import { useEffect, useMemo, useRef, useState, ReactNode } from 'react';
import { CheckCircle2, Inbox, Timer, Hourglass, RotateCcw, AlertTriangle, LogIn, LogOut, CalendarCheck, Trophy, Lightbulb } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { capacityApi } from '../../services/api';
import { Kpis, StackedColumns, RankBars } from './HrCharts';
import '../../css/pages/TeamAnalytics.css';

type P = Record<string, any>;
const r1 = (n: number) => Math.round(n * 10) / 10;
const num = (n: number) => r1(n).toLocaleString('en-IN');
const hrs = (n: number) => (n < 1 && n > 0 ? `${Math.round(n * 60)}m` : `${num(n)}h`);
const pct = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);
const clock = (min: number | null) => { if (min == null) return '—'; const h = Math.floor(min / 60), m = Math.round(min % 60); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
const div = (a: number, b: number) => (b > 0 ? a / b : null);
const LATE_IN = 9 * 60 + 15;   // on time if clocked in by 9:15, as Attendance counts it

// One person's (or a group's) numbers, derived from the raw counts
export function derive(c: P) {
  const days = Math.max(1, c.days_present || 0);
  return {
    closed: c.tickets_completed || 0, opened: c.tickets_opened || 0,
    hours: c.hours || 0, office: c.office_hours || 0, tracked: c.office_hours >= 1 ? c.hours / c.office_hours : null,
    extra: c.extra_hours || 0, extraRatio: div(c.extra_hours || 0, c.est_hours || 0),
    changes: c.changes_in || 0, reworkHours: c.rework_hours || 0, changeHours: c.change_hours || 0,
    reworks: c.sent_back || 0, reworkRate: div(c.sent_back || 0, c.stages_done || 0),
    escalations: c.escalations || 0,
    login: div(c.in_min || 0, c.in_days || 0), logout: div(c.out_min || 0, c.out_days || 0),
    attendance: div(c.days_present || 0, (c.days_present || 0) + (c.days_absent || 0)),
    punctual: c.days_present ? 1 - (c.days_late || 0) / c.days_present : null,
    onTime: div(c.on_time || 0, c.planned_done || 0), late: c.days_late || 0, absent: c.days_absent || 0, leave: c.leave_days || 0,
    overdue: c.overdue_now || 0, open: c.open_now || 0,
    closedPerDay: (c.tickets_completed || 0) / days, hoursPerDay: (c.hours || 0) / days, escPerDay: (c.escalations || 0) / days,
    present: c.days_present || 0,
  };
}
type D = ReturnType<typeof derive>;
// A group's totals: counts added up, except tickets and send-backs shared by several people, which count once
// (the server sends what each count is made of in `keys`; closed/opened entries are "ticketId|day")
const uniq = (rows: P[], f: (k: any) => any[], byId = false) => new Set(rows.flatMap((r) => f(r.keys)).map((x) => (byId ? String(x).split('|')[0] : x))).size;
export const sum = (rows: P[]) => {
  const o: P = {};
  for (const r of rows) for (const [k, v] of Object.entries(r)) if (typeof v === 'number' && k !== 'id') o[k] = (o[k] || 0) + v;
  if (rows.length > 1 && rows.every((r) => r.keys)) {
    o.tickets_completed = uniq(rows, (k) => k.closed, true); o.tickets_opened = uniq(rows, (k) => k.opened, true);
    o.sent_back = uniq(rows, (k) => k.backs); o.changes_in = uniq(rows, (k) => k.changes || []); o.open_now = uniq(rows, (k) => k.open); o.overdue_now = uniq(rows, (k) => k.overdue);
  }
  return o;
};

// ── Scoring: each metric is a percentile among the people shown (0 worst – 100 best); a category is the mean of its
// metrics, the overall score the weighted mean of the categories. Missing data is skipped, never counted as zero.
type Pick = { label: string; get: (d: D) => number | null; better: 'high' | 'low' };
export const CATEGORIES: { key: string; label: string; weight: number; what: string; metrics: Pick[] }[] = [
  { key: 'delivery', label: 'Delivery', weight: 30, what: 'Tickets closed and hours worked per day present', metrics: [
    { label: 'Tickets closed / day', get: (d) => d.closedPerDay, better: 'high' }, { label: 'Hours tracked / day', get: (d) => d.hoursPerDay, better: 'high' }] },
  { key: 'quality', label: 'Quality', weight: 25, what: 'Few reworks and escalations', metrics: [
    { label: 'Rework rate', get: (d) => d.reworkRate, better: 'low' }, { label: 'Escalations / day', get: (d) => d.escPerDay, better: 'low' }] },
  { key: 'timeliness', label: 'Timeliness', weight: 25, what: 'Stages finished on time, little time over estimate', metrics: [
    { label: 'On-time stages', get: (d) => d.onTime, better: 'high' }, { label: 'Extra time vs estimate', get: (d) => d.extraRatio, better: 'low' }] },
  { key: 'discipline', label: 'Discipline', weight: 20, what: 'Attendance, on-time login and time tracked in office', metrics: [
    { label: 'Attendance', get: (d) => d.attendance, better: 'high' }, { label: 'On-time login', get: (d) => d.punctual, better: 'high' }, { label: 'Office time tracked', get: (d) => d.tracked, better: 'high' }] },
];
export function scoreAll(rows: { id: number; d: D }[]) {
  const eligible = rows.filter((r) => r.d.present > 0 || r.d.hours > 0);
  const pctile = (m: Pick, v: number | null) => {
    if (v == null) return null;
    const vals = eligible.map((r) => m.get(r.d)).filter((x): x is number => x != null);
    if (vals.length < 2) return null;
    const better = vals.filter((x) => (m.better === 'high' ? x < v : x > v)).length, same = vals.filter((x) => x === v).length - 1;
    return Math.round(((better + same / 2) / (vals.length - 1)) * 100);
  };
  const out = new Map<number, { overall: number | null; cats: Record<string, number | null> }>();
  for (const r of eligible) {
    const cats: Record<string, number | null> = {};
    for (const c of CATEGORIES) { const s = c.metrics.map((m) => pctile(m, m.get(r.d))).filter((x): x is number => x != null); cats[c.key] = s.length ? Math.round(s.reduce((a, b) => a + b, 0) / s.length) : null; }
    const have = CATEGORIES.filter((c) => cats[c.key] != null);
    const w = have.reduce((n, c) => n + c.weight, 0);
    out.set(r.id, { overall: w ? Math.round(have.reduce((n, c) => n + cats[c.key]! * c.weight, 0) / w) : null, cats });
  }
  return out;
}

// Days of the range (weeks when the range is long), oldest first
function buckets(from: string, to: string) {
  const days: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`) && days.length < 400; t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  const weekly = days.length > 45;
  const key = (d: string) => { if (!weekly) return d; const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  const labels = [...new Set(days.map(key))];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const nice = (d: string) => `${Number(d.slice(8))} ${MON[Number(d.slice(5, 7)) - 1]}`;
  return { key, labels, nice: (d: string) => (weekly ? `wk ${nice(d)}` : nice(d)), weekly };
}

type SortKey = 'name' | 'score' | 'closed' | 'opened' | 'hours' | 'tracked' | 'extra' | 'reworks' | 'escalations' | 'login' | 'logout' | 'attendance' | 'onTime';

// The person filter belongs to the page, so one choice drives every section (null = everyone)
export default function TeamAnalytics({ from, to, pod, person, onPerson, detail }: { from: string; to: string; pod?: string; person: number | null; onPerson: (id: number | null) => void; detail?: (box: string) => ReactNode }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const who: number | 'all' = person ?? 'all';
  const setWho = (v: number | 'all') => onPerson(v === 'all' ? null : v);
  const [cat, setCat] = useState('overall');
  const [sort, setSort] = useState<{ k: SortKey; desc: boolean }>({ k: 'score', desc: true });
  const [trend, setTrend] = useState<any[] | null>(null);
  const [box, setBox] = useState<string | null>(() => new URLSearchParams(window.location.search).get('box') || 'Tickets closed');
  const navigate = useNavigate();
  // A bar opens that person with the matching box, so the list behind the number is shown
  // Opened from a link or a bar: go straight to the list behind the number, not the top of the page
  const [jump, setJump] = useState(() => !!new URLSearchParams(window.location.search).get('box'));
  const detailRef = useRef<HTMLDivElement>(null);
  const openBox = (id: number, b: string) => { setBox(b); setWho(id); setJump(true); };

  useEffect(() => {
    setData(null); setError('');
    capacityApi.performance(from, to).then((r) => setData(r.data)).catch((e) => setError(e?.response?.data?.error || 'Could not load the numbers'));
  }, [from, to]);
  const people: P[] = useMemo(() => (data?.people ?? []).filter((p: P) => !pod || p.pod === pod), [data, pod]);
  // Only once the numbers are in: before that the list is empty and a person from the link would be dropped
  useEffect(() => { if (data && who !== 'all' && !people.some((p) => p.id === who)) setWho('all'); }, [people]);
  const scope = who !== 'all' ? `user:${who}` : pod ? `pod:${pod}` : 'company';
  useEffect(() => { setTrend(null); capacityApi.performanceTrend(scope).then((r) => setTrend(r.data)).catch(() => setTrend([])); }, [scope]);

  const rows = useMemo(() => people.map((p) => ({ id: p.id as number, name: p.name as string, pod: p.pod as string | null, role: p.role as string, raw: p, d: derive(p) })), [people]);
  const scores = useMemo(() => scoreAll(rows), [rows]);
  const focus = who === 'all' ? rows : rows.filter((r) => r.id === who);
  const total = derive(sum(focus.map((r) => r.raw)));
  const b = useMemo(() => buckets(from, to), [from, to]);
  const daily = useMemo(() => {
    const m = new Map(b.labels.map((l) => [l, { h: 0, office: 0, closed: 0, opened: 0 }]));
    for (const r of focus) for (const [d, v] of Object.entries((r.raw.daily ?? {}) as Record<string, any>)) { const x = m.get(b.key(d)); if (x) { x.h += v.h; x.office += v.office; x.closed += v.closed; x.opened += v.opened; } }
    // several people: a shared ticket counts once on its day
    if (focus.length > 1 && focus.every((r) => r.raw.keys)) {
      for (const x of m.values()) { x.closed = 0; x.opened = 0; }
      for (const kind of ['closed', 'opened'] as const) for (const k of new Set(focus.flatMap((r) => r.raw.keys[kind] as string[]))) { const x = m.get(b.key(k.split('|')[1])); if (x) x[kind]++; }
    }
    return b.labels.map((l) => ({ label: b.nice(l), ...m.get(l)! }));
  }, [focus, b]);

  useEffect(() => { if (!jump || !detailRef.current) return; const el = detailRef.current; setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150); setJump(false); });
  if (error) return <p className="hrc-empty" style={{ color: 'var(--red)' }}>{error}</p>;
  if (!data) return <p className="hrc-empty">Loading the numbers…</p>;
  const single = who !== 'all' ? rows.find((r) => r.id === who) : null;
  const shortRange = b.labels.length < 5 && !b.weekly;

  const sorted = [...rows].sort((x, y) => {
    const val = (r: typeof rows[number]): number | string | null => sort.k === 'name' ? r.name : sort.k === 'score' ? scores.get(r.id)?.overall ?? null : (r.d as any)[sort.k];
    const a = val(x), c = val(y);
    if (a == null) return 1; if (c == null) return -1;
    const o = typeof a === 'string' ? a.localeCompare(c as string) : (a as number) - (c as number);
    return sort.desc ? -o : o;
  });
  const th = (k: SortKey, label: string, hint?: string) => (
    <th title={hint} aria-sort={sort.k === k ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button type="button" className="ta-sort" onClick={() => setSort({ k, desc: sort.k === k ? !sort.desc : k !== 'name' && k !== 'login' })}>{label}{sort.k === k ? (sort.desc ? ' ↓' : ' ↑') : ''}</button>
    </th>
  );

  const board = rows.map((r) => ({ r, s: cat === 'overall' ? scores.get(r.id)?.overall ?? null : scores.get(r.id)?.cats[cat] ?? null })).filter((x) => x.s != null).sort((a, c) => c.s! - a.s!);

  const kpis = (
    <Kpis active={single && detail ? box : null} onPick={single && detail ? (l) => setBox(box === l ? null : l) : undefined} items={[
      { label: 'Tickets closed', value: num(total.closed), hint: `${num(total.opened)} opened · net ${total.opened - total.closed > 0 ? '+' : ''}${total.opened - total.closed} backlog`, color: 'var(--green)', icon: <CheckCircle2 size={22} /> },
      { label: 'Tickets opened', value: num(total.opened), hint: `${total.open} open now · ${total.overdue} overdue`, color: 'var(--blue)', icon: <Inbox size={22} /> },
      { label: 'Hours worked', value: hrs(total.hours), hint: `${pct(total.tracked)} of ${hrs(total.office)} in office`, color: 'var(--purple)', icon: <Timer size={22} /> },
      { label: 'Extra time', value: hrs(total.extra), hint: total.extraRatio == null ? 'over the estimates' : `${pct(total.extraRatio)} over the estimates`, color: 'var(--ink)', icon: <Hourglass size={22} /> },
      { label: 'Reworks', value: num(total.reworks), hint: total.reworkRate == null ? 'sent back for changes' : `${pct(total.reworkRate)} of work handed in`, color: 'var(--red)', icon: <RotateCcw size={22} /> },
      { label: 'New changes', value: num(total.changes), hint: `${hrs(total.changeHours)} on new changes · ${hrs(total.reworkHours)} on rework · not counted as reworks`, color: 'var(--blue)', icon: <RotateCcw size={22} /> },
      { label: 'Escalations', value: num(total.escalations), hint: 'raised and not rejected', color: 'var(--red)', icon: <AlertTriangle size={22} /> },
      { label: 'Avg login', value: clock(total.login), hint: `${total.late} late day${total.late === 1 ? '' : 's'} (after 9:15)`, color: 'var(--blue)', icon: <LogIn size={22} /> },
      { label: 'Avg logout', value: clock(total.logout), hint: total.login != null && total.logout != null ? `${hrs((total.logout - total.login) / 60)} average day` : 'last clock-out', color: 'var(--ink-muted)', icon: <LogOut size={22} /> },
      { label: 'Attendance', value: pct(total.attendance), hint: `${total.absent} absent · ${total.leave} on leave`, color: 'var(--green)', icon: <CalendarCheck size={22} /> },
    ]} />
  );
  const myScore = single ? scores.get(single.id) : null;
  const overallBoard = rows.map((r) => ({ id: r.id, s: scores.get(r.id)?.overall ?? null })).filter((x) => x.s != null).sort((x, y) => y.s! - x.s!);
  const myRank = single ? overallBoard.findIndex((x) => x.id === single.id) + 1 : 0;

  return (
    <section className="ta">
      {/* 1. Overview: the numbers and what they mean */}
      <div className="ta-head">
        <h3 className="ta-section-title">1 · Overview{single ? ` · ${single.name}` : pod ? ` · ${pod === 'pod1' ? 'Pod 1' : 'Pod 2'}` : ''}</h3>
        {single && <button type="button" className="btn-secondary" onClick={() => setWho('all')}>Back to everyone</button>}
      </div>
      {single && detail && <p className="page-subtitle" style={{ margin: '-4px 0 10px' }}>Click a box to see what is behind the number.</p>}
      {kpis}
      {single && detail && box && (
        <div ref={detailRef} className="card hrc-panel ta-detail" style={{ scrollMarginTop: 16 }}>
          <div className="ta-detail__head"><h4>{box} · {single.name}</h4><button type="button" className="ta-detail__x" aria-label="Close" onClick={() => setBox(null)}>×</button></div>
          {detail(box)}
        </div>
      )}
      <div className="card hrc-panel ta-insights">
        <h4><Lightbulb size={15} /> Insights</h4>
        {single && myScore && <p className="page-subtitle" style={{ margin: '0 0 8px' }}>Overall score <b>{myScore.overall ?? '–'}</b>{myRank ? ` · rank ${myRank} of ${overallBoard.length}` : ''} · {CATEGORIES.map((c) => `${c.label} ${myScore.cats[c.key] ?? '–'}`).join(' · ')}</p>}
        <ul>{insights(rows, total, scores, single?.name ?? null).map((t, i) => <li key={i}>{t}</li>)}</ul>
        {shortRange && <p className="hrc-empty">A short period: scores and rates settle with a week or more of data.</p>}
      </div>

      {who === 'all' && <div className="hrc-grid">
        <Ranked title="Overdue tickets" list={rank(rows, (d) => d.overdue)} color="var(--red)" format={num} empty="Nothing overdue" pick={(id) => { const r = rows.find((x) => x.id === id); navigate(`/tasks?employee=all&ids=${(r?.raw.keys?.overdue ?? []).join(',')}&label=${encodeURIComponent(`${r?.name}: overdue stages`)}`); }} />
        <Ranked title="Reworks (sent back)" list={rank(rows, (d) => d.reworks)} color="var(--red)" format={num} empty="No reworks" pick={(id) => openBox(id, 'Reworks')} />
        <Ranked title="Escalations" list={rank(rows, (d) => d.escalations)} color="var(--red)" format={num} empty="No escalations" pick={(id) => openBox(id, 'Escalations')} />
        <Ranked title="Absent days" list={rank(rows, (d) => d.absent)} color="var(--orange)" format={(n) => `${n} day${n === 1 ? '' : 's'}`} empty="No absences" pick={(id) => openBox(id, 'Attendance')} />
        <Ranked title="Late logins" list={rank(rows, (d) => d.late)} color="var(--orange)" format={(n) => `${n} late day${n === 1 ? '' : 's'}`} empty="Nobody logged in late" pick={(id) => openBox(id, 'Avg login')} />
        {/* Average in-time after 9:00, latest first; the bar is how far past 9:00 */}
        <Ranked title="Average in-time (latest first)" list={rank(rows, (d) => (d.login == null ? 0 : Math.max(0, d.login - 540)))} color="var(--orange)" format={(n) => `in at ${clock(n + 540)}`} empty="Everyone is in by 9:00 on average" pick={(id) => openBox(id, 'Avg login')} />
        <Ranked title="Low time tracked" list={rank(rows, (d) => (d.tracked == null || d.tracked >= 0.6 ? 0 : 1 - d.tracked))} color="var(--orange)" format={(n) => `${pct(1 - n)} tracked`} empty="Everyone tracks most of their office time" pick={(id) => openBox(id, 'Hours worked')} />
        <Ranked title="Most tickets closed" list={rank(rows, (d) => d.closed)} color="var(--green)" format={num} empty="No tickets closed yet" pick={(id) => openBox(id, 'Tickets closed')} />
        <Ranked title="Most extra time over estimate" list={rank(rows, (d) => d.extra)} color="var(--ink)" format={hrs} empty="No time over estimate" pick={(id) => openBox(id, 'Extra time')} />
      </div>}

      {/* 2. Work and time across the period */}
      <h3 className="ta-section-title">2 · Work and time</h3>
      <div className="hrc-grid">
        <Panel title={`Tickets opened vs closed${b.weekly ? ' (by week)' : ''}`} wide>
          <PairBars data={daily.map((x) => ({ label: x.label, a: x.opened, b: x.closed }))} a={{ label: 'Opened', color: 'var(--blue)' }} b={{ label: 'Closed', color: 'var(--green)' }} />
        </Panel>
        <Panel title={`Hours worked${b.weekly ? ' (by week)' : ''}`} wide>
          <StackedColumns height={150} format={(n) => `${r1(n)}h`} data={daily.map((x) => ({ label: x.label, values: { t: r1(x.h), u: r1(Math.max(0, x.office - x.h)) } }))}
            series={[{ key: 't', label: 'Tracked on tickets', color: 'var(--purple)' }, { key: 'u', label: 'In office, not tracked', color: 'color-mix(in srgb, var(--purple) 25%, transparent)' }]} />
        </Panel>
        <Panel title="Login and logout (average)" wide>
          <Timeline rows={focus.filter((r) => r.d.login != null).map((r) => ({ name: r.name, login: r.d.login!, logout: r.d.logout, late: r.d.late }))} />
        </Panel>
      </div>

      {/* 3. Rankings: only when looking at the whole team */}
      {who === 'all' && <>
        <h3 className="ta-section-title">3 · Rankings</h3>
        <div className="card hrc-panel ta-board">
          <div className="ta-board__head">
            <h4><Trophy size={15} /> Leaderboard</h4>
            <div className="filter-bar" role="tablist" aria-label="Ranking">
              {[{ key: 'overall', label: 'Overall' }, ...CATEGORIES].map((c) => <button key={c.key} role="tab" aria-selected={cat === c.key} className={`filter-tab${cat === c.key ? ' active' : ''}`} onClick={() => setCat(c.key)}>{c.label}</button>)}
            </div>
          </div>
          <p className="page-subtitle" style={{ margin: '0 0 10px' }}>
            {cat === 'overall' ? `All categories weighted: ${CATEGORIES.map((c) => `${c.label} ${c.weight}%`).join(', ')}.` : `${CATEGORIES.find((c) => c.key === cat)!.what}: ${CATEGORIES.find((c) => c.key === cat)!.metrics.map((m) => m.label).join(', ')}.`}
            {' '}Scores are 0–100 against the people shown; counts are per day present so leave and part-time are fair. Click a name to open that person.
          </p>
          {board.length ? <ol className="ta-rank">{board.map(({ r, s }, i) => (
            <li key={r.id} className={i < 3 ? `ta-rank--${i + 1}` : ''}>
              <span className={`ta-rank__pos${i < 3 ? ` top${i + 1}` : ''}`}>{i + 1}</span>
              <button type="button" className="perf-link ta-rank__name" onClick={() => setWho(r.id)}>{r.name}<small>{(r.pod ?? 'no pod').toUpperCase()} · {r.role}</small></button>
              {cat === 'overall' && <span className="ta-rank__cats">{CATEGORIES.map((c) => { const v = scores.get(r.id)?.cats[c.key]; return <span key={c.key} title={c.label}>{c.label.slice(0, 1)} {v ?? '–'}</span>; })}</span>}
              <span className="ta-rank__bar"><span style={{ width: `${s}%`, background: s! >= 70 ? 'var(--green)' : s! >= 40 ? 'var(--blue)' : 'var(--orange)' }} /></span>
              <b>{s}</b>
            </li>))}</ol> : <p className="hrc-empty">Not enough data to rank yet (needs at least two people with attendance or tracked time).</p>}
        </div>
        <div className="card hrc-panel" style={{ overflowX: 'auto' }}>
          <h4>Everyone <small style={{ fontWeight: 500, color: 'var(--ink-muted)' }}>· click a heading to sort, a name to open that person</small></h4>
          <table className="perf-table ta-table">
            <thead><tr>{th('name', 'Person')}{th('score', 'Score', 'Overall leaderboard score, 0–100')}{th('closed', 'Closed')}{th('opened', 'Opened')}{th('hours', 'Hours')}{th('tracked', 'Tracked %', 'Hours on tickets ÷ hours in office')}{th('extra', 'Extra time', 'Time over the stage estimates')}{th('reworks', 'Reworks')}{th('escalations', 'Escal.')}{th('login', 'Avg in')}{th('logout', 'Avg out')}{th('attendance', 'Attend.')}{th('onTime', 'On-time', 'Planned stages finished by their finish-by time')}</tr></thead>
            <tbody>{sorted.map((r) => (
              <tr key={r.id}>
                <td><button type="button" className="perf-link" onClick={() => setWho(r.id)}>{r.name}</button><small>{(r.pod ?? 'no pod').toUpperCase()} · {r.role}</small></td>
                <td><b>{scores.get(r.id)?.overall ?? '—'}</b></td>
                <td>{r.d.closed}</td><td>{r.d.opened}</td><td>{hrs(r.d.hours)}</td><td>{pct(r.d.tracked)}</td>
                <td style={{ color: r.d.extra > 0 ? 'var(--ink)' : undefined }}>{r.d.extra ? hrs(r.d.extra) : '—'}</td>
                <td style={{ color: r.d.reworks ? 'var(--red)' : undefined }}>{r.d.reworks}</td>
                <td style={{ color: r.d.escalations ? 'var(--red)' : undefined }}>{r.d.escalations}</td>
                <td style={{ color: r.d.login != null && r.d.login > LATE_IN ? 'var(--ink)' : undefined }}>{clock(r.d.login)}</td><td>{clock(r.d.logout)}</td>
                <td>{pct(r.d.attendance)}</td><td>{pct(r.d.onTime)}</td>
              </tr>))}</tbody>
          </table>
          {!rows.length && <p className="hrc-empty">Nobody in this view.</p>}
        </div>
      </>}

      {/* Long-term view last, so it doesn't break up the chosen period */}
      <h3 className="ta-section-title">{who === 'all' ? 4 : 3} · Last 6 months{single ? ` · ${single.name}` : pod ? ` · ${pod === 'pod1' ? 'Pod 1' : 'Pod 2'}` : ' · whole team'}</h3>
      <div className="card hrc-panel">
        {trend == null ? <p className="hrc-empty">Loading…</p> : <div className="ta-two">
          <div><h5>Tickets opened vs closed</h5><PairBars data={trend.map((t: any) => ({ label: monthLabel(t.month), a: t.counts.tickets_opened || 0, b: t.counts.tickets_completed || 0 }))} a={{ label: 'Opened', color: 'var(--blue)' }} b={{ label: 'Closed', color: 'var(--green)' }} /></div>
          <div><h5>Hours worked, reworks and escalations</h5><StackedColumns height={150} format={(n) => String(Math.round(n))} data={trend.map((t: any) => ({ label: monthLabel(t.month), values: { h: Math.round(t.counts.hours || 0) } }))} series={[{ key: 'h', label: 'Hours', color: 'var(--purple)' }]} />
            <p className="hrc-empty" style={{ marginTop: 4 }}>{trend.map((t: any) => `${monthLabel(t.month)}: ${t.counts.sent_back || 0} reworks, ${t.counts.escalations || 0} esc.`).join(' · ')}</p></div>
        </div>}
      </div>
    </section>
  );
}

const monthLabel = (m: string) => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
const rank = (rows: { id: number; name: string; d: D }[], f: (d: D) => number) => rows.map((r) => ({ id: r.id, label: r.name, value: f(r.d) })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
// Top 5, everyone on "View all"; a bar opens what is behind it
function Ranked({ title, list, color, format, empty, pick }: { title: string; list: { id: number; label: string; value: number }[]; color: string; format: (n: number) => string; empty: string; pick: (id: number) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, 5);
  return (
    <div className="card hrc-panel"><h4>{title}{list.length > 0 && <small style={{ fontWeight: 500, color: 'var(--ink-muted)' }}> · {list.length}</small>}</h4>
      <RankBars rows={shown} color={color} format={format} empty={empty} onPick={(i) => pick(shown[i].id)} />
      {list.length > 5 && <button type="button" className="hrc-more" onClick={() => setAll(!all)}>{all ? 'Show top 5' : `View all ${list.length}`}</button>}
    </div>
  );
}
const Panel = ({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) => (
  <div className="card hrc-panel" style={wide ? { gridColumn: '1 / -1' } : undefined}><h4>{title}</h4>{children}</div>
);

// Two bars per period side by side (StackedColumns would add them up)
function PairBars({ data, a, b }: { data: { label: string; a: number; b: number }[]; a: { label: string; color: string }; b: { label: string; color: string } }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.flatMap((d) => [d.a, d.b]));
  const h = hover != null ? data[hover] : null;
  const ta = data.reduce((n, d) => n + d.a, 0), tb = data.reduce((n, d) => n + d.b, 0);
  return (
    <div>
      <div className="hrc-cols ta-pairs" style={{ height: 150 }}>
        {data.map((d, i) => (
          <div key={d.label + i} className="hrc-col" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} title={`${d.label}: ${a.label} ${d.a}, ${b.label} ${d.b}`}>
            <div className="ta-pair" style={{ opacity: hover == null || hover === i ? 1 : 0.45 }}>
              <div style={{ height: `${(d.a / max) * 100}%`, background: a.color }} /><div style={{ height: `${(d.b / max) * 100}%`, background: b.color }} />
            </div>
            <div className="hrc-col__label">{d.label}</div>
          </div>
        ))}
      </div>
      <div className="hrc-legend">
        {h ? <b>{h.label}:</b> : null}
        <span><i style={{ background: a.color }} />{a.label} {h ? h.a : ta}</span><span><i style={{ background: b.color }} />{b.label} {h ? h.b : tb}</span>
      </div>
    </div>
  );
}

// Each person's average working day on a 7 am – 10 pm axis; the line marks 9:15
function Timeline({ rows }: { rows: { name: string; login: number; logout: number | null; late: number }[] }) {
  if (!rows.length) return <p className="hrc-empty">No clock-ins in this period.</p>;
  const lo = 7 * 60, hi = 22 * 60, x = (m: number) => `${Math.min(100, Math.max(0, ((m - lo) / (hi - lo)) * 100))}%`;
  const sorted = [...rows].sort((a, b) => a.login - b.login);
  return (
    <div className="ta-tl">
      <div className="ta-tl__axis">{[7, 9, 11, 13, 15, 17, 19, 21].map((h) => <span key={h} style={{ left: x(h * 60) }}>{((h + 11) % 12) + 1}{h < 12 ? 'am' : 'pm'}</span>)}</div>
      {sorted.map((r) => (
        <div key={r.name} className="ta-tl__row" title={`${r.name}: in ${clock(r.login)}, out ${clock(r.logout)}${r.late ? `, ${r.late} late day(s)` : ''}`}>
          <span className="ta-tl__name">{r.name}</span>
          <span className="ta-tl__track">
            <i className="ta-tl__mark" style={{ left: x(LATE_IN) }} />
            <span className="ta-tl__bar" style={{ left: x(r.login), width: `calc(${x(r.logout ?? r.login + 30)} - ${x(r.login)})`, background: r.login > LATE_IN ? 'var(--orange)' : 'var(--green)' }} />
          </span>
          <span className="ta-tl__times">{clock(r.login)} – {clock(r.logout)}</span>
        </div>
      ))}
      <p className="hrc-empty" style={{ marginTop: 6 }}>Green: average login by 9:15 · orange: later. The thin line is 9:15.</p>
    </div>
  );
}

// Plain-language observations from the same numbers
function insights(rows: { id: number; name: string; d: D }[], t: D, scores: Map<number, { overall: number | null; cats: Record<string, number | null> }>, single: string | null): string[] {
  const out: string[] = [];
  const net = t.opened - t.closed;
  if (t.opened || t.closed) out.push(net > 0 ? `Backlog grew by ${net}: ${t.opened} tickets opened and ${t.closed} closed. ${t.overdue ? `${t.overdue} are overdue right now.` : ''}` : `Closing faster than work arrives: ${t.closed} closed against ${t.opened} opened${net < 0 ? ` (backlog down ${-net})` : ''}.`);
  if (t.tracked != null) out.push(t.tracked < 0.6 ? `Only ${pct(t.tracked)} of office time is tracked on tickets (${hrs(t.hours)} of ${hrs(t.office)}). Either timers are not being run or time goes to untracked work.` : `${pct(t.tracked)} of office time is tracked on tickets: ${hrs(t.hours)} of ${hrs(t.office)}.`);
  if (t.extraRatio != null && t.extra > 0) out.push(`${hrs(t.extra)} spent beyond the estimates (${pct(t.extraRatio)} over). ${t.extraRatio > 0.25 ? 'Estimates look too tight, or the work needs a closer look.' : 'Within a healthy margin.'}`);
  if (t.reworkRate != null) out.push(`${t.reworks} rework${t.reworks === 1 ? '' : 's'}: ${pct(t.reworkRate)} of the work handed in was sent back${t.reworkRate > 0.15 ? '. Clearer briefs or a self-check before handing in would cut this' : ''}.`);
  if (t.escalations) out.push(`${t.escalations} escalation${t.escalations === 1 ? '' : 's'} in the period.`);
  if (t.login != null) out.push(`Average login ${clock(t.login)}, logout ${clock(t.logout)}${t.late ? `; ${t.late} late login${t.late === 1 ? '' : 's'}` : ''}${t.absent ? `, ${t.absent} absent day${t.absent === 1 ? '' : 's'}` : ''}.`);
  if (single || rows.length < 2) return out;
  const ranked = rows.map((r) => ({ r, s: scores.get(r.id)?.overall })).filter((x) => x.s != null).sort((a, b) => b.s! - a.s!);
  if (ranked.length >= 2) out.push(`Leading overall: ${ranked[0].r.name} (${ranked[0].s}), then ${ranked[1].r.name} (${ranked[1].s}).`);
  const most = (f: (d: D) => number) => { const x = [...rows].sort((a, b) => f(b.d) - f(a.d))[0]; return x && f(x.d) > 0 ? x : null; };
  const rw = most((d) => d.reworks); if (rw && t.reworks >= 3 && rw.d.reworks / t.reworks >= 0.4) out.push(`${rw.name} accounts for ${rw.d.reworks} of the ${t.reworks} reworks.`);
  const ex = most((d) => d.extra); if (ex && t.extra > 0 && ex.d.extra / t.extra >= 0.4) out.push(`${ex.name} has the most extra time (${hrs(ex.d.extra)}): worth checking their estimates or blockers.`);
  const late = rows.filter((r) => r.d.login != null && r.d.login > LATE_IN).map((r) => r.name);
  if (late.length) out.push(`Average login after 9:15: ${late.slice(0, 5).join(', ')}${late.length > 5 ? ` and ${late.length - 5} more` : ''}.`);
  const idle = rows.filter((r) => r.d.present >= 2 && r.d.tracked != null && r.d.tracked < 0.4).map((r) => r.name);
  if (idle.length) out.push(`Tracking under 40% of office time: ${idle.slice(0, 5).join(', ')}.`);
  return out;
}

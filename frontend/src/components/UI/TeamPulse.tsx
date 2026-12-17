// Dashboard block for admins and managers: the team's key numbers for a period and who is falling behind where.
// Same figures as Team Capacity (/capacity/performance, already scoped to a manager's pod); every item links to its page.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { capacityApi } from '../../services/api';
import { derive, scoreAll, CATEGORIES } from './TeamAnalytics';
import '../../css/UI/TeamPulse.css';

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const PERIODS = { today: 'Today', week: 'This week', month: 'This month' } as const;
type Per = keyof typeof PERIODS;
const range = (p: Per): [string, string] => {
  const n = new Date(), s = new Date(n);
  if (p === 'week') s.setDate(n.getDate() - ((n.getDay() + 6) % 7));
  if (p === 'month') s.setDate(1);
  return [ymd(s), ymd(n)];
};
const h = (n: number) => (n > 0 && n < 1 ? `${Math.round(n * 60)}m` : `${Math.round(n * 10) / 10}h`);
const pc = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);
const PERSON = (id: number) => `/team-capacity?person=${id}`;

// "Who needs attention": one row per problem, worst first, only people who actually have it
type D = ReturnType<typeof derive>;
const FLAGS: { label: string; val: (d: D) => number; show: (d: D) => string; min: number }[] = [
  { label: 'Overdue tickets', val: (d) => d.overdue, show: (d) => `${d.overdue} overdue`, min: 1 },
  { label: 'Reworks', val: (d) => d.reworks, show: (d) => `${d.reworks} sent back`, min: 1 },
  { label: 'Escalations', val: (d) => d.escalations, show: (d) => `${d.escalations} escalated`, min: 1 },
  { label: 'Late logins', val: (d) => d.late, show: (d) => `${d.late} late day${d.late === 1 ? '' : 's'}`, min: 1 },
  { label: 'Absent', val: (d) => d.absent, show: (d) => `${d.absent} day${d.absent === 1 ? '' : 's'} absent`, min: 1 },
  { label: 'Low time tracked', val: (d) => (d.tracked == null ? 0 : 1 - d.tracked), show: (d) => `${pc(d.tracked)} of office time tracked`, min: 0.4 },
];

export default function TeamPulse() {
  const [per, setPer] = useState<Per>('week');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setData(null); setErr('');
    const [f, t] = range(per);
    capacityApi.performance(f, t).then((r) => setData(r.data)).catch((e) => setErr(e?.response?.data?.error || 'Could not load the team numbers'));
  }, [per]);

  const rows = useMemo(() => (data?.people ?? []).map((p: any) => ({ id: p.id as number, name: p.name as string, d: derive(p) })), [data]);
  const scores = useMemo(() => scoreAll(rows), [rows]);
  const t = rows.reduce((a: any, r: any) => { for (const k of ['opened', 'closed', 'open', 'overdue', 'reworks', 'escalations', 'late', 'absent', 'hours', 'office'] as const) a[k] = (a[k] || 0) + r.d[k]; return a; }, {});

  const tiles = [
    { label: 'Tickets opened', value: t.opened, hint: `${t.closed} closed`, to: '/team-capacity' },
    { label: 'Tickets closed', value: t.closed, hint: `${t.opened - t.closed > 0 ? '+' : ''}${t.opened - t.closed} backlog`, to: '/team-capacity' },
    { label: 'Overdue now', value: t.overdue, hint: `${t.open} open now`, to: '/team-capacity', bad: t.overdue > 0 },
    { label: 'Reworks', value: t.reworks, hint: 'stages sent back', to: '/team-capacity', bad: t.reworks > 0 },
    { label: 'Escalations', value: t.escalations, hint: 'raised in period', to: '/escalations', bad: t.escalations > 0 },
    { label: 'Late logins', value: t.late, hint: `${t.absent} absent day${t.absent === 1 ? '' : 's'}`, to: '/attendance', bad: t.late > 0 },
    { label: 'Hours tracked', value: h(t.hours || 0), hint: `${pc(t.office ? t.hours / t.office : null)} of office time`, to: '/client-hours' },
  ];
  const lagging = CATEGORIES.map((c) => {
    const worst = rows.map((r: any) => ({ r, s: scores.get(r.id)?.cats[c.key] })).filter((x: any) => x.s != null && x.s < 50).sort((a: any, b: any) => a.s - b.s).slice(0, 3);
    return { c, worst };
  });
  const flags = FLAGS.map((f) => ({ f, list: rows.filter((r: any) => f.val(r.d) >= f.min).sort((a: any, b: any) => f.val(b.d) - f.val(a.d)).slice(0, 3) })).filter((x) => x.list.length);

  return (
    <section className="tp card">
      <header className="tp-head">
        <div><h3>Team pulse</h3><span>{data?.people ? `${rows.length} ${rows.length === 1 ? 'person' : 'people'}` : ''}</span></div>
        <div className="tp-per" role="group" aria-label="Period">
          {(Object.keys(PERIODS) as Per[]).map((k) => <button key={k} type="button" className={per === k ? 'on' : ''} aria-pressed={per === k} onClick={() => setPer(k)}>{PERIODS[k]}</button>)}
        </div>
      </header>
      {err ? <p className="tp-msg tp-err" role="alert">{err}</p> : !data ? <p className="tp-msg">Loading…</p> : <>
        <div className="tp-tiles">
          {tiles.map((x) => <Link key={x.label} to={x.to} className={`tp-tile${x.bad ? ' bad' : ''}`}><span>{x.label}</span><b>{x.value}</b><small>{x.hint}</small></Link>)}
        </div>
        <div className="tp-cols">
          <div>
            <h4>Lagging behind</h4>
            <p className="tp-sub">Lowest scores among the team, by area (below 50 of 100).</p>
            {lagging.map(({ c, worst }) => (
              <div key={c.key} className="tp-cat">
                <span className="tp-cat__name" title={c.what}>{c.label}</span>
                {worst.length ? worst.map(({ r, s }: any) => <Link key={r.id} to={PERSON(r.id)} className="tp-chip">{r.name}<i>{s}</i></Link>) : <span className="tp-ok">Everyone on track</span>}
              </div>
            ))}
          </div>
          <div>
            <h4>Needs attention</h4>
            <p className="tp-sub">Who has the most of each problem in this period.</p>
            {!flags.length ? <p className="tp-ok">Nothing to flag.</p> : flags.map(({ f, list }) => (
              <div key={f.label} className="tp-cat">
                <span className="tp-cat__name">{f.label}</span>
                {list.map((r: any) => <Link key={r.id} to={PERSON(r.id)} className="tp-chip" title={f.show(r.d)}>{r.name}<i>{f.show(r.d).split(' ')[0]}</i></Link>)}
              </div>
            ))}
          </div>
        </div>
        <Link to="/team-capacity" className="tp-more">Open Team Capacity for the full picture</Link>
      </>}
    </section>
  );
}

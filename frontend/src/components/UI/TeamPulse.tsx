// Dashboard block for admins and managers: the team's key numbers for a period and who is falling behind where.
// Same figures as Team Capacity (/capacity/performance, already scoped to a manager's pod); every item links to its page.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { capacityApi } from '../../services/api';
import { derive, sum } from './TeamAnalytics';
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
// Opens Team Capacity on that person, the same period, with the matching overview box open
const PERSON = (id: number, per?: string, box?: string) => `/team-capacity?person=${id}${per ? `&period=${per}` : ''}${box ? `&box=${encodeURIComponent(box)}` : ''}`;

// "Who needs attention": one row per problem, worst first, only people who actually have it
type D = ReturnType<typeof derive>;
const FLAGS: { label: string; box: string; val: (d: D) => number; show: (d: D) => string; min: number }[] = [
  { label: 'Overdue tickets', box: 'Tickets opened', val: (d) => d.overdue, show: (d) => `${d.overdue} overdue`, min: 1 },
  { label: 'Reworks', box: 'Reworks', val: (d) => d.reworks, show: (d) => `${d.reworks} sent back`, min: 1 },
  { label: 'Escalations', box: 'Escalations', val: (d) => d.escalations, show: (d) => `${d.escalations} escalated`, min: 1 },
  { label: 'Late logins', box: 'Avg login', val: (d) => d.late, show: (d) => `${d.late} late day${d.late === 1 ? '' : 's'}`, min: 1 },
  { label: 'Absent', box: 'Attendance', val: (d) => d.absent, show: (d) => `${d.absent} day${d.absent === 1 ? '' : 's'} absent`, min: 1 },
  { label: 'Low time tracked', box: 'Hours worked', val: (d) => (d.tracked == null ? 0 : 1 - d.tracked), show: (d) => `${pc(d.tracked)} of office time tracked`, min: 0.4 },
];

export default function TeamPulse() {
  const [per, setPer] = useState<Per>('month');   // same default period as Team Capacity, so the numbers match
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setData(null); setErr('');
    const [f, t] = range(per);
    capacityApi.performance(f, t).then((r) => setData(r.data)).catch((e) => setErr(e?.response?.data?.error || 'Could not load the team numbers'));
  }, [per]);

  const rows = useMemo(() => (data?.people ?? []).map((p: any) => ({ id: p.id as number, name: p.name as string, d: derive(p), overdueIds: (p.keys?.overdue ?? []) as number[] })), [data]);
  const allOverdue = [...new Set(rows.flatMap((r: any) => r.overdueIds))].join(',');
  const t: any = useMemo(() => derive(sum(data?.people ?? [])), [data]);   // shared tickets count once for the team

  const tiles = [
    { label: 'Tickets opened', value: t.opened, hint: `${t.closed} closed · ${t.opened - t.closed > 0 ? '+' : ''}${t.opened - t.closed} backlog`, to: '/team-capacity' },
    { label: 'Overdue now', value: t.overdue, hint: `${t.open} open now`, to: `/tasks?employee=all&ids=${allOverdue}&label=${encodeURIComponent('overdue now (team)')}`, bad: t.overdue > 0 },
    { label: 'Reworks', value: t.reworks, hint: 'stages sent back', to: `/team-capacity?period=${per}`, bad: t.reworks > 0 },
    { label: 'Escalations', value: t.escalations, hint: 'raised in period', to: '/escalations', bad: t.escalations > 0 },
    { label: 'Late logins', value: t.late, hint: `${t.absent} absent day${t.absent === 1 ? '' : 's'}`, to: '/attendance', bad: t.late > 0 },
    { label: 'Hours tracked', value: h(t.hours || 0), hint: `${pc(t.office ? t.hours / t.office : null)} of office time`, to: '/client-hours' },
  ];
  const flags = FLAGS.map((f) => ({ f, list: rows.filter((r: any) => f.val(r.d) >= f.min).sort((a: any, b: any) => f.val(b.d) - f.val(a.d)).slice(0, 3) })).filter((x) => x.list.length);

  return (
    <section className="tp card">
      <header className="tp-head">
        <div><h3>Team pulse</h3><span>{data?.people ? `${rows.length} ${rows.length === 1 ? 'person' : 'people'}` : ''}</span></div>
        <div className="filter-bar" role="group" aria-label="Period">
          {(Object.keys(PERIODS) as Per[]).map((k) => <button key={k} type="button" className={`filter-tab${per === k ? ' active' : ''}`} aria-pressed={per === k} onClick={() => setPer(k)}>{PERIODS[k]}</button>)}
        </div>
      </header>
      {err ? <p className="tp-msg tp-err" role="alert">{err}</p> : !data ? <p className="tp-msg">Loading…</p> : <>
        <div className="tp-tiles">
          {tiles.map((x) => <Link key={x.label} to={x.to} className={`tp-tile${x.bad ? ' bad' : ''}`}><span>{x.label}</span><b>{x.value}</b><small>{x.hint}</small></Link>)}
        </div>
        <div className="tp-cols">
          <div>
            <h4>Needs attention</h4>
            <p className="tp-sub">Who has the most of each problem in this period.</p>
            {!flags.length ? <p className="tp-ok">Nothing to flag.</p> : flags.map(({ f, list }) => (
              <div key={f.label} className="tp-cat">
                <span className="tp-cat__name">{f.label}</span>
                {list.map((r: any) => <Link key={r.id} to={f.label === 'Overdue tickets' ? `/tasks?employee=all&ids=${r.overdueIds.join(',')}&label=${encodeURIComponent(`${r.name}: overdue stages`)}` : PERSON(r.id, per, f.box)} className="tp-chip" title={f.show(r.d)}>{r.name}<i>{f.show(r.d).split(' ')[0]}</i></Link>)}
              </div>
            ))}
          </div>
        </div>
        <Link to="/team-capacity" className="tp-more">Open Team Capacity for the full picture</Link>
      </>}
    </section>
  );
}

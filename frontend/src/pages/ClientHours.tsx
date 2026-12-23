// Client Hours: every tracked minute summed per client and project; open a project to see its tickets and who worked.
import PageIcon from '../components/Layout/PageIcon';
import { useEffect, useMemo, useState } from 'react';
import { RiArrowRightSLine, RiSearchLine, RiTimerLine, RiFolderLine, RiTicket2Line, RiTeamLine } from 'react-icons/ri';
import Layout from '../components/Layout/Layout';
import TaskViewDrawer from '../components/UI/TaskViewDrawer';
import { timeLogsApi } from '../services/api';
import '../css/pages/ClientHours.css';

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const PERIODS: [string, string, () => [string, string]][] = [
  ['month', 'This month', () => { const n = new Date(); return [ymd(new Date(n.getFullYear(), n.getMonth(), 1)), ymd(n)]; }],
  ['last_month', 'Last month', () => { const n = new Date(); return [ymd(new Date(n.getFullYear(), n.getMonth() - 1, 1)), ymd(new Date(n.getFullYear(), n.getMonth(), 0))]; }],
  ['week', 'This week', () => { const n = new Date(); const m = new Date(n); m.setDate(n.getDate() - ((n.getDay() + 6) % 7)); return [ymd(m), ymd(n)]; }],
  ['90d', 'Last 90 days', () => { const n = new Date(); const s = new Date(n); s.setDate(n.getDate() - 89); return [ymd(s), ymd(n)]; }],
  ['year', 'This year', () => { const n = new Date(); return [`${n.getFullYear()}-01-01`, ymd(n)]; }],
  ['custom', 'Custom…', () => { const n = new Date(); return [ymd(new Date(n.getFullYear(), n.getMonth(), 1)), ymd(n)]; }],
];
export const hm = (s: number) => { const m = Math.round(s / 60); const h = Math.floor(m / 60); return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`; };
const STATUS = (s: string) => String(s ?? '').replace(/_/g, ' ');

type P = { project_id: number; project_name: string; status: string; client_id: number | null; client_name: string | null; seconds: number; tickets: number; people: number };

export default function ClientHours() {
  const [period, setPeriod] = useState('month');
  const [custom, setCustom] = useState<[string, string]>(PERIODS[0][2]());
  const [rows, setRows] = useState<P[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [tickets, setTickets] = useState<Record<number, any[] | 'err'>>({});
  const [viewTask, setViewTask] = useState<number | null>(null);
  const [from, to] = period === 'custom' ? custom : PERIODS.find((p) => p[0] === period)![2]();
  const bad = !from || !to || to < from;

  useEffect(() => {
    if (bad) return;
    setRows(null); setErr(''); setOpen(null); setTickets({});
    timeLogsApi.clientHours(from, to).then((r) => setRows(r.data)).catch((e) => setErr(e?.response?.data?.error || 'Could not load the hours'));
  }, [from, to]);

  const toggle = (id: number) => {
    setOpen(open === id ? null : id);
    if (open !== id && !tickets[id]) timeLogsApi.projectHours(id, from, to).then((r) => setTickets((t) => ({ ...t, [id]: r.data }))).catch(() => setTickets((t) => ({ ...t, [id]: 'err' })));
  };

  const groups = useMemo(() => {
    const f = (rows ?? []).filter((r) => !q || `${r.project_name} ${r.client_name ?? ''}`.toLowerCase().includes(q.toLowerCase()));
    const m = new Map<string, { name: string; seconds: number; projects: P[] }>();
    for (const r of f) { const k = r.client_name ?? 'No client'; const g = m.get(k) ?? { name: k, seconds: 0, projects: [] }; g.seconds += r.seconds; g.projects.push(r); m.set(k, g); }
    return [...m.values()].sort((a, b) => b.seconds - a.seconds);
  }, [rows, q]);
  const total = (rows ?? []).reduce((s, r) => s + r.seconds, 0);
  const max = Math.max(1, ...(rows ?? []).map((r) => r.seconds));

  return (
    <Layout>
      <div className="page-wrap ch">
        <div className="ch-head page-head">
          <PageIcon />
          <div><h2 className="page-title">Client Hours</h2><p className="page-subtitle">Every minute tracked on tickets, added up per client and project. Open a project to see its tickets.</p></div>
          <div className="ch-filters">
            <select className="form-input" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {period === 'custom' && <>
              <input type="date" className="form-input" aria-label="From" value={custom[0]} max={custom[1]} onChange={(e) => setCustom([e.target.value, custom[1]])} />
              <span>to</span>
              <input type="date" className="form-input" aria-label="To" value={custom[1]} min={custom[0]} onChange={(e) => setCustom([custom[0], e.target.value])} />
            </>}
            <label className="ch-search"><RiSearchLine aria-hidden /><input placeholder="Search client or project" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search client or project" /></label>
          </div>
        </div>

        {bad ? <p role="alert" className="ch-err">Pick a start date and an end date on or after it.</p> : err ? <p role="alert" className="ch-err">{err}</p> : !rows ? <p className="page-subtitle">Loading…</p> : <>
          <div className="ch-kpis">
            <div className="card"><RiTimerLine aria-hidden /><b>{hm(total)}</b><span>Total tracked</span></div>
            <div className="card"><RiTeamLine aria-hidden /><b>{new Set(rows.map((r) => r.client_name ?? '—')).size}</b><span>Clients</span></div>
            <div className="card"><RiFolderLine aria-hidden /><b>{rows.length}</b><span>Projects worked on</span></div>
            <div className="card"><RiTicket2Line aria-hidden /><b>{rows.reduce((s, r) => s + r.tickets, 0)}</b><span>Tickets with time</span></div>
          </div>

          {!groups.length ? <div className="card ch-empty">{q ? 'Nothing matches your search.' : 'No time was tracked in this period.'}</div> : groups.map((g) => (
            <section key={g.name} className="card ch-client">
              <header><h3>{g.name}</h3><span>{g.projects.length} project{g.projects.length === 1 ? '' : 's'} · <b>{hm(g.seconds)}</b>{total ? ` · ${Math.round((g.seconds / total) * 100)}% of all time` : ''}</span></header>
              {g.projects.map((p) => {
                const t = tickets[p.project_id];
                return (
                  <div key={p.project_id} className={`ch-proj${open === p.project_id ? ' is-open' : ''}`}>
                    <button type="button" className="ch-proj__row" onClick={() => toggle(p.project_id)} aria-expanded={open === p.project_id}>
                      <RiArrowRightSLine className="ch-caret" aria-hidden />
                      <span className="ch-proj__name">{p.project_name}<small>{p.tickets} ticket{p.tickets === 1 ? '' : 's'} · {p.people} {p.people === 1 ? 'person' : 'people'}{p.status && p.status !== 'active' ? ` · ${STATUS(p.status)}` : ''}</small></span>
                      <span className="ch-bar"><span style={{ width: `${(p.seconds / max) * 100}%` }} /></span>
                      <b className="ch-hrs">{hm(p.seconds)}</b>
                    </button>
                    {open === p.project_id && (
                      <div className="ch-tickets">
                        {!t ? <p className="page-subtitle">Loading tickets…</p> : t === 'err' ? <p className="ch-err">Could not load the tickets.</p> : !t.length ? <p className="page-subtitle">No tickets.</p> : (
                          <table>
                            <thead><tr><th>Ticket</th><th>Status</th><th>Who worked</th><th className="r">Hours</th></tr></thead>
                            <tbody>{t.map((x) => (
                              <tr key={x.task_id}>
                                <td><button type="button" className="ch-link" onClick={() => setViewTask(x.task_id)}>{x.title}</button>{x.running && <span className="ch-live">Timer running</span>}</td>
                                <td className="ch-status">{STATUS(x.status)}</td>
                                <td className="ch-people">{x.people.map((pp: any) => `${pp.name} ${hm(pp.seconds)}`).join(' · ')}</td>
                                <td className="r"><b>{hm(x.seconds)}</b></td>
                              </tr>))}</tbody>
                            <tfoot><tr><td colSpan={3}>Total</td><td className="r"><b>{hm(t.reduce((s, x) => s + x.seconds, 0))}</b></td></tr></tfoot>
                          </table>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          ))}
        </>}
        {viewTask && <TaskViewDrawer taskId={viewTask} onClose={() => setViewTask(null)} />}
      </div>
    </Layout>
  );
}

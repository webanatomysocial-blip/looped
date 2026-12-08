// Escalations the WhatsApp bot raised against employees. They are confirmed as soon as they are raised and count against
// the employee; an admin can revoke one (with a reason) or restore a revoked one. Managers see their pod's, read-only.
import { useEffect, useState } from 'react';
import Layout from '../../components/Layout/Layout';
import '../../css/admin/UserManagement.css';
import { escalationsApi } from '../../services/api';
import TaskViewDrawer from '../../components/UI/TaskViewDrawer';
import { ask, notify } from '../../components/UI/dialogs';
import { useAuth } from '../../contexts/AuthContext';

const when = (v: any) => { const d = /^\d+$/.test(String(v)) ? new Date(Number(v)) : new Date(String(v).includes('T') || String(v).endsWith('Z') ? v : String(v).replace(' ', 'T') + 'Z'); const p = (n: number) => String(n).padStart(2, '0'); return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const STATUS: Record<string, [string, string]> = { pending: ['Confirmed', '#b52028'], confirmed: ['Confirmed', '#b52028'], rejected: ['Revoked', '#64748b'] };
const KIND: Record<string, string> = { acceptance: 'Not accepted in time', delayed: 'Overdue work' };

export default function Escalations() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  // All escalations load once; every filter works on them in the page
  const [tab, setTab] = useState<'confirmed' | 'rejected' | ''>('confirmed');
  const [rows, setRows] = useState<any[] | null>(null);
  const [who, setWho] = useState<number | 'all'>('all');
  const [pod, setPod] = useState('all');
  const [kind, setKind] = useState('all');
  const [period, setPeriod] = useState<'all' | 'week' | 'month' | '30'>('all');
  const [busy, setBusy] = useState<number | null>(null);
  const [openTask, setOpenTask] = useState<number | null>(null);
  const load = () => {
    escalationsApi.list().then((r) => setRows(r.data)).catch(() => setRows([]));
  };
  useEffect(() => { load(); }, []);

  const review = async (r: any, decision: 'confirm' | 'reject') => {
    const note = decision === 'reject'
      ? await ask({ title: `Revoke this escalation for ${r.user_name}?`, text: 'It will no longer count against them. Say why, for the record.', input: { placeholder: 'Reason (required)', required: true, multiline: true }, confirm: 'Revoke', danger: true })
      : await ask({ title: `Restore this escalation for ${r.user_name}?`, text: 'It will count against them again.', confirm: 'Restore' });
    if (note === null) return;
    setBusy(r.id);
    try { await escalationsApi.review(r.id, decision, note || undefined); notify(decision === 'reject' ? 'Escalation revoked' : 'Escalation restored', 'good'); load(); }
    catch (e: any) { notify(e?.response?.data?.error || 'Could not save this', 'bad'); }
    finally { setBusy(null); }
  };

  const podKey = (v: any) => String(v ?? '').toLowerCase().replace(/\s+/g, '');
  const since = (() => {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    if (period === 'week') { d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); }   // Monday
    if (period === 'month') { d.setDate(1); return d.getTime(); }
    if (period === '30') return d.getTime() - 29 * 86_400_000;
    return 0;
  })();
  const created = (r: any) => { const v = r.created_at; const d = /^\d+$/.test(String(v)) ? new Date(Number(v)) : new Date(String(v).includes('T') || String(v).endsWith('Z') ? v : String(v).replace(' ', 'T') + 'Z'); return d.getTime(); };
  const statusOf = (r: any) => (r.status === 'rejected' ? 'rejected' : 'confirmed');
  const all = rows ?? [];
  const pods = [...new Set(all.map((r) => podKey(r.user_pod)).filter(Boolean))].sort();
  // Everything but the status tab: the tabs count from this
  const base = all.filter((r) => (pod === 'all' || podKey(r.user_pod) === pod) && (who === 'all' || Number(r.user_id) === who)
    && (kind === 'all' || r.kind === kind) && (!since || created(r) >= since));
  const people = [...new Map(all.filter((r) => pod === 'all' || podKey(r.user_pod) === pod).map((r) => [Number(r.user_id), String(r.user_name)] as [number, string])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const shown = base.filter((r) => !tab || statusOf(r) === tab);
  const count = (k: string) => base.filter((r) => !k || statusOf(r) === k).length;
  const filtered = pod !== 'all' || who !== 'all' || kind !== 'all' || period !== 'all';
  const pick = (label: string, value: string, onChange: (v: string) => void, options: [string, string][], width = 170) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={{ fontSize: 10, color: 'var(--ink-muted)', fontWeight: 600, paddingLeft: 2 }}>{label}</span>
      <select className="form-input" aria-label={label} style={{ width, fontSize: 12, padding: '7px 12px' }} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top">
          <div>
            <h2 className="page-title">Escalations</h2>
            <p className="page-subtitle">Raised by the WhatsApp bot when work was not accepted in time or stayed overdue. Each one is confirmed straight away and counts against the employee.{isAdmin ? ' Revoke any that were not their fault.' : ' Only an admin can revoke one.'}</p>
          </div>
        </div>

        <div className="filter-bar" style={{ marginTop: 12 }}>
          {([['confirmed', 'Confirmed'], ['rejected', 'Revoked'], ['', 'All']] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={`filter-tab${tab === k ? ' active' : ''}`}>
              {label}<span className="filter-tab__count">{count(k)}</span>
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, flexWrap: 'wrap', margin: '10px 0 16px' }}>
          {pods.length > 1 && pick('Pod', pod, (v) => { setPod(v); setWho('all'); }, [['all', 'All pods'], ...pods.map((p) => [p, p.replace(/^pod/, 'Pod ')] as [string, string])], 130)}
          {pick('Employee', String(who), (v) => setWho(v === 'all' ? 'all' : Number(v)), [['all', 'All employees'], ...people.map(([id, n]) => [String(id), n] as [string, string])])}
          {pick('Type', kind, setKind, [['all', 'All types'], ['acceptance', 'Not accepted in time'], ['delayed', 'Overdue work']])}
          {pick('Raised', period, (v) => setPeriod(v as any), [['all', 'Any time'], ['week', 'This week'], ['month', 'This month'], ['30', 'Last 30 days']], 140)}
          {filtered && <button type="button" className="btn-secondary" style={{ fontSize: 12, padding: '7px 12px' }} onClick={() => { setPod('all'); setWho('all'); setKind('all'); setPeriod('all'); }}>Clear filters</button>}
        </div>

        {rows === null ? <p className="page-subtitle">Loading…</p> : shown.length === 0 ? <p className="page-subtitle">{all.length ? 'No escalations match these filters.' : 'No escalations yet.'}</p> : (
          <div className="audit-list">
            {shown.map((r) => (
              <div key={r.id} className="audit-row">
                <div className="audit-head" style={{ flexWrap: 'wrap' }}>
                  <span className="audit-tag" style={{ color: STATUS[r.status]?.[1], background: `${STATUS[r.status]?.[1]}18` }}>{STATUS[r.status]?.[0] ?? r.status}</span>
                  <b>{r.user_name}</b>
                  <span>· {KIND[r.kind] ?? r.kind}</span>
                  <span className="audit-meta">{when(r.created_at)}</span>
                </div>
                <div className="audit-line">
                  {r.task_id ? <button type="button" onClick={() => setOpenTask(Number(r.task_id))} title="Open the ticket" style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: '#1a5fa0', textDecoration: 'underline', cursor: 'pointer' }}>{r.task_title || `Ticket #${r.task_id}`}</button> : null}
                  {r.task_id ? ' · ' : null}{r.reason}
                </div>
                {r.status !== 'pending' && <div className="audit-line">{r.status === 'confirmed' ? (r.reviewed_by_name === 'Automatic' ? 'Confirmed automatically' : 'Restored') : 'Revoked'}{r.reviewed_by_name && r.reviewed_by_name !== 'Automatic' ? ` by ${r.reviewed_by_name}` : ''}{r.reviewed_at ? ` · ${when(r.reviewed_at)}` : ''}{r.review_note ? ` · “${r.review_note}”` : ''}</div>}
                <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                  {r.task_id ? <button type="button" className="btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => setOpenTask(Number(r.task_id))}>Open ticket</button> : null}
                  {isAdmin && r.status === 'rejected' && <button type="button" disabled={busy === r.id} className="btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => review(r, 'confirm')}>Restore</button>}
                  {isAdmin && r.status !== 'rejected' && Number(r.user_id) !== user?.id && <button type="button" disabled={busy === r.id} className="btn-secondary" style={{ fontSize: 12, padding: '4px 10px', color: '#b52028' }} onClick={() => review(r, 'reject')}>Revoke</button>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {openTask != null && <TaskViewDrawer taskId={openTask} onClose={() => setOpenTask(null)} onChanged={load} />}
    </Layout>
  );
}

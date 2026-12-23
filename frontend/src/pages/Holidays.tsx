// Holidays (ported from HRMS Holidays): every staff member sees the list; admins and managers add, edit and delete
// holidays and mark weekends worked as working days.
import PageIcon from '../components/Layout/PageIcon';
import { fmtDate } from '../utils/date';
import { useEffect, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { notify, confirmBox } from '../components/UI/dialogs';
import { useAuth } from '../contexts/AuthContext';
import { hrMastersApi } from '../services/api';
import '../css/admin/UserManagement.css';
import '../css/pages/Hr.css';
import { CalendarDays, Flag, Building2, Sparkles, Pencil, Trash2, Briefcase } from 'lucide-react';

interface Holiday { id: number; name: string; date: string; type: 'public' | 'company' | 'optional'; description: string | null }
interface Override { id: number; date: string; reason: string | null }
const TYPE_LABEL: Record<Holiday['type'], string> = { public: 'Public', company: 'Company', optional: 'Optional' };
const TYPE_COLOUR: Record<Holiday['type'], string> = { public: 'var(--green)', company: 'var(--orange)', optional: 'var(--blue)' };
const tint = (c: string, p = 14) => `color-mix(in srgb, ${c} ${p}%, transparent)`;
const daysAway = (d: string) => Math.round((Date.parse(d + 'T00:00:00') - Date.parse(today() + 'T00:00:00')) / 86400000);
const long = (d: string, weekday = false) => `${weekday ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' }) + ', ' : ''}${fmtDate(d)}`;
const errText = (e: any, d: string) => e?.response?.data?.error || d;
const today = () => new Date().toISOString().slice(0, 10);

export default function Holidays() {
  const { user } = useAuth();
  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const [holidays, setHolidays] = useState<Holiday[] | null>(null);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [editing, setEditing] = useState<Partial<Holiday> | null>(null);
  const [wd, setWd] = useState({ date: '', reason: '' });
  const [busy, setBusy] = useState(false);

  const load = () => {
    hrMastersApi.holidays().then((r) => setHolidays(r.data)).catch((e) => { setHolidays([]); notify(errText(e, 'Could not load holidays'), 'bad'); });
    if (canManage) hrMastersApi.workingDays().then((r) => setOverrides(r.data)).catch(() => setOverrides([]));
  };
  useEffect(load, [canManage]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); notify(ok, 'good'); load(); return true; }
    catch (e) { notify(errText(e, 'Could not save'), 'bad'); return false; }
    finally { setBusy(false); }
  };
  const save = async () => {
    const h = editing!; const body = { name: h.name, date: h.date, type: h.type ?? 'public', description: h.description ?? '' };
    if (await run(() => (h.id ? hrMastersApi.updateHoliday(h.id, body) : hrMastersApi.createHoliday(body)), 'Holiday saved')) setEditing(null);
  };
  const remove = async (h: Holiday) => { if (await confirmBox(`Delete the holiday "${h.name}"?`)) run(() => hrMastersApi.deleteHoliday(h.id), 'Holiday deleted'); };
  const addWd = async () => { if (await run(() => hrMastersApi.addWorkingDay(wd.date, wd.reason), 'Working day saved')) setWd({ date: '', reason: '' }); };
  const removeWd = async (o: Override) => {
    if (await confirmBox(`Remove the working-day override for ${fmtDate(o.date)}? It will count as a normal weekend again.`)) run(() => hrMastersApi.deleteWorkingDay(o.id), 'Override removed');
  };

  const list = holidays ?? [];
  const upcoming = list.filter((h) => h.date >= today());
  const Type = ({ t }: { t: Holiday['type'] }) => <span className="hr-tag" style={{ background: tint(TYPE_COLOUR[t] ?? 'var(--ink-muted)'), color: TYPE_COLOUR[t] ?? 'var(--ink-muted)' }}>{TYPE_LABEL[t] ?? t}</span>;

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top page-head">
          <PageIcon />
          <div>
            <h1 className="page-title">Holidays</h1>
            <p className="page-subtitle">{list.filter((h) => h.type === 'public').length} public · {list.filter((h) => h.type === 'company').length} company · {upcoming.length} upcoming</p>
          </div>
          {canManage && <button className="btn-primary" onClick={() => setEditing({ type: 'public', date: today() })}>Add holiday</button>}
        </div>

        <div className="hr-stats">
          {[
            { icon: <CalendarDays size={22} />, c: 'var(--blue)', v: list.length, l: 'Total holidays' },
            { icon: <Flag size={22} />, c: 'var(--green)', v: list.filter((h) => h.type === 'public').length, l: 'Public holidays' },
            { icon: <Building2 size={22} />, c: 'var(--orange)', v: list.filter((h) => h.type === 'company').length, l: 'Company holidays' },
            { icon: <Sparkles size={22} />, c: 'var(--purple)', v: upcoming.length, l: 'Upcoming' },
          ].map((x) => (
            <div key={x.l} className="card hr-stat">
              <div className="hr-stat__icon" style={{ background: tint(x.c), color: x.c }}>{x.icon}</div>
              <div className="hr-stat__value">{holidays === null ? '—' : x.v}</div>
              <div className="hr-stat__label">{x.l}</div>
            </div>
          ))}
        </div>

        {holidays === null ? <p className="hr-empty is-loading">Loading…</p> : (
          <>
            <section className="card hr-section">
              <div className="hr-section__head"><h3><Sparkles size={18} /> Upcoming holidays ({upcoming.length})</h3></div>
              {upcoming.length ? (
                <div className="hr-cards">
                  {upcoming.map((h) => {
                    const n = daysAway(h.date);
                    return (
                      <div key={h.id} className="hr-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <Type t={h.type} />
                          {canManage && <span style={{ display: 'flex', gap: 6 }}>
                            <button className="btn-secondary" aria-label="Edit" title="Edit" onClick={() => setEditing(h)}><Pencil size={14} /></button>
                            <button className="btn-secondary" aria-label="Delete" title="Delete" onClick={() => remove(h)}><Trash2 size={14} /></button>
                          </span>}
                        </div>
                        <div className="hr-item__title" style={{ fontSize: 17 }}>{h.name}</div>
                        <div className="hr-item__meta">{long(h.date, true)}</div>
                        {h.description && <p className="hr-item__meta" style={{ margin: '8px 0 0' }}>{h.description}</p>}
                        <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--sand-border)', fontSize: 12, fontWeight: 700, color: 'var(--blue)' }}>
                          {n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <p className="hr-empty">There are no upcoming holidays listed.</p>}
            </section>

            <section className="card hr-section">
              <div className="hr-section__head"><h3><CalendarDays size={18} /> All holidays</h3></div>
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead><tr><th>Date</th><th>Holiday</th><th>Type</th><th>Description</th>{canManage && <th />}</tr></thead>
                  <tbody>
                    {list.map((h) => (
                      <tr key={h.id} style={h.date < today() ? { opacity: 0.6 } : undefined}>
                        <td>{long(h.date)}</td><td><strong>{h.name}</strong></td><td><Type t={h.type} /></td><td>{h.description || '—'}</td>
                        {canManage && <td style={{ whiteSpace: 'nowrap' }}>
                          <button className="btn-secondary" aria-label="Edit" title="Edit" onClick={() => setEditing(h)}><Pencil size={14} /></button>{' '}
                          <button className="btn-secondary" aria-label="Delete" title="Delete" onClick={() => remove(h)}><Trash2 size={14} /></button>
                        </td>}
                      </tr>
                    ))}
                    {!list.length && <tr><td colSpan={5} className="hr-empty">No holidays yet.</td></tr>}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}

        {canManage && (
          <section className="card hr-section">
            <div className="hr-section__head"><h3><Briefcase size={18} /> Working day overrides</h3></div>
            <p className="hr-item__meta" style={{ margin: '0 0 12px' }}>A weekend that was worked as a normal day, for example when a holiday was given on another day in exchange.</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '0 0 16px' }}>
              <input className="form-input" style={{ flex: '1 1 160px' }} type="date" value={wd.date} onChange={(e) => setWd({ ...wd, date: e.target.value })} aria-label="Date" />
              <input className="form-input" style={{ flex: '2 1 220px' }} placeholder="Reason (optional)" value={wd.reason} onChange={(e) => setWd({ ...wd, reason: e.target.value })} aria-label="Reason" />
              <button className="btn-primary" disabled={busy || !wd.date} onClick={addWd}>Mark as working day</button>
            </div>
            {overrides.length ? (
              <div className="hr-list">
                {overrides.map((o) => (
                  <div key={o.id} className="hr-item">
                    <div><div className="hr-item__title" style={{ margin: 0 }}>{long(o.date, true)}</div><div className="hr-item__meta">{o.reason || 'No reason given'}</div></div>
                    <button className="btn-secondary" onClick={() => removeWd(o)}>Remove</button>
                  </div>
                ))}
              </div>
            ) : <p className="hr-empty">No working-day overrides set.</p>}
          </section>
        )}
      </div>

      {editing && (
        <Modal title={editing.id ? 'Edit holiday' : 'Add holiday'} onClose={() => setEditing(null)} dismissible={false}>
          <label className="form-label">Name *<input className="form-input" value={editing.name ?? ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
          <label className="form-label">Date *<input className="form-input" type="date" value={editing.date ?? ''} onChange={(e) => setEditing({ ...editing, date: e.target.value })} /></label>
          <label className="form-label">Type
            <select className="form-input" value={editing.type ?? 'public'} onChange={(e) => setEditing({ ...editing, type: e.target.value as Holiday['type'] })}>
              <option value="public">Public holiday</option><option value="company">Company holiday</option><option value="optional">Optional holiday</option>
            </select></label>
          <label className="form-label">Description<textarea className="form-input" value={editing.description ?? ''} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
            <button className="btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn-primary" disabled={busy || !editing.name?.trim() || !editing.date} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </Modal>
      )}
    </Layout>
  );
}

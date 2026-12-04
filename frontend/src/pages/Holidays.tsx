// Holidays (ported from HRMS Holidays): every staff member sees the list; admins and managers add, edit and delete
// holidays and mark weekends worked as working days.
import { useEffect, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { notify } from '../components/UI/dialogs';
import { useAuth } from '../contexts/AuthContext';
import { hrMastersApi } from '../services/api';
import '../css/admin/UserManagement.css';

interface Holiday { id: number; name: string; date: string; type: 'public' | 'company' | 'optional'; description: string | null }
interface Override { id: number; date: string; reason: string | null }
const TYPE_LABEL: Record<Holiday['type'], string> = { public: 'Public', company: 'Company', optional: 'Optional' };
const TYPE_COLOUR: Record<Holiday['type'], string> = { public: '#15803d', company: '#b45309', optional: '#0e7490' };
const long = (d: string, weekday = false) => new Date(d + 'T00:00:00').toLocaleDateString(undefined, { ...(weekday ? { weekday: 'long' } : {}), year: 'numeric', month: 'short', day: 'numeric' });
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
  const remove = (h: Holiday) => { if (window.confirm(`Delete the holiday "${h.name}"?`)) run(() => hrMastersApi.deleteHoliday(h.id), 'Holiday deleted'); };
  const addWd = async () => { if (await run(() => hrMastersApi.addWorkingDay(wd.date, wd.reason), 'Working day saved')) setWd({ date: '', reason: '' }); };
  const removeWd = (o: Override) => {
    if (window.confirm(`Remove the working-day override for ${o.date}? It will count as a normal weekend again.`)) run(() => hrMastersApi.deleteWorkingDay(o.id), 'Override removed');
  };

  const list = holidays ?? [];
  const upcoming = list.filter((h) => h.date >= today());
  const Type = ({ t }: { t: Holiday['type'] }) => <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: '#fff', background: TYPE_COLOUR[t] ?? '#64748b' }}>{TYPE_LABEL[t] ?? t}</span>;

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top">
          <div>
            <h1 className="page-title">Holidays</h1>
            <p className="page-subtitle">{list.filter((h) => h.type === 'public').length} public · {list.filter((h) => h.type === 'company').length} company · {upcoming.length} upcoming</p>
          </div>
          {canManage && <button className="btn-primary" onClick={() => setEditing({ type: 'public', date: today() })}>Add holiday</button>}
        </div>

        {holidays === null ? <p className="page-subtitle">Loading…</p> : (
          <>
            <h3 style={{ margin: '16px 0 8px' }}>Upcoming ({upcoming.length})</h3>
            {upcoming.length ? (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
                {upcoming.map((h) => (
                  <li key={h.id} className="card" style={{ padding: 12 }}>
                    <strong>{h.name}</strong> <Type t={h.type} /><br /><small>{long(h.date, true)}</small>
                    {h.description && <p style={{ margin: '6px 0 0', fontSize: 13 }}>{h.description}</p>}
                  </li>
                ))}
              </ul>
            ) : <p className="page-subtitle">There are no upcoming holidays listed.</p>}

            <h3 style={{ margin: '20px 0 8px' }}>All holidays</h3>
            <table className="data-table">
              <thead><tr><th>Date</th><th>Holiday</th><th>Type</th><th>Description</th>{canManage && <th />}</tr></thead>
              <tbody>
                {list.map((h) => (
                  <tr key={h.id}>
                    <td>{long(h.date)}</td><td>{h.name}</td><td><Type t={h.type} /></td><td>{h.description || '—'}</td>
                    {canManage && <td style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn-secondary" onClick={() => setEditing(h)}>Edit</button>{' '}
                      <button className="btn-secondary" onClick={() => remove(h)}>Delete</button>
                    </td>}
                  </tr>
                ))}
                {!list.length && <tr><td colSpan={5} className="page-subtitle">No holidays yet.</td></tr>}
              </tbody>
            </table>
          </>
        )}

        {canManage && (
          <section style={{ marginTop: 24 }}>
            <h3 style={{ margin: '0 0 4px' }}>Working day overrides</h3>
            <p className="page-subtitle">A weekend that was worked as a normal day, for example when a holiday was given on another day in exchange.</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '8px 0' }}>
              <input className="form-input" type="date" value={wd.date} onChange={(e) => setWd({ ...wd, date: e.target.value })} aria-label="Date" />
              <input className="form-input" placeholder="Reason (optional)" value={wd.reason} onChange={(e) => setWd({ ...wd, reason: e.target.value })} aria-label="Reason" />
              <button className="btn-primary" disabled={busy || !wd.date} onClick={addWd}>Mark as working day</button>
            </div>
            {overrides.length ? (
              <table className="data-table">
                <thead><tr><th>Date</th><th>Reason</th><th /></tr></thead>
                <tbody>{overrides.map((o) => (
                  <tr key={o.id}><td>{long(o.date, true)}</td><td>{o.reason || '—'}</td><td><button className="btn-secondary" onClick={() => removeWd(o)}>Remove</button></td></tr>
                ))}</tbody>
              </table>
            ) : <p className="page-subtitle">No working-day overrides set.</p>}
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

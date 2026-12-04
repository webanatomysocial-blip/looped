// HR details of one Loop user (job, personal, statutory and bank fields brought over from HRMS), opened from Users.
import { useEffect, useState } from 'react';
import Modal from '../UI/Modal';
import { notify } from '../UI/dialogs';
import { EMPLOYEE_FIELD_GROUPS } from './MyEmployeeDetails';
import { employeesApi, usersApi } from '../../services/api';

const day = (v: any) => (v ? String(v).slice(0, 10) : '');

export default function HrDetailsModal({ user, onClose }: { user: { id: number; name: string }; onClose: () => void }) {
  const [form, setForm] = useState<Record<string, any> | null>(null);
  const [managers, setManagers] = useState<{ id: number; name: string; role: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setForm((f) => ({ ...f!, [k]: v }));

  useEffect(() => {
    employeesApi.get(user.id).then((r) => {
      const e = r.data;
      setForm({ ...Object.fromEntries(EMPLOYEE_FIELD_GROUPS.flatMap((g) => g.fields.map(([k, , t]) => [k, t === 'date' ? day(e[k]) : e[k] ?? '']))),
        hr_manager_id: e.hr_manager_id ?? '', bank_details_verified: !!e.bank_details_verified });
    }).catch((err) => { notify(err?.response?.data?.error || 'Could not load HR details', 'bad'); onClose(); });
    usersApi.list().then((r) => setManagers(r.data.filter((u: any) => (u.role === 'admin' || u.role === 'manager') && u.id !== user.id))).catch(() => {});
  }, [user.id]);

  const save = async () => {
    setBusy(true);
    try { await employeesApi.update(user.id, form!); notify('HR details saved', 'good'); onClose(); }
    catch (e: any) { notify(e?.response?.data?.error || 'Could not save', 'bad'); }
    finally { setBusy(false); }
  };

  return (
    <Modal title={`HR details: ${user.name}`} onClose={onClose} size="lg" dismissible={false}>
      {!form ? <p className="page-subtitle">Loading…</p> : (
        <>
          <label className="form-label">Reporting manager
            <select className="form-input" value={form.hr_manager_id ?? ''} onChange={(e) => set('hr_manager_id', e.target.value ? Number(e.target.value) : null)}>
              <option value="">None</option>
              {managers.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.role})</option>)}
            </select></label>
          {EMPLOYEE_FIELD_GROUPS.map((g) => (
            <fieldset key={g.title} style={{ border: 0, padding: 0, margin: '14px 0 0' }}>
              <legend style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>{g.title}</legend>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
                {g.fields.map(([k, label, t]) => (
                  <label key={k} className="form-label">{label}
                    {t === 'textarea' ? <textarea className="form-input" value={form[k] ?? ''} onChange={(e) => set(k, e.target.value)} />
                      : <input className="form-input" type={t} value={form[k] ?? ''} onChange={(e) => set(k, e.target.value)} />}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 12 }}>
            <input type="checkbox" checked={!!form.bank_details_verified} onChange={(e) => set('bank_details_verified', e.target.checked)} /> Bank details verified
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
            <button className="btn-secondary" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </>
      )}
    </Modal>
  );
}

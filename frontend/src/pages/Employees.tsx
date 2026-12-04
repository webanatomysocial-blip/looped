// Employees directory (ported from HRMS EmployeeList / AddEmployee). Everyone on staff sees the active directory;
// admins and managers see former employees and edit HR profiles; only admins deactivate or reactivate.
import { useEffect, useMemo, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { notify } from '../components/UI/dialogs';
import { EMPLOYEE_FIELD_GROUPS } from '../components/Employees/MyEmployeeDetails';
import { useAuth } from '../contexts/AuthContext';
import { employeesApi, usersApi } from '../services/api';
import '../css/admin/UserManagement.css';

type Emp = Record<string, any> & { id: number; name: string; email: string; role: string; active: boolean };
const errText = (e: any, d: string) => e?.response?.data?.error || d;
const day = (v: any) => (v ? String(v).slice(0, 10) : '');

export default function Employees() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin', canManage = isAdmin || user?.role === 'manager';
  const [status, setStatus] = useState<'active' | 'inactive'>('active');
  const [rows, setRows] = useState<Emp[] | null>(null);
  const [managers, setManagers] = useState<Emp[]>([]);
  const [search, setSearch] = useState(''); const [dept, setDept] = useState(''); const [role, setRole] = useState('');
  const [editing, setEditing] = useState<Emp | 'new' | null>(null);
  const [form, setForm] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);

  const load = () => employeesApi.list(status).then((r) => setRows(r.data)).catch((e) => { setRows([]); notify(errText(e, 'Could not load employees'), 'bad'); });
  useEffect(() => { setRows(null); load(); }, [status]);
  useEffect(() => { employeesApi.list('active').then((r) => setManagers(r.data.filter((e: Emp) => e.role === 'admin' || e.role === 'manager'))).catch(() => {}); }, []);

  const departments = useMemo(() => [...new Set((rows ?? []).map((e) => e.department).filter(Boolean))].sort(), [rows]);
  const s = search.toLowerCase();
  const shown = (rows ?? []).filter((e) => (!s || [e.name, e.email, e.designation].some((v) => v && String(v).toLowerCase().includes(s)))
    && (!dept || e.department === dept) && (!role || e.role === role));

  const open = (e: Emp | 'new') => {
    setEditing(e);
    setForm(e === 'new' ? { role: 'employee', joining_date: new Date().toISOString().slice(0, 10), hr_manager_id: user?.role === 'manager' ? user.id : '' }
      : { ...Object.fromEntries(EMPLOYEE_FIELD_GROUPS.flatMap((g) => g.fields.map(([k, , t]) => [k, t === 'date' ? day(e[k]) : e[k] ?? '']))),
          hr_manager_id: e.hr_manager_id ?? '', bank_details_verified: !!e.bank_details_verified });
  };
  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    setBusy(true);
    try {
      let id = editing === 'new' ? 0 : (editing as Emp).id;
      const profile = Object.fromEntries(Object.entries(form).filter(([k]) => !['name', 'email', 'password', 'role'].includes(k)));
      if (editing === 'new') {
        if (!form.name?.trim() || !form.email?.trim() || !form.password) { notify('Full name, email and password are required', 'bad'); return; }
        const r = await usersApi.create({ name: form.name.trim(), email: form.email.trim(), password: form.password, role: form.role });
        id = r.data.id;
      }
      await employeesApi.update(id, profile);
      notify('Saved', 'good'); setEditing(null); load();
    } catch (e) { notify(errText(e, 'Could not save'), 'bad'); } finally { setBusy(false); }
  };
  const toggleActive = async (e: Emp) => {
    if (!window.confirm(e.active ? `Deactivate ${e.name}? They are signed out and can't log in; their history is kept.` : `Reactivate ${e.name}?`)) return;
    try { await (e.active ? usersApi.deactivate(e.id) : usersApi.reactivate(e.id)); load(); }
    catch (err) { notify(errText(err, 'Could not change status'), 'bad'); }
  };
  // Loop's rule: managers manage employees only
  const canEdit = (e: Emp) => e.role !== 'hr_placeholder' && (isAdmin || (user?.role === 'manager' && e.role === 'employee'));

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top">
          <div><h1 className="page-title">Employees</h1><p className="page-subtitle">{shown.length} {status === 'inactive' ? 'former employees' : 'employees'}</p></div>
          {canManage && <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn-secondary" onClick={() => setStatus(status === 'active' ? 'inactive' : 'active')}>{status === 'active' ? 'Former employees' : 'Active employees'}</button>
            {status === 'active' && <button className="btn-primary" onClick={() => open('new')}>Add employee</button>}
          </div>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '12px 0' }}>
          <input className="form-input" placeholder="Search by name, email or position" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
          <select className="form-input" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department"><option value="">All departments</option>{departments.map((d) => <option key={d}>{d}</option>)}</select>
          <select className="form-input" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role"><option value="">All roles</option><option value="admin">Admin</option><option value="manager">Manager</option><option value="employee">Employee</option></select>
        </div>
        {rows === null ? <p className="page-subtitle">Loading…</p> : (
          <table className="data-table">
            <thead><tr><th>Employee</th><th>Employee ID</th><th>Department</th><th>Position</th><th>Manager</th><th>Role</th><th>Joining date</th>{canManage && <th />}</tr></thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id}>
                  <td><strong>{e.name}</strong><br /><small>{e.email}</small></td>
                  <td>{e.employee_code || '—'}</td><td>{e.department || '—'}</td><td>{e.designation || '—'}</td>
                  <td>{e.manager_name || '—'}</td><td>{e.role === 'hr_placeholder' ? 'former (HRMS)' : e.role}</td><td>{day(e.joining_date) || '—'}</td>
                  {canManage && <td style={{ whiteSpace: 'nowrap' }}>
                    {canEdit(e) && <button className="btn-secondary" onClick={() => open(e)}>Edit</button>}{' '}
                    {isAdmin && e.role !== 'hr_placeholder' && e.id !== user?.id && <button className="btn-secondary" onClick={() => toggleActive(e)}>{e.active ? 'Deactivate' : 'Reactivate'}</button>}
                  </td>}
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={8} className="page-subtitle">No employees found.</td></tr>}
            </tbody>
          </table>
        )}
      </div>

      {editing && (
        <Modal title={editing === 'new' ? 'Add employee' : `Edit ${editing.name}`} onClose={() => setEditing(null)} size="lg" dismissible={false}>
          {editing === 'new' && <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10, marginBottom: 14 }}>
            <label className="form-label">Full name *<input className="form-input" value={form.name ?? ''} onChange={(e) => set('name', e.target.value)} /></label>
            <label className="form-label">Email *<input className="form-input" type="email" value={form.email ?? ''} onChange={(e) => set('email', e.target.value)} /></label>
            <label className="form-label">Role<select className="form-input" value={form.role} onChange={(e) => set('role', e.target.value)}>
              <option value="employee">Employee</option>{isAdmin && <><option value="manager">Manager</option><option value="admin">Admin</option></>}</select></label>
            <label className="form-label">Password *<input className="form-input" type="text" autoComplete="new-password" value={form.password ?? ''} onChange={(e) => set('password', e.target.value)} /></label>
          </div>}
          <label className="form-label">Reporting manager
            <select className="form-input" value={form.hr_manager_id ?? ''} onChange={(e) => set('hr_manager_id', e.target.value ? Number(e.target.value) : null)}>
              <option value="">None</option>
              {managers.filter((m) => editing === 'new' || m.id !== editing.id).map((m) => <option key={m.id} value={m.id}>{m.name} ({m.role})</option>)}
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
            <button className="btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </Modal>
      )}
    </Layout>
  );
}

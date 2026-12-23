// Your own HR profile. You correct your personal, statutory and bank details; job details are HR's (admins edit all).
import { useEffect, useState } from 'react';
import { Briefcase, Landmark, Pencil, User } from 'lucide-react';
import { employeesApi } from '../../services/api';
import { fmtDate } from '../../utils/date';
import { notify } from '../UI/dialogs';

// Field groups shared with the Employees page: [key, label, input type]
export const EMPLOYEE_FIELD_GROUPS: { title: string; fields: [string, string, 'text' | 'date' | 'textarea'][] }[] = [
  { title: 'Job', fields: [['employee_code', 'Employee ID', 'text'], ['department', 'Department', 'text'], ['designation', 'Position', 'text'],
    ['grade', 'Grade', 'text'], ['joining_date', 'Joining date', 'date'], ['work_location', 'Work location', 'text']] },
  { title: 'Personal', fields: [['phone', 'Phone', 'text'], ['dob', 'Date of birth', 'date'], ['address', 'Address', 'textarea'],
    ['emergency_contact_name', 'Emergency contact', 'text'], ['emergency_contact_relation', 'Relation', 'text'], ['emergency_contact_phone', 'Emergency phone', 'text']] },
  { title: 'Statutory and bank', fields: [['pan', 'PAN', 'text'], ['aadhaar', 'Aadhaar', 'text'], ['uan', 'UAN', 'text'], ['bank_name', 'Bank name', 'text'], ['bank_holder_name', 'Account holder', 'text'],
    ['bank_account_no', 'Account number', 'text'], ['bank_account_type', 'Account type', 'text'], ['bank_branch_name', 'Branch', 'text'], ['bank_ifsc', 'IFSC', 'text'], ['bank_upi_id', 'UPI ID', 'text']] },
];

const ICONS = [Briefcase, User, Landmark];

export default function MyEmployeeDetails({ userId, isAdmin, onSaved }: { userId: number; isAdmin: boolean; onSaved: () => void }) {
  const [emp, setEmp] = useState<Record<string, any> | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState('');
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const load = () => employeesApi.get(userId).then((r) => setEmp(r.data)).catch((e) => setError(e?.response?.data?.error || 'Could not load your details'));
  useEffect(() => {
    load();
    window.addEventListener('profile-setup-changed', load);   // Profile setup above saved something
    return () => window.removeEventListener('profile-setup-changed', load);
  }, [userId]);

  if (error) return <p className="page-subtitle">{error}</p>;
  if (!emp) return <p className="page-subtitle">Loading…</p>;

  const value = (k: string, t: string) => (emp[k] ? String(emp[k]).slice(0, t === 'date' ? 10 : undefined) : '');
  const save = async (e: React.FormEvent, g: (typeof EMPLOYEE_FIELD_GROUPS)[number]) => {
    e.preventDefault();
    const changed = Object.fromEntries(g.fields.filter(([k, , t]) => form[k].trim() !== value(k, t)).map(([k]) => [k, form[k].trim()]));
    if (!Object.keys(changed).length) { setEditing(''); return; }
    setBusy(true);
    try {
      await (isAdmin ? employeesApi.update(userId, changed) : employeesApi.saveMine(changed));
      await load(); setEditing(''); notify('Details saved', 'good'); onSaved();
    } catch (err: any) { notify(err?.response?.data?.error || 'Could not save', 'bad'); }
    finally { setBusy(false); }
  };

  return (
    <div>
      {EMPLOYEE_FIELD_GROUPS.map((g, i) => {
        const Icon = ICONS[i], open = editing === g.title;
        return (
          <form key={g.title} className={open ? 'emp-group is-open' : 'emp-group'} onSubmit={(e) => save(e, g)}>
            <header>
              <i><Icon size={20} /></i><h4>{g.title}</h4>
              {g.title === 'Statutory and bank' && <span className={emp.bank_details_verified ? 'ps-ok' : 'ps-wait'}>{emp.bank_details_verified ? 'Bank details verified' : 'Bank details not verified'}</span>}
              {g.title === 'Job' && !isAdmin ? <span>Changed by HR</span>
                : !open && <button type="button" className="btn-secondary" disabled={busy} aria-label={`Edit ${g.title}`} onClick={() => { setForm(Object.fromEntries(g.fields.map(([k, , t]) => [k, value(k, t)]))); setEditing(g.title); }}><Pencil size={15} /> Edit</button>}
            </header>
            {open ? <>
              <div className="emp-group__grid">
                {g.fields.map(([k, label, t]) => {
                  const p = { className: 'form-input', value: form[k], autoComplete: 'off', onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value }) };
                  return <label key={k} className="ps-field"><span>{label}</span>{t === 'textarea' ? <textarea rows={2} {...p} /> : <input type={t} {...p} />}</label>;
                })}
              </div>
              {g.title === 'Statutory and bank' && !isAdmin && <p className="page-subtitle">If you change bank details, HR will need to verify them again.</p>}
              <div className="emp-group__actions">
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditing('')}>Cancel</button>
                <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
              </div>
            </> : (
              <dl className="emp-group__grid">
                {g.fields.map(([k, label, t]) => <div key={k}><dt>{label}</dt><dd>{t === 'date' ? fmtDate(value(k, t)) : value(k, t) || '—'}</dd></div>)}
              </dl>
            )}
          </form>
        );
      })}
      <p className="page-subtitle">Reporting manager: {emp.manager_name || '—'}</p>
    </div>
  );
}

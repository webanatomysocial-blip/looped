// Your own HR profile, read only: admins and managers edit employee records.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { employeesApi } from '../../services/api';

// Field groups shared with the Employees page: [key, label, input type]
export const EMPLOYEE_FIELD_GROUPS: { title: string; fields: [string, string, 'text' | 'date' | 'textarea'][] }[] = [
  { title: 'Job', fields: [['employee_code', 'Employee ID', 'text'], ['department', 'Department', 'text'], ['designation', 'Position', 'text'],
    ['grade', 'Grade', 'text'], ['joining_date', 'Joining date', 'date'], ['work_location', 'Work location', 'text']] },
  { title: 'Personal', fields: [['phone', 'Phone', 'text'], ['dob', 'Date of birth', 'date'], ['address', 'Address', 'textarea'],
    ['emergency_contact_name', 'Emergency contact', 'text'], ['emergency_contact_relation', 'Relation', 'text'], ['emergency_contact_phone', 'Emergency phone', 'text']] },
  { title: 'Statutory and bank', fields: [['pan', 'PAN', 'text'], ['aadhaar', 'Aadhaar', 'text'], ['uan', 'UAN', 'text'], ['bank_name', 'Bank name', 'text'], ['bank_holder_name', 'Account holder', 'text'],
    ['bank_account_no', 'Account number', 'text'], ['bank_account_type', 'Account type', 'text'], ['bank_branch_name', 'Branch', 'text'], ['bank_ifsc', 'IFSC', 'text'], ['bank_upi_id', 'UPI ID', 'text']] },
];

export default function MyEmployeeDetails({ userId, isAdmin }: { userId: number; isAdmin: boolean }) {
  const [emp, setEmp] = useState<Record<string, any> | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { employeesApi.get(userId).then((r) => setEmp(r.data)).catch((e) => setError(e?.response?.data?.error || 'Could not load your details')); }, [userId]);

  if (error) return <p className="page-subtitle">{error}</p>;
  if (!emp) return <p className="page-subtitle">Loading…</p>;
  return (
    <div>
      {EMPLOYEE_FIELD_GROUPS.map((g) => (
        <div key={g.title} style={{ marginBottom: 18 }}>
          <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>{g.title}</h4>
          <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '8px 16px', margin: 0 }}>
            {g.fields.map(([k, label]) => (
              <div key={k}><dt style={{ fontSize: 11, color: 'var(--text-muted, #64748b)' }}>{label}</dt><dd style={{ margin: 0 }}>{emp[k] ? String(emp[k]).slice(0, k === 'dob' || k === 'joining_date' ? 10 : undefined) : '—'}</dd></div>
            ))}
          </dl>
        </div>
      ))}
      <p className="page-subtitle">
        Reporting manager: {emp.manager_name || '—'} · Bank details {emp.bank_details_verified ? 'verified' : 'not verified'}.{' '}
        {isAdmin ? <Link to="/admin/users">Edit in Users (HR details)</Link> : 'To change anything here, ask HR or your manager.'}
      </p>
    </div>
  );
}

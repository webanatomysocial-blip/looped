// HRMS → Loop identity mapping (admin only). Suggestions are shown, never accepted: each mapping is confirmed here
// by an admin, manual matches need a verification note, and placeholders are made only for deleted employees.
import { useEffect, useMemo, useState } from 'react';
import Layout from '../../components/Layout/Layout';
import '../../css/admin/UserManagement.css';
import { hrIdentityApi } from '../../services/api';

type Status = 'mapped' | 'suggested' | 'conflict' | 'unmatched' | 'placeholder_needed' | 'no_action';
interface Row {
  legacy_id: number; name: string; email: string | null; hrms_state: 'active' | 'inactive' | 'orphan'; history_rows: number;
  status: Status; mapped_user_id: number | null; mapped_method: string | null; verified_by_name: string | null; verified_at: string | null; mapping_note: string | null;
  suggestions: { user_id: number; name: string; email: string; reasons: string[] }[]; issues: string[];
}
interface Staff { id: number; name: string; email: string; role: string }

const STATUS: Record<Status, [string, string, string]> = {   // label, colour, what it means
  mapped: ['Mapped', '#15803d', 'Confirmed by an admin'],
  suggested: ['Suggested', '#1a5fa0', 'Possible Loop match: check it, then confirm'],
  conflict: ['Conflict', '#b52028', 'Needs a decision before anything can be mapped'],
  unmatched: ['Unmatched', '#b45309', 'Active in HRMS, no Loop account found'],
  placeholder_needed: ['Placeholder required', '#7c3aed', 'Deleted in HRMS but has history to keep'],
  no_action: ['No action required', '#64748b', 'Deleted in HRMS with no history'],
};
const STATE: Record<Row['hrms_state'], string> = { active: 'Active in HRMS', inactive: 'Deleted in HRMS', orphan: 'Deleted (user row gone)' };
const Badge = ({ s }: { s: Status }) => (
  <span title={STATUS[s][2]} style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: '#fff', background: STATUS[s][1], whiteSpace: 'nowrap' }}>{STATUS[s][0]}</span>
);
const when = (v: string | null) => (v ? new Date(String(v).includes('T') || String(v).endsWith('Z') ? v : String(v).replace(' ', 'T') + 'Z').toLocaleString() : '');

export default function HrIdentity() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [staff, setStaff] = useState<Staff[]>([]);
  const [filter, setFilter] = useState<Status | ''>('');
  const [open, setOpen] = useState<number | null>(null);
  const [pick, setPick] = useState<number | ''>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => hrIdentityApi.preview()
    .then((r) => { setRows(r.data.rows); setError(''); })
    .catch((e) => { setRows([]); setError(e?.response?.data?.error || 'Could not load the preview'); });
  useEffect(() => { load(); hrIdentityApi.candidates().then((r) => setStaff(r.data)).catch(() => setStaff([])); }, []);

  const counts = useMemo(() => Object.fromEntries((Object.keys(STATUS) as Status[]).map((s) => [s, (rows ?? []).filter((r) => r.status === s).length])), [rows]);
  const shown = (rows ?? []).filter((r) => !filter || r.status === filter);
  const mappedUsers = new Set((rows ?? []).map((r) => r.mapped_user_id).filter(Boolean));

  const startMatch = (r: Row, userId: number | '' = '') => { setOpen(r.legacy_id); setPick(userId); setNote(''); };
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); setOpen(null); await load(); }
    catch (e: any) { alert(e?.response?.data?.error || 'Could not save this'); }
    finally { setBusy(false); }
  };
  const confirm = (r: Row) => {
    const user = staff.find((s) => s.id === pick);
    if (!user) { alert('Choose the Loop employee.'); return; }
    const sameEmail = !!r.email && r.email.trim().toLowerCase() === user.email.trim().toLowerCase();
    if (!sameEmail && note.trim().length < 10) { alert('The emails differ, so this is a manual match: write how you verified it (at least 10 characters).'); return; }
    if (!window.confirm(`Map HRMS #${r.legacy_id} ${r.name || ''} to Loop user ${user.name} <${user.email}>?`)) return;
    act(() => hrIdentityApi.confirm({ legacy_id: r.legacy_id, user_id: user.id, method: sameEmail ? 'email' : 'manual', note: note.trim() || undefined }));
  };
  const placeholder = (r: Row) => {
    if (!window.confirm(`Create a deactivated placeholder for HRMS #${r.legacy_id}? It keeps their history and can never log in or be assigned work.`)) return;
    act(() => hrIdentityApi.placeholder({ legacy_id: r.legacy_id, note: note.trim() || undefined }));
  };
  const exportCsv = async () => {
    try {
      const r = await hrIdentityApi.reportCsv();
      const url = URL.createObjectURL(r.data as Blob);
      const a = document.createElement('a'); a.href = url; a.download = `hrms-identity-mapping-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch { alert('Could not export the report'); }
  };

  const cell: React.CSSProperties = { padding: '10px 8px', borderTop: '1px solid var(--sand-border)', verticalAlign: 'top', fontSize: 13 };
  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top">
          <div>
            <h2 className="page-title">HRMS identity mapping</h2>
            <p className="page-subtitle">Link each HRMS employee to their Loop account. Suggestions are never accepted automatically: every match is confirmed here and records who verified it.</p>
          </div>
          <button type="button" className="btn-secondary" onClick={exportCsv} disabled={!rows?.length}>Export report (CSV)</button>
        </div>

        <div style={{ margin: '12px 0', padding: '10px 14px', borderRadius: 10, background: '#fef3c7', color: '#78350f', fontSize: 13 }}>
          <b>Synthetic test data.</b> Real HRMS import is switched off until the HRMS and Loop database backups and the uploads backup are verified.
        </div>
        {error && <div style={{ margin: '12px 0', padding: '10px 14px', borderRadius: 10, background: '#fee2e2', color: '#7f1d1d', fontSize: 13 }}>{error}</div>}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '12px 0' }}>
          {(Object.keys(STATUS) as Status[]).map((s) => (
            <button key={s} type="button" onClick={() => setFilter(filter === s ? '' : s)} title={STATUS[s][2]}
              style={{ padding: '8px 12px', borderRadius: 10, border: `1.5px solid ${filter === s ? STATUS[s][1] : 'var(--sand-border)'}`, background: 'var(--surface)', cursor: 'pointer', textAlign: 'left' }}>
              <div style={{ fontSize: 18, fontWeight: 700, color: STATUS[s][1] }}>{counts[s] ?? 0}</div>
              <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{STATUS[s][0]}</div>
            </button>
          ))}
        </div>

        {rows === null ? <p className="page-subtitle">Loading…</p> : (
          <table style={{ width: '100%', borderCollapse: 'collapse', background: 'var(--surface)', borderRadius: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', fontSize: 12, color: 'var(--ink-muted)' }}>
                <th style={{ padding: 8 }}>HRMS employee</th><th style={{ padding: 8 }}>Status</th><th style={{ padding: 8 }}>Loop account</th><th style={{ padding: 8 }}>Why / what to do</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.legacy_id}>
                  <td style={cell}>
                    <div style={{ fontWeight: 700 }}>#{r.legacy_id} {r.name || <i>name not available</i>}</div>
                    <div style={{ color: 'var(--ink-muted)', fontSize: 12 }}>{r.email || 'no email'}</div>
                    <div style={{ color: 'var(--ink-muted)', fontSize: 12 }}>{STATE[r.hrms_state]} · {r.history_rows} historical records</div>
                  </td>
                  <td style={cell}><Badge s={r.status} /></td>
                  <td style={cell}>
                    {r.mapped_user_id !== null ? (
                      <>
                        <div>Loop user #{r.mapped_user_id} {r.mapped_method === 'placeholder' && <b style={{ color: STATUS.placeholder_needed[1] }}>(placeholder)</b>}</div>
                        <div style={{ color: 'var(--ink-muted)', fontSize: 12 }}>{r.mapped_method} match · verified by {r.verified_by_name ?? 'unknown'} · {when(r.verified_at)}</div>
                        {r.mapping_note && <div style={{ fontSize: 12 }}>Note: {r.mapping_note}</div>}
                      </>
                    ) : r.suggestions.length ? r.suggestions.map((s) => (
                      <div key={s.user_id} style={{ marginBottom: 4 }}>
                        {s.name} <span style={{ color: 'var(--ink-muted)', fontSize: 12 }}>&lt;{s.email}&gt; · {s.reasons.join(' + ')}</span>
                        {r.status === 'suggested' && <button type="button" className="btn-secondary" style={{ marginLeft: 6, padding: '2px 8px', fontSize: 12 }} onClick={() => startMatch(r, s.user_id)}>Review match</button>}
                      </div>
                    )) : <span style={{ color: 'var(--ink-muted)' }}>None</span>}
                  </td>
                  <td style={cell}>
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{STATUS[r.status][2]}</div>
                    {r.issues.map((i) => <div key={i} style={{ fontSize: 12, color: STATUS.conflict[1] }}>• {i}</div>)}
                    {r.mapped_user_id === null && r.status !== 'no_action' && open !== r.legacy_id && (
                      <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {r.hrms_state !== 'orphan' && <button type="button" className="btn-secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => startMatch(r)}>Match manually</button>}
                        {r.hrms_state !== 'active' && r.history_rows > 0 && <button type="button" className="btn-secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => { setOpen(r.legacy_id); setPick(''); setNote(''); }}>Create placeholder…</button>}
                      </div>
                    )}
                    {open === r.legacy_id && (
                      <div style={{ marginTop: 8, padding: 10, border: '1px solid var(--sand-border)', borderRadius: 8 }}>
                        {r.hrms_state !== 'orphan' && (
                          <select value={pick} onChange={(e) => setPick(e.target.value ? Number(e.target.value) : '')} style={{ width: '100%', marginBottom: 6 }} aria-label="Loop employee">
                            <option value="">Choose the Loop employee…</option>
                            {staff.map((s) => <option key={s.id} value={s.id} disabled={mappedUsers.has(s.id)}>{s.name} &lt;{s.email}&gt; ({s.role}){mappedUsers.has(s.id) ? ' (already mapped)' : ''}</option>)}
                          </select>
                        )}
                        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} style={{ width: '100%' }} aria-label="Verification note"
                          placeholder="How did you verify this? Required when the emails differ (e.g. confirmed with the employee on 2 Dec)." />
                        <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                          {r.hrms_state !== 'orphan' && <button type="button" className="btn-primary" disabled={busy || pick === ''} onClick={() => confirm(r)}>Confirm match</button>}
                          {r.hrms_state !== 'active' && r.history_rows > 0 && <button type="button" className="btn-secondary" disabled={busy} onClick={() => placeholder(r)}>Create placeholder</button>}
                          <button type="button" className="btn-secondary" disabled={busy} onClick={() => setOpen(null)}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {!shown.length && <tr><td style={cell} colSpan={4}>Nothing in this group.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </Layout>
  );
}

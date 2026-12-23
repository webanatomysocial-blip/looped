import PageIcon from '../components/Layout/PageIcon';
import { confirmBox } from '../components/UI/dialogs';
import { Clock } from 'lucide-react';
import { useEffect, useState } from 'react';
import Layout from '../components/Layout/Layout';
import Modal from '../components/UI/Modal';
import { regularisationApi } from '../services/api';

type Request = {
  id: number;
  task_id: number;
  task_title: string;
  project_name: string;
  estimated_hours: number | null;
  tracked_hours: number;
  user_id: number;
  user_name: string;
  status: 'pending' | 'approved' | 'rejected';
  reason: string | null;
  new_est_hours: number | null;
  reviewed_by_name: string | null;
  created_at: string;
};

function fmtHrs(h: number) {
  const m = Math.round(h * 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60 > 0 ? ` ${m % 60}m` : ''}`;
}

const STATUS_STYLE: Record<string, { bg: string; color: string }> = {
  pending:  { bg: 'rgba(255,221,0,0.12)', color: '#000' },
  approved: { bg: 'rgba(31,122,77,0.12)',  color: '#1f7a4d' },
  rejected: { bg: 'rgba(198,40,40,0.12)',  color: '#c62828' },
};

export default function Regularisation() {
  const [requests, setRequests] = useState<Request[]>([]);
  const [loading, setLoading]   = useState(true);
  const [approveModal, setApproveModal] = useState<Request | null>(null);
  const [newEst, setNewEst]     = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = () => {
    setLoading(true);
    regularisationApi.list().then((r) => setRequests(r.data)).catch(() => {}).finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);

  const handleReject = async (id: number) => {
    if (!(await confirmBox('Reject this regularisation request?'))) return;
    await regularisationApi.review(id, 'reject').catch(() => {});
    load();
  };

  const handleApprove = async () => {
    if (!approveModal) return;
    const hrs = parseFloat(newEst);
    if (!hrs || hrs <= 0) { alert('Enter a valid number of hours'); return; }
    setSubmitting(true);
    try {
      await regularisationApi.review(approveModal.id, 'approve', hrs);
      setApproveModal(null);
      load();
    } catch (e: any) { alert(e?.response?.data?.error || 'Error'); }
    finally { setSubmitting(false); }
  };

  const pending  = requests.filter((r) => r.status === 'pending');
  const reviewed = requests.filter((r) => r.status !== 'pending');

  return (
    <Layout>
      <div className="page-wrap">
        {/* Header */}
        <div className="page-head">
          <PageIcon />
          <div>
            <h1 className="page-title">Regularisation Requests</h1>
            <p className="page-subtitle">Review and approve time extension requests from employees</p>
          </div>
          {pending.length > 0 && (
            <span style={{ fontSize: 12, fontWeight: 700, padding: '4px 12px', borderRadius: 'var(--r-pill)', background: '#ffdd00', color: '#000' }}>
              {pending.length} pending
            </span>
          )}
        </div>

        {loading ? (
          <div style={{ color: 'var(--ink-muted)', fontSize: 14, padding: 40, textAlign: 'center' }}>Loading…</div>
        ) : requests.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '80px 20px', color: 'var(--ink-muted)', fontSize: 14 }}>
            <div style={{ marginBottom: 12 }}><Clock size={32} /></div>
            No regularisation requests yet.
          </div>
        ) : (
          <>
            {pending.length > 0 && (
              <section style={{ marginBottom: 36 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-muted)', marginBottom: 12 }}>Pending</div>
                <div style={{
                  borderRadius: 20, border: '1px solid rgba(255,255,255,0.6)',
                  background: '#fff',
                  boxShadow: '0 10px 40px rgba(0,0,0,0.04)', overflow: 'hidden',
                }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--font)' }}>
                    <thead>
                      <tr>
                        {['Ticket', 'Employee', 'Est.', 'Tracked', 'Overdue by', 'Buffer (20%)', 'Reason', ''].map((h) => (
                          <th key={h} style={{ padding: '14px 20px', fontSize: 12, fontWeight: 600, color: 'var(--ink-muted)', textAlign: 'left', borderBottom: '1px solid rgba(204,204,204,0.55)', whiteSpace: 'nowrap' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {pending.map((r, i) => {
                        const overdue = r.estimated_hours ? Math.max(0, r.tracked_hours - r.estimated_hours) : 0;
                        const buffer  = r.estimated_hours ? r.estimated_hours * 0.2 : 0;
                        return (
                          <tr key={r.id} style={{ background: i % 2 === 0 ? 'transparent' : 'rgba(0,0,0,0.015)', transition: 'background 0.12s' }}>
                            <td style={{ padding: '14px 20px', fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>
                              {r.task_title}
                              <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--ink-muted)', marginTop: 2 }}>{r.project_name}</div>
                            </td>
                            <td style={{ padding: '14px 20px', fontSize: 13, color: 'var(--ink)' }}>{r.user_name}</td>
                            <td style={{ padding: '14px 20px', fontSize: 13, color: 'var(--ink)', fontVariantNumeric: 'tabular-nums' }}>{r.estimated_hours ? fmtHrs(r.estimated_hours) : '—'}</td>
                            <td style={{ padding: '14px 20px', fontSize: 13, fontWeight: 600, color: '#c62828', fontVariantNumeric: 'tabular-nums' }}>{fmtHrs(r.tracked_hours)}</td>
                            <td style={{ padding: '14px 20px', fontSize: 13, fontWeight: 600, color: '#000', fontVariantNumeric: 'tabular-nums' }}>{overdue > 0 ? fmtHrs(overdue) : '—'}</td>
                            <td style={{ padding: '14px 20px', fontSize: 13, color: 'var(--ink-muted)', fontVariantNumeric: 'tabular-nums' }}>{buffer > 0 ? fmtHrs(buffer) : '—'}</td>
                            <td style={{ padding: '14px 20px', fontSize: 12, color: 'var(--ink-muted)', maxWidth: 200 }}>
                              {r.reason ? <span style={{ background: 'rgba(255,221,0,0.08)', color: '#000', padding: '2px 8px', borderRadius: 8, display: 'inline-block' }}>"{r.reason}"</span> : '—'}
                            </td>
                            <td style={{ padding: '14px 20px', whiteSpace: 'nowrap' }}>
                              <div style={{ display: 'flex', gap: 8 }}>
                                <button onClick={() => { setApproveModal(r); const suggested = r.estimated_hours ? Math.ceil((r.estimated_hours * 1.2) * 10) / 10 : Math.ceil(r.tracked_hours * 10) / 10; setNewEst(String(suggested)); }}
                                  className="btn-primary btn-sm">
                                  Approve
                                </button>
                                <button onClick={() => handleReject(r.id)}
                                  className="btn-secondary btn-sm" style={{ color: 'var(--red)' }}>
                                  Reject
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {reviewed.length > 0 && (
              <section>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-muted)', marginBottom: 12 }}>Reviewed</div>
                <div style={{
                  borderRadius: 20, border: '1px solid rgba(255,255,255,0.6)',
                  background: '#fff',
                  boxShadow: '0 10px 40px rgba(0,0,0,0.04)', overflow: 'hidden',
                }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--font)' }}>
                    <thead>
                      <tr>
                        {['Ticket', 'Employee', 'Est.', 'Tracked', 'New Est.', 'Reason', 'Status', 'Reviewed by'].map((h) => (
                          <th key={h} style={{ padding: '14px 20px', fontSize: 12, fontWeight: 600, color: 'var(--ink-muted)', textAlign: 'left', borderBottom: '1px solid rgba(204,204,204,0.55)', whiteSpace: 'nowrap' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {reviewed.map((r, i) => {
                        const st = STATUS_STYLE[r.status] || STATUS_STYLE.pending;
                        return (
                          <tr key={r.id} style={{ background: i % 2 === 0 ? 'transparent' : 'rgba(0,0,0,0.015)' }}>
                            <td style={{ padding: '14px 20px', fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>
                              {r.task_title}
                              <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--ink-muted)', marginTop: 2 }}>{r.project_name}</div>
                            </td>
                            <td style={{ padding: '14px 20px', fontSize: 13, color: 'var(--ink)' }}>{r.user_name}</td>
                            <td style={{ padding: '14px 20px', fontSize: 13, color: 'var(--ink)', fontVariantNumeric: 'tabular-nums' }}>{r.estimated_hours ? fmtHrs(r.estimated_hours) : '—'}</td>
                            <td style={{ padding: '14px 20px', fontSize: 13, color: '#c62828', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{fmtHrs(r.tracked_hours)}</td>
                            <td style={{ padding: '14px 20px', fontSize: 13, color: '#1f7a4d', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{r.new_est_hours ? fmtHrs(r.new_est_hours) : '—'}</td>
                            <td style={{ padding: '14px 20px', fontSize: 12, color: 'var(--ink-muted)', maxWidth: 180 }}>
                              {r.reason ? <span style={{ background: 'rgba(255,221,0,0.08)', color: '#000', padding: '2px 8px', borderRadius: 8, display: 'inline-block' }}>"{r.reason}"</span> : '—'}
                            </td>
                            <td style={{ padding: '14px 20px' }}>
                              <span style={{ fontSize: 12, fontWeight: 700, padding: '3px 10px', borderRadius: 'var(--r-pill)', background: st.bg, color: st.color, textTransform: 'capitalize' }}>{r.status}</span>
                            </td>
                            <td style={{ padding: '14px 20px', fontSize: 12, color: 'var(--ink-muted)' }}>{r.reviewed_by_name || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}
      </div>

      {/* Approve modal */}
      {approveModal && (
        <Modal label="Approve regularisation" title={approveModal.task_title} note={`Requested by ${approveModal.user_name}`} dismissible={false} onClose={() => setApproveModal(null)}
          footer={<>
            <button className="btn-secondary" onClick={() => setApproveModal(null)}>Cancel</button>
            <button className="btn-primary" disabled={submitting} onClick={handleApprove}>{submitting ? 'Approving…' : 'Approve and update'}</button>
          </>}>
            <div className="fact-row">
              <div><small>Original estimate</small><b>{approveModal.estimated_hours ? fmtHrs(approveModal.estimated_hours) : '—'}</b></div>
              <div><small>Tracked</small><b style={{ color: 'var(--red)' }}>{fmtHrs(approveModal.tracked_hours)}</b></div>
              <div><small>Buffer (20%)</small><b>{approveModal.estimated_hours ? fmtHrs(approveModal.estimated_hours * 0.2) : '—'}</b></div>
            </div>

            {approveModal.reason && (
              <p className="modal-info"><strong>Reason:</strong> {approveModal.reason}</p>
            )}

            <label className="form-label" htmlFor="new-est">New estimate in hours</label>
            <input id="new-est" type="number" min="0.1" step="0.1" className="form-input" value={newEst}
              onChange={(e) => setNewEst(e.target.value)}
              placeholder="e.g. 1.5"
              autoFocus
            />
            <p className="modal-hint">
              Pre-filled with est. + 20% buffer{approveModal.estimated_hours ? ` (${fmtHrs(approveModal.estimated_hours * 1.2)})` : ''}. You can adjust up or down — overdue clears once tracked ≤ new est.
            </p>
        </Modal>
      )}
    </Layout>
  );
}

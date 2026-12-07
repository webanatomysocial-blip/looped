// Office network (HRMS Settings → Office network): which public IP counts as "in the office" for attendance.
// Admins and managers sync it from the office; HRMS also synced automatically when the last sync was over 3 days old.
import { fmtDateTime } from '../../utils/date';
import { useEffect, useState } from 'react';
import { notify } from '../UI/dialogs';
import { hrMastersApi } from '../../services/api';

const AUTO_SYNC_DAYS = 3;

export default function OfficeNetwork() {
  const [s, setS] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const load = () => hrMastersApi.office().then((r) => { setS(r.data); return r.data; });
  const sync = async (quiet = false) => {
    setBusy(true);
    try { const r = await hrMastersApi.syncOffice(); if (!quiet) notify(r.data.ip_changed ? 'Office network IP updated' : 'Office IP already up to date', 'good'); await load(); }
    catch (e: any) { notify(e?.response?.data?.error || 'Sync failed', 'bad'); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    load().then((d) => {
      const last = d?.last_sync_at ? new Date(d.last_sync_at).getTime() : 0;
      if (Date.now() - last > AUTO_SYNC_DAYS * 86400000) sync(true);
    }).catch(() => setS({ error: true }));
  }, []);

  if (!s) return <p className="page-subtitle">Loading…</p>;
  if (s.error) return <p className="page-subtitle">Could not load the office network status.</p>;
  return (
    <div>
      <p>
        Status: <strong style={{ color: s.status === 'healthy' ? '#15803d' : '#b45309' }}>{s.status === 'healthy' ? 'Healthy' : 'Stale'}</strong>
        {' · '}Office IP: <strong>{s.current_ip ?? 'not set'}</strong>
        {s.last_sync_at && <> · Last sync {fmtDateTime(s.last_sync_at)}{s.last_sync_by ? ` by ${s.last_sync_by}` : ''}</>}
      </p>
      <p className="page-subtitle">Only press this while connected to the office network: your current IP becomes the office IP used for attendance.</p>
      <button className="btn-primary" disabled={busy} onClick={() => sync()}>{busy ? 'Syncing…' : 'Sync office IP now'}</button>
      {!!s.recent_syncs?.length && (
        <table className="data-table" style={{ marginTop: 12 }}>
          <thead><tr><th>When</th><th>By</th><th>IP</th><th>Changed</th></tr></thead>
          <tbody>{s.recent_syncs.map((r: any, i: number) => (
            <tr key={i}><td>{fmtDateTime(r.at)}</td><td>{r.performed_by}</td><td>{r.ip}</td><td>{r.ip_changed ? 'Yes' : 'No'}</td></tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}

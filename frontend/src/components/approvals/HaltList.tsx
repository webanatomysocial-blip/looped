// Approvals → Halts: halt requests waiting for a decision (first, oldest first) and tickets on hold, for managers and admins.
// Each row uses the ticket's own halt bar (Approve halt / Turn down, or Resume with new dates); the title opens the ticket.
import { useEffect, useState } from 'react';
import { xlr8Api } from '../../services/api';
import HaltBar from '../UI/HaltBar';
import TaskViewDrawer from '../UI/TaskViewDrawer';
import { fmtDateTime } from '../../utils/date';

export default function HaltList({ role }: { role?: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [open, setOpen] = useState<number | null>(null); const [resume, setResume] = useState<number | null>(null);
  const load = () => xlr8Api.halts().then((r) => setRows(r.data)).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  if (!rows?.length) return null;
  const waiting = rows.filter((t) => { try { return JSON.parse(t.halt).state === 'requested'; } catch { return false; } }).length;
  return (
    <section style={{ marginBottom: 20 }}>
      <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>⏸ Halts {waiting > 0 && <span className="filter-tab__count" style={{ background: '#c62828', color: '#fff' }}>{waiting} waiting for a decision</span>}</h3>
      {rows.map((t) => {
        let h: any = {}; try { h = JSON.parse(t.halt); } catch { /* old value */ }
        return (
          <div key={t.id} style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 13, marginBottom: 4 }}>
              <button type="button" className="rec-linkbtn" style={{ fontWeight: 700, padding: 0, border: 0, background: 'none', cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setOpen(t.id)}>{t.title}</button>
              <span style={{ color: 'var(--ink-muted)' }}> · {t.project_name}{h.at ? ` · asked ${fmtDateTime(new Date(Number(h.at)).toISOString())}` : ''}</span>
            </div>
            <HaltBar task={t} role={role} onDone={load} open={resume === t.id} setOpen={(v) => setResume(v ? t.id : null)} />
          </div>
        );
      })}
      {open && <TaskViewDrawer taskId={open} onClose={() => { setOpen(null); load(); }} />}
    </section>
  );
}

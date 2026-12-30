import { useState } from 'react';
import { xlr8Api } from '../../services/api';
// Halt a ticket: anyone on it asks with a reason, a manager approves (the ticket then waits with them), and resumes it with a new deadline
const REASONS: [string, string][] = [['client_interference', 'Client interference'], ['waiting_on_client', 'Waiting on the client (content, access, feedback)'], ['requirements_unclear', 'Requirements unclear or changing'], ['blocked_dependency', 'Blocked by another ticket or team'], ['priority_change', 'Priorities changed'], ['other', 'Other']];
export const haltReasonLabel = (r: string) => REASONS.find(([v]) => v === r)?.[1] ?? r;
const label = (r: string) => REASONS.find(([v]) => v === r)?.[1] ?? r;
export const canHalt = (task: any, role?: string) => !!task?.ticket_type_id && !task.halt && !['completed', 'cancelled'].includes(task.status) && role !== 'client';
export default function HaltBar({ task, role, onDone, open, setOpen }: { task: any; role?: string; onDone: () => void; open: boolean; setOpen: (v: boolean) => void }) {
   const [reason, setReason] = useState(''); const [note, setNote] = useState('');
  const [due, setDue] = useState(''); const [time, setTime] = useState(''); const [busy, setBusy] = useState(false);
  if (!task?.ticket_type_id || ['completed', 'cancelled'].includes(task.status) || role === 'client') return null;
  let h: any = null; try { h = task.halt ? JSON.parse(task.halt) : null; } catch { /* old value */ }
  const boss = role === 'admin' || role === 'manager';
  const run = (p: () => Promise<any>) => { setBusy(true); p().then(() => { setOpen(false); onDone(); }).catch((e: any) => alert(e?.response?.data?.error || 'Could not save')).finally(() => setBusy(false)); };
  const box = { padding: '10px 12px', borderRadius: 12, border: '1px solid #ffdd00', background: '#f2f2f2', fontSize: 12, marginBottom: 12, display: 'flex', flexDirection: 'column' as const, gap: 8 };
  if (h?.state === 'halted') return (
    <div style={box}>
      <b>⏸ Halted · {label(h.reason)}{h.note ? ` — “${h.note}”` : ''}</b>
      <span style={{ color: 'var(--ink-muted)' }}>Asked by {h.by_name}. No deadline alerts while it is halted.</span>
      {boss && (open
        ? <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span>New deadline</span><input className="form-input" type="date" value={due} onChange={(e) => setDue(e.target.value)} style={{ width: 150 }} />
            <input className="form-input" type="time" value={time} onChange={(e) => setTime(e.target.value)} style={{ width: 110 }} />
            <button className="btn btn-primary btn-sm" disabled={busy || !due} onClick={() => run(() => xlr8Api.resumeHalt(task.id, due, time || undefined))}>Resume</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Cancel</button></div>
        : <button className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Resume with new dates</button>)}
    </div>
  );
  if (h?.state === 'requested') return (
    <div style={box}>
      <b>Halt requested by {h.by_name} · {label(h.reason)}{h.note ? ` — “${h.note}”` : ''}</b>
      {h.escalated_at && <span style={{ color: 'var(--ink-muted)' }}>Handed to every manager: {h.escalated_why}.</span>}
      {boss ? <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => run(() => xlr8Api.decideHalt(task.id, true))}>Approve halt</button>
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => run(() => xlr8Api.decideHalt(task.id, false))}>Turn down</button></div>
        : <span style={{ color: 'var(--ink-muted)' }}>With {h.with_name || 'a manager'} to decide. The ticket and its deadline are theirs until then.</span>}
    </div>
  );
  if (!open) return null;   // the Halt button sits in the drawer header
  return (
    <div style={box}>
      <b>Why should this ticket be halted?</b>
      {REASONS.map(([v, l]) => <label key={v} style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}><input type="radio" name="halt-reason" checked={reason === v} onChange={() => setReason(v)} />{l}</label>)}
      <textarea className="form-input" rows={2} placeholder="Why should it be halted? (required)" required aria-required="true" value={note} onChange={(e) => setNote(e.target.value)} />
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn-primary btn-sm" disabled={busy || !reason || !note.trim()} onClick={() => run(() => xlr8Api.requestHalt(task.id, reason, note))}>Send to manager</button>
        <button className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Cancel</button></div>
    </div>
  );
}

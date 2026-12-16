// My to-do list. A to-do can have an alarm: at that time Loop sends a WhatsApp message (with snooze links).
// A ringing alarm also shows here with snooze buttons.
import { useEffect, useState } from 'react';
import { RiAlarmLine, RiDeleteBinLine, RiCheckLine, RiWhatsappLine } from 'react-icons/ri';
import Layout from '../components/Layout/Layout';
import { todosApi } from '../services/api';
import { notify } from '../components/UI/dialogs';
import '../css/pages/Todos.css';

type Todo = { id: number; title: string; remind_at: any; reminded_at: any; done_at: any; snooze_count: number };
// The server may send a Date string, an ISO string, "YYYY-MM-DD HH:MM:SS" (UTC) or epoch ms
const toDate = (v: any) => v == null ? null : /^\d+$/.test(String(v)) ? new Date(Number(v)) : new Date(/[TZ]/.test(String(v)) ? v : String(v).replace(' ', 'T') + 'Z');
const fmt = (d: Date) => d.toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
// Value for <input type="datetime-local"> in local time
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const SNOOZE: [number, string][] = [[10, '10 min'], [30, '30 min'], [60, '1 hr'], [1440, 'Tomorrow']];
const err = (e: any) => notify(e?.response?.data?.error || 'Could not save this', 'bad');

export default function Todos() {
  const [rows, setRows] = useState<Todo[] | null>(null);
  const [linked, setLinked] = useState(true);
  const [title, setTitle] = useState('');
  const [alarm, setAlarm] = useState('');
  const [tab, setTab] = useState<'open' | 'done'>('open');
  const [now, setNow] = useState(Date.now());
  const load = () => todosApi.list().then((r) => { setRows(r.data.todos); setLinked(r.data.whatsapp_linked); }).catch(() => setRows([]));
  useEffect(() => { load(); const t = setInterval(() => { setNow(Date.now()); load(); }, 60_000); return () => clearInterval(t); }, []);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try { await todosApi.create({ title, remind_at: alarm ? new Date(alarm).toISOString() : null }); setTitle(''); setAlarm(''); load(); } catch (e) { err(e); }
  };
  const act = (p: Promise<any>) => p.then(load).catch(err);
  const quick = (mins: number) => setAlarm(local(new Date(Date.now() + mins * 60_000)));

  const list = (rows ?? []).filter((t) => tab === 'done' ? t.done_at : !t.done_at);
  const ringing = (t: Todo) => !t.done_at && t.remind_at && toDate(t.remind_at)!.getTime() <= now;
  const openCount = (rows ?? []).filter((t) => !t.done_at).length;

  return (
    <Layout>
      <div className="todo-page">
        <div className="todo-head">
          <div>
            <h1>My to-do list</h1>
            <p>Set an alarm on anything and Loop will remind you on WhatsApp. Snooze it from the message or from here.</p>
          </div>
        </div>
        {!linked && <div className="todo-warn"><RiWhatsappLine /> Your WhatsApp isn't linked to Loop, so alarms will only show here. Ask an admin to link it under AI Assistant.</div>}

        <form className="todo-add" onSubmit={add}>
          <input className="todo-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What do you need to do?" maxLength={300} aria-label="To-do" />
          <label className="todo-alarm"><RiAlarmLine aria-hidden />
            <input type="datetime-local" value={alarm} onChange={(e) => setAlarm(e.target.value)} aria-label="Alarm time (optional)" />
          </label>
          <button type="submit" className="btn btn-primary" disabled={!title.trim()}>Add</button>
          <div className="todo-quick">Alarm in:
            {[[15, '15 min'], [60, '1 hr'], [180, '3 hr']].map(([m, l]) => <button type="button" key={m} onClick={() => quick(Number(m))}>{l}</button>)}
            {alarm && <button type="button" onClick={() => setAlarm('')}>No alarm</button>}
          </div>
        </form>

        <div className="todo-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'open'} className={tab === 'open' ? 'on' : ''} onClick={() => setTab('open')}>To do ({openCount})</button>
          <button role="tab" aria-selected={tab === 'done'} className={tab === 'done' ? 'on' : ''} onClick={() => setTab('done')}>Done ({(rows ?? []).length - openCount})</button>
        </div>

        {rows === null ? <p className="todo-empty">Loading…</p> : !list.length ? <p className="todo-empty">{tab === 'open' ? 'Nothing to do. Add your first task above.' : 'Nothing finished yet.'}</p> : (
          <ul className="todo-list">
            {list.map((t) => {
              const at = toDate(t.remind_at);
              return (
                <li key={t.id} className={`todo-item${ringing(t) ? ' ringing' : ''}${t.done_at ? ' done' : ''}`}>
                  <button className="todo-check" aria-label={t.done_at ? 'Mark not done' : 'Mark done'} onClick={() => act(todosApi.update(t.id, { done: !t.done_at }))}>{t.done_at && <RiCheckLine />}</button>
                  <div className="todo-body">
                    <div className="todo-text">{t.title}</div>
                    {at && !t.done_at && (
                      <div className="todo-meta">
                        <RiAlarmLine aria-hidden /> {ringing(t) ? <b>Alarm · {fmt(at)}</b> : fmt(at)}
                        {t.snooze_count > 0 && <span> · snoozed {t.snooze_count}×</span>}
                        <input type="datetime-local" className="todo-edit" value={local(at)} aria-label="Change alarm time"
                          onChange={(e) => e.target.value && act(todosApi.update(t.id, { remind_at: new Date(e.target.value).toISOString() }))} />
                      </div>
                    )}
                    {ringing(t) && (
                      <div className="todo-snooze">Snooze:
                        {SNOOZE.map(([m, l]) => <button key={m} onClick={() => act(todosApi.snooze(t.id, m))}>{l}</button>)}
                      </div>
                    )}
                  </div>
                  {!at && !t.done_at && <button className="todo-icon" aria-label="Add alarm" title="Add alarm (in 1 hour)" onClick={() => act(todosApi.update(t.id, { remind_at: new Date(Date.now() + 3600_000).toISOString() }))}><RiAlarmLine /></button>}
                  <button className="todo-icon" aria-label="Delete" title="Delete" onClick={() => act(todosApi.remove(t.id))}><RiDeleteBinLine /></button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Layout>
  );
}

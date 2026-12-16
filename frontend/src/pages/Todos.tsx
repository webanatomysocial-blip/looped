// My to-do list. A to-do can have an alarm: at that time Loop sends a WhatsApp message (with snooze links).
// A ringing alarm also shows here with snooze buttons. Grouped: ringing now, today, later, no alarm, done.
import { useEffect, useRef, useState } from 'react';
import { RiAlarmLine, RiDeleteBinLine, RiCheckLine, RiWhatsappLine, RiAddLine, RiCloseLine, RiZzzLine, RiCalendarCheckLine } from 'react-icons/ri';
import Layout from '../components/Layout/Layout';
import { todosApi } from '../services/api';
import { notify } from '../components/UI/dialogs';
import '../css/pages/Todos.css';

type Todo = { id: number; title: string; remind_at: any; reminded_at: any; done_at: any; snooze_count: number };
// The server may send an ISO string, "YYYY-MM-DD HH:MM:SS" (UTC) or epoch ms
const toDate = (v: any) => v == null ? null : /^\d+$/.test(String(v)) ? new Date(Number(v)) : new Date(/[TZ]/.test(String(v)) ? v : String(v).replace(' ', 'T') + 'Z');
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const time = (d: Date) => d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
function nice(d: Date) {
  const now = new Date(), tmr = new Date(now.getTime() + 864e5);
  if (sameDay(d, now)) return `Today, ${time(d)}`;
  if (sameDay(d, tmr)) return `Tomorrow, ${time(d)}`;
  return d.toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const at = (h: number, addDays = 0) => { const d = new Date(); d.setDate(d.getDate() + addDays); d.setHours(h, 0, 0, 0); return d; };
const presets = (): [string, Date][] => {
  const n = Date.now();
  const list: [string, Date][] = [['In 15 min', new Date(n + 15 * 6e4)], ['In 1 hour', new Date(n + 36e5)]];
  if (new Date().getHours() < 17) list.push(['This evening', at(18)]);
  list.push(['Tomorrow 10 am', at(10, 1)]);
  return list;
};
const SNOOZE: [number, string][] = [[10, '10 min'], [30, '30 min'], [60, '1 hour'], [1440, 'Tomorrow']];
const err = (e: any) => notify(e?.response?.data?.error || 'Could not save this', 'bad');

export default function Todos() {
  const [rows, setRows] = useState<Todo[] | null>(null);
  const [linked, setLinked] = useState(true);
  const [title, setTitle] = useState('');
  const [alarm, setAlarm] = useState<Date | null>(null);
  const [picker, setPicker] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [, tick] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const load = () => todosApi.list().then((r) => { setRows(r.data.todos); setLinked(r.data.whatsapp_linked); }).catch(() => setRows([]));
  useEffect(() => { load(); const t = setInterval(() => { tick((x) => x + 1); load(); }, 30_000); return () => clearInterval(t); }, []);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try { await todosApi.create({ title: title.trim(), remind_at: alarm ? alarm.toISOString() : null }); setTitle(''); setAlarm(null); setPicker(false); load(); input.current?.focus(); }
    catch (e) { err(e); }
  };
  const act = (p: Promise<any>, msg?: string) => p.then(() => { if (msg) notify(msg, 'good'); load(); }).catch(err);

  const now = new Date();
  const open = (rows ?? []).filter((t) => !t.done_at);
  const done = (rows ?? []).filter((t) => t.done_at);
  const d = (t: Todo) => toDate(t.remind_at);
  const ringing = open.filter((t) => d(t) && d(t)! <= now);
  const today = open.filter((t) => d(t) && d(t)! > now && sameDay(d(t)!, now));
  const later = open.filter((t) => d(t) && d(t)! > now && !sameDay(d(t)!, now));
  const noAlarm = open.filter((t) => !d(t));

  const Item = ({ t }: { t: Todo }) => {
    const when = d(t);
    const ring = !t.done_at && when && when <= now;
    return (
      <li className={`td-item${ring ? ' is-ringing' : ''}${t.done_at ? ' is-done' : ''}`}>
        <button className="td-check" aria-label={t.done_at ? 'Mark as not done' : 'Mark as done'}
          onClick={() => act(todosApi.update(t.id, { done: !t.done_at }), t.done_at ? undefined : 'Nice, done ✓')}><RiCheckLine /></button>
        <div className="td-main">
          <span className="td-title">{t.title}</span>
          {!t.done_at && (
            <div className="td-sub">
              {when ? (
                <label className={`td-pill${ring ? ' red' : ''}`} title="Change alarm">
                  <RiAlarmLine aria-hidden />{ring ? `Ringing · ${time(when)}` : nice(when)}
                  <input type="datetime-local" value={local(when)} aria-label="Change alarm time"
                    onChange={(e) => e.target.value && act(todosApi.update(t.id, { remind_at: new Date(e.target.value).toISOString() }))} />
                </label>
              ) : (
                <button className="td-pill ghost" onClick={() => act(todosApi.update(t.id, { remind_at: new Date(Date.now() + 36e5).toISOString() }), 'Alarm set for 1 hour from now')}>
                  <RiAlarmLine aria-hidden />Add alarm
                </button>
              )}
              {t.snooze_count > 0 && <span className="td-muted"><RiZzzLine aria-hidden /> {t.snooze_count}</span>}
            </div>
          )}
          {ring && (
            <div className="td-snooze" role="group" aria-label="Snooze">
              <span><RiZzzLine aria-hidden /> Snooze</span>
              {SNOOZE.map(([m, l]) => <button key={m} onClick={() => act(todosApi.snooze(t.id, m), `Snoozed for ${l === 'Tomorrow' ? 'a day' : l}`)}>{l}</button>)}
            </div>
          )}
        </div>
        <button className="td-del" aria-label="Delete" title="Delete" onClick={() => act(todosApi.remove(t.id))}><RiDeleteBinLine /></button>
      </li>
    );
  };
  const Group = ({ name, items, tone }: { name: string; items: Todo[]; tone?: string }) => !items.length ? null : (
    <section className="td-group">
      <h2 className={tone}>{name}<span>{items.length}</span></h2>
      <ul>{items.map((t) => <Item key={t.id} t={t} />)}</ul>
    </section>
  );

  return (
    <Layout>
      <div className="td-page">
        <header className="td-head">
          <div>
            <h1>To-do</h1>
            <p>{open.length ? `${open.length} open${ringing.length ? ` · ${ringing.length} ringing` : ''}${today.length ? ` · ${today.length} later today` : ''}` : 'Plan your day and get WhatsApp alarms.'}</p>
          </div>
          <span className={`td-wa${linked ? '' : ' off'}`}><RiWhatsappLine aria-hidden />{linked ? 'WhatsApp alarms on' : 'WhatsApp not linked'}</span>
        </header>
        {!linked && <p className="td-note">Your WhatsApp isn't linked to Loop yet, so alarms will only ring on this page. Ask an admin to link it from AI Assistant.</p>}

        <form className="td-composer" onSubmit={add}>
          <div className="td-row">
            <RiAddLine className="td-plus" aria-hidden />
            <input ref={input} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task, e.g. Send invoice to client" maxLength={300} aria-label="New task" />
            <button type="submit" className="td-add" disabled={!title.trim()}>Add</button>
          </div>
          <div className="td-chips">
            {alarm ? (
              <span className="td-chip on"><RiAlarmLine aria-hidden />{nice(alarm)}
                <button type="button" aria-label="Remove alarm" onClick={() => setAlarm(null)}><RiCloseLine /></button></span>
            ) : (
              <>
                <span className="td-chips-label"><RiAlarmLine aria-hidden /> Alarm</span>
                {presets().map(([l, v]) => <button type="button" key={l} className="td-chip" onClick={() => setAlarm(v)}>{l}</button>)}
                {picker
                  ? <input className="td-chip td-custom" type="datetime-local" autoFocus aria-label="Pick alarm time" onChange={(e) => e.target.value && setAlarm(new Date(e.target.value))} />
                  : <button type="button" className="td-chip" onClick={() => setPicker(true)}>Pick time…</button>}
              </>
            )}
          </div>
        </form>

        {rows === null ? <div className="td-empty">Loading…</div> : !open.length && !done.length ? (
          <div className="td-empty"><RiCalendarCheckLine aria-hidden /><b>Nothing on your list</b><span>Add a task above. Set an alarm and we'll ping you on WhatsApp.</span></div>
        ) : (
          <>
            {!open.length && <div className="td-empty small"><RiCalendarCheckLine aria-hidden /><b>All caught up</b></div>}
            <Group name="Ringing now" items={ringing} tone="red" />
            <Group name="Today" items={today} />
            <Group name="Upcoming" items={later} />
            <Group name="No alarm" items={noAlarm} />
            {!!done.length && (
              <section className="td-group">
                <button className="td-toggle" onClick={() => setShowDone(!showDone)} aria-expanded={showDone}>{showDone ? 'Hide' : 'Show'} completed ({done.length})</button>
                {showDone && <ul>{done.map((t) => <Item key={t.id} t={t} />)}</ul>}
              </section>
            )}
          </>
        )}
      </div>
    </Layout>
  );
}

// My to-do list. A to-do can have an alarm: at that time Loop sends a private WhatsApp message (with snooze links).
// Each alarm shows whether its WhatsApp message went out. A ringing alarm shows snooze buttons here too.
import PageIcon from '../components/Layout/PageIcon';
import { useEffect, useRef, useState } from 'react';
import { RiAlarmLine, RiDeleteBinLine, RiCheckLine, RiWhatsappLine, RiZzzLine, RiCalendarCheckLine, RiErrorWarningLine, RiTimeLine } from 'react-icons/ri';
import Layout from '../components/Layout/Layout';
import AlarmPicker, { alarmLabel, fromNow } from '../components/UI/AlarmPicker';
import { todosApi } from '../services/api';
import { notify } from '../components/UI/dialogs';
import '../css/pages/Todos.css';

type Wa = { status: string; error: string | null } | null;
type Todo = { id: number; title: string; remind_at: any; reminded_at: any; done_at: any; snooze_count: number; wa: Wa };
const toDate = (v: any) => v == null ? null : /^\d+$/.test(String(v)) ? new Date(Number(v)) : new Date(/[TZ]/.test(String(v)) ? v : String(v).replace(' ', 'T') + 'Z');
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const SNOOZE: [number, string][] = [[10, '10 min'], [30, '30 min'], [60, '1 hour'], [1440, 'Tomorrow']];
const WA_ERR: Record<string, string> = { not_linked: 'your WhatsApp is not linked', bad_destination: 'WhatsApp number not valid', expired: 'WhatsApp was offline too long', not_queued: 'not queued' };
const err = (e: any) => notify(e?.response?.data?.error || 'Could not save this', 'bad');

function WaBadge({ wa }: { wa: Wa }) {
  if (!wa) return null;
  if (wa.status === 'sent') return <span className="td-wa-s ok"><RiWhatsappLine aria-hidden /> Sent</span>;
  if (wa.status === 'pending' || wa.status === 'sending') return <span className="td-wa-s wait"><RiTimeLine aria-hidden /> Sending…</span>;
  return <span className="td-wa-s bad" title={wa.error ?? ''}><RiErrorWarningLine aria-hidden /> Not sent{wa.error && WA_ERR[wa.error] ? `: ${WA_ERR[wa.error]}` : ''}</span>;
}

export default function Todos() {
  const [rows, setRows] = useState<Todo[] | null>(null);
  const [linked, setLinked] = useState(true);
  const [title, setTitle] = useState('');
  const [alarm, setAlarm] = useState<Date | null>(null);
  const [picker, setPicker] = useState<number | 'new' | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [, tick] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const load = () => todosApi.list().then((r) => { setRows(r.data.todos); setLinked(r.data.whatsapp_linked); }).catch(() => setRows([]));
  useEffect(() => { load(); input.current?.focus(); const t = setInterval(() => { tick((x) => x + 1); load(); }, 20_000); return () => clearInterval(t); }, []);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      await todosApi.create({ title: title.trim(), remind_at: alarm ? alarm.toISOString() : null });
      if (alarm) notify(`Alarm set · ${alarmLabel(alarm)}`, 'good');
      setTitle(''); setAlarm(null); load(); input.current?.focus();
    } catch (e) { err(e); }
  };
  const act = (p: Promise<any>, msg?: string) => p.then(() => { if (msg) notify(msg, 'good'); load(); }).catch(err);
  const setTime = (t: Todo, d: Date | null) => act(todosApi.update(t.id, { remind_at: d ? d.toISOString() : null }), d ? `Alarm set · ${alarmLabel(d)}` : 'Alarm removed');

  const now = new Date();
  const open = (rows ?? []).filter((t) => !t.done_at);
  const done = (rows ?? []).filter((t) => t.done_at);
  const d = (t: Todo) => toDate(t.remind_at);
  const groups: [string, Todo[], string?][] = [
    ['Ringing now', open.filter((t) => d(t) && d(t)! <= now), 'red'],
    ['Today', open.filter((t) => d(t) && d(t)! > now && sameDay(d(t)!, now))],
    ['Upcoming', open.filter((t) => d(t) && d(t)! > now && !sameDay(d(t)!, now))],
    ['No alarm', open.filter((t) => !d(t))],
  ];

  const item = (t: Todo) => {
    const when = d(t);
    const ring = !t.done_at && !!when && when <= now;
    return (
      <li key={t.id} className={`td-item${ring ? ' is-ringing' : ''}${t.done_at ? ' is-done' : ''}`}>
        <button className="td-check" aria-label={t.done_at ? 'Mark as not done' : 'Mark as done'}
          onClick={() => act(todosApi.update(t.id, { done: !t.done_at }), t.done_at ? undefined : 'Marked as done')}><RiCheckLine /></button>
        <div className="td-main">
          <span className="td-title">{t.title}</span>
          {!t.done_at && (
            <div className="td-sub">
              <div className="ap-anchor">
                <button className={`td-pill${ring ? ' red' : ''}${when ? '' : ' ghost'}`} onClick={() => setPicker(picker === t.id ? null : t.id)} aria-haspopup="dialog">
                  <RiAlarmLine aria-hidden />{when ? (ring ? `Ringing · ${alarmLabel(when)}` : `${alarmLabel(when)} · ${fromNow(when)}`) : 'Set alarm'}
                </button>
                {picker === t.id && <AlarmPicker value={when} onChange={(v) => setTime(t, v)} onClose={() => setPicker(null)} />}
              </div>
              {ring && <WaBadge wa={t.wa} />}
              {t.snooze_count > 0 && <span className="td-muted"><RiZzzLine aria-hidden /> snoozed {t.snooze_count}×</span>}
            </div>
          )}
          {ring && (
            <div className="td-snooze" role="group" aria-label="Snooze">
              <span><RiZzzLine aria-hidden /> Snooze</span>
              {SNOOZE.map(([m, l]) => <button key={m} onClick={() => act(todosApi.snooze(t.id, m), `Snoozed · ${l}`)}>{l}</button>)}
            </div>
          )}
        </div>
        <button className="td-del" aria-label="Delete" title="Delete" onClick={() => act(todosApi.remove(t.id))}><RiDeleteBinLine /></button>
      </li>
    );
  };

  const ringing = groups[0][1].length;
  return (
    <Layout>
      <div className="page-wrap td-page">
        <header className="page-head">
          <PageIcon />
          <div>
            <h1 className="page-title">To-do</h1>
            <p className="page-subtitle">{open.length ? `${open.length} open${ringing ? ` · ${ringing} ringing` : ''}` : 'Plan your day. Set an alarm and Loop pings you on WhatsApp.'}</p>
          </div>
          <span className={`td-wa${linked ? '' : ' off'}`}><RiWhatsappLine aria-hidden />{linked ? 'WhatsApp alarms on' : 'WhatsApp not linked'}</span>
        </header>
        {!linked && <p className="td-note"><b>Alarms can't reach your WhatsApp yet.</b> Your number isn't linked to Loop. Ask an admin to link it from <b>AI Assistant → Identities</b>. Until then, alarms only ring on this page.</p>}

        <form className="td-composer" onSubmit={add}>
          <input ref={input} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What do you need to do?" maxLength={300} aria-label="New task" />
          <div className="ap-anchor">
            <button type="button" className={`td-alarm-btn${alarm ? ' on' : ''}`} onClick={() => setPicker(picker === 'new' ? null : 'new')} aria-haspopup="dialog">
              <RiAlarmLine aria-hidden />{alarm ? alarmLabel(alarm) : 'Alarm'}
            </button>
            {picker === 'new' && <AlarmPicker value={alarm} onChange={setAlarm} onClose={() => setPicker(null)} align="right" />}
          </div>
          <button type="submit" className="btn-yellow td-add" disabled={!title.trim()}>Add</button>
        </form>

        {rows === null ? <div className="td-empty is-loading">Loading…</div> : !open.length && !done.length ? (
          <div className="card blank"><RiCalendarCheckLine aria-hidden /><b>Nothing on your list</b><span>Type a task above, tap Alarm to pick a time, and we'll message you on WhatsApp.</span></div>
        ) : (
          <>
            {!open.length && <div className="card blank"><RiCalendarCheckLine aria-hidden /><b>All caught up</b></div>}
            {groups.map(([name, items, tone]) => !items.length ? null : (
              <section className="td-group" key={name}>
                <h2 className={tone}>{name}<span>{items.length}</span></h2>
                <ul>{items.map(item)}</ul>
              </section>
            ))}
            {!!done.length && (
              <section className="td-group">
                <button className="td-toggle" onClick={() => setShowDone(!showDone)} aria-expanded={showDone}>{showDone ? 'Hide' : 'Show'} completed ({done.length})</button>
                {showDone && <ul>{done.map(item)}</ul>}
              </section>
            )}
          </>
        )}
      </div>
    </Layout>
  );
}

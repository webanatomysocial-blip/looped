import { Check, Pause, Play } from 'lucide-react';
import { RollTime, TimeRing } from './Timer';

interface Ticket { id: number; title: string; project_name?: string | null; timer_running?: boolean }
interface Props<T extends Ticket> {
  tickets: T[];
  /** The ticket to offer when no timer is running */
  next?: T;
  seconds: (t: T) => number;
  estimate: (t: T) => number;
  total: number;
  capacity: number;
  status: string;
  canFinish: boolean;
  onTimer: (id: number, action: 'start' | 'pause' | 'done', t?: T) => void;
  onOpen: (id: number) => void;
}

const SHADES = ['#222', '#878787', '#ccc', '#5a5a5a'];
const clock = (s: number) => [s / 3600, (s % 3600) / 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':');
const short = (s: number) => (s < 60 ? `${Math.floor(s)}s` : [s >= 3600 && `${Math.floor(s / 3600)}h`, Math.floor((s % 3600) / 60) > 0 && `${Math.floor((s % 3600) / 60)}m`].filter(Boolean).join(' '));

/** Ticket time on the dashboard: the ticket in hand, then today drawn as one bar, a block per ticket */
export default function WorkTracker<T extends Ticket>({ tickets, next, seconds, estimate, total, capacity, status, canFinish, onTimer, onOpen }: Props<T>) {
  const running = tickets.find((t) => t.timer_running);
  const t = running ?? next;
  const worked = tickets.filter((x) => seconds(x) > 0).sort((a, b) => Number(!!b.timer_running) - Number(!!a.timer_running) || seconds(b) - seconds(a));
  const full = Math.max(capacity, total, 1);
  const colour = (x: T, i: number) => (x.timer_running ? '#ffdd00' : SHADES[i % SHADES.length]);
  return (
    <section className={`card work${running ? ' work--on' : ''}`} aria-label="Ticket time">
      <div className="work__now">
        {t && <TimeRing part={estimate(t) > 0 ? seconds(t) / estimate(t) : 0}>
          <button type="button" className="work__play" aria-label={running ? 'Pause' : 'Start'} onClick={() => onTimer(t.id, running ? 'pause' : 'start')}>{running ? <Pause size={24} fill="currentColor" strokeWidth={0} /> : <Play size={24} fill="currentColor" strokeWidth={0} />}</button>
        </TimeRing>}
        <div className="work__text">
          <small>{running ? 'Working on' : t ? 'Up next' : 'Ticket time'}</small>
          {t ? <button type="button" className="work__title" onClick={() => onOpen(t.id)}>{t.title}</button> : <b className="work__title">Nothing to start right now</b>}
          {t?.project_name && <small>{t.project_name}</small>}
        </div>
        {t && <div className="work__time">
          <b><RollTime text={clock(seconds(t))} /></b>
          <small>{estimate(t) > 0 ? `of ${short(estimate(t))} estimate` : 'on this ticket today'}</small>
        </div>}
        {running && canFinish && <button type="button" className="btn-primary" onClick={() => onTimer(running.id, 'done', running)}><Check size={16} /> Done</button>}
      </div>
      <div className="work__day">
        <div className="work__day-head"><span><b>{short(total)}</b> tracked today of {short(capacity)}</span><span>{status}</span></div>
        <div className="work__bar">
          {worked.map((x, i) => <i key={x.id} title={`${x.title}: ${short(seconds(x))}`} style={{ width: `${(seconds(x) / full) * 100}%`, background: colour(x, i) }} />)}
        </div>
        {worked.length > 0 && <ul className="work__key">
          {worked.slice(0, 4).map((x, i) => <li key={x.id}><i style={{ background: colour(x, i) }} /><span>{x.title}</span><b>{short(seconds(x))}</b></li>)}
          {worked.length > 4 && <li>+{worked.length - 4} more</li>}
        </ul>}
      </div>
    </section>
  );
}

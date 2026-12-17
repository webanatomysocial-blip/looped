// Alarm time picker for to-dos: quick choices, then a day row and hour / minute / AM-PM selects.
// No native datetime input (it is fiddly and looks different on every browser).
import { useEffect, useRef, useState } from 'react';
import { RiAlarmLine, RiCloseLine } from 'react-icons/ri';

const atTime = (base: Date, h: number, m = 0) => { const d = new Date(base); d.setHours(h, m, 0, 0); return d; };
const addDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
export const alarmLabel = (d: Date) => {
  const now = new Date();
  const t = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Today, ${t}`;
  if (d.toDateString() === addDays(1).toDateString()) return `Tomorrow, ${t}`;
  return `${d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, ${t}`;
};
export const fromNow = (d: Date) => {
  const m = Math.round((d.getTime() - Date.now()) / 60_000);
  if (m <= 0) return 'now';
  if (m < 60) return `in ${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 24) return `in ${h} h${r ? ` ${r} min` : ''}`;
  const days = Math.round(h / 24);
  return `in ${days} day${days > 1 ? 's' : ''}`;
};

function quick(): [string, Date][] {
  const now = Date.now(), hour = new Date().getHours();
  const q: [string, Date][] = [['15 min', new Date(now + 15 * 6e4)], ['30 min', new Date(now + 30 * 6e4)], ['1 hour', new Date(now + 36e5)], ['3 hours', new Date(now + 3 * 36e5)]];
  if (hour < 18) q.push(['This evening · 6 pm', atTime(new Date(), 18)]);
  q.push(['Tomorrow · 10 am', atTime(addDays(1), 10)]);
  const mon = addDays(((8 - new Date().getDay()) % 7) || 7);
  q.push([`Monday · 10 am`, atTime(mon, 10)]);
  return q;
}

type Props = { value: Date | null; onChange: (d: Date | null) => void; onClose: () => void; align?: 'left' | 'right' };
export default function AlarmPicker({ value, onChange, onClose, align = 'left' }: Props) {
  const start = value ?? new Date(Date.now() + 36e5);
  const [day, setDay] = useState(() => { const d = new Date(start); d.setHours(0, 0, 0, 0); return d; });
  const [h12, setH12] = useState(((start.getHours() + 11) % 12) + 1);
  const [min, setMin] = useState(start.getMinutes());
  const [pm, setPm] = useState(start.getHours() >= 12);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const out = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', out); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc); };
  }, [onClose]);

  const picked = atTime(day, (h12 % 12) + (pm ? 12 : 0), min);
  const past = picked.getTime() <= Date.now();
  const days = Array.from({ length: 7 }, (_, i) => { const d = addDays(i); d.setHours(0, 0, 0, 0); return d; });
  const dayName = (d: Date, i: number) => i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-IN', { weekday: 'short' });
  const set = (d: Date) => { onChange(d); onClose(); };

  return (
    <div className={`ap-pop ap-${align}`} ref={box} role="dialog" aria-label="Set alarm">
      <div className="ap-head"><RiAlarmLine aria-hidden /> Remind me</div>
      <div className="ap-quick">
        {quick().map(([l, d]) => <button type="button" key={l} onClick={() => set(d)}>{l}</button>)}
      </div>
      <div className="ap-sep">or pick a time</div>
      <div className="ap-days" role="group" aria-label="Day">
        {days.map((d, i) => (
          <button type="button" key={i} className={d.getTime() === day.getTime() ? 'on' : ''} onClick={() => setDay(d)}>
            <span>{dayName(d, i)}</span><b>{d.getDate()}</b>
          </button>
        ))}
      </div>
      <div className="ap-label">Hour<div className="ap-ampm" role="group" aria-label="AM or PM">
          <button type="button" className={!pm ? 'on' : ''} onClick={() => setPm(false)}>AM</button>
          <button type="button" className={pm ? 'on' : ''} onClick={() => setPm(true)}>PM</button>
        </div></div>
      <div className="ap-grid ap-hours" role="group" aria-label="Hour">
        {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => <button type="button" key={h} className={h === h12 ? 'on' : ''} onClick={() => setH12(h)}>{h}</button>)}
      </div>
      <div className="ap-label">Minute</div>
      <div className="ap-grid ap-mins" role="group" aria-label="Minute">
        {Array.from({ length: 60 }, (_, m) => m).map((m) => <button type="button" key={m} className={m === min ? 'on' : ''} onClick={() => setMin(m)}>{String(m).padStart(2, '0')}</button>)}
      </div>
      <div className={`ap-preview${past ? ' bad' : ''}`}>{past ? 'That time has already passed' : `${alarmLabel(picked)} · ${fromNow(picked)}`}</div>
      <div className="ap-actions">
        {value && <button type="button" className="ap-remove" onClick={() => set(null as any)}><RiCloseLine aria-hidden /> Remove alarm</button>}
        <button type="button" className="ap-set" disabled={past} onClick={() => set(picked)}>Set alarm</button>
      </div>
    </div>
  );
}

import { useLayoutEffect, useRef, useState } from 'react';
import { calm, gsap } from '../Brand/motion';
import '../../css/UI/Timer.css';

const two = (n: number) => String(n).padStart(2, '0');
const spoken = (s: number) => `${Math.floor(s / 3600)} hours ${Math.floor((s % 3600) / 60)} minutes`;

/** One card of the flip clock. The top half falls, then the new bottom half lands. */
function Flap({ value }: { value: string }) {
  const [shown, setShown] = useState(value);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (value === shown) return;
    if (calm() || !ref.current) { setShown(value); return; }
    const q = gsap.utils.selector(ref);
    const t = gsap.timeline({ onComplete: () => setShown(value) });
    t.set(q('.flap__fall'), { visibility: 'visible', rotationX: 0 }).set(q('.flap__land'), { visibility: 'visible', rotationX: 90 })
      .to(q('.flap__fall'), { rotationX: -90, duration: 0.24, ease: 'power2.in' })
      .to(q('.flap__land'), { rotationX: 0, duration: 0.34, ease: 'bounce.out' })
      .set(q('.flap__fall, .flap__land'), { visibility: 'hidden' });
    return () => { t.kill(); };
  }, [value, shown]);
  return (
    <span className="flap" ref={ref}>
      <span className="flap__half flap__top"><b>{value}</b></span>
      <span className="flap__half flap__bottom"><b>{shown}</b></span>
      <span className="flap__half flap__top flap__fall"><b>{shown}</b></span>
      <span className="flap__half flap__bottom flap__land"><b>{value}</b></span>
    </span>
  );
}

/** The big clock: hours, minutes and seconds on flipping cards */
export function FlipClock({ seconds }: { seconds: number }) {
  const s = Math.max(0, Math.round(seconds));
  const parts: [string, string][] = [[two(Math.floor(s / 3600)), 'Hours'], [two(Math.floor((s % 3600) / 60)), 'Minutes'], [two(s % 60), 'Seconds']];
  return (
    <div className="flip" role="timer" aria-label={spoken(s)}>
      {parts.map(([v, label]) => (
        <div key={label} className="flip__part" aria-hidden>
          <span className="flip__cards">{v.split('').map((d, i) => <Flap key={i} value={d} />)}</span>
          <small>{label}</small>
        </div>
      ))}
    </div>
  );
}

function Digit({ char, live }: { char: string; live: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(char);
  useLayoutEffect(() => {
    if (last.current === char) return;
    last.current = char;
    if (live && ref.current && !calm()) gsap.fromTo(ref.current, { yPercent: 90, opacity: 0 }, { yPercent: 0, opacity: 1, duration: 0.35, ease: 'back.out(1.8)', clearProps: 'all' });
  }, [char, live]);
  return <span className="roll__box"><span ref={ref}>{char}</span></span>;
}

/** Time in a row or a label: while the timer runs, each digit that changes rolls in */
export function RollTime({ text, running = false }: { text: string; running?: boolean }) {
  return <span className={`roll${running ? ' roll--on' : ''}`} aria-label={text}><span aria-hidden>{text.split('').map((c, i) => <Digit key={text.length - i} char={c} live={running} />)}</span></span>;
}

/** How much of the estimate is used, drawn around a timer button */
const ROUND = 2 * Math.PI * 18;   // real length: pathLength is drawn as a full circle by some browsers at tiny values
export function TimeRing({ part, children }: { part: number; children: React.ReactNode }) {
  const p = Math.max(0, Math.min(1, part || 0));
  return (
    <span className={`time-ring${part > 1 ? ' time-ring--over' : ''}`}>
      <svg viewBox="0 0 40 40" aria-hidden><circle cx="20" cy="20" r="18" />{p > 0.004 && <circle cx="20" cy="20" r="18" strokeDasharray={`${p * ROUND} ${ROUND}`} />}</svg>
      {children}
    </span>
  );
}

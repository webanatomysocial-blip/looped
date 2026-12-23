import React, { useId, useLayoutEffect, useRef } from 'react';
import { gsap, calm } from './motion';
import { GAPS, LINE, OVERS, PIECES } from './knotPath';

type Props = { size?: number | string; colors?: [string, string, string]; className?: string; draw?: boolean; tickets?: number };

/** The Loooped knot. `draw` draws it on arrival; `tickets` sends that many cards travelling along the line. */
export default function Knot({ size = 40, colors = ['#fff', '#fff', '#fff'], className, draw, tickets = 0 }: Props) {
  const id = useId().replace(/:/g, '');
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    if (calm() || !ref.current || (!draw && !tickets)) return;
    const ctx = gsap.context(() => {
      if (draw) gsap.from('.knot-line', { strokeDashoffset: 1, duration: 1.1, stagger: 0.28, ease: 'power2.inOut', clearProps: 'strokeDashoffset' });
      if (draw) gsap.from('.knot-over', { opacity: 0, duration: 0.3, delay: 1.5 });
      gsap.utils.toArray<SVGElement>('.knot-ticket').forEach((el, i) => {
        const at = i / tickets;
        gsap.to(el, { motionPath: { path: LINE, autoRotate: true, start: at, end: at + 1 }, duration: 26, ease: 'none', repeat: -1 });
        if (draw) gsap.from(el, { opacity: 0, duration: 0.4, delay: 1.4 + i * 0.15 });
      });
    }, ref);
    return () => ctx.revert();
  }, [draw, tickets]);
  return (
    <svg ref={ref} className={className} width={size} height={size} viewBox="0 0 100 100" fill="none" aria-hidden="true">
      <mask id={id} maskUnits="userSpaceOnUse" x="-10" y="-10" width="120" height="120">
        <rect x="-10" y="-10" width="120" height="120" fill="#fff" />
        {GAPS.map((d) => <path key={d} d={d} stroke="#000" strokeWidth="16" />)}
      </mask>
      <g mask={`url(#${id})`} strokeWidth="11">
        {PIECES.map((d, i) => <path key={d} className="knot-line" d={d} stroke={colors[i]} pathLength={1} strokeDasharray="1" />)}
      </g>
      {OVERS.map((d, i) => <path key={d} className="knot-over" d={d} stroke={colors[i]} strokeWidth="11" />)}
      {!calm() && Array.from({ length: tickets }, (_, i) => (
        <g key={i} className="knot-ticket"><rect x="-4" y="-2.8" width="8" height="5.6" rx="1.6" fill="#000" /><path d="M-2 0h4" stroke="#fff" strokeWidth="1" strokeLinecap="round" /></g>
      ))}
    </svg>
  );
}

export const PageLoader = () => <div className="page-loader" role="status" aria-label="Loading"><Knot size={64} colors={['#000', '#ffdd00', '#878787']} /></div>;

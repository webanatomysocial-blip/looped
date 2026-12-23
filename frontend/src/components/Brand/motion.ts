import { gsap } from 'gsap';
import { MotionPathPlugin } from 'gsap/MotionPathPlugin';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(MotionPathPlugin, ScrollTrigger);
export { gsap, ScrollTrigger };

/** People who ask their device for less motion get none */
export const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const CARDS = '.card, .tasks-table-wrap, .assets-table-wrap, .approval-card, .dash-kpi, .tp-tile, .hr-stat, .att-stat, .rp-kpi, .report-stat-card, .tc-summary-stat, .user-card, .settings-card, .dash-attn, .filter-tab';
const ROWS = '.data-table tbody tr, .home-list-item, .attn-item';
const NUMBERS = '.tp-tile b, .dash-kpi__value, .hr-stat__value, .att-stat__value, .rp-kpi__val, .report-stat-card__value';
const DIALOGS = '.modal-box, .modal, .dlg, .drawer-panel, .sidebar__more-panel';

// Elements a page positions or fades itself are left alone. clearProps matters: a leftover transform would trap fixed drawers inside a card.
const free = (el: HTMLElement) => !el.style.transform && !el.style.opacity;

function countUp(el: HTMLElement) {
  const node = el.firstChild;
  const m = node?.nodeType === 3 && /^(\d[\d,]*)(\.\d+)?$/.exec(node.nodeValue!.trim());
  if (!node || !m || Number(m[1].replace(/,/g, '')) < 2) return;
  const final = node.nodeValue!, places = m[2] ? m[2].length - 1 : 0, o = { v: 0 };
  let last = final;
  const t = gsap.to(o, {
    v: Number(final.replace(/,/g, '')), duration: 0.9, ease: 'power3.out',
    // React changed the number meanwhile: its value wins
    onUpdate: () => { if (node.nodeValue !== last) { t.kill(); return; } node.nodeValue = last = o.v.toLocaleString('en-IN', { minimumFractionDigits: places, maximumFractionDigits: places }); },
    onComplete: () => { if (node.nodeValue === last) node.nodeValue = final; },
  });
}

function openDialog(el: HTMLElement) {
  const drawer = el.matches('.drawer-panel'), side = el.matches('.sidebar__more-panel'), phone = window.innerWidth <= 600;
  gsap.from(el, { ...(drawer ? { x: 120 } : side && !phone ? { x: -30, scale: 0.94, transformOrigin: 'left top' } : phone ? { y: 120 } : { y: 40, scale: 0.92 }), opacity: 0, duration: drawer ? 0.5 : 0.45, ease: drawer ? 'power4.out' : 'back.out(1.5)', clearProps: 'transform,opacity' });
  const inner = side ? el.querySelectorAll('.sidebar__more-item') : [];
  if (inner.length) gsap.from(inner, { y: 16, opacity: 0, duration: 0.35, stagger: 0.02, delay: 0.08, ease: 'power2.out', clearProps: 'transform,opacity' });
}

/** Animates whatever pages put on screen: cards, rows and numbers once per page visit, dialogs every time they open. */
export function startMotion() {
  if (calm()) return () => {};
  let path = location.pathname, until = performance.now() + 2500;
  let done = new WeakSet<Element>();
  const pick = (root: HTMLElement, sel: string) => [...(root.matches(sel) ? [root] : []), ...root.querySelectorAll<HTMLElement>(sel)].filter((e) => !done.has(e) && free(e));
  const show = (roots: HTMLElement[]) => {
    const dialogs = roots.flatMap((r) => pick(r, DIALOGS));
    dialogs.forEach((d) => { done.add(d); openDialog(d); });
    if (location.pathname !== path) { path = location.pathname; until = performance.now() + 2500; }
    if (performance.now() > until) return;   // later updates (typing, filters, live refresh) never replay the entrance
    const main = roots.filter((r) => r.closest('.layout__main') || r.querySelector('.layout__main'));
    const inPage = (e: HTMLElement) => !!e.closest('.layout__main') && !e.closest(DIALOGS) && e.getBoundingClientRect().top < window.innerHeight;
    const go = (sel: string, vars: gsap.TweenVars) => {
      const els = main.flatMap((r) => pick(r, sel)).filter(inPage).slice(0, 40);
      els.forEach((e) => done.add(e));
      if (els.length) gsap.from(els, { opacity: 0, clearProps: 'transform,opacity', ...vars });
    };
    main.flatMap((r) => pick(r, NUMBERS)).filter(inPage).forEach((e) => { done.add(e); countUp(e); });
    go('h1, .page-title', { x: -24, duration: 0.5, ease: 'power3.out' });
    go(CARDS, { y: 28, scale: 0.97, duration: 0.55, stagger: { amount: 0.35 }, ease: 'back.out(1.4)' });
    go(ROWS, { x: -14, duration: 0.35, stagger: { amount: 0.3 }, delay: 0.12, ease: 'power2.out' });
  };
  const seen = new MutationObserver((list) => {
    const roots = list.flatMap((m) => [...m.addedNodes]).filter((n): n is HTMLElement => n instanceof HTMLElement && n.isConnected);
    if (roots.length) show(roots);
  });
  seen.observe(document.body, { childList: true, subtree: true });
  show([document.body]);
  return () => { seen.disconnect(); done = new WeakSet(); };
}

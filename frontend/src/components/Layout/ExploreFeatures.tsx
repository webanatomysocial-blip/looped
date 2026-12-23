// Right-edge "Explore new features" tab, plus a one-time guide the first time someone opens each new module.
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { RiSparkling2Line, RiCloseLine, RiArrowRightSLine } from 'react-icons/ri';
import { useAuth } from '../../contexts/AuthContext';
import Modal from '../UI/Modal';
import '../../css/Layout/ExploreFeatures.css';

const STAFF = ['admin', 'manager', 'employee'];
// Add new modules at the top. `match` = the path (and optional ?section) that opens the guide.
const FEATURES = [
  { key: 'client-hours', title: 'Client Hours', to: '/client-hours', roles: ['admin', 'manager'], blurb: 'Tracked hours per client and project.',
    steps: ['Pick a period at the top (this month by default) or set your own dates.', 'Clients are listed with their total hours; each project shows its hours, tickets and people.', 'Click a project to see every ticket under it, who worked on it and for how long.', 'Click a ticket title to open the full ticket.'] },
  { key: 'todos', title: 'To-do list', to: '/todos', roles: STAFF, blurb: 'Personal tasks with WhatsApp alarms.',
    steps: ['Type a task and press Add.', 'Set an alarm: you get a WhatsApp message at that time, with snooze links.', 'Each alarm shows whether the WhatsApp message was sent.', 'Tick a task to complete it; completed ones are hidden until you show them.'] },
  { key: 'profile-setup', title: 'Profile setup', to: '/settings?section=employee', roles: STAFF, blurb: 'Finish your profile, ID and bank details.',
    steps: ['Upload a profile photo (required).', 'Fill PAN, Aadhaar, bank and phone. Details already on file stay as they are.', 'Add front and back photos of your PAN and Aadhaar, by camera or upload (1 MB each).', 'Everything sensitive is encrypted; only you and admins can open the ID photos.'] },
  { key: 'team-capacity', title: 'Team Capacity', to: '/team-capacity', roles: ['admin', 'manager'], blurb: 'Who is working on what, and how much.',
    steps: ['Pick a person at the top, or leave it on everyone.', 'Right now shows who is on the clock.', 'Click any box in Overview to see the tickets or days behind the number.', 'Rankings and the last 6 months follow below.'] },
  { key: 'policies', title: 'Policies', to: '/settings?section=policies', roles: STAFF, blurb: 'Attendance and leave policy documents.',
    steps: ['Open Settings, then Policies.', 'Switch between the attendance and leave policy; they open right on the page.'] },
  { key: 'payslips', title: 'Payslips', to: '/payroll', roles: STAFF, blurb: 'Monthly payslips as a one-page PDF.',
    steps: ['Open Payroll to see your payslips by month.', 'Open a payslip to view it, then Download PDF to save or print it.'] },
];
type F = (typeof FEATURES)[number];

const seenKey = (uid: number, key: string) => `guide-seen:${uid}:${key}`;
// A feature stays in the tab for 2 days from the first time a person sees it there; modules added later show up fresh
const SHOW_MS = 2 * 86_400_000;
const fresh = (uid: number, key: string) => {
  const k = `xf-first:${uid}:${key}`, first = Number(localStorage.getItem(k)) || Date.now();
  if (!localStorage.getItem(k)) localStorage.setItem(k, String(first));
  return Date.now() - first < SHOW_MS;
};
const matches = (f: F, path: string, search: string) => {
  const [p, q] = f.to.split('?');
  return path === p && (!q || new URLSearchParams(search).get('section') === new URLSearchParams(q).get('section'));
};

export default function ExploreFeatures() {
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<F | null>(null);
  const [, bump] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (!user || !STAFF.includes(user.role)) return null;
  const mine = FEATURES.filter((f) => f.roles.includes(user.role));
  const auto = mine.find((f) => matches(f, pathname, search) && !localStorage.getItem(seenKey(user.id, f.key)));
  const guide = shown ?? auto;
  const listed = mine.filter((f) => fresh(user.id, f.key));
  const close = () => { if (guide) localStorage.setItem(seenKey(user.id, guide.key), '1'); setShown(null); bump((n) => n + 1); };

  return (
    <>
      {listed.length > 0 && <div ref={box} className={open ? 'xf is-open' : 'xf'}>
        <button type="button" className="xf-tab" aria-label={open ? 'Close new features' : 'Explore new features'} onClick={() => setOpen(!open)} aria-expanded={open}>{open ? <RiCloseLine aria-hidden /> : <RiSparkling2Line aria-hidden />}<span>Explore new features</span></button>
        {/* stays on the page while closed (hidden), so closing can animate too */}
        <aside className="xf-panel" aria-label="New features" aria-hidden={!open}>
          <header><b>New features</b><button type="button" className="xf-x" onClick={() => setOpen(false)} aria-label="Close"><RiCloseLine /></button></header>
          {listed.map((f) => (
            <div key={f.key} className="xf-item">
              <button type="button" className="xf-go" onClick={() => { setOpen(false); navigate(f.to); }}>
                <span><b>{f.title}</b>{!localStorage.getItem(seenKey(user.id, f.key)) && <em>New</em>}<small>{f.blurb}</small></span><RiArrowRightSLine aria-hidden />
              </button>
              <button type="button" className="xf-guide" onClick={() => { setOpen(false); setShown(f); }}>Guide</button>
            </div>
          ))}
        </aside>
      </div>}
      {guide && (
        <Modal title={`Guide: ${guide.title}`} onClose={close} size="sm">
          <p className="xf-blurb">{guide.blurb}</p>
          <ol className="xf-steps">{guide.steps.map((s) => <li key={s}>{s}</li>)}</ol>
          <div className="xf-actions">
            {!matches(guide, pathname, search) && <button type="button" className="btn-secondary" onClick={() => { close(); navigate(guide.to); }}>Open {guide.title}</button>}
            <button type="button" className="btn-primary" onClick={close}>Got it</button>
          </div>
        </Modal>
      )}
    </>
  );
}

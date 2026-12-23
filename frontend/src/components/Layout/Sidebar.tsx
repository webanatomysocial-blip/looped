import React, { useEffect, useLayoutEffect, useState, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  RiDashboardLine, RiFolderOpenLine, RiCheckboxLine, RiThumbUpLine,
  RiArchiveLine, RiBarChart2Line, RiBellLine, RiChat1Line,
  RiGroupLine, RiAlarmWarningLine, RiUserVoiceLine, RiSettings4Line, RiLogoutBoxRLine,
  RiMagicLine, RiLayoutGridLine, RiCloseLine, RiSearchEyeLine,
  RiHeartPulseLine, RiFileCheckLine, RiMegaphoneLine, RiLightbulbFlashLine,
  RiMailAddLine, RiMapPin2Line, RiTicket2Line, RiRobot2Line, RiCalendarLine, RiTimeLine, RiUserSearchLine, RiCalendarEventLine, RiFingerprintLine, RiSuitcaseLine, RiCustomerService2Line, RiMoneyRupeeCircleLine, RiLifebuoyLine, RiTeamLine, RiTodoLine, RiTimerLine,
} from 'react-icons/ri';
import { useAuth } from '../../contexts/AuthContext';
import { notificationsApi, messagesApi } from '../../services/api';
import { Role } from '../../types';
import Knot from '../Brand/Knot';
import { calm, gsap } from '../Brand/motion';
import { tone } from '../UI/Avatar';
import '../../css/Layout/Sidebar.css';
import { passesCategoryGate } from '../../utils/pageAccess';

// Each page draws its own sidebar, so the last position lives here: the highlight slides on from it
let lastSpot: { x: number; y: number; width: number; height: number } | null = null;

type NavItem = { to: string; icon: React.ElementType; label: string };
type NavGroup = { top: NavItem[]; more: NavItem[] };
const HR_PATHS = ['/attendance', '/leave', '/regularisation', '/holidays', '/payroll', '/hr-desk', '/help-desk'];

export const NAV: Record<Role, NavGroup> = {
  admin: {
    top: [
      { to: '/dashboard',          icon: RiDashboardLine,  label: 'Dashboard' },
      { to: '/projects',           icon: RiFolderOpenLine, label: 'Projects' },
      { to: '/tasks',              icon: RiCheckboxLine,   label: 'Tickets' },
      { to: '/team-capacity',      icon: RiHeartPulseLine, label: 'Team Capacity' },
      { to: '/calendar',           icon: RiCalendarLine,   label: 'Calendar' },
      { to: '/todos',              icon: RiTodoLine,       label: 'To-do' },
      { to: '/approvals',          icon: RiThumbUpLine,    label: 'Approvals' },
      { to: '/assets',             icon: RiArchiveLine,    label: 'Assets' },
      { to: '/recruitment',        icon: RiUserSearchLine, label: 'Recruitment' },
      { to: '/messages',           icon: RiChat1Line,      label: 'Messages' },
    ],
    more: [
      { to: '/reports',            icon: RiBarChart2Line,  label: 'Reports' },
      { to: '/project-reports',    icon: RiLayoutGridLine, label: 'Project Costs' },
      { to: '/xlr8',               icon: RiLightbulbFlashLine, label: 'XLR8' },
      { to: '/admin/ticket-types', icon: RiTicket2Line,    label: 'Ticket Types' },
      { to: '/admin/assistant', icon: RiRobot2Line, label: 'AI Assistant' },
      { to: '/client-hours',       icon: RiTimerLine,      label: 'Client Hours' },
      { to: '/my-interviews',      icon: RiUserVoiceLine,  label: 'My Interviews' },
      { to: '/seo',                icon: RiSearchEyeLine,  label: 'SEO' },
      { to: '/local-seo',          icon: RiMapPin2Line,    label: 'Local Dominator' },
      { to: '/ads',                icon: RiMegaphoneLine,  label: 'Ads' },
      { to: '/content',            icon: RiMagicLine,      label: 'Content AI' },
      { to: '/admin/users',        icon: RiGroupLine,      label: 'Users' },
      { to: '/escalations',        icon: RiAlarmWarningLine, label: 'Escalations' },
      { to: '/contact-forms',      icon: RiMailAddLine,    label: 'Contact Forms' },
      { to: '/regularisation',     icon: RiTimeLine,       label: 'Regularisation' },
      { to: '/attendance',         icon: RiFingerprintLine, label: 'Attendance' },
      { to: '/leave',              icon: RiSuitcaseLine,   label: 'Leave' },
      { to: '/hr-desk',            icon: RiCustomerService2Line, label: 'HR desk' },
      { to: '/help-desk',          icon: RiLifebuoyLine,   label: 'Help desk' },
      { to: '/payroll',            icon: RiMoneyRupeeCircleLine, label: 'Payroll' },
      { to: '/holidays',           icon: RiCalendarEventLine, label: 'Holidays' },
    ],
  },
  manager: {
    top: [
      { to: '/dashboard',          icon: RiDashboardLine,  label: 'Dashboard' },
      { to: '/projects',           icon: RiFolderOpenLine, label: 'Projects' },
      { to: '/tasks',              icon: RiCheckboxLine,   label: 'Tickets' },
      { to: '/team-capacity',      icon: RiHeartPulseLine, label: 'Team Capacity' },
      { to: '/calendar',           icon: RiCalendarLine,   label: 'Calendar' },
      { to: '/todos',              icon: RiTodoLine,       label: 'To-do' },
      { to: '/approvals',          icon: RiThumbUpLine,    label: 'Approvals' },
      { to: '/assets',             icon: RiArchiveLine,    label: 'Assets' },
      { to: '/recruitment',        icon: RiUserSearchLine, label: 'Recruitment' },
      { to: '/messages',           icon: RiChat1Line,      label: 'Messages' },
    ],
    more: [
      { to: '/admin/users',        icon: RiGroupLine,      label: 'Users' },
      { to: '/escalations',        icon: RiAlarmWarningLine, label: 'Escalations' },
      { to: '/admin/assistant',    icon: RiRobot2Line,     label: 'AI Assistant' },
      { to: '/client-hours',       icon: RiTimerLine,      label: 'Client Hours' },
      { to: '/my-interviews',      icon: RiUserVoiceLine,  label: 'My Interviews' },
      { to: '/seo',                icon: RiSearchEyeLine,  label: 'SEO' },
      { to: '/local-seo',          icon: RiMapPin2Line,    label: 'Local Dominator' },
      { to: '/ads',                icon: RiMegaphoneLine,  label: 'Ads' },
      { to: '/content',            icon: RiMagicLine,      label: 'Content AI' },
      { to: '/contact-forms',      icon: RiMailAddLine,    label: 'Contact Forms' },
      { to: '/regularisation',     icon: RiTimeLine,       label: 'Regularisation' },
      { to: '/attendance',         icon: RiFingerprintLine, label: 'Attendance' },
      { to: '/leave',              icon: RiSuitcaseLine,   label: 'Leave' },
      { to: '/hr-desk',            icon: RiCustomerService2Line, label: 'HR desk' },
      { to: '/help-desk',          icon: RiLifebuoyLine,   label: 'Help desk' },
      { to: '/payroll',            icon: RiMoneyRupeeCircleLine, label: 'Payroll' },
      { to: '/holidays',           icon: RiCalendarEventLine, label: 'Holidays' },
    ],
  },
  employee: {
    top: [
      { to: '/dashboard',          icon: RiDashboardLine,  label: 'Dashboard' },
      { to: '/tasks',              icon: RiCheckboxLine,   label: 'Tickets' },
      { to: '/calendar',           icon: RiCalendarLine,   label: 'Calendar' },
      { to: '/todos',              icon: RiTodoLine,       label: 'To-do' },
      { to: '/approvals',          icon: RiThumbUpLine,    label: 'Approvals' },
      { to: '/assets',             icon: RiArchiveLine,    label: 'Assets' },
      { to: '/messages',           icon: RiChat1Line,      label: 'Messages' },
    ],
    more: [
      { to: '/seo',                icon: RiSearchEyeLine,  label: 'SEO' },
      { to: '/local-seo',          icon: RiMapPin2Line,    label: 'Local Dominator' },
      { to: '/ads',                icon: RiMegaphoneLine,  label: 'Ads' },
      { to: '/content',            icon: RiMagicLine,      label: 'Content AI' },
      { to: '/contact-forms',      icon: RiMailAddLine,    label: 'Contact Forms' },
      { to: '/my-interviews',      icon: RiUserVoiceLine,  label: 'My Interviews' },
      { to: '/attendance',         icon: RiFingerprintLine, label: 'Attendance' },
      { to: '/leave',              icon: RiSuitcaseLine,   label: 'Leave' },
      { to: '/hr-desk',            icon: RiCustomerService2Line, label: 'HR desk' },
      { to: '/help-desk',          icon: RiLifebuoyLine,   label: 'Help desk' },
      { to: '/payroll',            icon: RiMoneyRupeeCircleLine, label: 'Payroll' },
      { to: '/holidays',           icon: RiCalendarEventLine, label: 'Holidays' },
    ],
  },
  client: {
    top: [
      { to: '/dashboard',          icon: RiDashboardLine,  label: 'Dashboard' },
      { to: '/projects',           icon: RiFolderOpenLine, label: 'Projects' },
      { to: '/approvals',          icon: RiThumbUpLine,    label: 'Reviews' },
      { to: '/messages',           icon: RiChat1Line,      label: 'Messages' },
    ],
    more: [],
  },
};

export default function Sidebar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [unread, setUnread] = useState(0);
  const [unreadMsg, setUnreadMsg] = useState(0);
  const [tooltip, setTooltip] = useState<string | null>(null);
  const [open, setOpen] = useState<null | 'more' | 'hr'>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const hrRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!user || user.role === 'client') return;
    const fetch = () => notificationsApi.unreadCount().then((r) => setUnread(r.data.count)).catch(() => {});
    fetch();
    const id = setInterval(fetch, 30000);
    return () => clearInterval(id);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const fetch = () => messagesApi.unreadCount().then((r) => setUnreadMsg(r.data.count)).catch(() => {});
    fetch();
    const id = setInterval(fetch, 20000);
    return () => clearInterval(id);
  }, [user]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!moreRef.current?.contains(t) && !hrRef.current?.contains(t)) setOpen(null);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);


  const navRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const nav = navRef.current, pill = pillRef.current;
    if (!nav || !pill) return;
    const place = (move: boolean) => {
      const on = nav.querySelector<HTMLElement>('.sidebar__item.active');
      on?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      nav.classList.toggle('sidebar__nav--pill', !!on);
      if (!on) { gsap.set(pill, { opacity: 0 }); return; }
      const a = on.getBoundingClientRect(), b = nav.getBoundingClientRect();
      const spot = { x: a.left - b.left + nav.scrollLeft, y: a.top - b.top + nav.scrollTop, width: a.width, height: a.height };
      if (move && lastSpot && !calm()) gsap.fromTo(pill, { ...lastSpot, opacity: 1 }, { ...spot, duration: 0.45, ease: 'power3.out', overwrite: true });
      else gsap.set(pill, { ...spot, opacity: 1, overwrite: true });
      lastSpot = spot;
    };
    place(true);
    // Rows change height with the window, zoom and font, so follow the row itself
    let first = true;
    const watch = new ResizeObserver(() => { if (first) first = false; else place(false); });
    watch.observe(nav);
    nav.querySelectorAll('.sidebar__item.active').forEach((e) => watch.observe(e));
    return () => { watch.disconnect(); gsap.killTweensOf(pill); };
  }, [location.pathname, open, user?.id]);

  if (!user) return null;

  const perms = user.page_permissions;

  // Master list of all possible nav items (union of all roles), preserving icon + section
  const MASTER_NAV: (NavItem & { section: 'top' | 'more' })[] = [
    { to: '/dashboard',          icon: RiDashboardLine,      label: 'Dashboard',      section: 'top' },
    { to: '/projects',           icon: RiFolderOpenLine,     label: 'Projects',       section: 'top' },
    { to: '/tasks',              icon: RiCheckboxLine,       label: 'Tickets',          section: 'top' },
    { to: '/team-capacity',      icon: RiHeartPulseLine,     label: 'Team Capacity',  section: 'top' },
    { to: '/calendar',           icon: RiCalendarLine,       label: 'Calendar',       section: 'top' },
    { to: '/todos',              icon: RiTodoLine,           label: 'To-do',          section: 'top' },
    { to: '/approvals',          icon: RiThumbUpLine,        label: 'Approvals',      section: 'top' },
    { to: '/assets',             icon: RiArchiveLine,        label: 'Assets',         section: 'top' },
    { to: '/recruitment',        icon: RiUserSearchLine,     label: 'Recruitment',    section: 'top' },
    { to: '/messages',           icon: RiChat1Line,          label: 'Messages',       section: 'top' },
    { to: '/reports',            icon: RiBarChart2Line,      label: 'Reports',        section: 'more' },
    { to: '/project-reports',    icon: RiLayoutGridLine,     label: 'Project Costs',  section: 'more' },
    { to: '/xlr8',               icon: RiLightbulbFlashLine, label: 'XLR8',           section: 'more' },
    { to: '/seo',                icon: RiSearchEyeLine,      label: 'SEO',            section: 'more' },
    { to: '/local-seo',          icon: RiMapPin2Line,        label: 'Local Dominator',  section: 'more' },
    { to: '/ads',                icon: RiMegaphoneLine,      label: 'Ads',            section: 'more' },
    { to: '/content',            icon: RiMagicLine,          label: 'Content AI',     section: 'more' },
    { to: '/admin/users',        icon: RiGroupLine,          label: 'Users',          section: 'more' },
    { to: '/escalations',        icon: RiAlarmWarningLine,   label: 'Escalations',    section: 'more' },
    { to: '/admin/ticket-types', icon: RiTicket2Line,        label: 'Ticket Types',   section: 'more' },
    { to: '/admin/assistant', icon: RiRobot2Line, label: 'AI Assistant', section: 'more' },
    { to: '/client-hours',       icon: RiTimerLine,          label: 'Client Hours',   section: 'more' },
    { to: '/my-interviews',      icon: RiUserVoiceLine,      label: 'My Interviews',  section: 'more' },
    { to: '/contact-forms',      icon: RiMailAddLine,        label: 'Contact Forms',  section: 'more' },
    { to: '/regularisation',     icon: RiTimeLine,           label: 'Regularisation', section: 'more' },
    { to: '/attendance',         icon: RiFingerprintLine,    label: 'Attendance',     section: 'more' },
    { to: '/leave',              icon: RiSuitcaseLine,       label: 'Leave',          section: 'more' },
    { to: '/hr-desk',            icon: RiCustomerService2Line, label: 'HR desk',      section: 'more' },
    { to: '/help-desk',          icon: RiLifebuoyLine,       label: 'Help desk',      section: 'more' },
    { to: '/payroll',            icon: RiMoneyRupeeCircleLine, label: 'Payroll',      section: 'more' },
    { to: '/holidays',           icon: RiCalendarEventLine,  label: 'Holidays',       section: 'more' },
  ];

  let top: NavItem[];
  let more: NavItem[];

  if (perms && user.role !== 'admin' && user.role !== 'client') {
    // Use master list filtered by saved permissions
    // Managers always get Users, the AI Assistant and Recruitment, whatever pages were saved for them
    const allowed = MASTER_NAV.filter(n => perms.includes(n.to) || n.to === '/my-interviews' || n.to === '/holidays' || n.to === '/attendance' || n.to === '/leave' || n.to === '/hr-desk' || n.to === '/help-desk' || n.to === '/todos' || n.to === '/payroll' ||   /* holidays, attendance, leave and the HR desk are for all staff, as in HRMS */ (user.role === 'manager' && (n.to === '/admin/users' || n.to === '/admin/assistant' || n.to === '/recruitment' || n.to === '/escalations' || n.to === '/client-hours')));
    top  = allowed.filter(n => n.section === 'top');
    more = allowed.filter(n => n.section === 'more');
  } else {
    // Fall back to role defaults
    top  = NAV[user.role].top;
    more = NAV[user.role].more;
  }
  // Hide links the route guard would bounce (e.g. SEO for a non-SEO employee)
  top  = top.filter(n => passesCategoryGate(user, n.to));
  more = more.filter(n => passesCategoryGate(user, n.to));
  // HR pages (from HRMS) get their own panel so More holds only the work apps
  const hr = more.filter(n => HR_PATHS.includes(n.to)).sort((a, b) => HR_PATHS.indexOf(a.to) - HR_PATHS.indexOf(b.to));
  more = more.filter(n => !HR_PATHS.includes(n.to));
  const initials = user.name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);

  const renderItem = ({ to, icon: Icon, label }: NavItem) => {
    const isActive = location.pathname === to || (to !== '/' && location.pathname.startsWith(to));
    const hasNotif = label === 'Notifications' && unread > 0;
    const onMessages = location.pathname.startsWith('/messages');
    const hasMsg = label === 'Messages' && unreadMsg > 0 && !onMessages;
    return (
      <div
        key={to}
        style={{ position: 'relative' }}
        onMouseEnter={() => setTooltip(label)}
        onMouseLeave={() => setTooltip(null)}
      >
        <button
          onClick={() => navigate(to)}
          className={`sidebar__item${isActive ? ' active' : ''}`}
          aria-label={label} aria-current={isActive ? 'page' : undefined}
        >
          <Icon size={18} />
          <span className="sidebar__label">{label}</span>
          {hasNotif && <span className="sidebar__notif-dot" />}
          {hasMsg && (
            <span className="sidebar__count">
              {unreadMsg > 99 ? '99+' : unreadMsg}
            </span>
          )}
        </button>
        {tooltip === label && <div className="sidebar__tooltip">{label}</div>}
      </div>
    );
  };

  const isOn = (to: string) => location.pathname === to || (to !== '/' && location.pathname.startsWith(to));
  const panel = (key: 'more' | 'hr', title: string, Icon: React.ElementType, items: NavItem[], ref: React.RefObject<HTMLDivElement>) => items.length > 0 && (
    <div ref={ref} className="sidebar__panel" style={{ position: 'relative' }}>
      <div style={{ height: '100%' }} onMouseEnter={() => { if (open !== key) setTooltip(title); }} onMouseLeave={() => setTooltip(null)}>
        <button
          onClick={() => { setOpen((v) => (v === key ? null : key)); setTooltip(null); }}
          className={`sidebar__item${items.some((n) => isOn(n.to)) ? ' active' : open === key ? ' sidebar__item--open' : ''}`}
          aria-label={title} aria-expanded={open === key}
        >
          {open === key ? <RiCloseLine size={18} /> : <Icon size={18} />}
          <span className="sidebar__label">{title}</span>
        </button>
        {tooltip === title && open !== key && <div className="sidebar__tooltip">{title}</div>}
      </div>
      {open === key && (
        <div className="sidebar__more-panel">
          <p className="sidebar__more-title">{title}</p>
          <div className="sidebar__more-grid">
            {items.map(({ to, icon: ItemIcon, label }) => (
              <button key={to} className={`sidebar__more-item${isOn(to) ? ' active' : ''}`} onClick={() => { navigate(to); setOpen(null); }}>
                <div className="sidebar__more-icon"><ItemIcon size={20} /></div>
                <span className="sidebar__more-label">{label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <aside className="sidebar">
      {/* Logo */}
      <div className="sidebar__logo" onClick={() => navigate('/')}>
        <Knot />
        <span className="sidebar__label">Loooped</span>
      </div>

      {/* Top nav */}
      <nav className="sidebar__nav" ref={navRef}>
        <span className="sidebar__pill" ref={pillRef} />
        {top.map(renderItem)}

        {panel('hr', 'HR', RiTeamLine, hr, hrRef)}
        {panel('more', 'More apps', RiLayoutGridLine, more, moreRef)}
      </nav>

      {/* Bottom actions */}
      <div className="sidebar__bottom">
        <button className="sidebar__me" title={user.name} onClick={() => navigate('/settings')}>
          <span className="sidebar__avatar" style={{ ...(user.avatar_url ? {} : tone(user.name)) }}>
            {user.avatar_url
              ? <img src={user.avatar_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} />
              : initials}
          </span>
          <span className="sidebar__label"><b>{user.name}</b><small>{user.role}</small></span>
        </button>

        <div
          style={{ position: 'relative' }}
          onMouseEnter={() => setTooltip('Settings')}
          onMouseLeave={() => setTooltip(null)}
        >
          <button
            onClick={() => navigate('/settings')} aria-label="Settings"
            className={`sidebar__item${location.pathname === '/settings' ? ' active' : ''}`}
          >
            <RiSettings4Line size={18} />
            <span className="sidebar__label">Settings</span>
          </button>
          {tooltip === 'Settings' && <div className="sidebar__tooltip">Settings</div>}
        </div>

        <div
          style={{ position: 'relative' }}
          onMouseEnter={() => setTooltip('Logout')}
          onMouseLeave={() => setTooltip(null)}
        >
          <button onClick={logout} aria-label="Log out" className="sidebar__item sidebar__item--logout">
            <RiLogoutBoxRLine size={18} />
            <span className="sidebar__label">Log out</span>
          </button>
          {tooltip === 'Logout' && <div className="sidebar__tooltip">Logout</div>}
        </div>
      </div>
    </aside>
  );
}

import React, { useEffect, useState, useRef } from 'react';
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
import '../../css/Layout/Sidebar.css';
import { passesCategoryGate } from '../../utils/pageAccess';

type NavItem = { to: string; icon: React.ElementType; label: string };
type NavGroup = { top: NavItem[]; more: NavItem[] };
const HR_PATHS = ['/attendance', '/leave', '/regularisation', '/holidays', '/payroll', '/hr-desk', '/help-desk'];

const NAV: Record<Role, NavGroup> = {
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
      { to: '/messages',           icon: RiChat1Line,      label: 'Messages' },
    ],
    more: [
      { to: '/reports',            icon: RiBarChart2Line,  label: 'Reports' },
      { to: '/project-reports',    icon: RiLayoutGridLine, label: 'Project Costs' },
      { to: '/xlr8',               icon: RiLightbulbFlashLine, label: 'XLR8' },
      { to: '/admin/ticket-types', icon: RiTicket2Line,    label: 'Ticket Types' },
      { to: '/admin/assistant', icon: RiRobot2Line, label: 'AI Assistant' },
      { to: '/recruitment',        icon: RiUserSearchLine, label: 'Recruitment' },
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
      { to: '/messages',           icon: RiChat1Line,      label: 'Messages' },
    ],
    more: [
      { to: '/admin/users',        icon: RiGroupLine,      label: 'Users' },
      { to: '/escalations',        icon: RiAlarmWarningLine, label: 'Escalations' },
      { to: '/admin/assistant',    icon: RiRobot2Line,     label: 'AI Assistant' },
      { to: '/recruitment',        icon: RiUserSearchLine, label: 'Recruitment' },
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
    { to: '/recruitment',        icon: RiUserSearchLine,     label: 'Recruitment',    section: 'more' },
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
        >
          <Icon size={18} />
          {hasNotif && <span className="sidebar__notif-dot" />}
          {hasMsg && (
            <span style={{
              position: 'absolute', top: 4, right: 4,
              background: '#ef4444', color: '#fff',
              fontSize: 9, fontWeight: 800, lineHeight: 1,
              minWidth: 15, height: 15, borderRadius: 8,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              padding: '0 3px', boxShadow: '0 0 0 2px var(--sidebar-bg, #1a1a1a)',
            }}>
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
    <div ref={ref} style={{ position: 'relative' }}>
      <div onMouseEnter={() => { if (open !== key) setTooltip(title); }} onMouseLeave={() => setTooltip(null)}>
        <button
          onClick={() => { setOpen((v) => (v === key ? null : key)); setTooltip(null); }}
          className={`sidebar__item${open === key || items.some((n) => isOn(n.to)) ? ' active' : ''}`}
          title={title} aria-expanded={open === key}
        >
          {open === key ? <RiCloseLine size={18} /> : <Icon size={18} />}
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
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
          <path d="M12 2L4 6v6c0 5.1 3.5 9.8 8 11 4.5-1.2 8-5.9 8-11V6L12 2z" fill="white" opacity="0.9"/>
          <path d="M9 12l2 2 4-4" stroke="#1A1A1A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      </div>

      {/* Top nav */}
      <nav className="sidebar__nav">
        {top.map(renderItem)}

        {panel('hr', 'HR', RiTeamLine, hr, hrRef)}
        {panel('more', 'More apps', RiLayoutGridLine, more, moreRef)}
      </nav>

      {/* Bottom actions */}
      <div className="sidebar__bottom">
        <div
          style={{ position: 'relative' }}
          onMouseEnter={() => setTooltip('Settings')}
          onMouseLeave={() => setTooltip(null)}
        >
          <button
            onClick={() => navigate('/settings')}
            className={`sidebar__item${location.pathname === '/settings' ? ' active' : ''}`}
          >
            <RiSettings4Line size={18} />
          </button>
          {tooltip === 'Settings' && <div className="sidebar__tooltip">Settings</div>}
        </div>

        <div
          style={{ position: 'relative' }}
          onMouseEnter={() => setTooltip('Logout')}
          onMouseLeave={() => setTooltip(null)}
        >
          <button onClick={logout} className="sidebar__item sidebar__item--logout">
            <RiLogoutBoxRLine size={17} />
          </button>
          {tooltip === 'Logout' && <div className="sidebar__tooltip">Logout</div>}
        </div>

        <div
          className="sidebar__avatar"
          style={{ backgroundColor: user.avatar_url ? 'transparent' : user.avatar_color }}
          title={user.name}
          onClick={() => navigate('/settings')}
        >
          {user.avatar_url
            ? <img src={user.avatar_url} alt={user.name} style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} />
            : initials}
        </div>
      </div>
    </aside>
  );
}

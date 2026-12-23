import React from 'react';
import { useLocation } from 'react-router-dom';
import { RiBellLine, RiSettings4Line } from 'react-icons/ri';
import Knot from '../Brand/Knot';
import { NAV } from './Sidebar';

const ITEMS = [...NAV.admin.top, ...NAV.admin.more, { to: '/settings', icon: RiSettings4Line }, { to: '/notifications', icon: RiBellLine }, { to: '/admin', icon: NAV.admin.more.find((n) => n.to === '/admin/users')!.icon }, { to: '/', icon: NAV.admin.top[0].icon }];

/** First child of a .page-head banner: the page's menu icon on a yellow tile, and the faint knot behind */
export default function PageIcon() {
  const { pathname } = useLocation();
  const Icon = ITEMS.find((n) => pathname.startsWith(n.to))!.icon;
  return <><span className="page-head__art" aria-hidden><Knot size={210} /></span><span className="page-head__icon" aria-hidden><Icon size={26} /></span></>;
}

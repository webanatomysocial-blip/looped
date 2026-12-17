import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { UserPlus, Edit2, Trash2, Shield, Plus, X, Tag, Contact, UserX, UserCheck, Users as UsersIcon, Briefcase, Search } from 'lucide-react';
import Layout from '../../components/Layout/Layout';

import Avatar from '../../components/UI/Avatar';
import Drawer from '../../components/UI/Drawer';
import HrDetailsModal from '../../components/Employees/HrDetailsModal';
import SetupOverview from '../../components/Employees/SetupOverview';
import { usersApi, categoriesApi } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { User, Role, EmployeeCategory } from '../../types';
import '../../css/admin/UserManagement.css';
import '../../css/pages/Hr.css';

const ROLE_OPTIONS: Role[] = ['admin', 'manager', 'employee', 'client'];
const defaultForm = { name: '', email: '', password: '', role: 'employee' as Role, company_name: '', category_ids: [] as number[], pod: '' as 'pod1' | 'pod2' | '', monthly_salary: '', send_welcome_email: false };

const ALL_PAGES = [
  { slug: '/dashboard',       label: 'Dashboard',      group: 'Core' },
  { slug: '/projects',        label: 'Projects',        group: 'Core' },
  { slug: '/tasks',           label: 'Tickets',           group: 'Core' },
  { slug: '/team-capacity',   label: 'Team Capacity',   group: 'Core' },
  { slug: '/calendar',        label: 'Calendar',        group: 'Core' },
  { slug: '/approvals',       label: 'Approvals',       group: 'Core' },
  { slug: '/assets',          label: 'Assets',          group: 'Core' },
  { slug: '/messages',        label: 'Messages',        group: 'Core' },
  { slug: '/reports',         label: 'Reports',         group: 'Tools' },
  { slug: '/project-reports', label: 'Project Costs',   group: 'Tools' },
  { slug: '/xlr8',            label: 'XLR8',            group: 'Tools' },
  { slug: '/seo',             label: 'SEO',             group: 'Specialised' },
  { slug: '/local-seo',       label: 'Local Dominator', group: 'Specialised' },
  { slug: '/ads',             label: 'Ads',             group: 'Specialised' },
  { slug: '/content',         label: 'Content AI',      group: 'Specialised' },
  { slug: '/contact-forms',   label: 'Contact Forms',   group: 'Tools' },
  { slug: '/regularisation',  label: 'Regularisation',  group: 'Tools' },
];

export default function UserManagement() {
  const [pane, setPane] = useState<'people' | 'setup'>('people');
  const { user: me } = useAuth();
  const isAdmin = me?.role === 'admin';
  const [users, setUsers]         = useState<User[]>([]);
  const [categories, setCategories] = useState<EmployeeCategory[]>([]);
  const [loading, setLoading]     = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editUser, setEditUser]   = useState<User | null>(null);
  const [form, setForm]           = useState(defaultForm);
  const [error, setError]         = useState('');
  const [filterRole, setFilterRole] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [hrUser, setHrUser] = useState<User | null>(null);
  const [pagePerms, setPagePerms] = useState<string[]>([]);
  const [showPagePerms, setShowPagePerms] = useState(true);
  // Category management panel
  const [showCatPanel, setShowCatPanel] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [catError, setCatError] = useState('');
  const [showInlineCat, setShowInlineCat] = useState(false);
  const [inlineCatName, setInlineCatName] = useState('');

  const load = () => {
    usersApi.list(isAdmin ? { include_deactivated: '1' } : undefined).then((r) => setUsers(isAdmin ? r.data : r.data.filter((u: User) => u.role === 'employee'))).finally(() => setLoading(false));
  };
  const toggleActive = async (u: User) => {
    const off = !(u as any).deactivated_at;
    if (!window.confirm(off ? `Deactivate ${u.name}? They are signed out and can't log in; their history is kept.` : `Reactivate ${u.name}?`)) return;
    try { await (off ? usersApi.deactivate(u.id) : usersApi.reactivate(u.id)); load(); }
    catch (e: any) { alert(e?.response?.data?.error || 'Could not change status'); }
  };
  const loadCats = () => { categoriesApi.list().then((r) => setCategories(r.data)); };

  useEffect(() => { load(); loadCats(); }, []);

  const defaultPagePermsForRole = (role: Role, catIds: number[] = []) => {
    if (role === 'admin' || role === 'client') return [];
    if (role === 'manager') return ['/dashboard','/projects','/tasks','/team-capacity','/calendar','/approvals','/assets','/messages','/seo','/local-seo','/ads','/content','/contact-forms','/regularisation'];
    const base = ['/dashboard','/tasks','/calendar','/approvals','/assets','/messages','/contact-forms'];
    const catNames = categories.filter(c => catIds.includes(c.id)).map(c => c.name.toLowerCase());
    if (catNames.some(c => c.includes('seo'))) base.push('/seo', '/local-seo');
    if (catNames.some(c => c.includes('ads'))) base.push('/ads');
    if (catNames.some(c => c.includes('content'))) base.push('/content');
    return base;
  };

  const openCreate = (presetRole?: Role) => {
    const role = presetRole ?? 'employee';
    setEditUser(null);
    setForm({ ...defaultForm, role });
    setPagePerms(defaultPagePermsForRole(role));
    setShowPagePerms(true);
    setError('');
    setShowModal(true);
  };
  const openEdit = (u: User) => {
    setEditUser(u);
    setForm({
      name: u.name, email: u.email, password: '', role: u.role,
      company_name: (u as any).company_name || '',
      category_ids: u.categories?.map((c) => c.id) || [],
      pod: (u.pod as 'pod1' | 'pod2' | '') || '',
      monthly_salary: u.monthly_salary != null ? String(u.monthly_salary) : '',
      send_welcome_email: false,
    });
    setShowPagePerms(true);
    setError('');
    // Load existing permissions; fall back to role defaults if none saved yet
    usersApi.getPages(u.id).then(r => {
      const pages: string[] = r.data.pages || [];
      setPagePerms(pages.length ? pages : defaultPagePermsForRole(u.role, u.categories?.map((c) => c.id) || []));
    });
    setShowModal(true);
  };

  const toggleCategory = (id: number) => {
    setForm((f) => {
      const nextCats = f.category_ids.includes(id)
        ? f.category_ids.filter((x) => x !== id)
        : [...f.category_ids, id];
      const cat = categories.find((c) => c.id === id);
      if (cat && !f.category_ids.includes(id)) {
        const cname = cat.name.toLowerCase();
        if (cname.includes('seo')) setPagePerms((prev) => [...new Set([...prev, '/seo', '/local-seo'])]);
        if (cname.includes('ads')) setPagePerms((prev) => [...new Set([...prev, '/ads'])]);
        if (cname.includes('content')) setPagePerms((prev) => [...new Set([...prev, '/content'])]);
      }
      return { ...f, category_ids: nextCats };
    });
  };

  const togglePage = (slug: string) =>
    setPagePerms(prev => prev.includes(slug) ? prev.filter(s => s !== slug) : [...prev, slug]);

  const pageGroups = ['Core', 'Tools', 'Specialised'];
  const groupPages = (group: string) => ALL_PAGES.filter(p => p.group === group);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      if (editUser) {
        const payload: any = { name: form.name, email: form.email, role: form.role, pod: form.pod || null };
        if (form.password) payload.password = form.password;
        if (isAdmin && (form.role === 'employee' || form.role === 'manager')) {
          payload.monthly_salary = form.monthly_salary !== '' ? Number(form.monthly_salary) : null;
        }
        if (form.role === 'employee') payload.category_ids = form.category_ids;
        if (form.role === 'client' && form.company_name) payload.company_name = form.company_name;
        await usersApi.update(editUser.id, payload);
        if (form.role !== 'admin') await usersApi.setPages(editUser.id, pagePerms);
      } else {
        if (!form.password) { setError('Password is required'); return; }
        const payload: any = { name: form.name, email: form.email, password: form.password, role: form.role, company_name: form.company_name, pod: form.pod || null };
        if (isAdmin && (form.role === 'employee' || form.role === 'manager')) {
          payload.monthly_salary = form.monthly_salary !== '' ? Number(form.monthly_salary) : null;
        }
        if (form.role === 'employee') payload.category_ids = form.category_ids;
        if (form.role === 'client') payload.send_welcome_email = form.send_welcome_email;
        const created = await usersApi.create(payload);
        if (form.role !== 'admin') await usersApi.setPages(created.data.id, pagePerms);
      }
      setShowModal(false);
      load();
    } catch (err: any) { setError(err.response?.data?.error || 'Error'); }
  };

  const handleDelete = async (id: number) => {
    const name = users.find((u: any) => u.id === id)?.name ?? '';
    const typed = prompt(`PERMANENTLY delete "${name}"?\n\nThis also erases every ticket they created, their messages and notifications. It cannot be undone.\n\nTo confirm, type their name:`);
    if (typed === null) return;
    try { await usersApi.delete(id, typed); load(); }
    catch (err: any) { alert(err.response?.data?.error || 'Error'); }
  };

  const addCategory = async () => {
    if (!newCatName.trim()) return;
    setCatError('');
    try {
      await categoriesApi.create(newCatName.trim());
      setNewCatName('');
      loadCats();
    } catch (err: any) { setCatError(err.response?.data?.error || 'Error'); }
  };

  const addInlineCategory = async () => {
    if (!inlineCatName.trim()) return;
    try {
      const r = await categoriesApi.create(inlineCatName.trim());
      setInlineCatName('');
      setShowInlineCat(false);
      await loadCats();
      // auto-select the new category
      const newId = r.data?.id;
      if (newId) setForm(f => ({ ...f, category_ids: [...f.category_ids, newId] }));
    } catch { /* ignore */ }
  };

  const deleteCategory = async (id: number) => {
    if (!confirm('Delete this category?')) return;
    await categoriesApi.delete(id);
    loadCats();
  };

  const q = search.trim().toLowerCase();
  const filtered = (filterRole === 'all' ? users : users.filter((u) => u.role === filterRole))
    .filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q));
  const tint = (c: string) => `color-mix(in srgb, ${c} 14%, transparent)`;
  const active = users.filter((u) => !(u as any).deactivated_at);

  return (
    <Layout>
      <div className="page-wrap">
        <div className="users-top">
          <div>
            <h2 className="page-title">Users</h2>
            <p className="page-subtitle">{filtered.length} member{filtered.length !== 1 ? 's' : ''}{isAdmin && <> · <Link to="/admin/change-log">Change log</Link> · <Link to="/admin/hr-identity">HRMS identity mapping</Link></>}</p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {isAdmin && (
              <>
                <div className="filter-bar">
                  {['all', ...ROLE_OPTIONS].map((r) => (
                    <button key={r} onClick={() => setFilterRole(r)} className={`filter-tab${filterRole === r ? ' active' : ''}`}>
                      {r === 'all' ? 'All' : r}
                    </button>
                  ))}
                </div>
                <button className="cat-manage-btn" onClick={() => setShowCatPanel(!showCatPanel)} title="Manage categories">
                  <Tag size={14} /> Categories
                </button>
              </>
            )}
            <button className="btn-primary" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 14px', fontSize: 13 }} onClick={() => openCreate(filterRole !== 'all' ? filterRole as Role : undefined)}>
              <UserPlus size={14} /> Add User{filterRole !== 'all' ? ` (${filterRole})` : ''}
            </button>
          </div>
        </div>

        <div className="hr-stats">
          {[
            { icon: <UsersIcon size={22} />, c: 'var(--blue)', v: active.filter((u) => u.role !== 'client').length, l: 'Active staff' },
            { icon: <Shield size={22} />, c: 'var(--orange)', v: active.filter((u) => u.role === 'admin').length, l: 'Admins' },
            { icon: <Briefcase size={22} />, c: 'var(--purple)', v: active.filter((u) => u.role === 'manager').length, l: 'Managers' },
            { icon: <UserX size={22} />, c: 'var(--red)', v: users.length - active.length, l: 'Deactivated' },
          ].map((x) => (
            <div key={x.l} className="card hr-stat">
              <div className="hr-stat__icon" style={{ background: tint(x.c), color: x.c }}>{x.icon}</div>
              <div className="hr-stat__value">{loading ? '—' : x.v}</div>
              <div className="hr-stat__label">{x.l}</div>
            </div>
          ))}
        </div>

        <div className="card hr-section" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', padding: 16 }}>
          <div style={{ position: 'relative', flex: '1 1 260px' }}>
            <Search size={14} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--ink-muted)' }} />
            <input className="form-input" style={{ paddingLeft: 34, width: '100%' }} placeholder="Search by name or email…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search people" />
          </div>
          {(search || filterRole !== 'all') && <button className="btn-secondary" onClick={() => { setSearch(''); setFilterRole('all'); }}>Reset filters</button>}
        </div>

        {/* Category management panel */}
        {showCatPanel && (
          <div className="cat-panel">
            <div className="cat-panel__header">
              <p className="cat-panel__title">Employee Categories</p>
              <button className="cat-panel__close" onClick={() => setShowCatPanel(false)}><X size={14} /></button>
            </div>
            {catError && <p style={{ color: 'var(--red)', fontSize: 12, marginBottom: 6 }}>{catError}</p>}
            <div className="cat-add-row">
              <input
                className="form-input"
                style={{ flex: 1 }}
                placeholder="New category name…"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addCategory()}
              />
              <button className="btn-primary" style={{ padding: '8px 14px' }} onClick={addCategory}>
                <Plus size={13} /> Add
              </button>
            </div>
            <div className="cat-list">
              {categories.map((cat) => (
                <div key={cat.id} className="cat-row">
                  <span className="cat-row__name">{cat.name}</span>
                  <button className="icon-action danger" onClick={() => deleteCategory(cat.id)}><Trash2 size={11} /></button>
                </div>
              ))}
              {!categories.length && <p style={{ fontSize: 12, color: 'var(--ink-muted)', textAlign: 'center', padding: '12px 0' }}>No categories yet</p>}
            </div>
          </div>
        )}

        {loading && <p className="page-subtitle">Loading…</p>}

        <section className="card hr-section">
        <div className="hr-section__head">
          <h3><UsersIcon size={18} /> {pane === 'people' ? 'People' : 'Profile setup'} {pane === 'people' && <span className="hr-tag" style={{ background: tint('var(--blue)'), color: 'var(--blue)' }}>{filtered.length}</span>}</h3>
          {me?.role === 'admin' && <div className="filter-bar" role="tablist" aria-label="View">
            <button role="tab" aria-selected={pane === 'people'} className={`filter-tab${pane === 'people' ? ' active' : ''}`} onClick={() => setPane('people')}>People</button>
            <button role="tab" aria-selected={pane === 'setup'} className={`filter-tab${pane === 'setup' ? ' active' : ''}`} onClick={() => setPane('setup')}>Profile setup</button>
          </div>}
        </div>
        {pane === 'setup' ? <SetupOverview onOpenHr={(r) => setHrUser(users.find((u) => u.id === r.id) ?? (r as any))} /> : <>
        {!loading && !filtered.length && <p className="hr-empty">No one matches these filters.</p>}
        <div className="users-grid">
          {filtered.map((u) => (
            <div key={u.id} className="user-card">
              <div className="user-card__top">
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flex: 1, minWidth: 0 }}>
                  <Avatar name={u.name} color={u.avatar_color} avatarUrl={u.avatar_url} size="lg" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p className="user-card__name">{u.name}</p>
                    <p className="user-card__email">{u.email}</p>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                      <span className={`user-role-pill user-role-pill--${u.role}`}>
                        {u.role === 'admin' && <Shield size={10} />}
                        {u.role}
                      </span>
                      {(u as any).deactivated_at && <span style={{ fontSize: 11, fontWeight: 700, borderRadius: 6, padding: '2px 8px', background: '#f1f5f9', color: '#64748b' }}>Deactivated</span>}
                      {u.pod && (
                        <span style={{ fontSize: 11, fontWeight: 600, borderRadius: 6, padding: '2px 8px', background: u.pod === 'pod1' ? '#e0f2fe' : '#fce7f3', color: u.pod === 'pod1' ? '#0369a1' : '#9d174d' }}>
                          {u.pod === 'pod1' ? 'Pod 1' : 'Pod 2'}
                        </span>
                      )}
                      {(u as any).created_at && (
                        <span style={{ fontSize: 11, color: 'var(--sand-border)' }}>{format(new Date((u as any).created_at), 'dd-MM-yyyy')}</span>
                      )}
                    </div>
                    {u.categories && u.categories.length > 0 && (
                      <div className="user-card__cats">
                        {u.categories.map((cat) => (
                          <span key={cat.id} className="user-cat-tag">{cat.name}</span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <div className="user-card__actions">
                  <button className="icon-action" onClick={() => openEdit(u)} title="Edit"><Edit2 size={12} /></button>
                  {u.role !== 'client' && <button className="icon-action" onClick={() => setHrUser(u)} title="HR details"><Contact size={12} /></button>}
                  {me?.role === 'admin' && u.role !== 'client' && u.id !== me.id && (
                    <button className="icon-action" onClick={() => toggleActive(u)} title={(u as any).deactivated_at ? 'Reactivate' : 'Deactivate (keeps history, blocks login)'}>
                      {(u as any).deactivated_at ? <UserCheck size={12} /> : <UserX size={12} />}
                    </button>
                  )}
                  {me?.role === 'admin' && <button className="icon-action danger" onClick={() => handleDelete(u.id)} title="Delete"><Trash2 size={12} /></button>}
                </div>
              </div>
            </div>
          ))}

        </div>
        </>}
        </section>
      </div>

      {showModal && (
        <Drawer
          label={editUser ? 'Edit User' : 'New User'}
          title={editUser ? editUser.name : 'Create user'}
          onClose={() => setShowModal(false)}
        >
          <form onSubmit={handleSubmit} style={{ display: 'contents' }} autoComplete="off">
            <div className="drawer-body">
              {error && <div className="modal-error">{error}</div>}
              <div>
                <label className="form-label">Full name *</label>
                <input className="form-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus />
              </div>
              <div>
                <label className="form-label">Email *</label>
                <input type="email" className="form-input" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoComplete="off" />
              </div>
              <div>
                <label className="form-label">{editUser ? 'New password (leave blank to keep)' : 'Password *'}</label>
                <input
                  type="password"
                  className="form-input"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  required={!editUser}
                  autoComplete="new-password"
                  placeholder={editUser ? 'Leave blank to keep unchanged' : ''}
                />
              </div>
              {isAdmin && (editUser || filterRole === 'all') && (
                <div>
                  <label className="form-label">Role *</label>
                  <div className="user-form-role-row" style={{ marginTop: 6 }}>
                    {ROLE_OPTIONS.map((r) => (
                      <button
                        key={r} type="button"
                        onClick={() => { setForm({ ...form, role: r }); if (!editUser) setPagePerms(defaultPagePermsForRole(r)); }}
                        className={`role-btn role-btn--${r}${form.role === r ? ' role-btn--selected' : ''}`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {form.role !== 'client' && (
                <div>
                  <label className="form-label">Pod (Team)</label>
                  <div className="user-form-role-row" style={{ marginTop: 6 }}>
                    {(['pod1', 'pod2'] as const).map((p) => {
                      const selected = form.pod === p;
                      const color = p === 'pod1' ? '#0369a1' : '#9d174d';
                      const bg = p === 'pod1' ? 'rgba(3,105,161,0.12)' : 'rgba(157,23,77,0.12)';
                      return (
                        <button
                          key={p} type="button"
                          onClick={() => setForm({ ...form, pod: selected ? '' : p })}
                          className="role-btn"
                          style={{ minWidth: 80, ...(selected ? { background: bg, borderColor: color, color } : {}) }}
                        >
                          {p === 'pod1' ? 'Pod 1' : 'Pod 2'}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {isAdmin && (form.role === 'employee' || form.role === 'manager') && (
                <div>
                  <label className="form-label">Monthly Salary (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    className="form-input"
                    placeholder="e.g. 20000"
                    value={form.monthly_salary}
                    onChange={(e) => setForm({ ...form, monthly_salary: e.target.value })}
                  />
                </div>
              )}
              {form.role === 'client' && (
                <>
                  {!editUser && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <label style={{ fontSize: 13, color: 'var(--ink)', fontWeight: 500 }}>Send welcome email</label>
                      <button type="button"
                        onClick={() => setForm((f) => ({ ...f, send_welcome_email: !f.send_welcome_email }))}
                        style={{
                          width: 44, height: 24, borderRadius: 12, border: 'none', cursor: 'pointer', position: 'relative', transition: 'background 0.2s',
                          background: form.send_welcome_email ? '#22c55e' : '#d1d5db',
                        }}>
                        <span style={{
                          position: 'absolute', top: 3, left: form.send_welcome_email ? 23 : 3,
                          width: 18, height: 18, borderRadius: '50%', background: '#fff', transition: 'left 0.2s',
                        }} />
                      </button>
                      <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{form.send_welcome_email ? 'Yes' : 'No'}</span>
                    </div>
                  )}
                </>
              )}
              {form.role === 'employee' && (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--ink-muted)' }}>Specializations</span>
                    {isAdmin && <button type="button" onClick={() => { setShowInlineCat(v => !v); setInlineCatName(''); }}
                      style={{ width: 20, height: 20, borderRadius: '50%', border: '1.5px solid var(--ink-muted)', background: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ink-muted)', fontSize: 15, lineHeight: 1, padding: 0, flexShrink: 0 }}>
                      +
                    </button>}
                  </div>
                  {showInlineCat && (
                    <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                      <input
                        autoFocus
                        className="form-input"
                        style={{ flex: 1, padding: '6px 10px', fontSize: 13 }}
                        placeholder="New category name…"
                        value={inlineCatName}
                        onChange={e => setInlineCatName(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') addInlineCategory(); if (e.key === 'Escape') setShowInlineCat(false); }}
                      />
                      <button type="button" className="btn-primary" style={{ padding: '6px 12px', fontSize: 13 }} onClick={addInlineCategory}>Add</button>
                    </div>
                  )}
                  <div className="cat-checkbox-grid">
                    {categories.map((cat) => (
                      <label key={cat.id} className={`cat-checkbox-item${form.category_ids.includes(cat.id) ? ' selected' : ''}`}>
                        <input type="checkbox" checked={form.category_ids.includes(cat.id)} onChange={() => toggleCategory(cat.id)} style={{ display: 'none' }} />
                        {cat.name}
                      </label>
                    ))}
                    {!categories.length && <p style={{ fontSize: 12, color: 'var(--ink-muted)' }}>No categories defined yet.</p>}
                  </div>
                </div>
              )}
              {/* Page Access Permissions — not shown for admin (always all) or client (fixed) */}
              {form.role !== 'admin' && form.role !== 'client' && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowPagePerms(v => !v)}
                    style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', padding: 0, marginBottom: 6 }}
                  >
                    <span className="form-label" style={{ margin: 0, cursor: 'pointer' }}>Page Access</span>
                    <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>({pagePerms.length} pages) {showPagePerms ? '▲' : '▼'}</span>
                  </button>
                  {showPagePerms && (
                    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button type="button" style={{ fontSize: 11, color: '#00a884', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600 }}
                          onClick={() => setPagePerms(ALL_PAGES.map(p => p.slug))}>Select all</button>
                        <button type="button" style={{ fontSize: 11, color: 'var(--ink-muted)', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600 }}
                          onClick={() => setPagePerms([])}>Clear</button>
                      </div>
                      {pageGroups.map(group => (
                        <div key={group}>
                          <p style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 6px' }}>{group}</p>
                          <div className="cat-checkbox-grid">
                            {groupPages(group).map(p => (
                              <label key={p.slug} className={`cat-checkbox-item${pagePerms.includes(p.slug) ? ' selected' : ''}`}>
                                <input type="checkbox" checked={pagePerms.includes(p.slug)} onChange={() => togglePage(p.slug)} style={{ display: 'none' }} />
                                {p.label}
                              </label>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {isAdmin && <div className="modal-info" style={{ fontSize: 12 }}>
                <strong>Admin</strong> — full access, create users<br />
                <strong>Manager</strong> — projects, tickets, approve step 1<br />
                <strong>Employee</strong> — assigned tickets, submit for approval<br />
                <strong>Client</strong> — view projects, review completed work
              </div>}
            </div>
            <div className="drawer-footer">
              <button type="submit" className="drawer-submit">{editUser ? 'Save changes' : 'Create user'}</button>
              <button type="button" className="drawer-cancel" onClick={() => setShowModal(false)}>Cancel</button>
            </div>
          </form>
        </Drawer>
      )}
          {hrUser && <HrDetailsModal user={hrUser} onClose={() => setHrUser(null)} />}
    </Layout>
  );
}

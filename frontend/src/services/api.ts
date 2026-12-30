import { notify, confirmBox } from '../components/UI/dialogs';
import axios from 'axios';

const api = axios.create({ baseURL: '/api' });

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (r) => r,
  (err) => {
    if (err.response?.status === 401) {
      localStorage.removeItem('token');
      window.location.href = '/login';
    }
    // Account must choose a new password first (set on first login): every page sends them there
    if (err.response?.status === 403 && err.response?.data?.code === 'PASSWORD_CHANGE_REQUIRED' && window.location.pathname !== '/change-password') {
      window.location.href = '/change-password';
    }
    // Held cross-pod work: many start/accept buttons don't handle errors, so say why here
    const msg = err.response?.data?.error;
    if (err.response?.status === 409 && typeof msg === 'string' && msg.includes('waiting for the pod managers')) { window.alert(msg); err.alerted = true; }
    return Promise.reject(err);
  }
);

// Safety net: a failed save that no screen handled would otherwise do nothing visible
if (typeof window !== 'undefined') {
  window.addEventListener('unhandledrejection', (e) => {
    const err: any = e.reason;
    if (!err?.isAxiosError || !err.response || err.response.status === 401 || err.alerted) return;
    if (!['post', 'put', 'patch', 'delete'].includes(String(err.config?.method))) return;
    e.preventDefault();
    window.alert(err.response.data?.error || `Something went wrong (${err.response.status}). Please try again.`);
  });
}

export const authApi = {
  login: (email: string, password: string) => api.post('/auth/login', { email, password }),
  me: () => api.get('/auth/me'),
  forgotPassword: (email: string) => api.post('/auth/forgot-password', { email }),
  resetPassword: (token: string, password: string) => api.post('/auth/reset-password', { token, password }),
};

export const policiesApi = {
  file: (name: 'attendance' | 'leave') => api.get(`/policies/${name}`, { responseType: 'blob' }),
};

export const todosApi = {
  list: () => api.get('/todos'),
  create: (body: { title: string; remind_at: string | null }) => api.post('/todos', body),
  update: (id: number, body: { title?: string; remind_at?: string | null; done?: boolean }) => api.patch(`/todos/${id}`, body),
  remove: (id: number) => api.delete(`/todos/${id}`),
  snooze: (id: number, minutes: number) => api.post(`/todos/${id}/snooze`, { minutes }),
};

export const escalationsApi = {
  list: (status?: string) => api.get('/escalations', { params: { status } }),
  counts: () => api.get('/escalations/counts'),
  review: (id: number, decision: 'confirm' | 'reject', note?: string) => api.post(`/escalations/${id}/review`, { decision, note }),
};

// HR identity mapping (admin only). Nothing is matched until an admin confirms it here.
export const hrIdentityApi = {
  preview: () => api.get('/hr/identity/preview'),
  candidates: () => api.get('/hr/identity/candidates'),
  confirm: (body: { legacy_id: number; user_id: number; method: 'email' | 'manual'; note?: string }) => api.post('/hr/identity/confirm', body),
  placeholder: (body: { legacy_id: number; note?: string }) => api.post('/hr/identity/placeholder', body),
  reportCsv: () => api.get('/hr/identity/report.csv', { responseType: 'blob' }),
};

// HR details of Loop users (the people are Loop's users; this adds HRMS's HR fields).
export const employeesApi = {
  get: (id: number) => api.get(`/employees/${id}`),
  update: (id: number, data: Record<string, unknown>) => api.put(`/employees/${id}`, data),
  completion: () => api.get('/employees/me/completion'),
  setupOverview: () => api.get('/employees/setup-overview'),
  saveMine: (data: Record<string, string>) => api.put('/employees/me/profile', data),
};

// HR masters: holidays, working-day overrides, office network
export const hrMastersApi = {
  holidays: () => api.get('/hr-masters/holidays'),
  createHoliday: (data: Record<string, unknown>) => api.post('/hr-masters/holidays', data),
  updateHoliday: (id: number, data: Record<string, unknown>) => api.put(`/hr-masters/holidays/${id}`, data),
  deleteHoliday: (id: number) => api.delete(`/hr-masters/holidays/${id}`),
  workingDays: () => api.get('/hr-masters/working-days'),
  addWorkingDay: (date: string, reason: string) => api.post('/hr-masters/working-days', { date, reason }),
  deleteWorkingDay: (id: number) => api.delete(`/hr-masters/working-days/${id}`),
  office: () => api.get('/hr-masters/office'),
  syncOffice: () => api.post('/hr-masters/office/sync'),
};

export const attendanceApi = {
  today: () => api.get('/hr-attendance/today'),
  clock: (type: 'in' | 'out', pos: { latitude?: number; longitude?: number; accuracy?: number }) => api.post(`/hr-attendance/clock-${type}`, pos),
  days: (params: { from?: string; to?: string; user_id?: number }) => api.get('/hr-attendance/days', { params }),
  setDay: (data: Record<string, unknown>) => api.put('/hr-attendance/days', data),
  corrections: () => api.get('/hr-attendance/corrections'),
  requestCorrection: (data: { date: string; first_clock_in: string; last_clock_out: string; reason: string }) => api.post('/hr-attendance/corrections', data),
  decideCorrection: (id: number, status: 'approved' | 'rejected') => api.put(`/hr-attendance/corrections/${id}`, { status }),
  wfh: () => api.get('/hr-attendance/wfh'),
  requestWfh: (data: { start_date: string; end_date: string; reason: string }) => api.post('/hr-attendance/wfh', data),
  decideWfh: (id: number, status: 'approved' | 'rejected') => api.put(`/hr-attendance/wfh/${id}`, { status }),
  deleteWfh: (id: number) => api.delete(`/hr-attendance/wfh/${id}`),
};

export const leaveApi = {
  requests: () => api.get('/hr-leave/requests'),
  request: (data: Record<string, unknown>) => api.post('/hr-leave/requests', data),
  update: (id: number, data: Record<string, unknown>) => api.put(`/hr-leave/requests/${id}`, data),
  remove: (id: number) => api.delete(`/hr-leave/requests/${id}`),
  decide: (id: number, status: 'approved' | 'rejected') => api.put(`/hr-leave/requests/${id}/decision`, { status }),
  balances: (year?: number) => api.get('/hr-leave/balances', { params: { year } }),
  setBalance: (data: Record<string, unknown>) => api.put('/hr-leave/balances', data),
  compOff: () => api.get('/hr-leave/comp-off'),
  grantCompOff: (data: Record<string, unknown>) => api.post('/hr-leave/comp-off', data),
  adjustments: (year: number) => api.get('/hr-leave/adjustments', { params: { year } }),
  setAdjustment: (data: Record<string, unknown>) => api.post('/hr-leave/adjustments', data),
};

export const hrSelfApi = {
  announcements: () => api.get('/hr-self/announcements'),
  saveAnnouncement: (data: { title: string; content: string }, id?: number) => (id ? api.put(`/hr-self/announcements/${id}`, data) : api.post('/hr-self/announcements', data)),
  deleteAnnouncement: (id: number) => api.delete(`/hr-self/announcements/${id}`),
  documents: () => api.get('/hr-self/documents'),
  uploadDocument: (fd: FormData) => api.post('/hr-self/documents', fd),
  updateDocument: (id: number, data: Record<string, unknown>) => api.put(`/hr-self/documents/${id}`, data),
  deleteDocument: (id: number) => api.delete(`/hr-self/documents/${id}`),
  expenses: () => api.get('/hr-self/expenses'),
  submitExpense: (fd: FormData) => api.post('/hr-self/expenses', fd),
  decideExpense: (id: number, status: 'approved' | 'rejected') => api.put(`/hr-self/expenses/${id}/decision`, { status }),
  deleteExpense: (id: number) => api.delete(`/hr-self/expenses/${id}`),
  tickets: () => api.get('/hr-self/tickets'),
  createTicket: (data: Record<string, unknown>) => api.post('/hr-self/tickets', data),
  messages: (id: number) => api.get(`/hr-self/tickets/${id}/messages`),
  reply: (id: number, message: string) => api.post(`/hr-self/tickets/${id}/messages`, { message }),
  setTicketStatus: (id: number, status: string) => api.put(`/hr-self/tickets/${id}`, { status }),
  deleteTicket: (id: number) => api.delete(`/hr-self/tickets/${id}`),
  // HR files are never public links: fetched with the session, then saved from memory
  fileBlob: (path: string) => api.get(`/hr-self/${path}`, { responseType: 'blob' }),
  download: async (path: string, filename: string) => {
    const r = await api.get(`/hr-self/${path}`, { responseType: 'blob' });
    const url = URL.createObjectURL(r.data); const a = document.createElement('a');
    a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};

export const hrPayrollApi = {
  mySalary: () => api.get('/hr-payroll/my-salary'),
  structures: () => api.get('/hr-payroll/structures'),
  payslips: () => api.get('/hr-payroll/payslips'),
  ctcHistory: (employeeId?: number) => api.get('/hr-payroll/ctc-history', { params: { employee_id: employeeId } }),
  requests: () => api.get('/hr-payroll/requests'),
  setCtc: (data: Record<string, unknown>) => api.post('/hr-payroll/ctc', data),
  updateHistory: (id: number, data: Record<string, unknown>) => api.put(`/hr-payroll/ctc-history/${id}`, data),
  deleteHistory: (id: number) => api.delete(`/hr-payroll/ctc-history/${id}`),
  generate: (data: Record<string, unknown>) => api.post('/hr-payroll/generate', data),
  request: (data: Record<string, unknown>) => api.post('/hr-payroll/requests', data),
  approve: (id: number) => api.post(`/hr-payroll/requests/${id}/approve`),
  reject: (id: number, notes?: string) => api.post(`/hr-payroll/requests/${id}/reject`, { notes }),
  release: (data: Record<string, unknown>) => api.post('/hr-payroll/release', data),
  run: (month: number, year: number) => api.post('/hr-payroll/run', { month, year }),
  sync: () => api.post('/hr-payroll/sync'),
};

export const usersApi = {
  list: (params?: { include_deactivated?: '1' }) => api.get('/users', { params }),
  deactivate: (id: number) => api.post(`/users/${id}/deactivate`),
  reactivate: (id: number) => api.post(`/users/${id}/reactivate`),
  auditLog: (params: { kind?: string; q?: string }) => api.get('/users/audit-log/list', { params }),
  byRole: (role: string) => api.get(`/users/by-role/${role}`),
  companies: () => api.get('/users/companies'),
  renameCompany: (id: number, name: string) => api.put(`/users/companies/${id}`, { name }),
  team: () => api.get('/users/team'),
  userProjects: (id: number) => api.get(`/users/${id}/projects`),
  create: (data: any) => api.post('/users', data),
  update: (id: number, data: any) => api.put(`/users/${id}`, data),
  delete: (id: number, confirm_name: string) => api.delete(`/users/${id}`, { data: { confirm_name } }),
  changePassword: (current_password: string, new_password: string) =>
    api.put('/users/me/password', { current_password, new_password }),
  uploadAvatar: (file: File) => {
    const fd = new FormData();
    fd.append('avatar', file);
    return api.post('/users/me/avatar', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
  clientsByPod: () => api.get('/users/clients-by-pod'),
  myClients: () => api.get('/users/my-clients'),
  getNotifPrefs: (clientUserId: number | null) =>
    api.get('/users/notification-preferences', { params: clientUserId !== null ? { client_user_id: clientUserId } : {} }),
  getProfile: (id: number) => api.get(`/users/${id}/profile`),
  getPages: (id: number) => api.get(`/users/${id}/pages`),
  setPages: (id: number, pages: string[]) => api.put(`/users/${id}/pages`, { pages }),
  saveNotifPrefs: (clientUserId: number | null, prefs: Record<string, boolean>) =>
    api.put('/users/notification-preferences', { client_user_id: clientUserId, prefs }),
};

export const categoriesApi = {
  list: () => api.get('/categories'),
  create: (name: string) => api.post('/categories', { name }),
  update: (id: number, name: string) => api.put(`/categories/${id}`, { name }),
  delete: (id: number) => api.delete(`/categories/${id}`),
};

export const projectsApi = {
  list: () => api.get('/projects'),
  listAll: () => api.get('/projects', { params: { scope: 'all' } }),
  get: (id: number) => api.get(`/projects/${id}`),
  create: (data: any) => api.post('/projects', data),
  update: (id: number, data: any) => api.put(`/projects/${id}`, data),
  delete: (id: number, confirm_name: string) => api.delete(`/projects/${id}`, { data: { confirm_name } }),
  managerResponse: (id: number, action: 'accept' | 'decline', member_ids?: number[]) =>
    api.post(`/projects/${id}/manager-response`, { action, member_ids }),
  members: (id: number) => api.get(`/projects/${id}/members`),
};

export const tasksApi = {
  listDeleted: () => api.get('/tasks/deleted'),
  restoreDeleted: (id: number) => api.post(`/tasks/deleted/${id}/restore`),
  purgeDeleted: (id: number) => api.delete(`/tasks/deleted/${id}`),
  list: (projectId?: number, pod?: string) => api.get('/tasks', { params: { ...(projectId ? { project_id: projectId } : {}), ...(pod ? { pod } : {}) } }),
  getApprovalFlow: (taskId: number) => api.get(`/tasks/${taskId}/approval-flow`),
  get: (id: number) => api.get(`/tasks/${id}`),
  create: (data: any) => api.post('/tasks', data),
  update: (id: number, data: any) => api.put(`/tasks/${id}`, data),
  updateChecklist: (taskId: number, itemId: number, completed: boolean) =>
    api.put(`/tasks/${taskId}/checklist/${itemId}`, { completed }),
  delete: (id: number) => api.delete(`/tasks/${id}`),
  accept: (id: number, action: 'accept' | 'decline') => api.post(`/tasks/${id}/accept`, { action }),
  managerApprove: (id: number, action: 'approve' | 'reject', comment?: string) => api.post(`/tasks/${id}/manager-approve`, { action, comment }),
  timer: (id: number, action: 'start' | 'pause' | 'done') => api.post(`/tasks/${id}/timer`, { action }),
  getDeliverables: (id: number) => api.get(`/tasks/${id}/deliverables`),
  addDeliverableLink: (id: number, url: string, name?: string) => api.post(`/tasks/${id}/deliverables/link`, { url, name }),
  addDeliverableFile: (id: number, file: File) => {
    const fd = new FormData(); fd.append('file', file);
    return api.post(`/tasks/${id}/deliverables/file`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
  deleteDeliverable: (taskId: number, deliverableId: number) => api.delete(`/tasks/${taskId}/deliverables/${deliverableId}`),
  getShareToken: (id: number) => api.post(`/tasks/${id}/share-token`),
  getComments: (id: number) => api.get(`/tasks/${id}/comments`),
  mentionable: (id: number) => api.get(`/tasks/${id}/mentionable`),
  addComment: (id: number, comment: string, parent_id?: number) => api.post(`/tasks/${id}/comments`, { comment, parent_id }),
  updateComment: (id: number, cid: number, comment: string) => api.put(`/tasks/${id}/comments/${cid}`, { comment }),
  deleteComment: (id: number, cid: number) => api.delete(`/tasks/${id}/comments/${cid}`),
};

export const capacityApi = {
  daily: () => api.get('/capacity/daily'),
  check: (userId: number, due_date?: string) => api.get(`/capacity/check/${userId}`, { params: due_date ? { due_date } : {} }),
  teamStats: (from: string, to: string, pod?: 'pod1' | 'pod2') => api.get('/capacity/team-stats', { params: { from, to, ...(pod ? { pod } : {}) } }),
  team: (pod?: 'pod1' | 'pod2', date?: string, overdue?: boolean) => api.get('/capacity/team', { params: { ...(pod ? { pod } : {}), ...(date ? { date } : {}), ...(overdue ? { overdue: 'true' } : {}) } }),
  declinedStages: () => api.get('/capacity/declined-stages'),
  performance: (from: string, to: string) => api.get('/capacity/performance', { params: { from, to } }),
  performanceAttendance: (from: string, to: string) => api.get('/capacity/performance/attendance', { params: { from, to } }),
  performanceTrend: (scope: string) => api.get('/capacity/performance/trend', { params: { scope } }),
};

export const approvalsApi = {
  list: (pod?: string, taskId?: number) => api.get('/approvals', { params: { ...(pod ? { pod } : {}), ...(taskId ? { task_id: taskId } : {}) } }),
  submit: (data: any) => api.post('/approvals', data),
  review: (id: number, action: 'approve' | 'reject' | 'request_revision', notes?: string, back?: object) =>
    api.put(`/approvals/${id}`, { action, notes, ...back }),
  markComplete: (id: number) => api.post(`/approvals/${id}/complete`),
  steps: (id: number) => api.get(`/approvals/${id}/steps`),
};

export const assetsApi = {
  browse: (projectId?: string | null, folderId?: number | null) =>
    api.get('/assets', { params: { ...(projectId ? { project_id: projectId } : {}), ...(folderId != null ? { folder_id: folderId } : {}) } }),
  list: (projectId?: number) => api.get('/assets', { params: projectId ? { project_id: projectId } : {} }),
  upload: (formData: FormData) => api.post('/assets', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  delete: (id: number) => api.delete(`/assets/${id}`),
  downloadUrl: (id: number) => `/api/assets/${id}/download`,
  createFolder: (name: string, projectId?: string | null, parentId?: number | null) =>
    api.post('/assets/folders', { name, project_id: projectId || null, parent_id: parentId || null }),
  renameFolder: (id: number, name: string) => api.patch(`/assets/folders/${id}`, { name }),
  deleteFolder: (id: number) => api.delete(`/assets/folders/${id}`),
};

export const notificationsApi = {
  list: () => api.get('/notifications'),
  unreadCount: () => api.get('/notifications/unread-count'),
  markRead: (id: number) => api.put(`/notifications/${id}/read`),
  markAllRead: () => api.put('/notifications/mark-all-read'),
};

export const messagesApi = {
  list: (projectId?: number) => api.get('/messages', { params: projectId ? { project_id: projectId } : {} }),
  send: (message: string, projectId?: number) => api.post('/messages', { message, project_id: projectId }),
  uploadFile: (projectId: number, formData: FormData) =>
    api.post(`/messages/upload/${projectId}`, formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  unreadCount: () => api.get('/messages/unread-count'),
  markRead: (opts: { project_id?: number; chat_id?: number }) => api.post('/messages/mark-read', opts),
};

export const internalChatApi = {
  listChats: () => api.get('/internal-chat'),
  createChat: (data: { type: 'direct' | 'group'; name?: string; member_ids: number[] }) =>
    api.post('/internal-chat', data),
  getMessages: (chatId: number, search?: string) =>
    api.get(`/internal-chat/${chatId}/messages`, { params: search ? { search } : {} }),
  sendMessage: (chatId: number, content: string, reply_to_id?: number | null) =>
    api.post(`/internal-chat/${chatId}/messages`, { content, reply_to_id: reply_to_id ?? undefined }),
  uploadFile: (chatId: number, formData: FormData) =>
    api.post(`/internal-chat/${chatId}/upload`, formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  addMember: (chatId: number, userId: number) => api.post(`/internal-chat/${chatId}/members`, { user_id: userId }),
  renameChat: (chatId: number, name: string) => api.patch(`/internal-chat/${chatId}/name`, { name }),
  uploadGroupAvatar: (chatId: number, fd: FormData) => api.post(`/internal-chat/${chatId}/avatar`, fd, { headers: { 'Content-Type': 'multipart/form-data' } }),
  editMessage: (chatId: number, msgId: number, content: string) => api.patch(`/internal-chat/${chatId}/messages/${msgId}`, { content }),
  deleteMessage: (chatId: number, msgId: number) => api.delete(`/internal-chat/${chatId}/messages/${msgId}`),
  reactMessage: (chatId: number, msgId: number, emoji: string) => api.post(`/internal-chat/${chatId}/messages/${msgId}/react`, { emoji }),
  forwardMessage: (chatId: number, msgId: number, to_chat_id: number) => api.post(`/internal-chat/${chatId}/messages/${msgId}/forward`, { to_chat_id }),
  pinChat: (chatId: number) => api.patch(`/internal-chat/${chatId}/pin`, {}),
  leaveGroup: (chatId: number) => api.post(`/internal-chat/${chatId}/leave`, {}),
};

export const mailApi = {
  list: () => api.get('/emails'),
  send: (data: { subject: string; body: string; recipient_ids: number[]; scheduled_at?: string }) =>
    api.post('/emails', data),
  delete: (id: number) => api.delete(`/emails/${id}`),
};

export const reportsApi = {
  summary: () => api.get('/reports/summary'),
  tasksByStatus: () => api.get('/reports/tasks-by-status'),
  projectsByClient: () => api.get('/reports/projects-by-client'),
};

export const adsApi = {
  getShareTokens: (clientId: number) => api.get(`/ads/share-tokens/${clientId}`),
  adApprovals: (clientId: number) => api.get(`/ads/ad-approvals/${clientId}`),
  createShare: (clientId: number, data: { startDate?: string; endDate?: string }) => api.post(`/ads/share/${clientId}`, data),
  revokeShareToken: (token: string) => api.delete(`/ads/share-token/${token}`),
};

export const seoApi = {
  clients: () => api.get('/seo/clients'),
  allProjects: () => api.get('/seo/all-projects'),
  report: (clientId: number, range: string, startDate?: string, endDate?: string, country?: string, compareStart?: string, compareEnd?: string, projectId?: number) =>
    api.get(`/seo/report/${clientId}`, { params: { range, startDate, endDate, country, compareStart, compareEnd, ...(projectId ? { projectId } : {}) } }),
  configClient: (clientId: number, data: { ga_property_id: string; gsc_site_url: string }) =>
    api.put(`/seo/clients/${clientId}`, data),
  configProject: (projectId: number, data: { ga_property_id: string; gsc_site_url: string }) =>
    api.put(`/seo/project-config/${projectId}`, data),
  getManual: (clientId: number, projectId?: number) => api.get(`/seo/manual/${clientId}`, { params: projectId ? { projectId } : {} }),
  updateManual: (clientId: number, data: any, projectId?: number) => api.put(`/seo/manual/${clientId}`, data, { params: projectId ? { projectId } : {} }),
  getShareTokens: (clientId: number, projectId?: number) => api.get(`/seo/share-tokens/${clientId}`, { params: projectId ? { projectId } : {} }),
  createShare: (clientId: number, data: { range: string; startDate?: string; endDate?: string; compareStart?: string; compareEnd?: string; demographics?: string[]; acquisitions?: string[]; country?: string; agency_name?: string; project_name?: string; project_id?: number; report_snapshot?: any; manual_snapshot?: any }) => api.post(`/seo/share/${clientId}`, data),
  revokeShareToken: (token: string) => api.delete(`/seo/share-token/${token}`),
  getSavedReports: (clientId: number, projectId?: number) => api.get(`/seo/saved-reports/${clientId}`, { params: projectId ? { projectId } : {} }),
  saveReport: (clientId: number, data: { name: string; range: string; start_date?: string; end_date?: string; compare_start?: string; compare_end?: string; country?: string; manual_snapshot?: any; agency_name?: string; project_name?: string; project_id?: number; acquisitions?: string[]; demographics?: string[] }) => api.post(`/seo/saved-reports/${clientId}`, data),
  updateSavedReport: (reportId: number, data: { name: string; range: string; start_date?: string; end_date?: string; compare_start?: string; compare_end?: string; country?: string; manual_snapshot?: any; agency_name?: string; acquisitions?: string[]; demographics?: string[] }) => api.put(`/seo/saved-reports/${reportId}`, data),
  deleteSavedReport: (reportId: number) => api.delete(`/seo/saved-reports/${reportId}`),
  revokeAndRegenerateToken: (reportId: number) => api.patch(`/seo/saved-reports/${reportId}/revoke-token`),
  fetchGmbFromUrl: (maps_url: string) => api.post('/seo/gmb-from-url', { maps_url }),
};

export const contentApi = {
  generate: (data: { keywords: string[]; content_type: string; tone: string; extra_context?: string }) =>
    api.post('/content/generate', data),
};

export const contactFormsApi = {
  listProjects: () => api.get('/contact-forms'),
  getProject: (id: number) => api.get(`/contact-forms/${id}`),
  listForms: (projectId: number) => api.get(`/contact-forms/${projectId}/forms`),
  createForm: (projectId: number, name: string) => api.post(`/contact-forms/${projectId}/forms`, { name }),
  cloneForm: (projectId: number, formId: number) => api.post(`/contact-forms/${projectId}/forms/${formId}/clone`),
  getForm: (formId: number) => api.get(`/contact-forms/forms/${formId}`),
  updateForm: (formId: number, data: Record<string, any>) => api.patch(`/contact-forms/forms/${formId}`, data),
  deleteForm: (formId: number) => api.delete(`/contact-forms/forms/${formId}`),
  listSubmissions: (projectId: number, params?: { page?: number; per_page?: number; form_id?: number; unread_only?: boolean }) =>
    api.get(`/contact-forms/${projectId}/submissions`, { params }),
  getSubmission: (submissionId: number) => api.get(`/contact-forms/submissions/${submissionId}`),
  markRead: (submissionId: number, read = true) => api.patch(`/contact-forms/submissions/${submissionId}/read`, { read }),
  fileDownloadUrl: (submissionId: number, filename: string) => `/api/contact-forms/submissions/${submissionId}/files/${encodeURIComponent(filename)}`,
  uploadConfirmAttachment: (formId: number, file: File) => {
    const fd = new FormData(); fd.append('file', file);
    return api.post(`/contact-forms/forms/${formId}/confirmation-attachment`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
  deleteConfirmAttachment: (formId: number) => api.delete(`/contact-forms/forms/${formId}/confirmation-attachment`),
};

export const timeLogsApi = {
  clientHours: (from: string, to: string) => api.get('/time-logs/client-hours', { params: { from, to } }),
  projectHours: (projectId: number, from: string, to: string) => api.get(`/time-logs/client-hours/${projectId}`, { params: { from, to } }),
  byProject: (projectId: number, params?: { from?: string; to?: string }) =>
    api.get(`/time-logs/project/${projectId}`, { params }),
  byUser: (userId: number, params?: { from?: string; to?: string }) =>
    api.get(`/time-logs/user/${userId}`, { params }),
  xlr8: (projectId: number) => api.get(`/time-logs/xlr8/${projectId}`),
  create: (data: { task_id: number; user_id: number; log_date: string; hours: number; notes?: string }) =>
    api.post('/time-logs', data),
  delete: (id: number) => api.delete(`/time-logs/${id}`),
};

export const appSettingsApi = {
  get: () => api.get('/app-settings'),
  save: (data: Record<string, string>) => api.put('/app-settings', data),
};

export const localSeoApi = {
  clients: () => api.get('/local-seo/clients'),
  getConfig: (clientId: number) => api.get(`/local-seo/config/${clientId}`),
  saveConfig: (clientId: number, data: any) => api.put(`/local-seo/config/${clientId}`, data),
  geocode: (address: string) => api.post('/local-seo/geocode', { address }),
  runGeogrid: (clientId: number, data: { keyword: string; center_lat: number; center_lng: number; radius_km: number; grid_size: number; country_code: string; domain: string }) =>
    api.post(`/local-seo/geogrid/${clientId}`, data),
  getGeogrid: (clientId: number, keyword: string) => api.get(`/local-seo/geogrid/${clientId}`, { params: { keyword } }),
  getKeywords: (clientId: number) => api.get(`/local-seo/keywords/${clientId}`),
};

export const calendarApi = {
  getEvents: (month: string, user_id?: number) => api.get('/calendar/events', { params: { month, user_id } }),
  getWeek: (start: string, user_id?: number) => api.get('/calendar/week', { params: { start, user_id } }),
  updateSlotTime: (slotId: number, start_hour: number) => api.patch(`/calendar/slot/${slotId}/time`, { start_hour }),
  moveOptions: (task_id: number, stage: number | null, days: string[]) => api.get('/calendar/move-options', { params: { task_id, stage: stage ?? '', days: days.join(',') } }),
  moveWork: (task_id: number, stage: number | null, date: string | null, times?: Record<string, number>) => api.post('/calendar/move', { task_id, stage, date, times }),
  updateRecurringTime: (recurringTaskId: number, date: string, start_hour: number) => api.patch(`/calendar/recurring/${recurringTaskId}/time`, { start_hour, date }),
  schedule: (all?: boolean) => api.post('/calendar/schedule', { all }),
  listRecurring: () => api.get('/calendar/recurring'),
  getRecurring: (id: number) => api.get(`/calendar/recurring/${id}`),
  createRecurring: (data: Record<string, any>) => api.post('/calendar/recurring', data),
  updateRecurring: (id: number, data: Record<string, any>) => api.put(`/calendar/recurring/${id}`, data),
  deleteRecurring: (id: number) => api.delete(`/calendar/recurring/${id}`),
  stopRecurring: async (id: number) => {
    if (!(await confirmBox('Stop this recurring ticket? Today\'s and future copies are removed; past work and logged time are kept.'))) return false;
    try { await api.delete(`/calendar/recurring/${id}`); return true; }
    catch (e: any) { window.alert(e?.response?.data?.error || "Couldn't stop it — please try again"); return false; }
  },
};

export const xlr8Api = {
  // Ticket types (admin CRUD)
  getTicketTypes: () => api.get('/xlr8/ticket-types'),
  createTicketType: (data: any) => api.post('/xlr8/ticket-types', data),
  updateTicketType: (id: number, data: any) => api.put(`/xlr8/ticket-types/${id}`, data),
  deleteTicketType: (id: number) => api.delete(`/xlr8/ticket-types/${id}`),
  // Tickets
  getTickets: (project_id?: number) => api.get('/xlr8/tickets', { params: project_id ? { project_id } : {} }),
  createTicket: (data: any) => api.post('/xlr8/tickets', data),
  planPreview: (data: any) => api.post('/xlr8/tickets/plan-preview', data),
  myPlan: () => api.get('/xlr8/my-plan'),
  takeNow: (id: number) => api.post(`/xlr8/tickets/${id}/take-now`),
  setFinalSkips: (id: number, data: { skip_admin?: boolean; skip_client?: boolean }) => api.put(`/xlr8/tickets/${id}/final-skips`, data),
  getTicket: (id: number) => api.get(`/xlr8/tickets/${id}`),
  getTicketLog: (id: number) => api.get(`/xlr8/tickets/${id}/log`),
  // Workflow actions
  updateStageAssignments: (id: number, stage_assignments: any[]) => api.put(`/xlr8/tickets/${id}/stage-assignments`, { stage_assignments }),
  acceptTicket: (id: number) => api.post(`/xlr8/tickets/${id}/accept`),
  assignTicket: (id: number, assignee_id: number) => api.post(`/xlr8/tickets/${id}/assign`, { assignee_id }),
  employeeAccept: (id: number) => api.post(`/xlr8/tickets/${id}/employee-accept`),
  employeeDecline: (id: number, comment?: string) => api.post(`/xlr8/tickets/${id}/employee-decline`, { comment }),
  stagePreAccept: (id: number, stage_idx?: number) => api.post(`/xlr8/tickets/${id}/stage-pre-accept`, stage_idx == null ? {} : { stage_idx }),
  stagePreDecline: (id: number, comment?: string, stage_idx?: number) => api.post(`/xlr8/tickets/${id}/stage-pre-decline`, { comment, ...(stage_idx == null ? {} : { stage_idx }) }),
  // Finished after 6 pm: done for this person, handed to the next stage at 9 am (told once here, for every caller)
  markDone: (id: number) => api.post(`/xlr8/tickets/${id}/done`).then((r) => {
    if (r.data?.held_until) notify(`Saved as done. It's after working hours, so the next stage gets it at ${new Date(r.data.held_until).toLocaleString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' })}.`, 'good');
    return r;
  }),
  sendBack: (id: number, comment: string, target_stage_idx?: number | null, back?: object) => api.post(`/xlr8/tickets/${id}/send-back`, { comment, target_stage_idx, ...back }),
  reviewTicket: (id: number, action: 'approve' | 'decline', comment?: string, skip_admin?: boolean, target_stage_idx?: number | null, back?: object) =>
    api.post(`/xlr8/tickets/${id}/review`, { action, comment, skip_admin, target_stage_idx, ...back }),
  returnStages: (id: number) => api.get<{ idx: number; name: string; assignee: string | null }[]>(`/xlr8/tickets/${id}/return-stages`),
  adminApprove: (id: number, comment?: string, skipClient?: boolean) => api.post(`/xlr8/tickets/${id}/admin-approve`, { comment, skip_client: skipClient }),
  requestHalt: (id: number, reason: string, note?: string) => api.post(`/xlr8/tickets/${id}/halt`, { reason, note }),
  halts: () => api.get('/xlr8/halts'),
  passToAdmins: (id: number, note?: string) => api.post(`/xlr8/tickets/${id}/pass-to-admins`, { note }),
  decideHalt: (id: number, approve: boolean) => api.post(`/xlr8/tickets/${id}/halt/decide`, { approve }),
  resumeHalt: (id: number, due_date: string, due_time?: string) => api.post(`/xlr8/tickets/${id}/resume`, { due_date, due_time }),
  disputeBack: (id: number, logId: number, note: string, accept = false) => api.post(`/xlr8/tickets/${id}/backs/${logId}/dispute`, { note, accept }),
  decideBack: (id: number, logId: number, kind: string) => api.post(`/xlr8/tickets/${id}/backs/${logId}/decide`, { kind }),
  adminDecline: (id: number, comment?: string, target_stage_idx?: number | null, back?: object) => api.post(`/xlr8/tickets/${id}/admin-decline`, { comment, target_stage_idx, ...back }),
  adminSendClient: (id: number, comment?: string) => api.post(`/xlr8/tickets/${id}/admin-send-client`, { comment }),
  clientApprove: (id: number) => api.post(`/xlr8/tickets/${id}/client-approve`),
  closeTicket: (id: number) => api.post(`/xlr8/tickets/${id}/close`, {}),
};

export const regularisationApi = {
  request: (task_id: number, reason?: string, tracked_seconds?: number) => api.post('/regularisation', { task_id, reason, tracked_seconds }),
  list: () => api.get('/regularisation'),
  review: (id: number, action: 'approve' | 'reject', new_est_hours?: number) => api.put(`/regularisation/${id}`, { action, new_est_hours }),
};

// AI Assistant Control Centre (admin only; the server enforces the role on every call)
export const assistantAdminApi = {
  pendingSenders: () => api.get('/assistant-admin/pending-senders'),
  staffUsers: () => api.get('/assistant-admin/staff-users'),
  approvePending: (id: number, body: { user_id: number; in_person_verified: boolean; note: string }) => api.post(`/assistant-admin/pending-senders/${id}/approve`, body),
  dismissPending: (id: number, note: string) => api.post(`/assistant-admin/pending-senders/${id}/dismiss`, { note }),
  dashboard: (params?: { from?: string; to?: string }) => api.get('/assistant-admin/dashboard', { params }),
  queue: () => api.get('/assistant-admin/queue'),
  requests: (params: Record<string, string | number | undefined>) => api.get('/assistant-admin/requests', { params }),
  request: (id: string) => api.get('/assistant-admin/requests/' + encodeURIComponent(id)),
  identities: () => api.get('/assistant-admin/identities'),
  revokeIdentity: (id: number) => api.post('/assistant-admin/identities/' + id + '/revoke'),
  failures: () => api.get('/assistant-admin/failures'),
  retry: (id: string) => api.post('/assistant-admin/failures/' + encodeURIComponent(id) + '/retry'),
  audit: (params: Record<string, string | number | undefined>) => api.get('/assistant-admin/audit', { params }),
  config: () => api.get('/assistant-admin/config'),
  saveAiKey: (key: string) => api.post('/assistant-admin/config/ai-key', { key }),
  overview: () => api.get('/assistant-admin/overview'),
  pairing: () => api.get('/assistant-admin/whatsapp/pairing'),
  startWhatsApp: () => api.post('/assistant-admin/whatsapp/start'),
  whatsappGroups: () => api.get('/assistant-admin/whatsapp/groups'),
  chooseGroup: (jid: string) => api.post('/assistant-admin/whatsapp/group', { jid }),
  sendSample: () => api.post('/assistant-admin/whatsapp/sample'),
  requestNewPairing: () => api.post('/assistant-admin/whatsapp/pairing/refresh'),
  usage: (days = 30) => api.get('/assistant-admin/usage', { params: { days } }),
  linking: () => api.get('/assistant-admin/linking'),
  directLink: (userId: number, body: { phone: string; note: string; confirmed: boolean }) => api.post(`/assistant-admin/linking/${userId}/direct-link`, body),
  saveEmployeePhone: (userId: number, phone: string) => api.put(`/assistant-admin/linking/${userId}/phone`, { phone }),
  linkEmployees: (user_ids: number[]) => api.post('/assistant-admin/linking/link', { user_ids }),
};

export default api;

// Recruitment (admins and managers)
export const myInterviewsApi = {
  list: () => api.get('/my-interviews'),
  video: () => api.get('/my-interviews/video'),
  videoMedia: (appId: number) => api.get(`/my-interviews/video/${appId}/media`),
  videoAi: (appId: number) => api.get(`/my-interviews/video/${appId}/ai-evaluation`),
  videoEvaluate: (appId: number, data: { overall: number; comments: string; video_at?: number | null }) => api.post(`/my-interviews/video/${appId}/evaluation`, data),
  resumeLink: (scheduleId: number) => api.get(`/my-interviews/${scheduleId}/resume-link`),
  issueReasons: () => api.get('/my-interviews/issue-reasons'),
  reportIssue: (scheduleId: number, data: { reason: string; note?: string }) => api.post(`/my-interviews/${scheduleId}/issue`, data),
  feedback: (scheduleId: number, data: { rating: number; recommendation: 'approve' | 'reject'; notes: string }) => api.post(`/my-interviews/${scheduleId}/feedback`, data),
};

export const recruitmentApi = {
  overview: (params?: Record<string, any>) => api.get('/recruitment/overview', { params }),
  departments: () => api.get('/recruitment/departments'),
  addDepartment: (name: string) => api.post('/recruitment/departments', { name }),
  interviewLink: (id: number, mode: 'new' | 'extend') => api.post(`/recruitment/applications/${id}/interview-link`, { mode }),
  allowReapply: (id: number, reason: string) => api.post(`/recruitment/applications/${id}/allow-reapply`, { reason }),
  jobs: () => api.get('/recruitment/jobs'),
  createJob: (data: any) => api.post('/recruitment/jobs', data),
  updateJob: (id: number, data: any) => api.put(`/recruitment/jobs/${id}`, data),
  deleteJob: (id: number) => api.delete(`/recruitment/jobs/${id}`),
  applications: (params?: Record<string, any>) => api.get('/recruitment/applications', { params }),
  application: (id: number) => api.get(`/recruitment/applications/${id}`),
  decide: (id: number, action: 'approve' | 'reject' | 'reopen', comment?: string) => api.post(`/recruitment/applications/${id}/decision`, { action, comment }),
  resumeLink: (id: number) => api.get(`/recruitment/applications/${id}/resume-link`),
  portfolioLink: (id: number) => api.get(`/recruitment/applications/${id}/portfolio-link`),
  recordingLinks: (interviewId: number) => api.get(`/recruitment/interviews/${interviewId}/recording-links`),
  aiTest: (form: FormData) => api.post('/recruitment/ai-test', form),
  aiEvaluation: (interviewId: number) => api.get(`/recruitment/interviews/${interviewId}/ai-evaluation`),
  startAiEvaluation: (interviewId: number) => api.post(`/recruitment/interviews/${interviewId}/ai-evaluation`),
  retryTranscript: (interviewId: number) => api.post(`/recruitment/interviews/${interviewId}/transcript/retry`),
  videoEvaluators: (appId: number) => api.get(`/recruitment/applications/${appId}/video-evaluators`),
  setVideoEvaluators: (appId: number, user_ids: number[]) => api.put(`/recruitment/applications/${appId}/video-evaluators`, { user_ids }),
  evaluate: (id: number, data: any) => api.post(`/recruitment/applications/${id}/evaluations`, data),
  schedule: (id: number, data: any) => api.post(`/recruitment/applications/${id}/schedule`, data),
  reschedule: (id: number, sid: number, data: any) => api.put(`/recruitment/applications/${id}/schedule/${sid}`, data),
  resolveIssue: (id: number, iid: number, note?: string) => api.post(`/recruitment/applications/${id}/issues/${iid}/resolve`, { note }),
  rejectReschedule: (id: number, rid: number, note: string) => api.post(`/recruitment/applications/${id}/reschedule-requests/${rid}/reject`, { note }),
  cancelSchedule: (id: number, sid: number, reason: string) => api.post(`/recruitment/applications/${id}/schedule/${sid}/cancel`, { reason }),
  finalCompleted: (id: number) => api.post(`/recruitment/applications/${id}/final-completed`, {}),
  deleteCandidate: (id: number) => api.delete(`/recruitment/applications/${id}`),
  deleteCandidates: (ids: number[]) => api.post('/recruitment/applications/bulk-delete', { ids }),
  saveQuestionOrder: (ids: number[]) => api.put('/recruitment/questions/order', { ids }),
  questionShuffle: () => api.get('/recruitment/questions/shuffle'),
  setQuestionShuffle: (roleId: number | null, on: boolean) => api.put('/recruitment/questions/shuffle', { role_id: roleId, on }),
  deleteRecording: (interviewId: number) => api.post(`/recruitment/interviews/${interviewId}/delete-recording`),
  integrityReview: (interviewId: number, data: { outcome: string; reason: string; evidence?: string; reject?: boolean }) => api.post(`/recruitment/interviews/${interviewId}/integrity`, data),
  resumeInterview: (interviewId: number, reason: string) => api.post(`/recruitment/interviews/${interviewId}/resume`, { reason }),
  terminateInterview: (interviewId: number, reason: string) => api.post(`/recruitment/interviews/${interviewId}/terminate`, { reason }),
  staff: () => api.get('/recruitment/staff'),
  questions: () => api.get('/recruitment/questions'),
  questionCategories: () => api.get('/recruitment/question-categories'),
  addQuestion: (data: any) => api.post('/recruitment/questions', data),
  updateQuestion: (id: number, data: any) => api.put(`/recruitment/questions/${id}`, data),
  deleteQuestion: (id: number) => api.delete(`/recruitment/questions/${id}`),
  consent: () => api.get('/recruitment/consent'),
  approveConsent: (version: string) => api.put('/recruitment/consent', { version }),
  settings: () => api.get('/recruitment/settings'),
  saveSettings: (data: any) => api.put('/recruitment/settings', data),
};

// Public careers pages: no Loop login, so a plain client (no token, no redirect to the login page)
const pub = axios.create({ baseURL: '/api/public/careers' });
// One id per browser tab (kept across reloads): the server lets only the latest page that opened an interview write to it
export const interviewSession = (() => {
  try { let v = sessionStorage.getItem('iv-session'); if (!v) { v = crypto.randomUUID().replace(/-/g, ''); sessionStorage.setItem('iv-session', v); } return v; }
  catch { return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`; }
})();
pub.interceptors.request.use((c) => { c.headers.set('x-interview-session', interviewSession); return c; });
export const careersApi = {
  jobs: () => pub.get('/jobs'),
  job: (id: string) => pub.get(`/jobs/${id}`),
  apply: (id: string, form: FormData) => pub.post(`/jobs/${id}/apply`, form),
  track: (token: string) => pub.get(`/applications/${token}`),
  withdraw: (token: string) => pub.post(`/applications/${token}/withdraw`),
  resendInterviewLink: (email: string) => pub.post('/resend-interview-link', { email }),
  rescheduleView: (token: string) => pub.get(`/reschedule/${token}`),
  requestReschedule: (token: string, data: any) => pub.post(`/reschedule/${token}`, data),
  confirmWhatsApp: (token: string, number: string) => pub.post(`/interview/${token}/confirm-whatsapp`, { number }),
  interviewLink: (token: string) => pub.post(`/applications/${token}/interview-link`),
  interview: (token: string) => pub.get(`/interview/${token}`),
  start: (token: string, consent_version: string, ai: { ai_resume: boolean; ai_evaluation: boolean }) => pub.post(`/interview/${token}/start`, { consent: true, consent_version, ...ai }),
  next: (token: string, position: number) => pub.post(`/interview/${token}/next`, { position }),
  events: (token: string, events: any[]) => pub.post(`/interview/${token}/events`, { events }),
  chunk: (token: string, form: FormData) => pub.post(`/interview/${token}/chunk`, form),
  audio: (token: string, form: FormData) => pub.post(`/interview/${token}/audio`, form),
  submit: (token: string) => pub.post(`/interview/${token}/submit`),
  heartbeat: (token: string) => pub.post(`/interview/${token}/heartbeat`),
};

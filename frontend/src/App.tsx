/// <reference types="vite/client" />
import React, { lazy, Suspense, useEffect, useState } from 'react';
import { canSeeSeo, canSeeAds } from './utils/pageAccess';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { SocketProvider } from './contexts/SocketContext';
import { PageLoader } from './components/Brand/Knot';
import { startMotion } from './components/Brand/motion';
import { DialogHost } from './components/UI/dialogs';

const Login = lazy(() => import('./pages/Login'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const ChangePassword = lazy(() => import('./pages/ChangePassword'));
const Home = lazy(() => import('./pages/Home'));
const Projects = lazy(() => import('./pages/Projects'));
const Tasks = lazy(() => import('./pages/Tasks'));
const Approvals = lazy(() => import('./pages/Approvals'));
const AssetLibrary = lazy(() => import('./pages/AssetLibrary'));
const Reports = lazy(() => import('./pages/Reports'));
const Notifications = lazy(() => import('./pages/Notifications'));
const Messages = lazy(() => import('./pages/Messages'));
const Settings = lazy(() => import('./pages/Settings'));
const UserManagement = lazy(() => import('./pages/admin/UserManagement'));
const AuditLog = lazy(() => import('./pages/admin/AuditLog'));
const Escalations = lazy(() => import('./pages/admin/Escalations'));
const HrIdentity = lazy(() => import('./pages/admin/HrIdentity'));
const Holidays = lazy(() => import('./pages/Holidays'));
const Attendance = lazy(() => import('./pages/Attendance'));
const Leave = lazy(() => import('./pages/Leave'));
const HrDesk = lazy(() => import('./pages/HrDesk'));
const Todos = lazy(() => import('./pages/Todos'));
const ClientHours = lazy(() => import('./pages/ClientHours'));
const Payroll = lazy(() => import('./pages/Payroll'));
const MyInterviews = lazy(() => import('./pages/MyInterviews'));
const ContactFormProjects = lazy(() => import('./pages/admin/ContactFormProjects'));
const ContactFormProjectDetail = lazy(() => import('./pages/admin/ContactFormProjectDetail'));
const ContactFormSubmissions = lazy(() => import('./pages/admin/ContactFormSubmissions'));
const ContactFormEdit = lazy(() => import('./pages/admin/ContactFormEdit'));
const ContactFormTest = lazy(() => import('./pages/admin/ContactFormTest'));
const ContentAutomation = lazy(() => import('./pages/ContentAutomation'));
const SEO = lazy(() => import('./pages/SEO'));
const LocalSEO = lazy(() => import('./pages/LocalSEO'));
const ShareReport = lazy(() => import('./pages/ShareReport'));
const ShareAdsReport = lazy(() => import('./pages/ShareAdsReport'));
const ShareTask = lazy(() => import('./pages/ShareTask'));
const Ads = lazy(() => import('./pages/Ads'));
const TeamCapacityPage = lazy(() => import('./pages/TeamCapacity'));
const ProjectReports = lazy(() => import('./pages/ProjectReports'));
const XLR8Page = lazy(() => import('./pages/XLR8Page'));
const XLR8Tickets = lazy(() => import('./pages/XLR8Tickets'));
const TicketTypes = lazy(() => import('./pages/admin/TicketTypes'));
const AssistantControl = lazy(() => import('./pages/admin/AssistantControl'));
const Recruitment = lazy(() => import('./pages/Recruitment'));
const AiEvaluationTest = lazy(() => import('./pages/AiEvaluationTest'));
const Careers = lazy(() => import('./pages/Careers'));
const CareerJob = lazy(() => import('./pages/Careers').then((m) => ({ default: m.CareerJob })));
const CareerTrack = lazy(() => import('./pages/Careers').then((m) => ({ default: m.CareerTrack })));
const CareerReschedule = lazy(() => import('./pages/Careers').then((m) => ({ default: m.CareerReschedule })));
const CareerInterview = lazy(() => import('./pages/CareerInterview'));
const LandingPage = lazy(() => import('./pages/LandingPage'));
const CalendarPage = lazy(() => import('./pages/Calendar'));
const RegularisationPage = lazy(() => import('./pages/Regularisation'));

function PrivateRoute({ children, roles, guard }: { children: React.ReactNode; roles?: string[]; guard?: (user: any) => boolean }) {
  const { user, loading, refreshUser } = useAuth();
  const location = useLocation();
  // Path we re-checked against the server before denying (null = not checked yet)
  const [recheckedFor, setRecheckedFor] = useState<string | null>(null);
  // If user has explicit page_permissions, grant access even if role wouldn't normally allow it
  const hasExplicitPermission = user?.page_permissions?.includes(location.pathname) ?? false;
  const denied = !!user && (
    (roles && !roles.includes(user.role) && !hasExplicitPermission) ||
    (guard && !hasExplicitPermission && !guard(user))
  );
  // Access may have just been granted (new page permission or category) — fetch the
  // latest user once before bouncing to the dashboard, instead of needing a page refresh
  useEffect(() => {
    if (denied && recheckedFor !== location.pathname) {
      refreshUser().catch(() => {}).finally(() => setRecheckedFor(location.pathname));
    }
  }, [denied, location.pathname, recheckedFor]);
  if (loading) return <PageLoader />;
  // Back to this page after logging in (e.g. an interview link from WhatsApp)
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`} replace />;
  if ((user as any).must_change_password) return <Navigate to="/change-password" replace />;
  if (denied) {
    if (recheckedFor !== location.pathname) return <PageLoader />;
    return <Navigate to="/dashboard" replace />;
  }
  return <>{children}</>;
}

// Staff pages, fetched in the background after login so switching pages never waits on the network
const staffPages = import.meta.glob(['./pages/**/*.tsx', '!./pages/{Careers,CareerInterview,CareersShell,LandingPage,Login,ResetPassword,Share*}.tsx']);

function AppRoutes() {
  const { user } = useAuth();
  useEffect(() => {
    if (!user) return;
    const t = setTimeout(async () => { for (const load of Object.values(staffPages)) await load().catch(() => undefined); }, 1500);
    return () => clearTimeout(t);
  }, [!!user]);
  return (
    // Each page is its own file, downloaded when first opened
    <Suspense fallback={<PageLoader />}>
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/change-password" element={<ChangePassword />} />

      {/* Dashboard */}
      <Route path="/dashboard" element={
        <PrivateRoute>
          <Home />
        </PrivateRoute>
      } />

      {/* /home redirects to /dashboard */}
      <Route path="/home" element={<Navigate to="/dashboard" replace />} />

      {/* Projects — all roles */}
      <Route path="/projects" element={
        <PrivateRoute>
          <Projects />
        </PrivateRoute>
      } />

      {/* Tasks */}
      <Route path="/tasks" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}>
          <Tasks />
        </PrivateRoute>
      } />

      {/* Approvals — manager, admin, client */}
      <Route path="/approvals" element={
        <PrivateRoute roles={['admin', 'manager', 'employee', 'client']}>
          <Approvals />
        </PrivateRoute>
      } />


      {/* Asset library */}
      <Route path="/assets" element={
        <PrivateRoute>
          <AssetLibrary />
        </PrivateRoute>
      } />

      {/* Reports — admin only */}
      <Route path="/reports" element={
        <PrivateRoute roles={['admin']}>
          <Reports />
        </PrivateRoute>
      } />

      {/* Project Reports — admin only */}
      <Route path="/project-reports" element={
        <PrivateRoute roles={['admin']}>
          <ProjectReports />
        </PrivateRoute>
      } />

      {/* XLR8 Bucket — admin only */}
      <Route path="/xlr8" element={
        <PrivateRoute roles={['admin']}>
          <XLR8Page />
        </PrivateRoute>
      } />

      {/* XLR8 Tickets — all internal roles */}
      <Route path="/xlr8-tickets" element={
        <PrivateRoute roles={['admin', 'manager', 'employee', 'client']}>
          <XLR8Tickets />
        </PrivateRoute>
      } />

      {/* Admin: Ticket Types */}
      {/* AI Assistant Control Centre — admin only (server enforces the same role) */}
      <Route path="/admin/assistant" element={
        <PrivateRoute roles={['admin', 'manager']}>
          <AssistantControl />
        </PrivateRoute>
      } />

      <Route path="/admin/ticket-types" element={
        <PrivateRoute roles={['admin']}>
          <TicketTypes />
        </PrivateRoute>
      } />

      {/* Notifications */}
      <Route path="/notifications" element={
        <PrivateRoute>
          <Notifications />
        </PrivateRoute>
      } />

      {/* Messages — client + admin */}
      <Route path="/messages" element={
        <PrivateRoute>
          <Messages />
        </PrivateRoute>
      } />

      {/* Settings */}
      <Route path="/settings" element={
        <PrivateRoute>
          <Settings />
        </PrivateRoute>
      } />


      {/* SEO Analytics — admin, manager, and SEO-category employees only */}
      <Route path="/seo" element={
        <PrivateRoute
          roles={['admin', 'manager', 'employee']}
          guard={canSeeSeo}
        >
          <SEO />
        </PrivateRoute>
      } />

      <Route path="/local-seo" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']} guard={canSeeSeo}>
          <LocalSEO />
        </PrivateRoute>
      } />

      {/* Ads Analytics — admin, manager, and Ads-category employees only */}
      <Route path="/ads" element={
        <PrivateRoute
          roles={['admin', 'manager', 'employee']}
          guard={canSeeAds}
        >
          <Ads />
        </PrivateRoute>
      } />

      {/* Content Automation — admin, manager, employee */}
      <Route path="/content" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}>
          <ContentAutomation />
        </PrivateRoute>
      } />

      {/* Calendar — all except client */}
      <Route path="/calendar" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}>
          <CalendarPage />
        </PrivateRoute>
      } />

      {/* Team Capacity — admin + manager */}
      <Route path="/team-capacity" element={
        <PrivateRoute roles={['admin', 'manager']}>
          <TeamCapacityPage />
        </PrivateRoute>
      } />

      <Route path="/my-interviews" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}>
          <MyInterviews />
        </PrivateRoute>
      } />

      <Route path="/escalations" element={
        <PrivateRoute roles={['admin', 'manager']}>
          <Escalations />
        </PrivateRoute>
      } />

      <Route path="/attendance" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}><Attendance /></PrivateRoute>
      } />
      <Route path="/leave" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}><Leave /></PrivateRoute>
      } />
      <Route path="/hr-desk" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}><HrDesk /></PrivateRoute>
      } />
      <Route path="/client-hours" element={
        <PrivateRoute roles={['admin', 'manager']}><ClientHours /></PrivateRoute>
      } />
      <Route path="/todos" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}><Todos /></PrivateRoute>
      } />
      <Route path="/help-desk" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}><HrDesk initialTab="tickets" /></PrivateRoute>
      } />
      <Route path="/payroll" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}><Payroll /></PrivateRoute>
      } />
      <Route path="/holidays" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}><Holidays /></PrivateRoute>
      } />
      <Route path="/admin/hr-identity" element={
        <PrivateRoute roles={['admin']}>
          <HrIdentity />
        </PrivateRoute>
      } />
      <Route path="/admin/change-log" element={
        <PrivateRoute roles={['admin']}>
          <AuditLog />
        </PrivateRoute>
      } />

      {/* Admins, and managers for employee accounts */}
      <Route path="/admin/users" element={
        <PrivateRoute roles={['admin', 'manager']}>
          <UserManagement />
        </PrivateRoute>
      } />

      {/* Contact Forms — admin only */}
      <Route path="/contact-forms" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}>
          <ContactFormProjects />
        </PrivateRoute>
      } />
      <Route path="/contact-forms/:id" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}>
          <ContactFormProjectDetail />
        </PrivateRoute>
      } />
      <Route path="/contact-forms/:id/submissions" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}>
          <ContactFormSubmissions />
        </PrivateRoute>
      } />
      <Route path="/contact-forms/:id/forms/:formId" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}>
          <ContactFormEdit />
        </PrivateRoute>
      } />
      <Route path="/contact-forms/:id/forms/:formId/test" element={
        <PrivateRoute roles={['admin', 'manager', 'employee']}>
          <ContactFormTest />
        </PrivateRoute>
      } />

      {/* Default redirect */}
      <Route path="/share/:token" element={<ShareReport />} />
      <Route path="/share/ads/:token" element={<ShareAdsReport />} />
      <Route path="/share/task/:token" element={<ShareTask />} />
      {/* Public careers: no Loop login */}
      <Route path="/careers" element={<Careers />} />
      <Route path="/careers/track/:token" element={<CareerTrack />} />
      <Route path="/careers/interview/:token" element={<CareerInterview />} />
      <Route path="/careers/reschedule/:token" element={<CareerReschedule />} />
      <Route path="/careers/:id" element={<CareerJob />} />
      {/* Recruitment: every admin and manager (the server enforces the same roles) */}
      <Route path="/recruitment/ai-test" element={<PrivateRoute roles={['admin']}><AiEvaluationTest /></PrivateRoute>} />
      <Route path="/recruitment" element={<PrivateRoute roles={['admin', 'manager']}><Recruitment /></PrivateRoute>} />
      <Route path="/" element={
        user
          ? (user.role === 'client' ? <Navigate to="/projects" replace /> : <Navigate to="/dashboard" replace />)
          : <LandingPage />
      } />
      <Route path="*" element={
        user?.role === 'client'
          ? <Navigate to="/projects" replace />
          : <Navigate to="/dashboard" replace />
      } />
      <Route path="/regularisation" element={
        <PrivateRoute roles={['admin', 'manager']}><RegularisationPage /></PrivateRoute>
      } />
    </Routes>
    </Suspense>
  );
}

export default function App() {
  useEffect(startMotion, []);
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthProvider>
        <SocketProvider>
          <DialogHost />
          <AppRoutes />
        </SocketProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

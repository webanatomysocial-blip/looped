// What the HRMS database holds and how every record relates to an employee, verified against the HRMS code
// (hrms-new/api/*.php, MASTER_DEPLOYMENT.sql, db.php runtime migrations, wfh.php runtime table) on 2 Dec 2026.
// HRMS declares NO foreign keys: every relationship below is logical, confirmed from the INSERT/UPDATE that writes it.
// All *_id user columns hold HRMS users.id. The reader checks the restored schema against this list and reports drift.

export interface UserRef {
  column: string;
  meaning: string;
  writtenBy: string;          // code that sets it (file:line) — or why it is never set
  alwaysNull?: boolean;       // column exists but current code never writes it
}
export interface SourceSpec {
  key: string;                // record type
  table: string;
  pk: string;
  naturalKey?: string[];      // unique key besides the pk
  dateColumn?: string;        // the date the record is about: earliest/latest show how far history goes back
  employee: UserRef | null;   // whose record it is
  otherUsers: UserRef[];      // other people referenced
  target: string;             // planned Loop table (created in its phase, not now)
  phase: number;
  notes?: string;
}

export const HRMS_SOURCES: SourceSpec[] = [
  { key: 'employees', table: 'users', pk: 'id', naturalKey: ['email'], phase: 1, target: 'hr_legacy_id_map + hr_employee_profiles',
    employee: null,
    otherUsers: [{ column: 'manager_id', meaning: 'reporting manager', writtenBy: 'employees.php:247' }],
    notes: 'Account status: active (1/0) and deactivated_at. "Delete employee" only deactivates (employees.php:384), so former employees normally keep their row; ids referenced elsewhere but missing here are hard-deleted (orphans). Bank, PAN, UAN, DOB, address, emergency contacts are personal data: moved only in their own phase.' },
  { key: 'clock_records', dateColumn: 'date', table: 'attendance', pk: 'id', phase: 3, target: 'hr_attendance_punches',
    employee: { column: 'employee_id', meaning: 'who clocked', writtenBy: 'attendance.php:408 (own clock-in from token); attendance.php:215/219 manual override by admin (employee_id from input, not checked against users)' },
    otherUsers: [], notes: 'One row per punch (entry_type in/out, session_id pairs them). employee_name is a copy taken at the time.' },
  { key: 'daily_summaries', dateColumn: 'date', table: 'daily_attendance_summary', pk: 'id', naturalKey: ['employee_id', 'date'], phase: 3, target: 'hr_attendance_daily',
    employee: { column: 'employee_id', meaning: 'whose day', writtenBy: 'attendance.php:687/689; regularisations.php:182 (on approval); wfh.php pre-fills future days on WFH approval' },
    otherUsers: [], notes: 'Derived from punches but also written directly (regularisation, WFH pre-fill): migrate as stored, never recompute. Includes the future-dated WFH rows (audit §5.5).' },
  { key: 'attendance_corrections', dateColumn: 'date', table: 'attendance_regularisations', pk: 'id', phase: 3, target: 'hr_attendance_corrections',
    employee: { column: 'employee_id', meaning: 'who asked', writtenBy: 'regularisations.php:93 (from token)' },
    otherUsers: [], notes: 'No approver column: approval only sets status (regularisations.php:162) and is not audit-logged, so who approved is not recoverable.' },
  { key: 'wfh_requests', dateColumn: 'start_date', table: 'wfh_requests', pk: 'id', phase: 3, target: 'hr_wfh_requests',
    employee: { column: 'employee_id', meaning: 'who asked', writtenBy: 'wfh.php:169 (from token)' },
    otherUsers: [{ column: 'approved_by', meaning: 'who decided', writtenBy: 'wfh.php:225' }],
    notes: 'Table is created at runtime by wfh.php (not in MASTER_DEPLOYMENT.sql) and replaced when an older layout is found: wfh.php:57-60 DROPS the old table, so WFH history from before that change may already be lost. Check its real columns in the backup.' },
  { key: 'leave_requests', dateColumn: 'start_date', table: 'leave_requests', pk: 'id', phase: 4, target: 'hr_leave_requests',
    employee: { column: 'employee_id', meaning: 'who asked', writtenBy: 'leaves.php:454' },
    otherUsers: [
      { column: 'manager_id', meaning: 'manager at request time', writtenBy: 'leaves.php:466' },
      { column: 'manager_approved_by', meaning: 'first-stage approver', writtenBy: 'leaves.php:801/823' },
      { column: 'approved_by', meaning: 'final approver or rejecter', writtenBy: 'leaves.php:772/824/835' },
    ] },
  { key: 'leave_balances', table: 'leave_balances', pk: 'id', naturalKey: ['employee_id', 'year', 'quarter'], phase: 4, target: 'hr_leave_balances',
    employee: { column: 'employee_id', meaning: 'whose balance', writtenBy: 'leaves.php:50/1217; payroll.php:1048' }, otherUsers: [] },
  { key: 'comp_off', table: 'comp_off_grants', pk: 'id', phase: 4, target: 'hr_comp_off_grants',
    employee: { column: 'employee_id', meaning: 'who earned it', writtenBy: 'leaves.php:1269' },
    otherUsers: [{ column: 'granted_by', meaning: 'who granted', writtenBy: 'leaves.php:1269' }] },
  { key: 'leave_adjustments', table: 'leave_month_adjustments', pk: 'id', naturalKey: ['employee_id', 'year', 'month'], phase: 4, target: 'hr_leave_adjustments',
    employee: { column: 'employee_id', meaning: 'whose month', writtenBy: 'leaves.php:1659/1668' },
    otherUsers: [{ column: 'created_by', meaning: 'admin who adjusted', writtenBy: 'leaves.php:1659/1668' }],
    notes: 'Read by payroll (payroll.php:333/717/777): part of every payslip calculation.' },
  { key: 'payroll_months', table: 'monthly_payroll', pk: 'id', naturalKey: ['employee_id', 'month', 'year'], phase: 5, target: 'hr_payroll_months',
    employee: { column: 'employee_id', meaning: 'whose pay', writtenBy: 'payroll.php:422; regularisations.php:323/341 (recalculated on regularisation)' },
    otherUsers: [], notes: 'Stored amounts can differ from what HRMS displays (listPayslips recalculates): freeze the displayed payslip as well as the stored row (audit §5.3). is_released / is_finalized are the release state.' },
  { key: 'salary_structures', table: 'salary_structures', pk: 'id', naturalKey: ['employee_id'], phase: 5, target: 'hr_salary_structures',
    employee: { column: 'employee_id', meaning: 'whose structure', writtenBy: 'payroll.php:1559/1566' }, otherUsers: [] },
  { key: 'ctc_history', table: 'salary_ctc_history', pk: 'id', phase: 5, target: 'hr_salary_history',
    employee: { column: 'employee_id', meaning: 'whose CTC', writtenBy: 'payroll.php:141' }, otherUsers: [] },
  { key: 'payslip_requests', table: 'payslip_requests', pk: 'id', naturalKey: ['employee_id', 'year', 'month'], phase: 5, target: 'hr_payslip_requests',
    employee: { column: 'employee_id', meaning: 'whose payslip', writtenBy: 'payroll.php:1381/1388' },
    otherUsers: [
      { column: 'requested_by', meaning: 'who asked', writtenBy: 'payroll.php:1381/1388' },
      { column: 'reviewed_by', meaning: 'who released or rejected', writtenBy: 'payroll.php:1464/1481' },
    ] },
  { key: 'expenses', dateColumn: 'date', table: 'expenses', pk: 'id', phase: 5, target: 'hr_expenses',
    employee: { column: 'employee_id', meaning: 'who claimed', writtenBy: 'expenses.php:115 (from token)' },
    otherUsers: [{ column: 'approved_by', meaning: 'approver', writtenBy: 'never: approval only sets status (expenses.php:142)', alwaysNull: true }],
    notes: 'attachment_path is a file reference ("api/uploads/expenses/<name>"); the file comes from the uploads backup.' },
  { key: 'documents', dateColumn: 'uploaded_at', table: 'documents', pk: 'id', phase: 6, target: 'hr_documents',
    employee: { column: 'employee_id', meaning: 'whose document', writtenBy: 'documents.php:177 (own, or employee_id chosen by admin/manager)' },
    otherUsers: [{ column: 'verified_by', meaning: 'verifier', writtenBy: 'never: not in documents.php updates', alwaysNull: true }],
    notes: 'file_path is a file reference ("uploads/<name>"); filename is the original name.' },
  { key: 'helpdesk_tickets', table: 'help_desk_tickets', pk: 'id', phase: 6, target: 'hr_helpdesk_tickets',
    employee: { column: 'employee_id', meaning: 'who raised it', writtenBy: 'helpdesk.php:113' },
    otherUsers: [{ column: 'assigned_to', meaning: 'assignee', writtenBy: 'never: only status is updated (helpdesk.php:184)', alwaysNull: true }] },
  { key: 'helpdesk_messages', table: 'help_desk_messages', pk: 'id', phase: 6, target: 'hr_helpdesk_messages',
    employee: null,
    otherUsers: [{ column: 'sender_id', meaning: 'who wrote it', writtenBy: 'helpdesk.php:156' }],
    notes: 'ticket_id → help_desk_tickets.id (logical).' },
  { key: 'notifications', table: 'notifications', pk: 'id', phase: 6, target: 'hr_legacy_notifications (read-only archive)',
    employee: { column: 'user_id', meaning: 'recipient', writtenBy: 'db.php:689 createDbNotification' }, otherUsers: [] },
  { key: 'announcements', table: 'announcements', pk: 'id', phase: 6, target: 'hr_announcements',
    employee: null, otherUsers: [{ column: 'created_by', meaning: 'author', writtenBy: 'announcements.php:77' }] },
  { key: 'audit_logs', table: 'audit_logs', pk: 'id', phase: 6, target: 'hr_audit_archive (read-only)',
    employee: null, otherUsers: [{ column: 'user_id', meaning: 'actor', writtenBy: 'audit_logger.php:24' }],
    notes: 'context is JSON and may name further ids; archived as-is.' },
  { key: 'working_day_overrides', table: 'working_day_overrides', pk: 'id', naturalKey: ['date'], phase: 2, target: 'hr_working_day_overrides',
    employee: null, otherUsers: [{ column: 'created_by', meaning: 'admin', writtenBy: 'holidays.php:102/106' }] },
];

// Company-wide settings with no employee link (phase 2); refresh_tokens and rate_limits are not migrated.
export const HRMS_SETTINGS_TABLES = ['holidays', 'office_locations', 'attendance_rules'];
export const HRMS_NOT_MIGRATED = ['refresh_tokens', 'rate_limits'];

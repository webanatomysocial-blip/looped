// HR (merged from HRMS) tables. Kept in their own hr_* tables so no existing Loop table or column changes.
// Loop users.id is the only identity: every HR row points at it.
import type { Knex } from 'knex';

// Role of the deactivated stand-in users kept for deleted HRMS employees' history. It is in no role list,
// page list or staff query, and login, password reset and token checks treat it as no account at all.
export const HR_PLACEHOLDER_ROLE = 'hr_placeholder';

// HRMS users columns that Loop's users table lacks; same names as HRMS except msil_id → employee_code, position → designation.
// Plain columns: job details only.
export const HR_PROFILE_TEXT_FIELDS = ['employee_code', 'department', 'designation', 'grade', 'work_location'] as const;
export const HR_PROFILE_DATE_FIELDS = ['joining_date'] as const;
// Personal, bank and statutory fields: no plain column exists; stored together, encrypted, in sensitive_enc (see sensitive.ts).
// Only admins, managers and the person themself see them.
export const HR_SENSITIVE_FIELDS = [
  'bank_name', 'bank_account_no', 'bank_ifsc', 'bank_holder_name', 'bank_account_type', 'bank_upi_id', 'bank_branch_name',
  'pan', 'aadhaar', 'uan', 'dob', 'address', 'phone', 'emergency_contact_name', 'emergency_contact_relation', 'emergency_contact_phone',
] as const;

function profileColumns(t: Knex.CreateTableBuilder, has: (c: string) => boolean) {
  for (const c of HR_PROFILE_TEXT_FIELDS) if (!has(c)) {
    if (c === 'employee_code') t.string(c, 50).nullable().unique();       // HRMS msil_id
    else t.string(c, 255).nullable();
  }
  for (const c of HR_PROFILE_DATE_FIELDS) if (!has(c)) t.date(c).nullable();
  if (!has('hr_manager_id')) t.integer('hr_manager_id').unsigned().nullable().references('id').inTable('users').onDelete('SET NULL');
  if (!has('bank_details_verified')) t.boolean('bank_details_verified').notNullable().defaultTo(false);
  if (!has('sensitive_enc')) t.text('sensitive_enc').nullable();
}
export const HR_HOLIDAY_TYPES = ['public', 'company', 'optional'] as const;
export const HR_SETTING_DEFAULTS: [string, string, string][] = [
  ['late_threshold', '09:15:00', 'Time after which arrival is marked Late'],
  ['half_day_hours', '4.0', 'Minimum hours required for a half day'],
  ['auto_clock_out', '21:00:00', 'Time at which active sessions are automatically clocked out'],
  ['clock_in_reminder', '', 'Time the morning clock-in reminder goes to staff who have not clocked in, e.g. 09:00:00 (empty: off)'],
];
export const HR_MATCH_METHODS = ['email', 'manual', 'placeholder'] as const;

export async function ensureHrSchema(db: Knex): Promise<void> {
  // One HR profile per Loop user: HRMS-only fields that Loop's users table does not have.
  if (!(await db.schema.hasTable('hr_employee_profiles'))) {
    await db.schema.createTable('hr_employee_profiles', (t) => {
      t.increments('id').primary();
      // RESTRICT: HR records must never disappear as a side effect of deleting a user
      t.integer('user_id').unsigned().notNullable().unique().references('id').inTable('users').onDelete('RESTRICT');
      profileColumns(t, () => false);
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('updated_at').defaultTo(db.fn.now());
      t.index(['hr_manager_id'], 'hr_profiles_manager_idx');
    });
  } else {
    // A table from an earlier build of this branch gains the newer columns
    const cols = Object.keys(await db('hr_employee_profiles').columnInfo());
    if ([...HR_PROFILE_TEXT_FIELDS, ...HR_PROFILE_DATE_FIELDS, 'hr_manager_id', 'bank_details_verified', 'sensitive_enc'].some((c) => !cols.includes(c))) {
      await db.schema.alterTable('hr_employee_profiles', (t) => profileColumns(t as any, (c) => cols.includes(c)));
    }
  }

  // Old HRMS id → Loop user. Each old id is mapped once and no Loop user takes two old ids of the same table.
  if (!(await db.schema.hasTable('hr_legacy_id_map'))) {
    await db.schema.createTable('hr_legacy_id_map', (t) => {
      t.increments('id').primary();
      t.string('source_system', 20).notNullable().defaultTo('hrms');
      t.string('legacy_table', 40).notNullable().defaultTo('users');
      t.integer('legacy_id').notNullable();
      t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT');
      t.string('match_method', 20).notNullable().checkIn([...HR_MATCH_METHODS]);
      t.boolean('is_placeholder').notNullable().defaultTo(false); // deactivated stand-in for an orphaned HRMS id
      t.integer('verified_by').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT');
      t.timestamp('verified_at').nullable();
      t.string('note', 255).nullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.unique(['source_system', 'legacy_table', 'legacy_id'], { indexName: 'hr_legacy_map_legacy_uq' });
      t.unique(['source_system', 'legacy_table', 'user_id'], { indexName: 'hr_legacy_map_user_uq' });
      t.index(['user_id'], 'hr_legacy_map_user_idx');
    });
  }

  // ── Step 2, masters (HRMS holidays, working_day_overrides, office_locations, attendance_rules) ──
  // legacy_id: the HRMS row id, so a re-run of the import updates instead of duplicating
  if (!(await db.schema.hasTable('hr_holidays'))) {
    await db.schema.createTable('hr_holidays', (t) => {
      t.increments('id').primary();
      t.string('name', 255).notNullable();
      t.date('date').notNullable();
      t.string('type', 20).notNullable().defaultTo('public').checkIn([...HR_HOLIDAY_TYPES]);
      t.text('description').nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('updated_at').defaultTo(db.fn.now());
      t.index(['date'], 'hr_holidays_date_idx');
    });
  }
  if (!(await db.schema.hasTable('hr_working_day_overrides'))) {
    await db.schema.createTable('hr_working_day_overrides', (t) => {
      t.increments('id').primary();
      t.date('date').notNullable().unique();       // a weekend date worked as a normal day
      t.string('reason', 255).nullable();
      t.integer('created_by').unsigned().nullable().references('id').inTable('users').onDelete('SET NULL');
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
    });
  }
  if (!(await db.schema.hasTable('hr_office_locations'))) {
    await db.schema.createTable('hr_office_locations', (t) => {
      t.increments('id').primary();
      t.string('name', 100).notNullable();
      t.string('public_ip', 45).notNullable();
      t.decimal('latitude', 10, 8).notNullable();
      t.decimal('longitude', 11, 8).notNullable();
      t.integer('radius_meters').notNullable().defaultTo(500);
      t.boolean('is_active').notNullable().defaultTo(true);
      t.timestamp('last_sync_at').nullable();
      t.string('sync_source', 50).nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
    });
  }
  // History of office IP syncs (HRMS kept these in audit_logs as action 'office_ip_sync')
  if (!(await db.schema.hasTable('hr_office_syncs'))) {
    await db.schema.createTable('hr_office_syncs', (t) => {
      t.increments('id').primary();
      t.integer('user_id').unsigned().nullable().references('id').inTable('users').onDelete('SET NULL');
      t.string('sync_source', 50).notNullable();
      t.string('previous_ip', 45).nullable();
      t.string('new_ip', 45).notNullable();
      t.boolean('ip_changed').notNullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
    });
  }
  if (!(await db.schema.hasTable('hr_settings'))) {
    await db.schema.createTable('hr_settings', (t) => {
      t.increments('id').primary();
      t.string('key', 50).notNullable().unique();          // HRMS attendance_rules.rule_key
      t.string('value', 255).notNullable();
      t.text('description').nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('updated_at').defaultTo(db.fn.now());
    });
  }
  // ── Step 3, attendance (HRMS attendance, daily_attendance_summary, attendance_regularisations, wfh_requests) ──
  const userCol = (t: Knex.CreateTableBuilder, name: string, nullable = false) => {
    const c = t.integer(name).unsigned().references('id').inTable('users');
    if (nullable) c.nullable().onDelete('SET NULL'); else c.notNullable().onDelete('CASCADE');
  };
  if (!(await db.schema.hasTable('hr_attendance_punches'))) {
    await db.schema.createTable('hr_attendance_punches', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.date('date').notNullable();
      t.string('time', 8).notNullable();                    // HH:MM:SS, office time (Asia/Kolkata)
      t.string('entry_type', 3).notNullable().checkIn(['in', 'out']);
      t.string('session_id', 64).nullable();                // pairs an in with its out
      t.string('ip_address', 45).nullable();
      t.string('verification_method', 20).nullable();       // wfh | gps | office_ip | manual
      t.decimal('latitude', 10, 8).nullable();
      t.decimal('longitude', 11, 8).nullable();
      t.float('accuracy').nullable();
      t.string('notes', 255).nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.index(['user_id', 'date'], 'hr_punches_user_date_idx');
    });
  }
  if (!(await db.schema.hasTable('hr_attendance_daily'))) {
    await db.schema.createTable('hr_attendance_daily', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.date('date').notNullable();
      t.string('status', 20).notNullable();                 // present | late | half_day | absent (HRMS stores other values too: kept as is)
      t.string('first_clock_in', 8).nullable();
      t.string('last_clock_out', 8).nullable();
      t.decimal('total_working_hours', 5, 2).notNullable().defaultTo(0);
      t.decimal('total_break_time', 5, 2).notNullable().defaultTo(0);
      t.integer('legacy_id').nullable().unique();
      t.timestamp('updated_at').defaultTo(db.fn.now());
      t.unique(['user_id', 'date'], { indexName: 'hr_daily_user_date_uq' });
      t.index(['date'], 'hr_daily_date_idx');
    });
  }
  if (!(await db.schema.hasTable('hr_attendance_corrections'))) {
    await db.schema.createTable('hr_attendance_corrections', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.date('date').notNullable();
      t.text('reason').nullable();
      t.string('first_clock_in', 8).notNullable();
      t.string('last_clock_out', 8).notNullable();
      t.decimal('total_working_hours', 5, 2).notNullable().defaultTo(0);
      t.string('status', 10).notNullable().defaultTo('pending').checkIn(['pending', 'approved', 'rejected']);
      userCol(t, 'decided_by', true);                        // HRMS never recorded this: null for imported rows
      t.timestamp('decided_at').nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.index(['user_id', 'date'], 'hr_corrections_user_date_idx');
    });
  }
  if (!(await db.schema.hasTable('hr_wfh_requests'))) {
    await db.schema.createTable('hr_wfh_requests', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.date('start_date').notNullable();
      t.date('end_date').notNullable();
      t.integer('days').notNullable();
      t.text('reason').nullable();
      t.string('status', 10).notNullable().defaultTo('pending').checkIn(['pending', 'approved', 'rejected']);
      userCol(t, 'approved_by', true);
      t.string('approved_by_label', 40).nullable();         // 'Admin (HRMS)' for decisions by the HRMS system admin (#1), which has no Loop user
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('updated_at').defaultTo(db.fn.now());
      t.index(['user_id', 'start_date'], 'hr_wfh_user_start_idx');
    });
  }

  // ── Step 4, leave (HRMS leave_requests, leave_balances, comp_off_grants, leave_month_adjustments) ──
  // *_label: 'Admin (HRMS)' where the HRMS system admin (#1, no Loop user) acted
  if (!(await db.schema.hasTable('hr_leave_requests'))) {
    await db.schema.createTable('hr_leave_requests', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.string('type', 50).notNullable();                    // sick | personal | vacation | comp_off (HRMS stores free text: kept)
      t.date('start_date').notNullable();
      t.date('end_date').notNullable();
      t.decimal('days', 5, 2).notNullable();
      t.text('reason').notNullable();
      t.string('status', 20).notNullable().defaultTo('pending');   // pending | manager_approved | approved | rejected
      t.string('status_detail', 50).nullable();              // e.g. auto_rejected_expired
      t.boolean('is_unpaid').notNullable().defaultTo(false);
      t.boolean('is_half_day').notNullable().defaultTo(false);
      t.string('half_day_session', 100).nullable();
      t.string('half_day_time', 100).nullable();
      userCol(t, 'manager_id', true);                        // reporting manager when asked
      userCol(t, 'manager_approved_by', true);
      t.timestamp('manager_approved_at').nullable();
      userCol(t, 'approved_by', true);
      t.string('approved_by_label', 40).nullable();
      t.timestamp('approved_at').nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('updated_at').defaultTo(db.fn.now());
      t.index(['user_id', 'start_date'], 'hr_leave_user_start_idx');
    });
  }
  if (!(await db.schema.hasTable('hr_leave_balances'))) {
    await db.schema.createTable('hr_leave_balances', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.integer('year').notNullable();                       // HRMS quarter is always 1 (annual): dropped
      for (const k of ['sl', 'cl', 'pl', 'lop', 'co']) { t.decimal(k, 5, 2).notNullable().defaultTo(0); t.decimal('used_' + k, 5, 2).notNullable().defaultTo(0); }
      t.integer('legacy_id').nullable().unique();
      t.unique(['user_id', 'year'], { indexName: 'hr_leave_bal_user_year_uq' });
    });
  }
  if (!(await db.schema.hasTable('hr_comp_off_grants'))) {
    await db.schema.createTable('hr_comp_off_grants', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.date('work_date').notNullable();
      t.decimal('days', 3, 2).notNullable().defaultTo(1);
      t.string('reason', 255).nullable();
      userCol(t, 'granted_by', true);
      t.string('granted_by_label', 40).nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
    });
  }
  if (!(await db.schema.hasTable('hr_leave_adjustments'))) {
    await db.schema.createTable('hr_leave_adjustments', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.integer('year').notNullable();
      t.integer('month').notNullable();
      t.decimal('lop_days', 5, 2).nullable();                // null: payroll calculates LOP; a number overrides it (as HRMS)
      for (const k of ['sl_days', 'cl_days', 'pl_days']) t.decimal(k, 5, 2).notNullable().defaultTo(0);
      t.text('notes').nullable();
      userCol(t, 'created_by', true);
      t.string('created_by_label', 40).nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.unique(['user_id', 'year', 'month'], { indexName: 'hr_leave_adj_user_month_uq' });
    });
  }

  // ── Step 6, self-service (HRMS documents, expenses, help desk, announcements) and read-only archives ──
  // Files are never in /uploads: encrypted in HR_FILES_DIR under stored_name, served only through permission-checked routes.
  if (!(await db.schema.hasTable('hr_documents'))) {
    await db.schema.createTable('hr_documents', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.string('document_type', 100).notNullable();
      t.string('category', 20).notNullable().defaultTo('personal').checkIn(['personal', 'employment', 'it_declaration']);
      t.string('filename', 255).notNullable();               // the name it was uploaded with
      t.string('stored_name', 80).nullable().unique();       // null: an imported row whose file was not in the backup
      t.integer('size').nullable();
      t.string('status', 10).notNullable().defaultTo('pending').checkIn(['pending', 'verified']);
      userCol(t, 'uploaded_by', true);
      t.string('uploaded_by_role', 10).notNullable().defaultTo('employee');   // employee | admin (admins and managers), as HRMS
      userCol(t, 'verified_by', true);
      t.string('verified_by_label', 40).nullable();
      t.timestamp('verified_at').nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('uploaded_at').defaultTo(db.fn.now());
      t.index(['user_id'], 'hr_documents_user_idx');
    });
  }
  if (!(await db.schema.hasTable('hr_expenses'))) {
    await db.schema.createTable('hr_expenses', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.string('title', 255).notNullable();
      t.decimal('amount', 12, 2).notNullable();
      t.date('date').notNullable();
      t.string('status', 10).notNullable().defaultTo('pending').checkIn(['pending', 'approved', 'rejected']);
      t.string('filename', 255).nullable();
      t.string('stored_name', 80).nullable().unique();
      userCol(t, 'approved_by', true);                       // HRMS never recorded it: null for imported rows
      t.timestamp('decided_at').nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.index(['user_id', 'date'], 'hr_expenses_user_date_idx');
    });
  }
  if (!(await db.schema.hasTable('hr_helpdesk_tickets'))) {
    await db.schema.createTable('hr_helpdesk_tickets', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.string('subject', 255).notNullable();
      t.text('description').notNullable();
      t.string('priority', 20).notNullable().defaultTo('medium');
      t.string('category', 50).notNullable().defaultTo('general');
      t.string('status', 20).notNullable().defaultTo('open');
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('updated_at').defaultTo(db.fn.now());
    });
  }
  if (!(await db.schema.hasTable('hr_helpdesk_messages'))) {
    await db.schema.createTable('hr_helpdesk_messages', (t) => {
      t.increments('id').primary();
      t.integer('ticket_id').unsigned().notNullable().references('id').inTable('hr_helpdesk_tickets').onDelete('CASCADE');
      userCol(t, 'sender_id', true);
      t.string('sender_label', 40).nullable();
      t.text('message').notNullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.index(['ticket_id'], 'hr_helpdesk_msg_ticket_idx');
    });
  }
  if (!(await db.schema.hasTable('hr_announcements'))) {
    await db.schema.createTable('hr_announcements', (t) => {
      t.increments('id').primary();
      t.string('title', 255).notNullable();
      t.text('content').notNullable();
      userCol(t, 'created_by', true);
      t.string('created_by_label', 40).nullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('updated_at').defaultTo(db.fn.now());
    });
  }
  // HRMS notifications and audit log, kept read-only (their own tables, so old items never flood Loop's bell)
  if (!(await db.schema.hasTable('hr_legacy_notifications'))) {
    await db.schema.createTable('hr_legacy_notifications', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.string('type', 50).nullable();
      t.string('title', 255).notNullable();
      t.text('message').notNullable();
      t.boolean('is_read').notNullable().defaultTo(false);
      t.timestamp('created_at').nullable();
      t.integer('legacy_id').notNullable().unique();
    });
  }
  if (!(await db.schema.hasTable('hr_audit_archive'))) {
    await db.schema.createTable('hr_audit_archive', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id', true);
      t.integer('legacy_user_id').nullable();                // kept even when that person is not in Loop
      t.string('action', 255).notNullable();
      t.string('ip_address', 45).nullable();
      t.text('context').nullable();
      t.timestamp('created_at').nullable();
      t.integer('legacy_id').notNullable().unique();
    });
  }

  if ((await db('hr_leave_adjustments').columnInfo('lop_days')).nullable === false) {
    // Tables from an earlier build: allow a blank LOP. Rows already saved keep their value.
    // SQLite rebuilds the table and then checks foreign keys across the WHOLE database: an unrelated orphan row elsewhere
    // (e.g. a comment on a deleted task) would stop the app starting. Nothing references this table, so skip that check.
    const sqlite = db.client.config.client === 'sqlite3' || db.client.config.client === 'better-sqlite3';
    if (sqlite) await db.raw('PRAGMA foreign_keys = OFF');
    try { await db.schema.alterTable('hr_leave_adjustments', (t) => { t.decimal('lop_days', 5, 2).nullable().alter(); }); }
    finally { if (sqlite) await db.raw('PRAGMA foreign_keys = ON'); }
  }

  // One row per person per day: the first server copy to insert it sends the clock-in reminder, the others skip
  if (!(await db.schema.hasTable('hr_clock_in_reminders'))) {
    await db.schema.createTable('hr_clock_in_reminders', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.date('date').notNullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.unique(['user_id', 'date'], { indexName: 'hr_clock_rem_user_date_uq' });
    });
  }

  // ── Step 5, payroll (HRMS salary_structures, salary_ctc_history, monthly_payroll, payslip_requests) ──
  const money = (t: Knex.CreateTableBuilder, k: string) => t.decimal(k, 12, 2).notNullable().defaultTo(0);
  if (!(await db.schema.hasTable('hr_salary_structures'))) {
    await db.schema.createTable('hr_salary_structures', (t) => {
      t.increments('id').primary();
      t.integer('user_id').unsigned().notNullable().unique().references('id').inTable('users').onDelete('RESTRICT');
      for (const k of ['ctc', 'basic', 'hra', 'special_allowance', 'pf_employee']) money(t, k);
      t.integer('legacy_id').nullable().unique();
      t.timestamp('updated_at').defaultTo(db.fn.now());
    });
  }
  if (!(await db.schema.hasTable('hr_salary_history'))) {
    await db.schema.createTable('hr_salary_history', (t) => {
      t.increments('id').primary();
      t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT');
      money(t, 'ctc');
      t.integer('effective_from_month').notNullable();
      t.integer('effective_from_year').notNullable();
      t.integer('legacy_id').nullable().unique();
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.index(['user_id'], 'hr_salary_hist_user_idx');
    });
  }
  if (!(await db.schema.hasTable('hr_payroll_months'))) {
    await db.schema.createTable('hr_payroll_months', (t) => {
      t.increments('id').primary();
      t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT');
      t.integer('month').notNullable();
      t.integer('year').notNullable();
      t.decimal('lop_days', 6, 2).notNullable().defaultTo(0);
      t.decimal('absent_days', 6, 2).notNullable().defaultTo(0);
      t.integer('late_count').notNullable().defaultTo(0);
      for (const k of ['lop_deduction', 'absent_deduction', 'late_deduction', 'expense_reimbursement', 'net_salary', 'ctc', 'monthly_gross',
        'basic_monthly', 'hra_monthly', 'special_allowance', 'pf_deduction', 'pt_deduction', 'conveyance', 'medical', 'other_allowance']) money(t, k);
      t.boolean('is_released').notNullable().defaultTo(false);
      t.integer('legacy_id').nullable().unique();
      t.timestamp('updated_at').defaultTo(db.fn.now());
      t.unique(['user_id', 'year', 'month'], { indexName: 'hr_payroll_user_month_uq' });
    });
  }
  // A payslip frozen as it was when HRMS was retired: shown instead of a fresh calculation, never changed by later edits
  if (!(await db.schema.hasTable('hr_payslip_snapshots'))) {
    await db.schema.createTable('hr_payslip_snapshots', (t) => {
      t.increments('id').primary();
      t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT');
      t.integer('year').notNullable();
      t.integer('month').notNullable();
      t.text('data').notNullable();                          // the payslip as displayed (JSON)
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.unique(['user_id', 'year', 'month'], { indexName: 'hr_payslip_snap_user_month_uq' });
    });
  }
  if (!(await db.schema.hasTable('hr_payslip_requests'))) {
    await db.schema.createTable('hr_payslip_requests', (t) => {
      t.increments('id').primary();
      userCol(t, 'user_id');
      t.integer('year').notNullable();
      t.integer('month').notNullable();
      t.string('status', 10).notNullable().defaultTo('pending').checkIn(['pending', 'approved', 'rejected']);
      userCol(t, 'requested_by', true);
      t.timestamp('requested_at').defaultTo(db.fn.now());
      userCol(t, 'reviewed_by', true);
      t.timestamp('reviewed_at').nullable();
      t.text('admin_notes').nullable();
      t.integer('legacy_id').nullable().unique();
      t.unique(['user_id', 'year', 'month'], { indexName: 'hr_payslip_req_user_month_uq' });
    });
  }

  // HRMS's own values (attendance_rules), used only when a key is missing
  for (const [key, value, description] of HR_SETTING_DEFAULTS) {
    if (!(await db('hr_settings').where({ key }).first())) await db('hr_settings').insert({ key, value, description });
  }
}

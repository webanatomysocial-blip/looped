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
  'pan', 'uan', 'dob', 'address', 'phone', 'emergency_contact_name', 'emergency_contact_relation', 'emergency_contact_phone',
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
  // HRMS's own values (attendance_rules), used only when a key is missing
  for (const [key, value, description] of HR_SETTING_DEFAULTS) {
    if (!(await db('hr_settings').where({ key }).first())) await db('hr_settings').insert({ key, value, description });
  }
}

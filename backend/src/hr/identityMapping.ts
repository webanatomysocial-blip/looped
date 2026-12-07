// HRMS → Loop identity mapping. Preview suggests; only an admin's explicit confirmation writes a mapping.
// Nothing is matched automatically, by email, name or anything else.
import crypto from 'crypto';
import type { Knex } from 'knex';
import { STAFF_ROLES } from '../assistant/identityStore';
import { isDuplicateKeyError } from '../services/ticketAudit';
import { HR_PLACEHOLDER_ROLE } from './schema';

// Real HRMS / Loop employee data stays out until the HRMS DB, Loop DB and uploads backups are restored and verified
// in isolated local databases (MIGRATION_READINESS.md §6). Change only after that sign-off.
export const REAL_IMPORT_ENABLED = false;
// The server never imports real HRMS data. Only the import command (scripts/hrImport.ts) turns it on, for its own process.
let realImportThisRun = false;
export function allowRealImportForThisRun() { realImportThisRun = true; }

export interface HrmsEmployee {
  legacy_id: number;
  name: string;
  email: string | null;
  active: boolean;            // false = deleted / deactivated in HRMS
  employee_code?: string | null;
}
export interface HrmsSource {
  origin: 'synthetic' | 'restored_backup';
  employees: HrmsEmployee[];
  // Rows in HRMS history tables (attendance, leaves, payslips…) per legacy user id, including ids whose user row is gone
  historyCounts: Record<number, number>;
}

export type PreviewStatus = 'mapped' | 'suggested' | 'conflict' | 'unmatched' | 'placeholder_needed' | 'no_action';
export interface PreviewRow {
  legacy_id: number;
  name: string;
  email: string | null;
  hrms_state: 'active' | 'inactive' | 'orphan';
  history_rows: number;
  status: PreviewStatus;
  mapped_user_id: number | null;
  mapped_method: string | null;     // email | manual | placeholder
  verified_by_name: string | null;
  verified_at: string | null;
  mapping_note: string | null;
  suggestions: { user_id: number; name: string; email: string; reasons: string[] }[];
  issues: string[];
}

export class MappingError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

// SQLite returns stored dates as epoch ms, MySQL as 'YYYY-MM-DD HH:MM:SS'; the report shows one form
const isoTime = (v: unknown): string | null => v == null ? null : v instanceof Date ? v.toISOString() : /^\d+$/.test(String(v)) ? new Date(Number(v)).toISOString() : String(v);
const norm = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

function checkSource(source: HrmsSource) {
  if (source.origin !== 'synthetic' && !REAL_IMPORT_ENABLED && !realImportThisRun) {
    throw new MappingError('real_import_disabled', 'Real HRMS data import is disabled until the backups are verified');
  }
}

// One entry per legacy id: employees plus orphans (history but no user row). Duplicated legacy ids are reported.
function legacyIndex(source: HrmsSource) {
  const byId = new Map<number, { emp: HrmsEmployee | null; copies: number }>();
  for (const e of source.employees) {
    const cur = byId.get(e.legacy_id);
    if (cur) cur.copies++; else byId.set(e.legacy_id, { emp: e, copies: 1 });
  }
  for (const id of Object.keys(source.historyCounts).map(Number)) {
    if (!byId.has(id) && source.historyCounts[id] > 0) byId.set(id, { emp: null, copies: 1 });
  }
  return byId;
}

async function assertAdmin(db: Knex, userId: number) {
  const u = await db('users').where({ id: userId }).first('role');
  if (u?.role !== 'admin') throw new MappingError('not_admin', 'Only an admin can verify mappings');
}

export async function previewMapping(db: Knex, source: HrmsSource): Promise<PreviewRow[]> {
  checkSource(source);
  const index = legacyIndex(source);
  const staff = await db('users').whereIn('role', STAFF_ROLES).select('id', 'name', 'email');
  const maps = await db('hr_legacy_id_map as m').leftJoin('users as v', 'v.id', 'm.verified_by')
    .where({ 'm.source_system': 'hrms', 'm.legacy_table': 'users' })
    .select('m.legacy_id', 'm.user_id', 'm.match_method', 'm.verified_at', 'm.note', 'v.name as verified_by_name');
  const mapByLegacy = new Map(maps.map((m: any) => [Number(m.legacy_id), m]));
  const mappedByLegacy = new Map(maps.map((m: any) => [Number(m.legacy_id), Number(m.user_id)]));
  const methodByLegacy = new Map(maps.map((m: any) => [Number(m.legacy_id), String(m.match_method)]));
  const legacyByUser = new Map(maps.map((m: any) => [Number(m.user_id), Number(m.legacy_id)]));

  const emailCount = new Map<string, number>();
  for (const { emp } of index.values()) if (emp?.email) emailCount.set(norm(emp.email), (emailCount.get(norm(emp.email)) ?? 0) + 1);

  const rows: PreviewRow[] = [];
  for (const [legacyId, { emp, copies }] of index) {
    const history = source.historyCounts[legacyId] ?? 0;
    const row: PreviewRow = {
      legacy_id: legacyId, name: emp?.name ?? '', email: emp?.email ?? null,
      hrms_state: !emp ? 'orphan' : emp.active ? 'active' : 'inactive',
      history_rows: history, status: 'unmatched', mapped_user_id: mappedByLegacy.get(legacyId) ?? null, mapped_method: methodByLegacy.get(legacyId) ?? null,
      verified_by_name: mapByLegacy.get(legacyId)?.verified_by_name ?? null, verified_at: isoTime(mapByLegacy.get(legacyId)?.verified_at),
      mapping_note: mapByLegacy.get(legacyId)?.note ?? null, suggestions: [], issues: [],
    };
    if (copies > 1) row.issues.push(`legacy id appears ${copies} times in the HRMS data`);
    if (emp?.email && (emailCount.get(norm(emp.email)) ?? 0) > 1) row.issues.push('email shared with another HRMS employee');

    if (emp) {
      for (const u of staff) {
        const reasons: string[] = [];
        if (emp.email && norm(u.email) === norm(emp.email)) reasons.push('same email');
        if (norm(u.name) && norm(u.name) === norm(emp.name)) reasons.push('same name');
        if (!reasons.length) continue;
        const taken = legacyByUser.get(Number(u.id));
        if (taken !== undefined && taken !== legacyId) { row.issues.push(`Loop user #${u.id} is already mapped to HRMS #${taken}`); continue; }
        row.suggestions.push({ user_id: Number(u.id), name: u.name, email: u.email, reasons });
      }
    }
    rows.push(row);
  }

  // The same Loop user suggested for two HRMS employees needs a human decision
  const suggestedFor = new Map<number, number[]>();
  for (const r of rows) if (r.mapped_user_id === null) for (const s of r.suggestions) suggestedFor.set(s.user_id, [...(suggestedFor.get(s.user_id) ?? []), r.legacy_id]);
  for (const r of rows) for (const s of r.suggestions) {
    const others = (suggestedFor.get(s.user_id) ?? []).filter((id) => id !== r.legacy_id);
    if (r.mapped_user_id === null && others.length) r.issues.push(`Loop user #${s.user_id} also suggested for HRMS #${others.join(', #')}`);
  }

  for (const r of rows) {
    if (r.mapped_user_id !== null) r.status = 'mapped';
    else if (r.issues.length) r.status = 'conflict';
    else if (r.suggestions.length) r.status = 'suggested';
    else if (r.hrms_state === 'active') r.status = 'unmatched';
    else r.status = r.history_rows > 0 ? 'placeholder_needed' : 'no_action';
  }
  return rows.sort((a, b) => a.legacy_id - b.legacy_id);
}

export interface ConfirmInput { legacyId: number; userId: number; method: 'email' | 'manual'; verifiedBy: number; note?: string }

// Admin confirms one HRMS id → Loop user. Repeating the same confirmation changes nothing.
export async function confirmMapping(db: Knex, source: HrmsSource, input: ConfirmInput): Promise<'created' | 'unchanged'> {
  checkSource(source);
  await assertAdmin(db, input.verifiedBy);
  const entry = legacyIndex(source).get(input.legacyId);
  if (!entry) throw new MappingError('unknown_legacy_id', `HRMS #${input.legacyId} is not in the HRMS data`);
  if (entry.copies > 1) throw new MappingError('duplicate_legacy_id', `HRMS #${input.legacyId} appears more than once; resolve the source first`);
  const user = await db('users').where({ id: input.userId }).first('id', 'email', 'role');
  if (!user || !STAFF_ROLES.includes(user.role)) throw new MappingError('invalid_user', 'Map only to an existing Loop staff member');
  const note = String(input.note ?? '').trim();
  if (input.method === 'email' && (!entry.emp?.email || norm(entry.emp.email) !== norm(user.email))) {
    throw new MappingError('email_mismatch', 'Emails differ: confirm as a manual mapping with a note');
  }
  if (input.method === 'manual' && note.length < 10) throw new MappingError('note_required', 'A manual mapping needs a note of at least 10 characters saying how it was verified');

  try {
    return await db.transaction(async (trx) => {
      const existing = await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users', legacy_id: input.legacyId }).first();
      if (existing) {
        if (Number(existing.user_id) === input.userId) return 'unchanged' as const;
        throw new MappingError('legacy_already_mapped', `HRMS #${input.legacyId} is already mapped to Loop user #${existing.user_id}`);
      }
      const holder = await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users', user_id: input.userId }).first();
      if (holder) throw new MappingError('user_already_mapped', `Loop user #${input.userId} is already mapped to HRMS #${holder.legacy_id}`);
      await trx('hr_legacy_id_map').insert({
        legacy_id: input.legacyId, user_id: input.userId, match_method: input.method, is_placeholder: false,
        verified_by: input.verifiedBy, verified_at: new Date(), note: note || null,
      });
      return 'created' as const;
    });
  } catch (e) {
    if (isDuplicateKeyError(e)) throw new MappingError('concurrent_mapping', 'Another mapping for this employee was saved at the same time; refresh the preview');
    throw e;
  }
}

// Someone who left and was deleted from Loop but is still in HRMS: recreated as a real, deactivated Loop employee
// with their HRMS name and email (owner's decision), so their HR details and history attach to a named person.
// They cannot log in (no usable password, deactivated). Atomic and repeatable, like createPlaceholder.
export async function recreateFormerEmployee(db: Knex, source: HrmsSource, input: { legacyId: number; verifiedBy: number; note: string }): Promise<{ userId: number; result: 'created' | 'unchanged' }> {
  checkSource(source);
  await assertAdmin(db, input.verifiedBy);
  const entry = legacyIndex(source).get(input.legacyId);
  if (!entry?.emp) throw new MappingError('unknown_legacy_id', `HRMS #${input.legacyId} has no employee record to recreate`);
  if (entry.copies > 1) throw new MappingError('duplicate_legacy_id', `HRMS #${input.legacyId} appears more than once; resolve the source first`);
  const email = String(entry.emp.email ?? '').trim();
  if (!email) throw new MappingError('no_email', 'An employee without an email cannot be recreated; use a placeholder');
  const note = String(input.note ?? '').trim();
  if (note.length < 10) throw new MappingError('note_required', 'Recreating someone needs a note of at least 10 characters saying why');

  try {
    return await db.transaction(async (trx) => {
      const existing = await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users', legacy_id: input.legacyId }).first();
      if (existing) {
        const u = await trx('users').where({ id: existing.user_id }).first('email');
        if (!existing.is_placeholder && u && norm(u.email) === norm(email)) return { userId: Number(existing.user_id), result: 'unchanged' as const };
        throw new MappingError('legacy_already_mapped', `HRMS #${input.legacyId} is already mapped to Loop user #${existing.user_id}`);
      }
      if (await trx('users').whereRaw('LOWER(email) = ?', [norm(email)]).first()) {
        throw new MappingError('email_in_use', 'A Loop account with this email exists: map to it instead of recreating');
      }
      const [id] = await trx('users').insert({
        name: entry.emp!.name.trim(),
        email: email.toLowerCase(),
        password_hash: `!disabled:${crypto.randomBytes(16).toString('hex')}`, // not a bcrypt hash: no password matches
        role: 'employee',
        avatar_color: '#9ca3af',
        must_change_password: true,
        deactivated_at: new Date(),
      });
      const userId = Number(id);
      await trx('hr_legacy_id_map').insert({
        legacy_id: input.legacyId, user_id: userId, match_method: 'manual', is_placeholder: false,
        verified_by: input.verifiedBy, verified_at: new Date(), note,
      });
      await trx('hr_employee_profiles').insert({ user_id: userId, employee_code: entry.emp!.employee_code?.trim() || null });   // HRMS stores '' for no code; '' would clash on the unique key
      return { userId, result: 'created' as const };
    });
  } catch (e) {
    if (isDuplicateKeyError(e)) throw new MappingError('concurrent_mapping', 'This employee was mapped at the same time by someone else; refresh the preview');
    throw e;
  }
}

// Deactivated stand-in for a deleted HRMS employee whose history must be kept. Atomic: the user, its mapping and its
// exited profile are created together or not at all. Repeating it returns the same placeholder.
export async function createPlaceholder(db: Knex, source: HrmsSource, input: { legacyId: number; verifiedBy: number; note?: string }): Promise<{ userId: number; result: 'created' | 'unchanged' }> {
  checkSource(source);
  await assertAdmin(db, input.verifiedBy);
  const entry = legacyIndex(source).get(input.legacyId);
  if (!entry) throw new MappingError('unknown_legacy_id', `HRMS #${input.legacyId} is not in the HRMS data`);
  if (entry.copies > 1) throw new MappingError('duplicate_legacy_id', `HRMS #${input.legacyId} appears more than once; resolve the source first`);
  if (entry.emp?.active) throw new MappingError('employee_active', 'Active HRMS employees are mapped to a real Loop user, not a placeholder');
  if (!((source.historyCounts[input.legacyId] ?? 0) > 0)) throw new MappingError('no_history', 'No historical records to preserve; no placeholder needed');

  try {
    return await db.transaction(async (trx) => {
      const existing = await trx('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users', legacy_id: input.legacyId }).first();
      if (existing) {
        if (existing.is_placeholder) return { userId: Number(existing.user_id), result: 'unchanged' as const };
        throw new MappingError('legacy_already_mapped', `HRMS #${input.legacyId} is already mapped to Loop user #${existing.user_id}`);
      }
      const label = entry.emp?.name?.trim() || `HRMS employee #${input.legacyId}`;
      const [id] = await trx('users').insert({
        name: `${label} (former employee, HRMS archive)`,
        email: `hrms-legacy-${input.legacyId}@placeholder.invalid`,   // .invalid can never receive mail
        password_hash: `!disabled:${crypto.randomBytes(16).toString('hex')}`, // not a bcrypt hash: no password matches
        role: HR_PLACEHOLDER_ROLE,
        avatar_color: '#9ca3af',
        must_change_password: true,
        deactivated_at: new Date(),                                    // a former employee: never an active account
      });
      const userId = Number(id);
      await trx('hr_legacy_id_map').insert({
        legacy_id: input.legacyId, user_id: userId, match_method: 'placeholder', is_placeholder: true,
        verified_by: input.verifiedBy, verified_at: new Date(), note: String(input.note ?? '').trim() || null,
      });
      await trx('hr_employee_profiles').insert({ user_id: userId });
      return { userId, result: 'created' as const };
    });
  } catch (e) {
    if (isDuplicateKeyError(e)) throw new MappingError('concurrent_mapping', 'This employee was mapped at the same time by someone else; refresh the preview');
    throw e;
  }
}

export function renderMappingReport(rows: PreviewRow[]): string {
  const count = (s: PreviewStatus) => rows.filter((r) => r.status === s).length;
  const lines = [
    `HRMS identity mapping preview: ${rows.length} HRMS ids`,
    `  mapped ${count('mapped')} | suggested ${count('suggested')} | conflict ${count('conflict')} | unmatched ${count('unmatched')} | placeholder needed ${count('placeholder_needed')} | no action ${count('no_action')}`,
    '',
  ];
  for (const r of rows) {
    const who = r.hrms_state === 'orphan' ? '(user row deleted)' : `${r.name} <${r.email ?? 'no email'}>`;
    lines.push(`#${r.legacy_id}  ${r.status.toUpperCase().padEnd(18)} ${r.hrms_state.padEnd(8)} history ${String(r.history_rows).padStart(4)}  ${who}`);
    if (r.mapped_user_id !== null) lines.push(`      → Loop user #${r.mapped_user_id} (${r.mapped_method}, verified)`);
    for (const s of r.suggestions) lines.push(`      ? Loop user #${s.user_id} ${s.name} <${s.email}>: ${s.reasons.join(', ')}`);
    for (const i of r.issues) lines.push(`      ! ${i}`);
  }
  return lines.join('\n');
}

const csvCell = (v: unknown) => { const t = String(v ?? ''); return /[",\n]/.test(t) || /^[=+\-@]/.test(t) ? `"${(/^[=+\-@]/.test(t) ? "'" : '') + t.replace(/"/g, '""')}"` : t; };
/** Spreadsheet export of the preview. Cells that start like a formula are neutralised. */
export function mappingReportCsv(rows: PreviewRow[]): string {
  const head = ['hrms_id', 'hrms_name', 'hrms_email', 'hrms_state', 'history_rows', 'status', 'loop_user_id', 'method', 'verified_by', 'verified_at', 'note', 'suggestions', 'issues'];
  const body = rows.map((r) => [r.legacy_id, r.name, r.email, r.hrms_state, r.history_rows, r.status, r.mapped_user_id, r.mapped_method, r.verified_by_name, r.verified_at, r.mapping_note,
    r.suggestions.map((x) => `#${x.user_id} ${x.name} (${x.reasons.join(' + ')})`).join('; '), r.issues.join('; ')].map(csvCell).join(','));
  return [head.join(','), ...body].join('\n') + '\n';
}

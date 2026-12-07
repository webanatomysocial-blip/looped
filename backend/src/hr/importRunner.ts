// The full HRMS import in one run, then a reconciliation report: every HRMS table and the Loop rows it became,
// plus money and balance totals. Used for the rehearsal on a local copy (plan step 7) and later, once approved, at cut-over.
// People are linked first (Admin → HRMS identity mapping); rows of people not linked are skipped and listed here.
import type { Knex } from 'knex';
import { HRMS_SOURCES } from './hrmsSourceSpec';
import { importMasters, HrmsMasters } from './masters';
import { importProfiles } from './employees';
import { importAttendance, HrmsAttendance } from './attendance';
import { importLeave, HrmsLeave } from './leave';
import { importSelfService, HrmsSelfService } from './selfService';
import { importPayroll, HrmsPayroll, freezeImportedPayslips } from './payroll';

export type HrmsDump = Record<string, any[]>;   // HRMS table name → its rows, as read from the restored backup

export async function runImport(db: Knex, d: HrmsDump, opts: { filesDir?: string } = {}) {
  const t = (name: string) => d[name] ?? [];
  return {
    masters: await importMasters(db, { holidays: t('holidays'), working_day_overrides: t('working_day_overrides'), office_locations: t('office_locations'), attendance_rules: t('attendance_rules') } as HrmsMasters),
    profiles: await importProfiles(db, t('users') as any),
    attendance: await importAttendance(db, { attendance: t('attendance'), daily_attendance_summary: t('daily_attendance_summary'), attendance_regularisations: t('attendance_regularisations'), wfh_requests: t('wfh_requests') } as HrmsAttendance),
    leave: await importLeave(db, { leave_requests: t('leave_requests'), leave_balances: t('leave_balances'), comp_off_grants: t('comp_off_grants'), leave_month_adjustments: t('leave_month_adjustments') } as HrmsLeave),
    self_service: await importSelfService(db, { documents: t('documents'), expenses: t('expenses'), help_desk_tickets: t('help_desk_tickets'), help_desk_messages: t('help_desk_messages'),
      announcements: t('announcements'), notifications: t('notifications'), audit_logs: t('audit_logs') } as HrmsSelfService, opts),
    payroll: await importPayroll(db, { salary_structures: t('salary_structures'), salary_ctc_history: t('salary_ctc_history'), monthly_payroll: t('monthly_payroll'), payslip_requests: t('payslip_requests') } as HrmsPayroll),
    payslips_frozen: await freezeImportedPayslips(db),   // last: needs attendance, leave and expenses in place
  };
}

export interface ReconRow { table: string; target: string; hrms: number; unlinked: number; expected: number; loop: number; gone: number; ok: boolean }
export interface ReconTotal { what: string; hrms: number; loop: number; ok: boolean }

const n = (v: unknown) => Number(v ?? 0) || 0;
const r2 = (v: number) => Math.round(v * 100) / 100;

// Row counts per table (HRMS rows of linked people = Loop rows carrying their HRMS id), then sums that must match to the paisa
export async function reconcile(db: Knex, d: HrmsDump) {
  const linked = new Set((await db('hr_legacy_id_map').where({ source_system: 'hrms', legacy_table: 'users' }).pluck('legacy_id')).map(Number));
  const rows: ReconRow[] = [];
  for (const s of HRMS_SOURCES) {
    const target = s.target.split(' ')[0];
    if (s.key === 'employees' || !target.startsWith('hr_') || !(await db.schema.hasTable(target))) continue;
    const src = d[s.table] ?? [];
    const unlinked = s.employee ? src.filter((r) => !linked.has(Number(r[s.employee!.column]))).length : 0;
    const loop = n((await db(target).whereNotNull('legacy_id').count({ c: '*' }).first())?.c);
    const expected = src.length - unlinked;
    // Imported earlier but no longer in this backup (deleted in HRMS between backups): listed, never deleted automatically
    const ids = new Set(src.map((r) => Number(r[s.pk])));
    const gone = (await db(target).whereNotNull('legacy_id').pluck('legacy_id')).filter((id: any) => !ids.has(Number(id))).length;
    rows.push({ table: s.table, target, hrms: src.length, unlinked, expected, loop, gone, ok: gone === 0 && (s.employee ? loop === expected : loop <= src.length) });
  }
  // Sums over linked people only, as Loop holds them
  const ofLinked = (t: string, col = 'employee_id') => (d[t] ?? []).filter((r) => linked.has(Number(r[col])));
  const sum = (list: any[], k: string) => r2(list.reduce((a, r) => a + n(r[k]), 0));
  const loopSum = async (t: string, k: string, where: (q: Knex.QueryBuilder) => void = () => {}) => {
    const q = db(t).whereNotNull('legacy_id'); where(q); return r2(n((await q.sum({ s: k }).first())?.s));
  };
  const totals: ReconTotal[] = [];
  const add = (what: string, hrms: number, loop: number) => totals.push({ what, hrms, loop, ok: Math.abs(hrms - loop) < 0.005 });
  for (const k of ['net_salary', 'monthly_gross', 'lop_deduction', 'absent_deduction', 'pt_deduction', 'expense_reimbursement']) add(`Payroll: ${k}`, sum(ofLinked('monthly_payroll'), k), await loopSum('hr_payroll_months', k));
  add('Salary structures: CTC', sum(ofLinked('salary_structures'), 'ctc'), await loopSum('hr_salary_structures', 'ctc'));
  for (const k of ['sl', 'cl', 'pl', 'lop', 'co', 'used_sl', 'used_cl', 'used_pl', 'used_lop', 'used_co']) add(`Leave balances: ${k}`, sum(ofLinked('leave_balances'), k), await loopSum('hr_leave_balances', k));
  add('Leave requests: days', sum(ofLinked('leave_requests'), 'days'), await loopSum('hr_leave_requests', 'days'));
  add('Expenses: amount', sum(ofLinked('expenses'), 'amount'), await loopSum('hr_expenses', 'amount'));
  add('Comp-off granted: days', sum(ofLinked('comp_off_grants'), 'days'), await loopSum('hr_comp_off_grants', 'days'));
  const unlinkedPeople = (d.users ?? []).filter((u) => !linked.has(Number(u.id))).map((u) => ({ legacy_id: Number(u.id), name: String(u.name ?? '') }));
  return { rows, totals, unlinkedPeople, ok: rows.every((r) => r.ok) && totals.every((t) => t.ok) };
}

export function reconciliationMarkdown(r: Awaited<ReturnType<typeof reconcile>>, when = new Date()) {
  const mark = (ok: boolean) => (ok ? '✅' : '❌');
  return [
    `# HRMS → Loop reconciliation`, '', `Run ${when.toISOString()}. Overall: ${r.ok ? '✅ everything matches' : '❌ differences found'}.`, '',
    '## Rows per table', '', '| HRMS table | Loop table | HRMS rows | of people not linked | expected in Loop | in Loop | no longer in HRMS | |', '|---|---|---:|---:|---:|---:|---:|---|',
    ...r.rows.map((x) => `| ${x.table} | ${x.target} | ${x.hrms} | ${x.unlinked} | ${x.expected} | ${x.loop} | ${x.gone} | ${mark(x.ok)} |`), '',
    '## Totals (linked people)', '', '| What | HRMS | Loop | |', '|---|---:|---:|---|',
    ...r.totals.map((t) => `| ${t.what} | ${t.hrms.toFixed(2)} | ${t.loop.toFixed(2)} | ${mark(t.ok)} |`), '',
    `## HRMS people not linked to Loop (${r.unlinkedPeople.length})`, '', 'Their records are not imported; link them in Admin → HRMS identity mapping, or leave them out by decision.', '',
    ...(r.unlinkedPeople.length ? r.unlinkedPeople.map((p) => `- #${p.legacy_id} ${p.name}`) : ['None.']), '',
  ].join('\n');
}

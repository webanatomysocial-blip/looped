// Review report for the restored real backups. Reads the HRMS extraction (hrmsReader output) and, read-only, the
// restored Loop users; writes nothing to either database and creates no mapping. The report holds names and emails:
// it is written owner-only and stays on this machine.
import fs from 'fs';
import { HRMS_SOURCES } from './hrmsSourceSpec';
import { assertRestoreTarget, HrmsExtraction, RestoreTarget } from './hrmsReader';

export interface LoopUser { id: number; email: string; role: string; name: string }

export async function readLoopRestoreUsers(t: RestoreTarget): Promise<LoopUser[]> {
  assertRestoreTarget(t);
  const c = await require('mysql2/promise').createConnection({ host: t.host, port: t.port, user: t.user, password: t.password, database: t.database });
  try {
    await c.query('START TRANSACTION READ ONLY');
    const [rows] = await c.query('SELECT id, email, role, name FROM users');
    return (rows as any[]).map((r) => ({ id: Number(r.id), email: String(r.email ?? ''), role: String(r.role ?? ''), name: String(r.name ?? '') }));
  } finally { await c.query('ROLLBACK').catch(() => {}); await c.end(); }
}

const norm = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase();
const LOOP_STAFF = ['admin', 'manager', 'employee'];

export function buildInspectionReport(x: HrmsExtraction, opts: { verification: string[]; loopUsers?: LoopUser[] | null; generatedAt?: string }): string {
  const emp = new Map(x.employees.map((e) => [e.legacy_id, e]));
  const who = (id: number) => { const e = emp.get(id); return e ? `#${id} ${e.name}${e.active ? '' : ' (deactivated' + (e.deactivated_at ? ' ' + e.deactivated_at.slice(0, 10) : '') + ')'}` : `#${id} (no user row: hard-deleted)`; };
  const out: string[] = [];
  const h = (s: string) => out.push('', `## ${s}`, '');
  out.push(`# HRMS real-backup inspection report`, '', `Generated ${opts.generatedAt ?? new Date().toISOString()} from restored database \`${x.database}\` (read ${x.read_at}).`,
    'Read-only: nothing was imported, mapped or changed. `REAL_IMPORT_ENABLED` is still false. **Contains personal data: keep on this machine.**');

  h('1. Backup verification');
  out.push('```', ...opts.verification, '```');

  h('2. Employees and historical records');
  const active = x.employees.filter((e) => e.active).length;
  out.push(`Employees in HRMS: **${x.employees.length}** (${active} active, ${x.employees.length - active} deactivated).`, '',
    '| Record type | Table | Rows | Employees | Earliest | Latest |', '|---|---|---:|---:|---|---|');
  for (const s of HRMS_SOURCES) {
    const r = x.records[s.key];
    out.push(r ? `| ${s.key} | \`${s.table}\` | ${r.rows} | ${Object.keys(r.per_employee).length || '—'} | ${r.earliest ?? '—'} | ${r.latest ?? '—'} |` : `| ${s.key} | \`${s.table}\` | **table missing** | | | |`);
  }

  h('3. Orphan employee references (id used in records, no user row)');
  const orphanRows: string[] = [];
  for (const s of HRMS_SOURCES) for (const [col, ids] of Object.entries(x.records[s.key]?.orphan_refs ?? {})) {
    for (const id of ids) orphanRows.push(`| #${id} | \`${s.table}.${col}\` | ${col === s.employee?.column ? x.records[s.key].per_employee[id] : 'referenced'} |`);
  }
  out.push(orphanRows.length ? ['| HRMS id | Where | Rows |', '|---|---|---:|', ...orphanRows].join('\n') : 'None.');

  h('4. Deactivated or deleted people referenced as manager / approver / author');
  const refRows: string[] = [];
  for (const s of HRMS_SOURCES) for (const u of s.otherUsers) {
    const r = x.records[s.key]; if (!r) continue;
    for (const id of [...(r.refs_to_deactivated[u.column] ?? []), ...(r.orphan_refs[u.column] ?? [])]) refRows.push(`| ${who(id)} | \`${s.table}.${u.column}\` (${u.meaning}) |`);
  }
  out.push(refRows.length ? ['| Person | Referenced as |', '|---|---|', ...refRows].join('\n') : 'None.');

  h('5. Schema: missing or unexpected tables and columns');
  const sc = x.schema;
  out.push(!sc.missing_tables.length && !sc.missing_columns.length && !sc.unknown_tables.length ? 'Matches the specification.' : [
    ...sc.missing_tables.map((t) => `- **Missing table** \`${t}\``), ...sc.missing_columns.map((c) => `- **Missing column** \`${c}\``),
    ...sc.unknown_tables.map((t) => `- Unknown table \`${t}\` (not in the specification: decide whether it holds history)`)].join('\n'));
  const unexpected = HRMS_SOURCES.flatMap((s) => s.otherUsers.filter((u) => u.alwaysNull && (x.records[s.key]?.non_null_refs[u.column] ?? 0) > 0)
    .map((u) => `- \`${s.table}.${u.column}\` has ${x.records[s.key].non_null_refs[u.column]} values although current HRMS code never writes it (older code or manual edits)`));
  if (unexpected.length) out.push('', ...unexpected);

  h('6. WFH history');
  const wfh = x.records.wfh_requests, att = x.records.clock_records;
  if (!wfh) out.push('**The `wfh_requests` table is not in the backup.** No WFH request history is available.');
  else {
    out.push(`\`wfh_requests\`: ${wfh.rows} rows, ${Object.keys(wfh.per_employee).length} employees, ${wfh.earliest ?? '—'} to ${wfh.latest ?? '—'}.`);
    if (att?.earliest && (!wfh.earliest || wfh.earliest > att.earliest)) {
      out.push(`Attendance goes back to ${att.earliest}, WFH only to ${wfh.earliest ?? '(none)'}. WFH requests before that may have been lost when wfh.php replaced the old table (it drops it), or WFH was not used then: **needs confirmation**.`);
    }
    if (x.schema.missing_columns.some((c) => c.startsWith('wfh_requests.'))) out.push('The table has an unexpected layout (see section 5).');
  }

  h('7. Uploaded files');
  if (!x.files) out.push('Uploads were not checked (no verified uploads backup).');
  else {
    const f = x.files;
    out.push(`${f.referenced} references in documents/expenses; ${f.present} present in the backup; **${f.missing.length} missing**; ${f.unreferenced.length} files not referenced by any record; ${f.unsafe.length} unsafe references.`);
    if (f.missing.length) out.push('', 'Missing (record points at a file that is not in the backup):', ...f.missing.map((m) => `- \`${m}\``));
    if (f.unreferenced.length) out.push('', 'Not referenced (file without a record):', ...f.unreferenced.map((m) => `- \`${m}\``));
    if (f.unsafe.length) out.push('', 'Unsafe references (never followed):', ...f.unsafe.map((m) => `- \`${m}\``));
  }

  h('8. Needs manual mapping or an administrative decision');
  const decisions: string[] = [];
  const history = x.source.historyCounts;
  const orphanIds = [...new Set(Object.values(x.records).flatMap((r) => Object.values(r.orphan_refs).flat()))].sort((a, b) => a - b);
  for (const id of orphanIds) decisions.push(`| #${id} | hard-deleted, ${history[id] ?? 0} referencing rows | placeholder (or identify the person) |`);
  for (const e of x.employees.filter((e) => !e.active && (history[e.legacy_id] ?? 0) > 0)) decisions.push(`| ${who(e.legacy_id)} | deactivated, ${history[e.legacy_id]} referencing rows | map to their Loop account if they have one, otherwise placeholder |`);
  const byEmail = new Map<string, number[]>();
  for (const e of x.employees) if (e.email) byEmail.set(norm(e.email), [...(byEmail.get(norm(e.email)) ?? []), e.legacy_id]);
  for (const [mail, ids] of byEmail) if (ids.length > 1) decisions.push(`| ${ids.map((i) => '#' + i).join(', ')} | share the email ${mail} | decide which is the real person |`);
  if (opts.loopUsers) {
    const loopByEmail = new Map(opts.loopUsers.map((u) => [norm(u.email), u]));
    for (const e of x.employees.filter((e) => e.active)) {
      const l = loopByEmail.get(norm(e.email));
      if (!l) decisions.push(`| ${who(e.legacy_id)} | active, no Loop account with this email | manual match (Loop may use another email) or create the Loop account first |`);
      else if (!LOOP_STAFF.includes(l.role)) decisions.push(`| ${who(e.legacy_id)} | email belongs to a Loop **${l.role}** account (#${l.id}) | decide: staff never map to a client account |`);
    }
  } else decisions.push('| — | Loop backup not verified | email comparison with Loop not done |');
  for (const s of HRMS_SOURCES) if ((x.records[s.key]?.duplicate_natural_keys ?? 0) > 0) decisions.push(`| — | ${x.records[s.key].duplicate_natural_keys} duplicate ${s.naturalKey!.join('+')} in \`${s.table}\` | decide which row is authoritative |`);
  out.push(decisions.length ? ['| Who / what | Why | Decision needed |', '|---|---|---|', ...decisions].join('\n') : 'Nothing.');
  if (opts.loopUsers) {
    const exact = x.employees.filter((e) => e.active && LOOP_STAFF.includes(loopByRole(opts.loopUsers!, e.email) ?? '')).length;
    out.push('', `${exact} active HRMS employees have a Loop staff account with exactly the same email. These are only **suggestions**: each still needs an admin's confirmation in the mapping screen once import is enabled.`);
  }
  return out.join('\n') + '\n';
}
const loopByRole = (users: LoopUser[], email: string | null) => users.find((u) => norm(u.email) === norm(email))?.role;

// npx ts-node src/hr/backupInspectionReport.ts <extraction.json> <report.md> <verify-log>...   (LOOP_RESTORE_* env optional)
if (require.main === module) {
  (async () => {
    const [extractionFile, reportFile, ...logs] = process.argv.slice(2);
    if (!extractionFile || !reportFile) throw new Error('usage: backupInspectionReport.ts <extraction.json> <report.md> [verify logs…]');
    const x: HrmsExtraction = JSON.parse(fs.readFileSync(extractionFile, 'utf8'));
    const verification = logs.flatMap((l) => [`== ${l.split('/').pop()}`, ...fs.readFileSync(l, 'utf8').trim().split('\n')]);
    const loopUsers = process.env.LOOP_RESTORE_DB ? await readLoopRestoreUsers({
      host: process.env.LOOP_RESTORE_HOST || '127.0.0.1', port: Number(process.env.LOOP_RESTORE_PORT || 3306),
      user: process.env.LOOP_RESTORE_USER || '', password: process.env.LOOP_RESTORE_PASS || '', database: process.env.LOOP_RESTORE_DB,
    }) : null;
    fs.writeFileSync(reportFile, buildInspectionReport(x, { verification, loopUsers }), { mode: 0o600 });
    console.log(`report written: ${reportFile}`);
  })().catch((e) => { console.error(e.message); process.exit(1); });
}

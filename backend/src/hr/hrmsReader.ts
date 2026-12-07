// Read-only extraction from a RESTORED HRMS backup (a local MySQL copy, never the live server).
// It reads; it writes nothing anywhere (the session is a READ ONLY transaction, rolled back at the end).
// It checks the restored schema against hrmsSourceSpec.ts, lists employees and their account status, counts every
// record type per employee, finds ids referenced but missing from users (hard-deleted employees), and checks the
// document/expense file references against an extracted uploads backup.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { HRMS_SOURCES, HRMS_SETTINGS_TABLES, HRMS_NOT_MIGRATED } from './hrmsSourceSpec';
import type { HrmsSource } from './identityMapping';

export interface RestoreTarget { host: string; port: number; user: string; password: string; database: string }

export interface HrmsExtraction {
  database: string;
  read_at: string;
  schema: { missing_tables: string[]; missing_columns: string[]; unknown_tables: string[] };
  employees: { legacy_id: number; name: string; email: string | null; role: string | null; active: boolean; deactivated_at: string | null; employee_code: string | null }[];
  records: Record<string, {
    table: string; rows: number;
    per_employee: Record<number, number>;                        // employee column only
    orphan_refs: Record<string, number[]>;                      // column -> ids not in users
    refs_to_deactivated: Record<string, number[]>;              // column -> ids of deactivated users
    non_null_refs: Record<string, number>;                      // column -> rows with a value (alwaysNull columns should be 0)
    duplicate_natural_keys: number;
    earliest: string | null; latest: string | null;              // spec dateColumn range
  }>;
  files: { referenced: number; present: number; missing: string[]; unreferenced: string[]; unsafe: string[]; sha256: Record<string, string> } | null;
  source: HrmsSource;                                            // for the identity mapping (stays disabled while REAL_IMPORT_ENABLED is false)
}

/** Only a local restored copy: host 127.0.0.1/localhost and a database name ending _restore, _restore_check or _test. */
// trustedHost: the live import runs inside the app container, where Loop's own MySQL server (DB_HOST) holds the restored copy
export function assertRestoreTarget(t: RestoreTarget, trustedHost?: string): void {
  if (!['127.0.0.1', 'localhost'].includes(t.host) && t.host !== trustedHost) throw new Error(`refused: ${t.host} is not this machine; the reader only reads a local restored backup`);
  if (!/_(restore|restore_check|test)$/.test(t.database)) throw new Error(`refused: database "${t.database}" does not end in _restore, _restore_check or _test`);
}

// Stored file reference → path inside the uploads backup. documents: "uploads/<name>"; expenses: "api/uploads/expenses/<name>".
export function uploadRelPath(ref: string): string | null {
  const rel = String(ref ?? '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/^api\//, '').replace(/^uploads\//, '');
  if (!rel || rel.split('/').some((p) => p === '..' || p === '.' || p === '')) return null;
  return rel;
}
const sha256 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function listFiles(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(full, base) : e.isFile() && e.name !== '.htaccess' ? [path.relative(base, full).split(path.sep).join('/')] : [];
  });
}

export async function readHrmsRestore(t: RestoreTarget, opts: { uploadsDir?: string; trustedHost?: string } = {}): Promise<HrmsExtraction> {
  assertRestoreTarget(t, opts.trustedHost);
  const mysql = require('mysql2/promise');
  const c = await mysql.createConnection({ host: t.host, port: t.port, user: t.user, password: t.password, database: t.database, dateStrings: true });
  try {
    await c.query('START TRANSACTION READ ONLY');
    const q = async (sql: string, params: unknown[] = []) => (await c.query(sql, params))[0] as any[];

    // Schema as it really is
    const cols = await q('SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?', [t.database]);
    const have = new Map<string, Set<string>>();
    for (const r of cols) { if (!have.has(r.t)) have.set(r.t, new Set()); have.get(r.t)!.add(r.c); }
    const missingTables: string[] = [], missingColumns: string[] = [];
    for (const s of HRMS_SOURCES) {
      if (!have.has(s.table)) { missingTables.push(s.table); continue; }
      const need = [s.pk, ...(s.naturalKey ?? []), ...(s.employee ? [s.employee.column] : []), ...s.otherUsers.map((u) => u.column)];
      for (const col of need) if (!have.get(s.table)!.has(col)) missingColumns.push(`${s.table}.${col}`);
    }
    const known = new Set([...HRMS_SOURCES.map((s) => s.table), ...HRMS_SETTINGS_TABLES, ...HRMS_NOT_MIGRATED]);
    const unknownTables = [...have.keys()].filter((x) => !known.has(x)).sort();
    const hasCol = (table: string, col: string) => !!have.get(table)?.has(col);
    const opt = (table: string, col: string, as = col) => (hasCol(table, col) ? `\`${col}\` AS \`${as}\`` : `NULL AS \`${as}\``);

    // Employees and account status (no personal, bank or salary fields)
    const users = have.has('users')
      ? await q(`SELECT id, name, email, ${opt('users', 'role')}, ${opt('users', 'active')}, ${opt('users', 'deactivated_at')}, ${opt('users', 'msil_id', 'employee_code')} FROM users ORDER BY id`)
      : [];
    const userIds = new Set(users.map((u) => Number(u.id)));
    const deactivated = new Set(users.filter((u) => u.active !== null && Number(u.active) === 0).map((u) => Number(u.id)));

    const records: HrmsExtraction['records'] = {};
    const history: Record<number, number> = {};
    for (const s of HRMS_SOURCES) {
      if (!have.has(s.table)) continue;
      const rows = Number((await q(`SELECT COUNT(*) AS n FROM \`${s.table}\``))[0].n);
      const rec = { table: s.table, rows, per_employee: {} as Record<number, number>, orphan_refs: {} as Record<string, number[]>, refs_to_deactivated: {} as Record<string, number[]>, non_null_refs: {} as Record<string, number>, duplicate_natural_keys: 0, earliest: null as string | null, latest: null as string | null };
      for (const ref of [...(s.employee ? [s.employee] : []), ...s.otherUsers]) {
        if (!hasCol(s.table, ref.column)) continue;
        const groups = await q(`SELECT \`${ref.column}\` AS id, COUNT(*) AS n FROM \`${s.table}\` WHERE \`${ref.column}\` IS NOT NULL GROUP BY \`${ref.column}\``);
        rec.non_null_refs[ref.column] = groups.reduce((a, g) => a + Number(g.n), 0);
        const orphans: number[] = [], toDeact: number[] = [];
        for (const g of groups) {
          const id = Number(g.id), n = Number(g.n);
          if (ref === s.employee) rec.per_employee[id] = n;
          if (s.key !== 'employees') history[id] = (history[id] ?? 0) + n;   // anything that must keep pointing at this person
          if (!userIds.has(id)) orphans.push(id); else if (deactivated.has(id)) toDeact.push(id);
        }
        if (orphans.length) rec.orphan_refs[ref.column] = orphans.sort((a, b) => a - b);
        if (toDeact.length) rec.refs_to_deactivated[ref.column] = toDeact.sort((a, b) => a - b);
      }
      if (s.naturalKey?.every((k) => hasCol(s.table, k))) {
        const keys = s.naturalKey.map((k) => `\`${k}\``).join(', ');
        rec.duplicate_natural_keys = Number((await q(`SELECT COUNT(*) AS n FROM (SELECT ${keys} FROM \`${s.table}\` GROUP BY ${keys} HAVING COUNT(*) > 1) d`))[0].n);
      }
      if (s.dateColumn && hasCol(s.table, s.dateColumn)) {
        const [r] = await q(`SELECT MIN(\`${s.dateColumn}\`) AS a, MAX(\`${s.dateColumn}\`) AS b FROM \`${s.table}\``);
        rec.earliest = r.a ? String(r.a).slice(0, 10) : null; rec.latest = r.b ? String(r.b).slice(0, 10) : null;
      }
      if (s.key === 'payroll_months' && hasCol(s.table, 'year') && hasCol(s.table, 'month')) {
        const [r] = await q('SELECT MIN(year * 100 + month) AS a, MAX(year * 100 + month) AS b FROM monthly_payroll');
        const ym = (v: unknown) => (v == null ? null : `${String(v).slice(0, 4)}-${String(v).slice(4, 6)}`);
        rec.earliest = ym(r.a); rec.latest = ym(r.b);
      }
      records[s.key] = rec;
    }

    // File references vs the uploads backup
    let files: HrmsExtraction['files'] = null;
    if (opts.uploadsDir) {
      const refs: string[] = [];
      if (hasCol('documents', 'file_path')) refs.push(...(await q('SELECT file_path AS p FROM documents WHERE file_path IS NOT NULL')).map((r) => String(r.p)));
      if (hasCol('expenses', 'attachment_path')) refs.push(...(await q("SELECT attachment_path AS p FROM expenses WHERE attachment_path IS NOT NULL AND attachment_path <> ''")).map((r) => String(r.p)));
      const onDisk = new Set(listFiles(opts.uploadsDir));
      const unsafe: string[] = [], missing: string[] = [], wanted = new Set<string>(), hashes: Record<string, string> = {};
      for (const ref of refs) {
        const rel = uploadRelPath(ref);
        if (!rel) { unsafe.push(ref); continue; }
        wanted.add(rel);
        if (onDisk.has(rel)) hashes[rel] = sha256(path.join(opts.uploadsDir, rel)); else missing.push(rel);
      }
      files = { referenced: refs.length, present: Object.keys(hashes).length, missing: missing.sort(), unreferenced: [...onDisk].filter((f) => !wanted.has(f)).sort(), unsafe, sha256: hashes };
    }

    const employees = users.map((u) => ({
      legacy_id: Number(u.id), name: String(u.name ?? ''), email: u.email ?? null, role: u.role ?? null,
      active: u.active === null ? true : Number(u.active) === 1, deactivated_at: u.deactivated_at ?? null, employee_code: u.employee_code ?? null,
    }));
    return {
      database: t.database, read_at: new Date().toISOString(),
      schema: { missing_tables: missingTables.sort(), missing_columns: missingColumns.sort(), unknown_tables: unknownTables },
      employees, records, files,
      source: { origin: 'restored_backup', employees: employees.map((e) => ({ legacy_id: e.legacy_id, name: e.name, email: e.email, active: e.active, employee_code: e.employee_code })), historyCounts: history },
    };
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    await c.end();
  }
}

/** Counts only: safe to print. Names, emails and amounts stay in the JSON file. */
export function summariseExtraction(x: HrmsExtraction): string {
  const orphanIds = new Set(Object.values(x.records).flatMap((r) => Object.values(r.orphan_refs).flat()));
  const lines = [
    `HRMS restore ${x.database} read at ${x.read_at}`,
    `Schema: ${x.schema.missing_tables.length} missing tables, ${x.schema.missing_columns.length} missing columns, ${x.schema.unknown_tables.length} unknown tables`,
    ...x.schema.missing_tables.map((t) => `  missing table ${t}`), ...x.schema.missing_columns.map((c) => `  missing column ${c}`), ...x.schema.unknown_tables.map((t) => `  unknown table ${t}`),
    `Employees: ${x.employees.length} (${x.employees.filter((e) => e.active).length} active, ${x.employees.filter((e) => !e.active).length} deactivated); ${orphanIds.size} ids referenced but missing from users`,
    '',
    ...Object.entries(x.records).map(([k, r]) => {
      const o = Object.entries(r.orphan_refs).map(([c, ids]) => `${c}:${ids.length}`).join(' ');
      return `${k.padEnd(24)} ${r.table.padEnd(28)} rows ${String(r.rows).padStart(7)}  employees ${String(Object.keys(r.per_employee).length).padStart(4)}${o ? `  orphans ${o}` : ''}${r.duplicate_natural_keys ? `  duplicate keys ${r.duplicate_natural_keys}` : ''}`;
    }),
  ];
  if (x.files) lines.push('', `Files: ${x.files.referenced} referenced, ${x.files.present} present, ${x.files.missing.length} missing, ${x.files.unreferenced.length} not referenced, ${x.files.unsafe.length} unsafe references`);
  return lines.join('\n');
}

// npx ts-node src/hr/hrmsReader.ts <output.json> [uploadsDir]   with HRMS_RESTORE_HOST/PORT/USER/PASS/DB set
if (require.main === module) {
  (async () => {
    const out = process.argv[2];
    if (!out) throw new Error('usage: hrmsReader.ts <output.json> [uploadsDir]');
    const x = await readHrmsRestore({
      host: process.env.HRMS_RESTORE_HOST || '127.0.0.1', port: Number(process.env.HRMS_RESTORE_PORT || 3306),
      user: process.env.HRMS_RESTORE_USER || '', password: process.env.HRMS_RESTORE_PASS || '', database: process.env.HRMS_RESTORE_DB || '',
    }, { uploadsDir: process.argv[3] });
    fs.writeFileSync(out, JSON.stringify(x, null, 2), { mode: 0o600 });   // holds personal data: owner-only
    console.log(summariseExtraction(x));
  })().catch((e) => { console.error(e.message); process.exit(1); });
}

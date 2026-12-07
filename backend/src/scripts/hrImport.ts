// The HRMS → Loop data import (plan steps 7 and 8). HRMS is always read from a RESTORED copy of its backup on this
// machine (read-only). People are linked from the owner's decisions file, then everything is imported, imported a
// second time to prove nothing duplicates, reconciled, and a private report is written.
//
// Rehearsal (a throwaway copy of Loop):
//   DB_CLIENT=mysql DB_HOST=127.0.0.1 DB_PORT=3399 DB_USER=root DB_NAME=loop_rehearsal_test \
//   HRMS_DB=hrms_rehearsal_test HRMS_PORT=3399 npx ts-node src/scripts/hrImport.ts
// Live (cut-over day only, inside the app container, after fresh backups; HRMS already shut down). The restored HRMS copy
// sits on Loop's own MySQL server, read with Loop's login unless HRMS_* say otherwise:
//   HR_IMPORT_CONFIRM=backups-taken HRMS_DB=hrms_final_restore HR_DECISIONS=/tmp/people-decisions.json \
//   HRMS_UPLOADS_DIR=/tmp/hrms-uploads HR_REPORT_DIR=/tmp node dist/scripts/hrImport.js --live
// Optional: HRMS_HOST (127.0.0.1), HRMS_USER (root), HRMS_PASS, HRMS_UPLOADS_DIR (the HRMS uploads backup, extracted),
// HR_DECISIONS (people-decisions.json), HR_REPORT_DIR (where the report goes).
import fs from 'fs';
import path from 'path';

const HOME = process.env.HOME ?? '';
const live = process.argv.includes('--live');

function guard() {
  if (live) {
    if (process.env.NODE_ENV !== 'production') throw new Error('refused: --live needs NODE_ENV=production');
    if (process.env.HR_IMPORT_CONFIRM !== 'backups-taken') throw new Error('refused: take fresh backups of HRMS and Loop first, then set HR_IMPORT_CONFIRM=backups-taken');
  } else {
    if (process.env.NODE_ENV === 'production') throw new Error('refused: a rehearsal never runs with NODE_ENV=production (add --live for the real import)');
    if (process.env.DB_CLIENT !== 'mysql' || !['127.0.0.1', 'localhost'].includes(process.env.DB_HOST ?? '') || !/_test$/.test(process.env.DB_NAME ?? '')) {
      throw new Error('refused: a rehearsal needs a local MySQL copy of Loop (DB_CLIENT=mysql, DB_HOST=127.0.0.1, DB_NAME ending _test)');
    }
  }
}

async function main() {
  guard();
  const decisions = JSON.parse(fs.readFileSync(process.env.HR_DECISIONS || `${HOME}/Desktop/LoopedXHrms/_backups/decisions/people-decisions.json`, 'utf8'));
  const uploadsPath = process.env.HRMS_UPLOADS_DIR || `${HOME}/Desktop/LoopedXHrms/_backups/incoming/uploads`;
  const uploads = fs.existsSync(uploadsPath) ? uploadsPath : undefined;   // no uploads backup: records come over, files do not
  const e = process.env;
  const hrmsConn = live
    ? { host: e.HRMS_HOST || e.DB_HOST || 'localhost', port: Number(e.HRMS_PORT || e.DB_PORT || 3306), user: e.HRMS_USER || e.DB_USER || '', password: e.HRMS_PASS ?? e.DB_PASS ?? '', database: e.HRMS_DB || '' }
    : { host: e.HRMS_HOST || '127.0.0.1', port: Number(e.HRMS_PORT || 3306), user: e.HRMS_USER || 'root', password: e.HRMS_PASS || '', database: e.HRMS_DB || '' };

  const { initDB, getDB } = await import('../db');
  const im = await import('../hr/identityMapping');
  const { readHrmsRestore } = await import('../hr/hrmsReader');
  const { HRMS_SOURCES, HRMS_SETTINGS_TABLES } = await import('../hr/hrmsSourceSpec');
  const { runImport, reconcile, reconciliationMarkdown } = await import('../hr/importRunner');
  const t0 = Date.now(); const L: string[] = []; const say = (s = '') => { L.push(s); console.log(s); };

  await initDB();
  const db = getDB();
  const counts = async () => {
    const out: Record<string, number> = {};
    for (const r of (await db.raw("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'"))[0]) { const t = Object.values(r)[0] as string; out[t] = Number((await db(t).count({ n: '*' }).first())?.n); }
    return out;
  };
  const before = await counts();

  // HRMS: the restored copy, read-only
  const x = await readHrmsRestore(hrmsConn, { uploadsDir: uploads, trustedHost: live ? e.DB_HOST : undefined });
  const mysql = require('mysql2/promise');
  const h = await mysql.createConnection({ ...hrmsConn, dateStrings: true });
  const dump: Record<string, any[]> = {}; const missing: string[] = [];
  try {
    await h.query('START TRANSACTION READ ONLY');
    for (const t of [...new Set([...HRMS_SOURCES.map((s) => s.table), ...HRMS_SETTINGS_TABLES])]) {
      try { dump[t] = (await h.query(`SELECT * FROM \`${t}\` ORDER BY id`))[0]; } catch { dump[t] = []; missing.push(t); }
    }
    await h.query('ROLLBACK');
  } finally { await h.end(); }

  // People, as the owner decided
  im.allowRealImportForThisRun();
  const admin = await db('users').where({ role: 'admin' }).whereNull('deactivated_at').orderBy('id').first('id');
  if (!admin) throw new Error('no active Loop admin to record as the verifier');
  const manual = new Map<number, any>(decisions.manual_matches.map((m: any) => [m.hrms_id, m]));
  const recreate = new Set<number>(decisions.recreate_as_former_employee.map((r: any) => r.hrms_id));
  const skip = new Set<number>(decisions.skip.map((s: any) => s.hrms_id));
  const dropped = new Set<number>(decisions.drop_records_of_deleted_ids.hrms_ids);
  const people = { already: 0, email: 0, manual: 0, recreated: 0, skipped: 0, dropped: 0, problems: [] as string[] };
  for (const r of await im.previewMapping(db, x.source)) {
    const id = r.legacy_id;
    try {
      if (skip.has(id)) people.skipped++;
      else if (dropped.has(id)) people.dropped++;
      else if (r.status === 'mapped') people.already++;
      else if (manual.has(id)) { await im.confirmMapping(db, x.source, { legacyId: id, userId: manual.get(id).loop_user_id, method: 'manual', verifiedBy: admin.id, note: manual.get(id).note }); people.manual++; }
      else if (recreate.has(id)) { await im.recreateFormerEmployee(db, x.source, { legacyId: id, verifiedBy: admin.id, note: 'Recreated as a former employee: owner decision of 4 Dec 2026' }); people.recreated++; }
      else if (r.status === 'suggested' && r.suggestions.length === 1 && r.suggestions[0].reasons.includes('same email')) {
        await im.confirmMapping(db, x.source, { legacyId: id, userId: r.suggestions[0].user_id, method: 'email', verifiedBy: admin.id }); people.email++;
      } else people.problems.push(`HRMS #${id} (${r.hrms_state}, ${r.history_rows} records): ${r.status}${r.issues.length ? ' – ' + r.issues.join('; ') : ''}`);
    } catch (e: any) { people.problems.push(`HRMS #${id}: ${e.message}`); }
  }
  if (people.problems.length) {
    console.error('People need a decision first; nothing was imported:\n' + people.problems.join('\n'));
    await db.destroy(); process.exit(1);
  }

  const first = await runImport(db, dump, { filesDir: uploads });
  const hr1 = await counts();
  await runImport(db, dump, { filesDir: uploads });
  const hr2 = await counts();
  const recon = await reconcile(db, dump);
  const after = hr2;

  say(`# HRMS → Loop import ${live ? '(LIVE)' : 'rehearsal'}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`); say();
  say(`Loop: ${live ? 'the live database' : process.env.DB_NAME + ' on ' + process.env.DB_HOST}. HRMS: restored copy ${hrmsConn.database}. Took ${Math.round((Date.now() - t0) / 1000)} s. **Private: personal data. Keep on this machine.**`); say();
  say('## People'); say();
  say(`Already linked ${people.already}, linked by same email ${people.email}, linked by your manual matches ${people.manual}, recreated as former employees ${people.recreated}, skipped (HRMS system admin) ${people.skipped}, deleted HRMS ids left out ${people.dropped}.`); say();
  say(reconciliationMarkdown(recon));
  const dup = Object.keys(hr2).filter((k) => hr1[k] !== hr2[k] && !['notifications', 'audit_logs', 'activity_log'].includes(k));
  say(`## Second run: ${dup.length ? 'CHANGED ' + dup.map((k) => `${k} ${hr1[k]}→${hr2[k]}`).join(', ') : 'nothing changed (no duplicates)'}`); say();
  const changed = Object.keys(before).filter((k) => !k.startsWith('hr_') && before[k] !== after[k]);
  say(`## Existing Loop tables changed by the import: ${changed.map((k) => `${k} ${before[k]}→${after[k]}`).join(', ') || 'none'}`);
  say('(users grows by the recreated former employees; notifications may grow by the import\'s own messages.)'); say();
  say(`## Files: ${uploads && fs.readdirSync(uploads).length ? 'uploads backup present' : 'NO uploads backup: document and receipt files were not brought over'}`); say();
  if (missing.length) say(`Tables not in the HRMS backup: ${missing.join(', ')}`);
  say('## Import counts'); say(); say('```json'); say(JSON.stringify(first, null, 1)); say('```');

  const dir = process.env.HR_REPORT_DIR || `${HOME}/Desktop/LoopedXHrms/_backups/reports`;
  const out = path.join(dir, `import-${live ? 'LIVE' : 'rehearsal'}-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.md`);
  fs.writeFileSync(out, L.join('\n') + '\n', { mode: 0o600, flag: 'wx' });
  console.log(`\n${recon.ok && !dup.length ? 'EVERYTHING MATCHES' : 'DIFFERENCES FOUND'}. Report: ${out}`);
  await db.destroy();
  process.exit(recon.ok && !dup.length ? 0 : 1);
}
main().catch((e) => { console.error('IMPORT FAILED:', e.message); process.exit(2); });

// Creates the shared "Adhoc" project (for small clients who don't get their own project) and makes every
// staff member (admin, manager, employee; not clients) a member, so anyone can pick it when raising a ticket.
//
//   node dist/scripts/setupAdhocProject.js            dry run: shows what would change
//   node dist/scripts/setupAdhocProject.js --apply    creates it / adds missing members
//
// Safe to run again: it reuses the existing Adhoc project and only adds people who aren't members yet
// (run it again after hiring new staff).
import dotenv from 'dotenv';
dotenv.config();
import { initDB, getDB } from '../db';

const NAME = 'Adhoc';

async function main() {
  const apply = process.argv.includes('--apply');
  await initDB();
  const db = getDB();
  const staff = await db('users').whereIn('role', ['admin', 'manager', 'employee']).select('id', 'role');
  const admin = staff.find((u: any) => u.role === 'admin');
  if (!admin) { console.log('No admin user found.'); process.exit(1); }

  let project = await db('projects').where({ name: NAME, is_adhoc: true }).first();
  const memberIds = project ? (await db('project_members').where({ project_id: project.id }).pluck('user_id')).map(Number) : [];
  const missing = staff.filter((u: any) => !memberIds.includes(Number(u.id)));

  console.log(project ? `"${NAME}" project exists (#${project.id}).` : `"${NAME}" project will be created.`);
  console.log(`${staff.length} staff, ${missing.length} to add as members.`);
  if (!apply) { console.log('\nDry run: nothing changed. Run again with --apply.'); process.exit(0); }

  await db.transaction(async (trx) => {
    if (!project) {
      const [row] = await trx('projects').insert({ name: NAME, is_adhoc: true, status: 'active', created_by: admin.id, description: 'Work for small clients who do not have their own project.' }).returning('id');
      project = { id: typeof row === 'object' ? row.id : row };
    }
    if (missing.length) await trx('project_members').insert(missing.map((u: any) => ({ project_id: project.id, user_id: u.id })));
  });
  console.log(`Done: "${NAME}" project #${project.id}, ${missing.length} members added.`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });

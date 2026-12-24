// What each evaluation dimension means, per careers role. Saving never edits a rubric: it adds a version, so an old
// evaluation can always be traced to the exact text it was made with.
import type { Knex } from 'knex';
import { z } from 'zod';
import { ServiceError } from './access';

export const DIMENSIONS = ['technical_accuracy', 'problem_solving', 'practical_application', 'communication_clarity', 'role_knowledge'] as const;
export type Dimension = typeof DIMENSIONS[number];

const guidance = z.string().trim().min(10).max(2000);
export const rubricSchema = z.strictObject({
  dimensions: z.strictObject(Object.fromEntries(DIMENSIONS.map((d) => [d, guidance])) as Record<Dimension, typeof guidance>),
  expected_concepts: z.array(z.string().trim().min(2).max(200)).max(40),   // what a good candidate for the role should know
});
export type Rubric = z.infer<typeof rubricSchema>;

export const DEFAULT_RUBRIC: Rubric = {
  dimensions: {
    technical_accuracy: 'Are the facts, methods and terms in the answers correct, and how deep does the knowledge go for the experience level asked for? Wrong statements lower the score; leaving something out lowers it less.',
    problem_solving: 'Does the candidate break a problem down, weigh options and give reasons for the choice they make?',
    practical_application: 'Does the candidate describe real work they did: the situation, their own part and the result, rather than general theory?',
    communication_clarity: 'Is the answer on the question, in a logical order and understandable? Judge the content and structure only, never how it sounds.',
    role_knowledge: 'Does the candidate understand the skills, tools and responsibilities in the job details and the expected concepts? Judge only those the questions gave a chance to show.',
  },
  expected_concepts: [],
};

export async function ensureRubricSchema(db: Knex) {
  if (await db.schema.hasTable('rec_ai_rubrics')) return;
  await db.schema.createTable('rec_ai_rubrics', (t) => {
    t.increments('id').primary();
    t.integer('role_id').notNullable().defaultTo(0);   // rec_roles.id; 0 = every role without its own (NULL would escape the unique rule)
    t.integer('version').notNullable();
    t.text('content').notNullable();                     // JSON, see rubricSchema
    t.integer('created_by').unsigned().nullable();
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.unique(['role_id', 'version'], { indexName: 'rec_ai_rubrics_version_uq' });
  });
}

const latest = (db: Knex, roleId: number) => db('rec_ai_rubrics').where({ role_id: roleId }).orderBy('version', 'desc').first();

/** The role's own rubric, else the saved default, else the built-in one. */
export async function rubricFor(db: Knex, roleId: number | null): Promise<{ version: string; rubric: Rubric }> {
  const row = (roleId ? await latest(db, roleId) : null) ?? await latest(db, 0);
  if (!row) return { version: 'built-in:v2', rubric: DEFAULT_RUBRIC };
  return { version: `${row.role_id ? `role-${row.role_id}` : 'default'}:v${row.version}`, rubric: rubricSchema.parse(JSON.parse(row.content)) };
}

export async function listRubrics(db: Knex) {
  const roles = await db('rec_roles').orderBy('name').select('id', 'name');
  return {
    default: await rubricFor(db, null),
    roles: await Promise.all(roles.map(async (r: any) => ({ role_id: r.id, name: r.name, ...(await rubricFor(db, r.id)) }))),
  };
}

export async function saveRubric(db: Knex, userId: number, roleId: number | null, body: unknown) {
  const parsed = rubricSchema.safeParse(body);
  if (!parsed.success) throw new ServiceError(400, `Rubric is not valid: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'rubric'}: ${i.message}`).join('; ')}`);
  if (roleId && !(await db('rec_roles').where({ id: roleId }).first('id'))) throw new ServiceError(404, 'Role not found');
  const last = await latest(db, roleId ?? 0);
  try {
    await db('rec_ai_rubrics').insert({ role_id: roleId ?? 0, version: (last?.version ?? 0) + 1, content: JSON.stringify(parsed.data), created_by: userId });
  } catch (e: any) {
    if (/unique|duplicate/i.test(String(e?.message))) throw new ServiceError(409, 'Someone else just saved this rubric. Reload and try again.');
    throw e;
  }
  return rubricFor(db, roleId);
}

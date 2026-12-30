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

// Score levels for each metric, from the "AI interview evaluation manual" (the source of truth; keep the two in step).
// Sent to the AI word for word, the same for every role and every question. Order: 9-10, 7-8, 5-6, 3-4, 0-2.
export const BANDS = [{ name: 'Excellent', min: 9, max: 10 }, { name: 'Good', min: 7, max: 8 }, { name: 'Adequate', min: 5, max: 6 }, { name: 'Weak', min: 3, max: 4 }, { name: 'Poor', min: 0, max: 2 }] as const;
export type Band = typeof BANDS[number]['name'];
export const bandOf = (score: number): Band => BANDS.find((b) => score >= b.min && score <= b.max)!.name;
export const LEVELS: Record<Dimension, [string, string, string, string, string]> = {
  technical_accuracy: ['Facts, methods and terms are correct throughout, with depth beyond the level asked for', 'Correct, with one or two small slips or thin spots', 'Mostly correct but shallow, or one clear mistake', 'Several mistakes, or key terms used wrongly', 'Mostly wrong, or no technical content'],
  problem_solving: ['Breaks the problem into steps, compares options and explains clearly why one was chosen', 'Clear steps and reasons, but alternatives are barely weighed', 'Some structure, but the reasons are thin or missing', 'Jumps to an answer with little or no reasoning', 'No approach to the problem is described'],
  practical_application: ['Specific real examples: the situation, what they did themselves and a measured result', 'Real examples, but the result or their own part is vague', 'One real example, the rest is general', 'Mostly theory, or examples with no detail', 'No real work described'],
  communication_clarity: ['Every answer is on the question, in a clear order, easy to follow', 'On the question and clear, with small detours', 'Understandable, but wanders or repeats', 'Often off the question or hard to follow', 'Does not answer the questions asked'],
  role_knowledge: ['Knows the role\'s tools, skills and duties well, beyond the level asked for', 'Good understanding of the role, small gaps', 'Basic understanding, clear gaps in tools or duties', 'Limited understanding of what the role involves', 'Little or no understanding of the role'],
};
/** The levels as stored with an evaluation and shown to reviewers: { technical_accuracy: { '9-10': '…', … }, … } */
export const levelTable = () => Object.fromEntries(DIMENSIONS.map((d) => [d, Object.fromEntries(BANDS.map((b, i) => [`${b.min}-${b.max} ${b.name}`, LEVELS[d][i]]))]));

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
  if (!row) return { version: 'built-in:v3', rubric: DEFAULT_RUBRIC };   // v3: the manual's score levels are part of it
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

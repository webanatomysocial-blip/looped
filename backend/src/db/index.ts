import crypto from 'crypto';
import fs from 'fs';
import knex, { Knex } from 'knex';
import { AsyncLocalStorage } from 'async_hooks';
import path from 'path';
import bcrypt from 'bcryptjs';
import { ensureAssistantSchema } from '../assistant/identityStore';
import { ensureConversationSchema } from '../assistant/conversationStore';
import { ensureQueueSchema } from '../assistant/queueSchema';
import { ensurePendingSchema } from '../assistant/pendingSenders';
import { ensureOutboxSchema } from '../services/assignmentNotices';
import { ensureUsageSchema } from '../assistant/aiUsage';
import { ensureEmployeePhoneSchema } from '../assistant/employeeLinking';

let db: Knex;

export function getDB(): Knex {
  return db;
}

// True when the live connection is MySQL. SQL that differs between the two databases is chosen with this, not by NODE_ENV.
export function isMySQLClient(): boolean {
  return (db?.client as any)?.config?.client === 'mysql2';
}

export async function initDB(): Promise<void> {
  const isProd = process.env.NODE_ENV === 'production';
  const useMySQL = isProd || process.env.DB_CLIENT === 'mysql';
  // The MySQL override is for the isolated test database only. Its name must end in _test.
  if (!isProd && useMySQL && !/_test$/.test(process.env.DB_NAME || '')) {
    throw new Error('DB_CLIENT=mysql outside production requires DB_NAME ending in _test');
  }

  if (useMySQL) {
    db = knex({
      client: 'mysql2',
      connection: {
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT) || 3306,
        user: process.env.DB_USER,
        password: process.env.DB_PASS,
        database: process.env.DB_NAME,
        dateStrings: true,
      },
      pool: { min: 2, max: 10 },
    });
  } else {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: process.env.SQLITE_FILE || path.join(__dirname, '../../agency.db') },
      useNullAsDefault: true,
    });
  }

  await createSchema();
  await ensureAssistantSchema(db);
  await ensurePendingSchema(db);
  await ensureOutboxSchema(db);
  await (await import('../services/escalations')).ensureEscalationSchema(db);
  await (await import('../services/interviewFeedback')).ensureFeedbackSchema(db);
  await (await import('../services/videoEvaluators')).ensureVideoEvaluatorSchema(db);
  await (await import('../services/stagePlan')).ensureStagePlanSchema(db);
  await ensureUsageSchema(db);
  await ensureEmployeePhoneSchema(db);
  await (await import('../assistant/settingsStore')).ensureSettingsSchema(db);
  await (await import('../assistant/whatsapp/activity')).ensureWaActivitySchema(db);
  await (await import('../assistant/whatsapp/dbAuthState')).ensureWaAuthSchema(db);
  await ensureConversationSchema(db);
  await (await import('../services/recruitment')).ensureRecruitmentSchema(db);
  await (await import('../services/transcription')).ensureTranscriptSchema(db);   // after rec_interviews, which it refers to
  await (await import('../services/interviewEvaluation')).ensureEvaluationSchema(db);
  await ensureQueueSchema(db);
  await (await import('../hr/schema')).ensureHrSchema(db);
  await (await import('../hr/attendance')).repairLateDays(db).then((n) => { if (n) console.log(`attendance: ${n} day(s) wrongly marked late re-decided`); }).catch((e) => console.error('repairLateDays', e?.message));
  // Former staff (HRMS "deactivated"): kept for history, can't sign in, left out of staff lists
  if (!(await db.schema.hasColumn('users', 'deactivated_at'))) {
    await db.schema.table('users', (t) => { t.timestamp('deactivated_at').nullable(); });
  }
  // First-login password change: set for seeded admin and demo accounts until they choose a new password
  if (!(await db.schema.hasColumn('users', 'must_change_password'))) {
    await db.schema.table('users', (t) => { t.boolean('must_change_password').notNullable().defaultTo(false); });
  }
  await seedAdmin();
}

async function createSchema(): Promise<void> {
  // users
  await db.schema.hasTable('users').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('users', (t) => {
        t.increments('id').primary();
        t.string('name').notNullable();
        t.string('email').unique().notNullable();
        t.string('password_hash').notNullable();
        t.string('role').notNullable(); // admin | manager | employee | client
        t.string('avatar_color').defaultTo('#6366f1');
        t.integer('created_by').nullable();
        t.integer('client_company_id').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
    // Runs for new tables too: these columns were never in the CREATE above, so fresh installs lacked them
    {
      const hasCcId = await db.schema.hasColumn('users', 'client_company_id');
      if (!hasCcId) {
        await db.schema.table('users', (t) => {
          t.integer('client_company_id').nullable();
        });
      }
      const hasPod = await db.schema.hasColumn('users', 'pod');
      if (!hasPod) {
        await db.schema.table('users', (t) => {
          t.string('pod', 10).nullable();
        });
      }
      const hasSalary = await db.schema.hasColumn('users', 'monthly_salary');
      if (!hasSalary) {
        await db.schema.table('users', (t) => {
          t.decimal('monthly_salary', 12, 2).nullable();
        });
      }
      // Session version: bumping it revokes every token issued before (logout everywhere)
      if (!(await db.schema.hasColumn('users', 'token_version'))) {
        await db.schema.table('users', (t) => { t.integer('token_version').notNullable().defaultTo(0); });
      }
      const hasAvatarUrl = await db.schema.hasColumn('users', 'avatar_url');
      if (!hasAvatarUrl) {
        await db.schema.table('users', (t) => {
          t.string('avatar_url').nullable();
        });
      }
    }
  });

  // employee categories master list
  await db.schema.hasTable('employee_categories').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('employee_categories', (t) => {
        t.increments('id').primary();
        t.string('name').notNullable().unique();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // junction: which categories an employee belongs to
  await db.schema.hasTable('user_categories').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('user_categories', (t) => {
        t.increments('id').primary();
        // unsigned: MySQL increments ids are unsigned, and a foreign key needs matching types
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.integer('category_id').unsigned().notNullable().references('id').inTable('employee_categories').onDelete('CASCADE');
        t.unique(['user_id', 'category_id']);
      });
    }
  });

  // client companies
  await db.schema.hasTable('client_companies').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('client_companies', (t) => {
        t.increments('id').primary();
        t.string('name').notNullable();
        t.string('ga_property_id').nullable();   // GA4 Property ID e.g. "123456789"
        t.string('gsc_site_url').nullable();      // GSC site URL e.g. "https://example.com/"
        t.string('ads_customer_id').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    } else {
      // migrate existing tables
      const hasGa = await db.schema.hasColumn('client_companies', 'ga_property_id');
      if (!hasGa) {
        await db.schema.table('client_companies', (t) => {
          t.string('ga_property_id').nullable();
          t.string('gsc_site_url').nullable();
        });
      }
      const hasGbp = await db.schema.hasColumn('client_companies', 'gbp_location_id');
      if (!hasGbp) await db.schema.table('client_companies', (t) => t.string('gbp_location_id').nullable());
      const hasAdsCustId = await db.schema.hasColumn('client_companies', 'ads_customer_id');
      if (!hasAdsCustId) {
        await db.schema.table('client_companies', (t) => {
          t.string('ads_customer_id').nullable();
        });
      }
      const hasShareToken = await db.schema.hasColumn('client_companies', 'share_token');
      if (!hasShareToken) {
        await db.schema.table('client_companies', (t) => {
          t.string('share_token').nullable().unique();
          t.string('share_range').nullable();
          t.string('share_start').nullable();
          t.string('share_end').nullable();
        });
      }
      const hasShareDemographics = await db.schema.hasColumn('client_companies', 'share_demographics');
      if (!hasShareDemographics) {
        await db.schema.table('client_companies', (t) => {
          t.text('share_demographics').nullable(); // JSON array of selected city names
          t.text('share_acquisitions').nullable(); // JSON array of selected channel names
          t.string('share_country').nullable();
        });
      }
      const hasAdsShareToken = await db.schema.hasColumn('client_companies', 'ads_share_token');
      if (!hasAdsShareToken) {
        await db.schema.table('client_companies', (t) => {
          t.string('ads_share_token').nullable().unique();
          t.string('ads_share_start').nullable();
          t.string('ads_share_end').nullable();
        });
      }
    }
  });

  await db.schema.hasTable('ads_share_tokens').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('ads_share_tokens', (t) => {
        t.increments('id').primary();
        t.string('token').notNullable().unique();
        t.integer('client_id').unsigned().notNullable().references('id').inTable('client_companies').onDelete('CASCADE');
        t.string('start_date').nullable();
        t.string('end_date').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // Internal ad campaign hierarchy. level 1..3 maps to platform labels:
  // google Campaign/Ad Group/Ad, meta Campaign/Ad Set/Ad, linkedin Campaign Group/Campaign/Ad
  await db.schema.hasTable('ad_entities').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('ad_entities', (t) => {
        t.increments('id').primary();
        t.integer('client_id').unsigned().notNullable().references('id').inTable('client_companies').onDelete('CASCADE');
        t.string('platform', 20).notNullable();
        t.integer('level').notNullable();
        t.integer('parent_id').unsigned().nullable().references('id').inTable('ad_entities').onDelete('CASCADE');
        t.string('name').notNullable();
        t.string('status', 20).notNullable().defaultTo('draft');
        t.string('objective').nullable();
        t.decimal('budget', 14, 2).nullable();
        t.string('budget_type', 20).nullable();
        t.string('start_date').nullable();
        t.string('end_date').nullable();
        t.text('notes').nullable();
        t.string('external_id').nullable();
        t.text('targeting').nullable();
        t.string('ad_format').nullable();
        t.string('headline').nullable();
        t.text('primary_text').nullable();
        t.string('cta').nullable();
        t.string('destination_url', 1000).nullable();
        t.integer('asset_id').nullable();
        t.string('asset_url', 1000).nullable();
        t.integer('created_by').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
        t.timestamp('updated_at').defaultTo(db.fn.now());
        t.index(['client_id', 'platform']);
        t.index(['parent_id']);
        t.index(['status']);
      });
    }
  });
  // Early builds had a NOT NULL period and no cost_per_lead; rebuild while still empty
  if (await db.schema.hasTable('ad_entity_metrics') && !(await db.schema.hasColumn('ad_entity_metrics', 'cost_per_lead'))) {
    const n = Number((await db('ad_entity_metrics').count('id as n').first() as any)?.n || 0);
    if (n === 0) await db.schema.dropTable('ad_entity_metrics');
    else await db.schema.alterTable('ad_entity_metrics', (t) => { t.decimal('cost_per_lead', 14, 2).nullable(); });
  }
  await db.schema.hasTable('ad_entity_metrics').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('ad_entity_metrics', (t) => {
        t.increments('id').primary();
        t.integer('entity_id').unsigned().notNullable().references('id').inTable('ad_entities').onDelete('CASCADE');
        // null period = imported from the old flat report, which had no dates
        t.string('period_start').nullable();
        t.string('period_end').nullable();
        t.bigInteger('reach').nullable();
        t.bigInteger('impressions').nullable();
        t.bigInteger('clicks').nullable();
        t.integer('leads').nullable();
        t.decimal('cost', 14, 2).nullable();
        t.decimal('cost_per_lead', 14, 2).nullable();
        t.string('source', 20).notNullable().defaultTo('manual');
        t.integer('created_by').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
        t.index(['entity_id', 'period_start']);
      });
    }
  });

  // multi-token share links for SEO
  await db.schema.hasTable('seo_share_tokens').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('seo_share_tokens', (t) => {
        t.increments('id').primary();
        t.string('token').notNullable().unique();
        t.integer('client_id').unsigned().notNullable().references('id').inTable('client_companies').onDelete('CASCADE');
        t.string('range').nullable();
        t.string('start_date').nullable();
        t.string('end_date').nullable();
        t.string('compare_start').nullable();
        t.string('compare_end').nullable();
        t.text('demographics').nullable();
        t.text('acquisitions').nullable();
        t.string('country').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    } else {
      const hasCompareStart = await db.schema.hasColumn('seo_share_tokens', 'compare_start');
      if (!hasCompareStart) {
        await db.schema.table('seo_share_tokens', (t) => {
          t.string('compare_start').nullable();
          t.string('compare_end').nullable();
        });
      }
      const hasSnapshot = await db.schema.hasColumn('seo_share_tokens', 'manual_snapshot');
      if (!hasSnapshot) {
        await db.schema.table('seo_share_tokens', (t) => { t.specificType('manual_snapshot', 'MEDIUMTEXT').nullable(); });
      } else {
        const client2 = (db.client as any).config?.client || '';
        if (client2.includes('mysql')) await db.raw('ALTER TABLE seo_share_tokens MODIFY manual_snapshot MEDIUMTEXT NULL');
      }
      const hasAgency = await db.schema.hasColumn('seo_share_tokens', 'agency_name');
      if (!hasAgency) await db.schema.table('seo_share_tokens', (t) => { t.string('agency_name').nullable(); });
      const hasProjectName = await db.schema.hasColumn('seo_share_tokens', 'project_name');
      if (!hasProjectName) await db.schema.table('seo_share_tokens', (t) => { t.string('project_name').nullable(); });
      const hasAcquisitions = await db.schema.hasColumn('seo_share_tokens', 'acquisitions');
      if (!hasAcquisitions) await db.schema.table('seo_share_tokens', (t) => { t.text('acquisitions').nullable(); t.text('demographics').nullable(); });
      const hasReportSnapshot = await db.schema.hasColumn('seo_share_tokens', 'report_snapshot');
      if (!hasReportSnapshot) {
        await db.schema.table('seo_share_tokens', (t) => { t.specificType('report_snapshot', 'MEDIUMTEXT').nullable(); });
      } else {
        // Upgrade TEXT → MEDIUMTEXT on MySQL (no-op on SQLite)
        const client = (db.client as any).config?.client || '';
        if (client.includes('mysql')) {
          await db.raw('ALTER TABLE seo_share_tokens MODIFY report_snapshot MEDIUMTEXT NULL');
        }
      }
    }
  });

  // seo manual data (keyword rankings, targets, gmb, linkedin, organic submissions, key achievements)
  await db.schema.hasTable('seo_manual_data').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('seo_manual_data', (t) => {
        t.increments('id').primary();
        t.integer('client_id').unsigned().notNullable().references('id').inTable('client_companies').onDelete('CASCADE').unique();
        t.text('keyword_rankings').nullable();   // JSON: [{keyword, rank, change}]
        t.text('targets').nullable();            // JSON: [{name, target, achieved, unit}]
        t.text('key_achievements').nullable();   // JSON: [{title, value}]
        t.text('linkedin_data').nullable();      // JSON: rich linkedin metrics + posts
        t.text('social_media_data').nullable();  // JSON: instagram / facebook stats
        t.text('gmb_overview').nullable();
        t.integer('gmb_calls').nullable();
        t.integer('gmb_bookings').nullable();
        t.integer('gmb_website_clicks').nullable();
        t.text('organic_form_data').nullable();  // JSON: [{url, count}]
        t.integer('organic_submissions').defaultTo(0);
        t.decimal('gmb_rating', 3, 1).nullable();
        t.integer('gmb_reviews').nullable();
        t.string('gmb_profile_url').nullable();
        t.string('linkedin_url').nullable();
        t.integer('linkedin_followers').nullable();
        t.text('gmb_locations').nullable();
        t.text('executive_summary').nullable();
        t.text('sig_change_whys').nullable();
        t.text('last_period_plan').nullable();
        t.text('best_performing_asset').nullable();
        t.text('next_period_plan').nullable();
        t.text('period_targets').nullable();
        t.text('meta_organic').nullable();
        t.text('linkedin_organic').nullable();
        t.text('performance_marketing').nullable();
        t.integer('health_score').defaultTo(76);
        t.string('health_label').defaultTo('Weighted for a balanced goal, vs target');
        t.text('flags_risks').nullable();
        t.timestamp('updated_at').defaultTo(db.fn.now());
      });
    } else {
      const hasKa = await db.schema.hasColumn('seo_manual_data', 'key_achievements');
      if (!hasKa) {
        await db.schema.table('seo_manual_data', (t) => { t.text('key_achievements').nullable(); });
      }
      const hasLiData = await db.schema.hasColumn('seo_manual_data', 'linkedin_data');
      if (!hasLiData) await db.schema.table('seo_manual_data', (t) => { t.text('linkedin_data').nullable(); });
      const hasSocialMedia = await db.schema.hasColumn('seo_manual_data', 'social_media_data');
      if (!hasSocialMedia) await db.schema.table('seo_manual_data', (t) => { t.text('social_media_data').nullable(); });
      const hasGmbOverview = await db.schema.hasColumn('seo_manual_data', 'gmb_overview');
      if (!hasGmbOverview) await db.schema.table('seo_manual_data', (t) => {
        t.text('gmb_overview').nullable();
        t.integer('gmb_calls').nullable();
        t.integer('gmb_bookings').nullable();
        t.integer('gmb_website_clicks').nullable();
        t.text('organic_form_data').nullable();
      });
      const hasGmbLocations = await db.schema.hasColumn('seo_manual_data', 'gmb_locations');
      if (!hasGmbLocations) {
        await db.schema.table('seo_manual_data', (t) => {
          t.text('gmb_locations').nullable();
          t.text('executive_summary').nullable();
          t.text('sig_change_whys').nullable();
          t.text('last_period_plan').nullable();
          t.text('best_performing_asset').nullable();
          t.text('next_period_plan').nullable();
          t.text('period_targets').nullable();
        });
      }
      const hasMetaOrganic = await db.schema.hasColumn('seo_manual_data', 'meta_organic');
      if (!hasMetaOrganic) {
        await db.schema.table('seo_manual_data', (t) => {
          t.text('meta_organic').nullable();
          t.text('linkedin_organic').nullable();
          t.text('performance_marketing').nullable();
        });
      }
      const hasHealth = await db.schema.hasColumn('seo_manual_data', 'health_score');
      if (!hasHealth) {
        await db.schema.table('seo_manual_data', (t) => {
          t.integer('health_score').defaultTo(76);
          t.string('health_label').defaultTo('Weighted for a balanced goal, vs target');
        });
      }
      const hasFlagsRisks = await db.schema.hasColumn('seo_manual_data', 'flags_risks');
      if (!hasFlagsRisks) {
        await db.schema.table('seo_manual_data', (t) => { t.text('flags_risks').nullable(); });
      }
      const hasSeoAuthority = await db.schema.hasColumn('seo_manual_data', 'seo_authority');
      if (!hasSeoAuthority) {
        await db.schema.table('seo_manual_data', (t) => { t.text('seo_authority').nullable(); });
      }
      const hasHourUtil = await db.schema.hasColumn('seo_manual_data', 'hour_utilization');
      if (!hasHourUtil) {
        await db.schema.table('seo_manual_data', (t) => { t.text('hour_utilization').nullable(); });
      }
      const hasProjectId = await db.schema.hasColumn('seo_manual_data', 'project_id');
      if (!hasProjectId) {
        await db.schema.table('seo_manual_data', (t) => {
          t.integer('project_id').unsigned().nullable().references('id').inTable('projects').onDelete('CASCADE');
        });
      }
      // Always backfill rows that still have project_id = NULL (safe to run every startup)
      try {
        const rows = await db('seo_manual_data').whereNull('project_id').whereNotNull('client_id').select('id', 'client_id');
        for (const r of rows) {
          const proj = await db('projects').where({ client_company_id: r.client_id }).orderBy('id').first();
          if (proj) await db('seo_manual_data').where({ id: r.id }).update({ project_id: proj.id });
        }
      } catch {}
      // Make client_id nullable so project-scoped rows don't conflict on the UNIQUE constraint.
      // MySQL: MODIFY is idempotent (safe to re-run). SQLite: recreate table if client_id is still NOT NULL.
      try {
        const isProd = isMySQLClient();
        if (isProd) {
          await db.raw('ALTER TABLE `seo_manual_data` MODIFY `client_id` INT UNSIGNED NULL');
          await db.raw('ALTER TABLE `seo_manual_data` DROP INDEX `seo_manual_data_client_id_unique`').catch(() => {});
        } else {
          // SQLite: detect if client_id unique index still exists
          const indexes = await db.raw("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='seo_manual_data' AND name LIKE '%client_id%'");
          const hasClientUnique = indexes?.length > 0 || (Array.isArray(indexes) && indexes.length > 0);
          // Simpler: just try to insert a NULL client_id row as probe — if it fails, we need to recreate
          const needsRecreate = await db('seo_manual_data').whereNull('client_id').count('id as c').first().then(() => false).catch(() => true);
          if (hasClientUnique || needsRecreate) {
            const allRows = await db('seo_manual_data').select('*');
            await db.schema.dropTableIfExists('seo_manual_data_old');
            await db.schema.renameTable('seo_manual_data', 'seo_manual_data_old');
            await db.schema.createTable('seo_manual_data', (t) => {
              t.increments('id').primary();
              t.integer('client_id').unsigned().nullable().references('id').inTable('client_companies').onDelete('CASCADE');
              t.integer('project_id').unsigned().nullable().unique().references('id').inTable('projects').onDelete('CASCADE');
              t.text('keyword_rankings').nullable();
              t.text('targets').nullable();
              t.text('key_achievements').nullable();
              t.text('linkedin_data').nullable();
              t.text('social_media_data').nullable();
              t.text('gmb_overview').nullable();
              t.integer('gmb_calls').nullable();
              t.integer('gmb_bookings').nullable();
              t.integer('gmb_website_clicks').nullable();
              t.text('organic_form_data').nullable();
              t.integer('organic_submissions').defaultTo(0);
              t.decimal('gmb_rating', 3, 1).nullable();
              t.integer('gmb_reviews').nullable();
              t.string('gmb_profile_url').nullable();
              t.string('linkedin_url').nullable();
              t.integer('linkedin_followers').nullable();
              t.text('gmb_locations').nullable();
              t.text('executive_summary').nullable();
              t.text('sig_change_whys').nullable();
              t.text('last_period_plan').nullable();
              t.text('best_performing_asset').nullable();
              t.text('next_period_plan').nullable();
              t.text('period_targets').nullable();
              t.text('meta_organic').nullable();
              t.text('linkedin_organic').nullable();
              t.text('performance_marketing').nullable();
              t.integer('health_score').nullable();
              t.string('health_label').nullable();
              t.text('flags_risks').nullable();
              t.text('seo_authority').nullable();
              t.text('hour_utilization').nullable();
              t.timestamp('updated_at').nullable();
            });
            for (const row of allRows) {
              const { id, ...data } = row as any;
              await db('seo_manual_data').insert(data).onConflict('project_id').ignore();
            }
            await db.schema.dropTableIfExists('seo_manual_data_old');
          }
        }
      } catch (e) { console.warn('seo_manual_data constraint migration skipped:', (e as any).message); }
    }
  });

  // projects
  await db.schema.hasTable('projects').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('projects', (t) => {
        t.increments('id').primary();
        t.string('name').notNullable();
        t.integer('client_company_id').unsigned().nullable().references('id').inTable('client_companies');
        t.string('status').defaultTo('active'); // active | in_review | on_hold | completed
        t.date('due_date').nullable();
        t.integer('created_by').unsigned().notNullable().references('id').inTable('users');
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // Migrate projects: billing/service fields
  const hasSvcType = await db.schema.hasColumn('projects', 'service_type');
  if (!hasSvcType) {
    await db.schema.table('projects', (t) => {
      t.string('service_type', 20).defaultTo('per_project'); // 'per_project' | 'xlr8'
      t.decimal('budget_amount', 12, 2).nullable();          // INR budget (both types)
      t.decimal('budgeted_hours', 8, 2).nullable();          // total hours (per_project) — legacy
      t.decimal('monthly_hours_bucket', 8, 2).nullable();    // monthly hour cap (xlr8)
      t.integer('billing_cycle_start_day').defaultTo(1);     // day of month cycle resets (xlr8)
    });
  }
  const hasCutoff = await db.schema.hasColumn('projects', 'budget_cutoff_pct');
  if (!hasCutoff) {
    await db.schema.table('projects', (t) => {
      t.decimal('budget_cutoff_pct', 5, 2).nullable();
    });
  }
  const hasPod = await db.schema.hasColumn('projects', 'pod');
  if (!hasPod) {
    await db.schema.table('projects', (t) => {
      t.string('pod', 10).nullable();                  // 'pod1' | 'pod2'
      t.text('briefing_doc').nullable();
      t.text('project_drive_doc').nullable();
      t.string('manager_status', 20).nullable();       // 'pending_manager' | 'accepted' | 'declined'
    });
  }
  // Backfill pod for projects where pod is NULL: infer from the manager member's pod
  try {
    const nullPodProjects = await db('projects').whereNull('pod').select('id');
    for (const proj of nullPodProjects) {
      const mgr = await db('project_members as pm')
        .join('users as u', 'pm.user_id', 'u.id')
        .where('pm.project_id', proj.id)
        .where('u.role', 'manager')
        .whereNotNull('u.pod')
        .select('u.pod')
        .first();
      if (mgr?.pod) await db('projects').where({ id: proj.id }).update({ pod: mgr.pod });
    }
  } catch {}

  const hasStartDate = await db.schema.hasColumn('projects', 'start_date');
  if (!hasStartDate) {
    await db.schema.table('projects', (t) => { t.date('start_date').nullable(); });
  }
  const hasProjGa = await db.schema.hasColumn('projects', 'ga_property_id');
  if (!hasProjGa) {
    await db.schema.table('projects', (t) => {
      t.string('ga_property_id').nullable();
      t.string('gsc_site_url').nullable();
    });
    // Backfill project-level GA config from client_companies
    try {
      const companies = await db('client_companies').select('id', 'ga_property_id', 'gsc_site_url');
      for (const co of companies) {
        if (co.ga_property_id || co.gsc_site_url) {
          await db('projects').where({ client_company_id: co.id }).update({ ga_property_id: co.ga_property_id || null, gsc_site_url: co.gsc_site_url || null });
        }
      }
    } catch {}
  }
  // project members
  await db.schema.hasTable('project_members').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('project_members', (t) => {
        t.increments('id').primary();
        t.integer('project_id').unsigned().notNullable().references('id').inTable('projects');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users');
        t.unique(['project_id', 'user_id']);
      });
    }
  });

  // Backfill client_company_id — runs after project_members exists
  try {
    const clientsWithoutCompany = await db('users')
      .where({ role: 'client' })
      .whereNull('client_company_id')
      .select('id');
    for (const u of clientsWithoutCompany) {
      const link = await db('project_members as pm')
        .join('projects as p', 'pm.project_id', 'p.id')
        .where('pm.user_id', u.id)
        .whereNotNull('p.client_company_id')
        .select('p.client_company_id')
        .first();
      if (link?.client_company_id) {
        await db('users').where({ id: u.id }).update({ client_company_id: link.client_company_id });
      }
    }
  } catch { /* table may not exist on first boot — safe to skip */ }

  // tasks
  await db.schema.hasTable('tasks').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('tasks', (t) => {
        t.increments('id').primary();
        t.string('title').notNullable();
        t.text('description').nullable();
        t.integer('project_id').unsigned().nullable().references('id').inTable('projects');
        t.integer('assigned_to').unsigned().nullable().references('id').inTable('users');
        t.integer('created_by').unsigned().notNullable().references('id').inTable('users');
        t.date('due_date').nullable();
        t.string('status').defaultTo('todo'); // todo | in_progress | in_review | overdue | completed
        t.integer('checklist_total').defaultTo(0);
        t.integer('checklist_done').defaultTo(0);
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // task assignees (many-to-many: task ↔ users)
  await db.schema.hasTable('task_assignees').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('task_assignees', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
      });
    }
  });

  // task checklist items
  await db.schema.hasTable('task_checklist').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('task_checklist', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks');
        t.string('text').notNullable();
        t.boolean('completed').defaultTo(false);
        t.integer('stage_idx').nullable();
      });
    } else if (!(await db.schema.hasColumn('task_checklist', 'stage_idx'))) {
      // null = whole task (plain tasks, old tickets); a number = only that stage's person sees and ticks it
      await db.schema.table('task_checklist', (t) => { t.integer('stage_idx').nullable(); });
    }
  });

  // Migrate tasks: add estimated_hours
  const hasEstHours = await db.schema.hasColumn('tasks', 'estimated_hours');
  if (!hasEstHours) {
    await db.schema.table('tasks', (t) => { t.decimal('estimated_hours', 4, 2).nullable(); });
  }

  // Migrate tasks: add due_time (HH:MM string, e.g. "14:30")
  const hasDueTime = await db.schema.hasColumn('tasks', 'due_time');
  if (!hasDueTime) {
    await db.schema.table('tasks', (t) => { t.string('due_time', 5).nullable(); });
  }

  // Migrate task_assignees: add acceptance_status
  const hasAccStatus = await db.schema.hasColumn('task_assignees', 'acceptance_status');
  if (!hasAccStatus) {
    await db.schema.table('task_assignees', (t) => { t.string('acceptance_status').defaultTo('pending'); });
  }
  // When an assignee was assigned: the acceptance reminder timer. Rows from before this column have none and get no reminder.
  if (!(await db.schema.hasColumn('task_assignees', 'assigned_at'))) {
    await db.schema.table('task_assignees', (t) => { t.timestamp('assigned_at').nullable(); });
  }

  // Migrate task_assignees: add assignee_role (worker | alternate | manager)
  const hasAssigneeRole = await db.schema.hasColumn('task_assignees', 'assignee_role');
  if (!hasAssigneeRole) {
    await db.schema.table('task_assignees', (t) => { t.string('assignee_role').defaultTo('worker'); });
  }

  // Migrate task_assignees: add stage_idx for XLR8 pre-assignments
  const hasStageIdx = await db.schema.hasColumn('task_assignees', 'stage_idx');
  if (!hasStageIdx) {
    await db.schema.table('task_assignees', (t) => { t.integer('stage_idx').nullable(); });
  }

  // task_sessions — tracks timer start/pause/stop per task per user per day
  await db.schema.hasTable('task_sessions').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('task_sessions', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.datetime('started_at').notNullable();
        t.datetime('ended_at').nullable();
        t.date('session_date').notNullable();
      });
    }
  });

  // time_logs — one finalized row per timer session, the single aggregation source
  await db.schema.hasTable('time_logs').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('time_logs', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('project_id').unsigned().nullable().references('id').inTable('projects').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.integer('task_session_id').unsigned().nullable().references('id').inTable('task_sessions').onDelete('SET NULL');
        t.date('log_date').notNullable();
        t.decimal('hours', 6, 2).notNullable();
        t.decimal('hourly_rate', 12, 6).nullable();
        t.text('notes').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    } else {
      const hasSessionId = await db.schema.hasColumn('time_logs', 'task_session_id');
      if (!hasSessionId) {
        await db.schema.table('time_logs', (t) => {
          t.integer('task_session_id').nullable();
        });
      }
      const hasHourlyRate = await db.schema.hasColumn('time_logs', 'hourly_rate');
      if (!hasHourlyRate) {
        await db.schema.table('time_logs', (t) => {
          t.decimal('hourly_rate', 12, 6).nullable(); // salary ÷ daysInMonth ÷ 7 at time of logging
        });
      }
    }
  });

  // Migrate task_assignees: rename 'worker' role → 'employee'
  try {
    const hasAssignees = await db.schema.hasTable('task_assignees');
    if (hasAssignees) {
      await db('task_assignees').where({ assignee_role: 'worker' }).update({ assignee_role: 'employee' });
    }
  } catch (e) { console.error('task_assignees worker→employee migration error:', e); }

  // Migrate task_assignees: add est_hours for per-stage time estimates
  const hasAssigneeEstHours = await db.schema.hasColumn('task_assignees', 'est_hours');
  if (!hasAssigneeEstHours) {
    await db.schema.table('task_assignees', (t) => { t.float('est_hours').nullable(); });
  }

  // Fix: task_assignees PK was (task_id, user_id) which blocks same user on multiple stages.
  // Drop composite PK and add autoincrement id as PK so (task_id, user_id, stage_idx) can repeat.
  const hasAssigneeId = await db.schema.hasColumn('task_assignees', 'id');
  if (!hasAssigneeId) {
    const isMySQL = (db.client as any).config?.client === 'mysql2';
    if (isMySQL) {
      // Must add backing indexes on task_id/user_id in the same statement as DROP PRIMARY KEY,
      // because MySQL requires FK columns to remain indexed — the composite PK was their only index.
      await db.raw(
        'ALTER TABLE task_assignees ' +
        'ADD INDEX idx_ta_task_id (task_id), ' +
        'ADD INDEX idx_ta_user_id (user_id), ' +
        'DROP PRIMARY KEY, ' +
        'ADD COLUMN id INT AUTO_INCREMENT PRIMARY KEY FIRST'
      );
    } else {
      // SQLite: recreate the table (no ALTER PRIMARY KEY support)
      await db.schema.createTable('task_assignees_new', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.string('acceptance_status').defaultTo('pending');
        t.string('assignee_role').defaultTo('worker');
        t.integer('stage_idx').nullable();
        t.float('est_hours').nullable();
      });
      await db.raw('INSERT INTO task_assignees_new (task_id, user_id, acceptance_status, assignee_role, stage_idx, est_hours) SELECT task_id, user_id, acceptance_status, assignee_role, stage_idx, est_hours FROM task_assignees');
      await db.schema.dropTable('task_assignees');
      await db.schema.renameTable('task_assignees_new', 'task_assignees');
    }
  }

  // Backfill time_logs from completed task_sessions that have no time_log yet.
  // Uses orphan-linking: if an unlinked time_log already matches (same task/user/date/hours),
  // update it to link the session rather than inserting a duplicate.
  try {
    const completedSessions = await db('task_sessions as ts')
      .join('tasks as t', 'ts.task_id', 't.id')
      .whereNotNull('ts.ended_at')
      .whereNotIn('ts.id', function () {
        this.select('task_session_id').from('time_logs').whereNotNull('task_session_id');
      })
      .select('ts.id as session_id', 'ts.task_id', 'ts.user_id', 'ts.started_at', 'ts.ended_at', 't.project_id');

    for (const s of completedSessions) {
      const startMs = toMs(s.started_at);
      const endMs = toMs(s.ended_at);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
      const hours = Math.round((endMs - startMs) / 36000) / 100;
      if (hours < 0.01) continue;
      const logDate = new Date(startMs).toISOString().slice(0, 10);
      const userRec = await db('users').where({ id: s.user_id }).select('monthly_salary').first();
      const logDateObj = new Date(startMs);
      const daysInM = new Date(logDateObj.getFullYear(), logDateObj.getMonth() + 1, 0).getDate();
      const hourlyRate = userRec?.monthly_salary ? Number(userRec.monthly_salary) / daysInM / 7 : null;

      // Try to link an existing orphan log written before task_session_id column existed
      const orphan = await db('time_logs')
        .where({ task_id: s.task_id, user_id: s.user_id, log_date: logDate, hours })
        .whereNull('task_session_id')
        .first();

      if (orphan) {
        await db('time_logs').where({ id: orphan.id }).update({
          task_session_id: s.session_id,
          hourly_rate: orphan.hourly_rate ?? hourlyRate,
        });
      } else {
        await db('time_logs').insert({
          task_id: s.task_id,
          project_id: s.project_id,
          user_id: s.user_id,
          task_session_id: s.session_id,
          log_date: logDate,
          hours,
          hourly_rate: hourlyRate,
        });
      }
    }
  } catch (e) {
    console.error('time_logs backfill error:', e);
  }

  // Backfill hourly_rate on any existing time_logs where hourly_rate is NULL but user has monthly_salary
  try {
    const nullRateLogs = await db('time_logs as tl')
      .join('users as u', 'tl.user_id', 'u.id')
      .whereNull('tl.hourly_rate')
      .whereNotNull('u.monthly_salary')
      .select('tl.id', 'tl.log_date', 'u.monthly_salary');

    for (const log of nullRateLogs) {
      if (!log.monthly_salary) continue;
      const logD = log.log_date ? new Date(log.log_date) : new Date();
      const daysInM = new Date(logD.getFullYear(), logD.getMonth() + 1, 0).getDate();
      const rate = Number(log.monthly_salary) / daysInM / 7;
      await db('time_logs').where({ id: log.id }).update({ hourly_rate: rate });
    }
  } catch (e) {
    console.error('hourly_rate backfill error:', e);
  }

  // approvals
  await db.schema.hasTable('approvals').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('approvals', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks');
        t.string('title').notNullable();
        t.integer('project_id').unsigned().notNullable().references('id').inTable('projects');
        t.integer('submitted_by').unsigned().notNullable().references('id').inTable('users');
        // workflow_type: employee | manager | admin_with_client | admin_no_client
        t.string('workflow_type').nullable();
        t.string('status').defaultTo('pending_manager');
        // Legacy columns (kept for backward compat)
        t.integer('manager_approved_by').nullable();
        t.timestamp('manager_approved_at').nullable();
        t.text('manager_notes').nullable();
        t.integer('admin_approved_by').nullable();
        t.timestamp('admin_approved_at').nullable();
        t.text('admin_notes').nullable();
        t.timestamp('work_submitted_at').nullable();
        t.text('revision_notes').nullable();
        t.integer('final_approved_by').nullable();
        t.timestamp('final_approved_at').nullable();
        t.text('final_notes').nullable();
        t.integer('rejected_by').nullable();
        t.timestamp('rejected_at').nullable();
        t.text('rejection_notes').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    } else {
      const hasWfType = await db.schema.hasColumn('approvals', 'workflow_type');
      if (!hasWfType) {
        await db.schema.table('approvals', (t) => { t.string('workflow_type').nullable(); });
      }
    }
  });

  // approval_steps — full audit trail: one row per decision taken
  await db.schema.hasTable('approval_steps').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('approval_steps', (t) => {
        t.increments('id').primary();
        t.integer('approval_id').unsigned().notNullable().references('id').inTable('approvals').onDelete('CASCADE');
        t.string('stage_key').notNullable();    // e.g. 'pending_manager'
        t.string('required_role').notNullable(); // 'manager' | 'admin' | 'client'
        t.string('action').notNullable();        // 'approve' | 'reject'
        t.integer('actor_id').unsigned().nullable().references('id').inTable('users');
        t.string('actor_name').nullable();
        t.string('actor_role').nullable();
        t.text('comments').nullable();
        t.timestamp('acted_at').notNullable();
      });
    }
  });

  // assets
  await db.schema.hasTable('asset_folders').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('asset_folders', (t) => {
        t.increments('id').primary();
        t.string('name').notNullable();
        t.integer('project_id').unsigned().nullable().references('id').inTable('projects').onDelete('CASCADE');
        t.integer('parent_id').nullable(); // null = root of project
        t.integer('created_by').unsigned().notNullable().references('id').inTable('users');
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  await db.schema.hasTable('assets').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('assets', (t) => {
        t.increments('id').primary();
        t.string('name').notNullable();
        t.string('file_type').nullable();
        t.string('file_path').nullable();
        t.bigInteger('file_size').nullable();
        t.integer('project_id').unsigned().nullable().references('id').inTable('projects');
        t.integer('folder_id').nullable();
        t.integer('uploaded_by').unsigned().notNullable().references('id').inTable('users');
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    } else {
      const hasFolderId = await db.schema.hasColumn('assets', 'folder_id');
      if (!hasFolderId) await db.schema.table('assets', t => t.integer('folder_id').nullable());
    }
  });

  // notifications
  await db.schema.hasTable('notifications').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('notifications', (t) => {
        t.increments('id').primary();
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users');
        t.text('message').notNullable();
        t.string('type').defaultTo('info');
        t.boolean('read').defaultTo(false);
        t.integer('project_id').unsigned().nullable().references('id').inTable('projects');
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    } else {
      const hasProjectId = await db.schema.hasColumn('notifications', 'project_id');
      if (!hasProjectId) {
        await db.schema.table('notifications', (t) => {
          t.integer('project_id').unsigned().nullable().references('id').inTable('projects');
        });
      }
      // varchar(255) was too short for cross-pod approval messages (SQLite ignores the length)
      if (String(db.client.config.client).includes('mysql')) {
        const [rows]: any = await db.raw("SELECT DATA_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'message'");
        if (rows?.[0]?.t === 'varchar') await db.raw('ALTER TABLE notifications MODIFY message TEXT NOT NULL');
      }
    }
  });

  // client-project messages (visible to clients)
  await db.schema.hasTable('messages').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('messages', (t) => {
        t.increments('id').primary();
        t.integer('sender_id').unsigned().notNullable().references('id').inTable('users');
        t.integer('project_id').unsigned().nullable().references('id').inTable('projects');
        t.text('message').notNullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // internal chat rooms (direct 1:1 or group)
  await db.schema.hasTable('internal_chats').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('internal_chats', (t) => {
        t.increments('id').primary();
        t.string('type').notNullable(); // direct | group
        t.string('name').nullable();    // null for direct chats
        t.integer('created_by').unsigned().notNullable().references('id').inTable('users');
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // members of each internal chat room
  await db.schema.hasTable('internal_chat_members').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('internal_chat_members', (t) => {
        t.increments('id').primary();
        t.integer('chat_id').unsigned().notNullable().references('id').inTable('internal_chats').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.unique(['chat_id', 'user_id']);
      });
    }
  });

  // internal chat messages
  await db.schema.hasTable('internal_messages').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('internal_messages', (t) => {
        t.increments('id').primary();
        t.integer('chat_id').unsigned().notNullable().references('id').inTable('internal_chats').onDelete('CASCADE');
        t.integer('sender_id').unsigned().notNullable().references('id').inTable('users');
        t.text('content').notNullable();
        t.string('file_url').nullable();
        t.string('file_name').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // emails — for scheduled/sent mail via Gmail
  await db.schema.hasTable('emails').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('emails', (t) => {
        t.increments('id').primary();
        t.string('subject').notNullable();
        t.text('body').notNullable();
        t.string('status').defaultTo('scheduled'); // scheduled | sent | failed
        t.timestamp('scheduled_at').nullable();
        t.timestamp('sent_at').nullable();
        t.integer('created_by').unsigned().nullable().references('id').inTable('users');
        t.text('error_message').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // custom per-task approval flow (sequential list of approvers)
  await db.schema.hasTable('task_approval_flow').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('task_approval_flow', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users');
        t.integer('position').notNullable();
        t.unique(['task_id', 'position']);
      });
    }
  });

  // add current_step to approvals for custom workflow tracking
  await db.schema.hasTable('approvals').then(async (exists) => {
    if (exists) {
      const hasStep = await db.schema.hasColumn('approvals', 'current_step');
      if (!hasStep) {
        await db.schema.table('approvals', (t) => {
          t.integer('current_step').defaultTo(0);
        });
      }
    }
  });

  // notification preferences
  await db.schema.hasTable('notification_preferences').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('notification_preferences', (t) => {
        t.increments('id').primary();
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users');
        t.integer('client_user_id').unsigned().nullable().references('id').inTable('users');
        t.string('pref_key', 50).notNullable(); // 'approvals' | 'responses' | 'comments'
        t.boolean('enabled').notNullable().defaultTo(true);
        t.unique(['user_id', 'client_user_id', 'pref_key']);
      });
    }
  });

  // email recipients — snapshot of email + name at send time
  await db.schema.hasTable('email_recipients').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('email_recipients', (t) => {
        t.increments('id').primary();
        t.integer('email_id').unsigned().notNullable().references('id').inTable('emails');
        t.integer('user_id').unsigned().nullable().references('id').inTable('users');
        t.string('email').notNullable();
        t.string('name').notNullable();
      });
    }
  });

  await db.schema.hasTable('ads_manual_data').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('ads_manual_data', (t) => {
        t.increments('id').primary();
        t.integer('client_id').unsigned().notNullable().references('id').inTable('client_companies');
        t.text('notes').nullable();
        t.text('campaigns_manual').nullable();
        t.timestamp('updated_at').defaultTo(db.fn.now());
      });
    }
  });
  if (!(await db.schema.hasColumn('ads_manual_data', 'campaigns_migrated'))) {
    await db.schema.alterTable('ads_manual_data', (t) => { t.boolean('campaigns_migrated').defaultTo(false); });
  }
  await migrateLegacyAdsCampaigns(db);

  // contact-forms: embeddable per-site contact forms (migrated from standalone contactform app)
  await db.schema.hasTable('contact_projects').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('contact_projects', (t) => {
        t.increments('id').primary();
        t.string('name').notNullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  await db.schema.hasTable('contact_forms').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('contact_forms', (t) => {
        t.increments('id').primary();
        t.string('name').notNullable();
        t.text('fields').notNullable().defaultTo('[]');
        t.string('to_emails').notNullable().defaultTo('');
        t.text('template').notNullable().defaultTo('');
        t.integer('contact_project_id').nullable();
        t.integer('client_id').unsigned().nullable().references('id').inTable('client_companies').onDelete('CASCADE');
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
    // Columns added over time: on a new database too (they were only added to existing tables, so a fresh install
    // had contact forms without OTP, webhook, style or conditions)
    {
      const hasCid = await db.schema.hasColumn('contact_forms', 'client_id');
      if (!hasCid) await db.schema.table('contact_forms', (t) => { t.integer('client_id').nullable(); });
      const hasRedirect = await db.schema.hasColumn('contact_forms', 'redirect_url');
      if (!hasRedirect) await db.schema.table('contact_forms', (t) => { t.text('redirect_url').nullable(); });
      const hasOtp = await db.schema.hasColumn('contact_forms', 'otp_enabled');
      if (!hasOtp) await db.schema.table('contact_forms', (t) => { t.boolean('otp_enabled').notNullable().defaultTo(false); });
      const hasStyleConfig = await db.schema.hasColumn('contact_forms', 'style_config');
      if (!hasStyleConfig) await db.schema.table('contact_forms', (t) => { t.text('style_config').nullable(); });
      const hasWebhook = await db.schema.hasColumn('contact_forms', 'webhook_url');
      if (!hasWebhook) await db.schema.table('contact_forms', (t) => { t.text('webhook_url').nullable(); });
      const hasConfirmField = await db.schema.hasColumn('contact_forms', 'confirmation_email_field');
      if (!hasConfirmField) await db.schema.table('contact_forms', (t) => { t.string('confirmation_email_field').nullable(); });
      const hasConfirmMsg = await db.schema.hasColumn('contact_forms', 'confirmation_message');
      if (!hasConfirmMsg) await db.schema.table('contact_forms', (t) => { t.text('confirmation_message').nullable(); });
      const hasConfirmAttach = await db.schema.hasColumn('contact_forms', 'confirmation_attachment');
      if (!hasConfirmAttach) await db.schema.table('contact_forms', (t) => { t.string('confirmation_attachment').nullable(); });
      const hasConditions = await db.schema.hasColumn('contact_forms', 'conditions');
      if (!hasConditions) await db.schema.table('contact_forms', (t) => { t.text('conditions').nullable(); });
      // Fix non-nullable columns in MySQL from older deployments
      if (isMySQLClient()) {
        const hasContactProjCol = await db.schema.hasColumn('contact_forms', 'contact_project_id');
        if (hasContactProjCol) await db.raw('ALTER TABLE `contact_forms` MODIFY `contact_project_id` INT UNSIGNED NULL');
        const hasTemplate = await db.schema.hasColumn('contact_forms', 'template');
        if (hasTemplate) await db.raw("ALTER TABLE `contact_forms` MODIFY `template` TEXT NULL DEFAULT NULL");
        else await db.schema.table('contact_forms', (t) => { t.text('template').nullable(); });
      }
    }
  });

  await db.schema.hasTable('contact_submissions').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('contact_submissions', (t) => {
        t.increments('id').primary();
        t.text('data').notNullable();
        t.string('form_name').notNullable();
        t.integer('contact_project_id').nullable();
        t.integer('client_id').nullable();
        t.integer('contact_form_id').unsigned().nullable().references('id').inTable('contact_forms').onDelete('SET NULL');
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
    // Added over time; on a new database too (a fresh install had no read flag or files column)
    {
      const hasCid = await db.schema.hasColumn('contact_submissions', 'client_id');
      if (!hasCid) await db.schema.table('contact_submissions', (t) => { t.integer('client_id').nullable(); });
      const hasRead = await db.schema.hasColumn('contact_submissions', 'read');
      if (!hasRead) await db.schema.table('contact_submissions', (t) => { t.boolean('read').notNullable().defaultTo(false); });
      const hasFiles = await db.schema.hasColumn('contact_submissions', 'files');
      if (!hasFiles) await db.schema.table('contact_submissions', (t) => { t.text('files').nullable(); });
      if (isMySQLClient()) {
        const hasContactProjCol = await db.schema.hasColumn('contact_submissions', 'contact_project_id');
        if (hasContactProjCol) await db.raw('ALTER TABLE `contact_submissions` MODIFY `contact_project_id` INT UNSIGNED NULL');
      }
    }

    // Backfill client_id from contact_project_id via matching name in client_companies
    const hasProjectsTable = await db.schema.hasTable('contact_projects');
    if (hasProjectsTable) {
      await db.raw(`
        UPDATE contact_forms
        SET client_id = (
          SELECT cc.id FROM client_companies cc
          INNER JOIN contact_projects cp ON LOWER(cp.name) = LOWER(cc.name)
          WHERE cp.id = contact_forms.contact_project_id
        )
        WHERE client_id IS NULL AND contact_project_id IS NOT NULL
      `);
      await db.raw(`
        UPDATE contact_submissions
        SET client_id = (SELECT client_id FROM contact_forms WHERE contact_forms.id = contact_submissions.contact_form_id)
        WHERE client_id IS NULL
      `);
    }
  });

  // SEO saved reports
  await db.schema.hasTable('seo_saved_reports').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('seo_saved_reports', (t) => {
        t.increments('id').primary();
        t.integer('client_id').unsigned().notNullable().references('id').inTable('client_companies').onDelete('CASCADE');
        t.integer('created_by').unsigned().notNullable().references('id').inTable('users');
        t.string('name').notNullable();
        t.string('range').notNullable();
        t.string('start_date').nullable();
        t.string('end_date').nullable();
        t.string('compare_start').nullable();
        t.string('compare_end').nullable();
        t.string('country').nullable();
        t.string('share_token').nullable();
        t.text('manual_snapshot').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    } else {
      const hasShareToken = await db.schema.hasColumn('seo_saved_reports', 'share_token');
      if (!hasShareToken) await db.schema.table('seo_saved_reports', (t) => t.string('share_token').nullable());
      const hasManualSnapshot = await db.schema.hasColumn('seo_saved_reports', 'manual_snapshot');
      if (!hasManualSnapshot) await db.schema.table('seo_saved_reports', (t) => t.text('manual_snapshot').nullable());
      const hasAgencyName = await db.schema.hasColumn('seo_saved_reports', 'agency_name');
      if (!hasAgencyName) await db.schema.table('seo_saved_reports', (t) => t.string('agency_name').nullable());
      const hasSrProjectId = await db.schema.hasColumn('seo_saved_reports', 'project_id');
      if (!hasSrProjectId) {
        await db.schema.table('seo_saved_reports', (t) => t.integer('project_id').unsigned().nullable().references('id').inTable('projects').onDelete('CASCADE'));
        try {
          const reports = await db('seo_saved_reports').whereNull('project_id').select('id', 'client_id');
          for (const r of reports) {
            const proj = await db('projects').where({ client_company_id: r.client_id }).orderBy('id').first();
            if (proj) await db('seo_saved_reports').where({ id: r.id }).update({ project_id: proj.id });
          }
        } catch {}
      }
    }
  });

  // Add project_id to seo_share_tokens
  const hasStProjectId = await db.schema.hasColumn('seo_share_tokens', 'project_id');
  if (!hasStProjectId) {
    await db.schema.table('seo_share_tokens', (t) => t.integer('project_id').unsigned().nullable().references('id').inTable('projects').onDelete('CASCADE'));
    try {
      const tokens = await db('seo_share_tokens').whereNull('project_id').select('id', 'client_id');
      for (const tk of tokens) {
        const proj = await db('projects').where({ client_company_id: tk.client_id }).orderBy('id').first();
        if (proj) await db('seo_share_tokens').where({ id: tk.id }).update({ project_id: proj.id });
      }
    } catch {}
  }

  // Local SEO rank tracking
  await db.schema.hasTable('local_seo_configs').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('local_seo_configs', (t) => {
        t.increments('id').primary();
        t.integer('client_company_id').notNullable().unique();
        t.string('domain').notNullable().defaultTo('');
        t.string('address').notNullable().defaultTo('');
        t.text('keywords').notNullable().defaultTo('[]');
        t.text('locations').notNullable().defaultTo('[]');
        t.string('country_code', 5).notNullable().defaultTo('in');
        t.float('radius_km').notNullable().defaultTo(10);
        t.integer('grid_size').notNullable().defaultTo(7);
        t.timestamp('updated_at').defaultTo(db.fn.now());
      });
    } else {
      // add new columns to existing table if missing
      const hasAddress = await db.schema.hasColumn('local_seo_configs', 'address');
      if (!hasAddress) await db.schema.table('local_seo_configs', (t) => t.string('address').notNullable().defaultTo(''));
      const hasRadius = await db.schema.hasColumn('local_seo_configs', 'radius_km');
      if (!hasRadius) await db.schema.table('local_seo_configs', (t) => t.float('radius_km').notNullable().defaultTo(10));
      const hasGrid = await db.schema.hasColumn('local_seo_configs', 'grid_size');
      if (!hasGrid) await db.schema.table('local_seo_configs', (t) => t.integer('grid_size').notNullable().defaultTo(7));
    }
  });

  await db.schema.hasTable('local_seo_results').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('local_seo_results', (t) => {
        t.increments('id').primary();
        t.integer('client_company_id').notNullable();
        t.string('keyword').notNullable();
        t.string('location').notNullable();
        t.integer('position').nullable();
        t.string('result_url', 1000).nullable();
        t.string('result_title', 500).nullable();
        t.string('checked_at').notNullable();
      });
    }
  });

  // Geogrid results (map-based rank tracking)
  await db.schema.hasTable('geo_grid_results').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('geo_grid_results', (t) => {
        t.increments('id').primary();
        t.integer('client_company_id').notNullable();
        t.string('keyword').notNullable();
        t.float('center_lat').notNullable();
        t.float('center_lng').notNullable();
        t.float('radius_km').notNullable();
        t.integer('grid_size').notNullable();
        t.text('results').notNullable(); // JSON array
        t.string('checked_at').notNullable();
      });
    }
  });

  // App settings key-value store
  await db.schema.hasTable('app_settings').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('app_settings', (t) => {
        t.string('key').primary();
        t.text('value').nullable();
        t.timestamps(true, true);
      });
    }
  });

  // ── XLR8 Ticket Workflow ────────────────────────────────────────────────────

  // Ticket types — admin-managed, each has a JSON stage chain
  await db.schema.hasTable('xlr8_ticket_types').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('xlr8_ticket_types', (t) => {
        t.increments('id').primary();
        t.string('name').notNullable();
        // stages: JSON array of { category_id, category_name }
        t.text('stages').defaultTo('[]');
        // final_approval: JSON { adminRequired, adminSkippable, clientOptional }
        t.text('final_approval').defaultTo('{"adminRequired":true,"adminSkippable":true,"clientOptional":true}');
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
    const hasChecklist = await db.schema.hasColumn('xlr8_ticket_types', 'checklist');
    if (!hasChecklist) await db.schema.table('xlr8_ticket_types', t => { t.text('checklist').defaultTo('[]'); });
  });

  // Ticket audit log — append-only, one row per state transition
  await db.schema.hasTable('xlr8_ticket_log').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('xlr8_ticket_log', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('actor_id').unsigned().nullable().references('id').inTable('users');
        t.string('actor_name').nullable();
        t.string('action').notNullable();       // 'created' | 'sent_to_manager' | 'manager_accepted' | 'manager_declined' | 'assigned' | 'work_done' | 'manager_approved' | 'sent_to_admin' | 'admin_skipped' | 'admin_approved' | 'sent_to_client' | 'client_approved' | 'completed'
        t.string('from_state').nullable();
        t.string('to_state').nullable();
        t.text('comment').nullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // Exact stage movement for rejections, so the stage flow never has to guess
  // Why work was sent back: 'rework' (the stage holder's mistake) or 'new_changes' (new requirements, not their fault)
  if (!(await db.schema.hasColumn('tasks', 'halt'))) await db.schema.table('tasks', (t) => { t.text('halt').nullable(); });   // JSON: a halt request, or the halted ticket's previous state
  if (!(await db.schema.hasColumn('xlr8_ticket_log', 'back_kind'))) await db.schema.table('xlr8_ticket_log', (t) => { t.string('back_kind', 20).nullable(); });
  // Rework reason or who asked for the new changes; a stage holder can contest a rework label and a manager/admin decides
  if (!(await db.schema.hasColumn('xlr8_ticket_log', 'back_reason'))) await db.schema.table('xlr8_ticket_log', (t) => {
    t.string('back_reason', 40).nullable(); t.string('requested_by', 20).nullable();
    t.string('dispute_status', 20).nullable(); t.string('dispute_note', 500).nullable(); t.integer('disputed_by').nullable(); t.integer('decided_by').nullable(); t.timestamp('decided_at').nullable();
  });
  if (await db.schema.hasTable('approvals') && !(await db.schema.hasColumn('approvals', 'rejection_kind'))) await db.schema.table('approvals', (t) => { t.string('rejection_kind', 20).nullable(); t.string('rejection_reason', 40).nullable(); });
  if (!(await db.schema.hasColumn('xlr8_ticket_log', 'to_stage_idx'))) {
    await db.schema.table('xlr8_ticket_log', (t) => {
      t.integer('from_stage_idx').nullable();
      t.integer('to_stage_idx').nullable();
    });
  }

  // Migrate tasks: add XLR8 ticket columns
  const hasTicketTypeId  = await db.schema.hasColumn('tasks', 'ticket_type_id');
  const hasXlr8StageIdx  = await db.schema.hasColumn('tasks', 'xlr8_stage_idx');
  const hasXlr8Status    = await db.schema.hasColumn('tasks', 'xlr8_status');
  // Work finished after hours waits here until the next working morning before going to the next stage
  if (!(await db.schema.hasColumn('tasks', 'xlr8_hold_until'))) await db.schema.alterTable('tasks', (t) => t.timestamp('xlr8_hold_until').nullable());
  const hasXlr8AssigneeId = await db.schema.hasColumn('tasks', 'xlr8_assignee_id');
  if (!hasTicketTypeId || !hasXlr8StageIdx || !hasXlr8Status || !hasXlr8AssigneeId) {
    await db.schema.table('tasks', (t) => {
      if (!hasTicketTypeId)   t.integer('ticket_type_id').nullable();
      if (!hasXlr8StageIdx)   t.integer('xlr8_stage_idx').nullable();
      if (!hasXlr8Status)     t.string('xlr8_status').nullable();
      if (!hasXlr8AssigneeId) t.integer('xlr8_assignee_id').nullable();
    });
  }

  // Add file_url / file_name to messages table for client chat attachments
  const hasMsgFileUrl = await db.schema.hasColumn('messages', 'file_url');
  if (!hasMsgFileUrl) {
    await db.schema.table('messages', (t) => {
      t.string('file_url').nullable();
      t.string('file_name').nullable();
    });
  }

  // recurring_tasks
  await db.schema.hasTable('recurring_tasks').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('recurring_tasks', (t) => {
        t.increments('id').primary();
        t.string('title').notNullable();
        t.text('description').nullable();
        t.integer('assigned_to').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.integer('created_by').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.integer('project_id').unsigned().nullable().references('id').inTable('projects').onDelete('SET NULL');
        t.string('recurrence_type').notNullable(); // daily | weekly | monthly
        t.text('recurrence_days').nullable();       // JSON: [1,3,5] for Mon/Wed/Fri (0=Sun)
        t.integer('day_of_month').nullable();       // for monthly
        t.string('start_date').notNullable();       // YYYY-MM-DD
        t.string('end_date').nullable();            // YYYY-MM-DD or null = no end
        t.float('estimated_hours').defaultTo(1);
        t.string('priority').defaultTo('medium');
        t.boolean('active').defaultTo(true);
        t.timestamp('created_at').defaultTo(db.fn.now());
      });
    }
  });

  // Add doc_link to recurring_tasks
  const hasRtDocLink = await db.schema.hasColumn('recurring_tasks', 'doc_link');
  if (!hasRtDocLink) {
    await db.schema.table('recurring_tasks', (t) => { t.string('doc_link').nullable(); });
  }

  // Add recurring_task_id to tasks
  const hasRecurringTaskId = await db.schema.hasColumn('tasks', 'recurring_task_id');
  if (!hasRecurringTaskId) {
    await db.schema.table('tasks', (t) => {
      t.integer('recurring_task_id').unsigned().nullable().references('id').inTable('recurring_tasks').onDelete('SET NULL');
      t.string('recurrence_date').nullable(); // YYYY-MM-DD the instance is for
    });
  }

  // Tickets without a project ("None", e.g. recurring tickets): the live MySQL column was created NOT NULL, so every such
  // insert failed. SQLite installs already allow it. Runs once: only while the column is still NOT NULL.
  if (isMySQLClient()) {
    const [col] = await db.raw("SELECT IS_NULLABLE AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'project_id'");
    if (col?.[0]?.n === 'NO') await db.raw('ALTER TABLE `tasks` MODIFY `project_id` INT UNSIGNED NULL');
    // Same for time logged on work without a project (recurring tasks): pausing or finishing one failed
    const [tl] = await db.raw("SELECT IS_NULLABLE AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'time_logs' AND COLUMN_NAME = 'project_id'");
    if (tl?.[0]?.n === 'NO') await db.raw('ALTER TABLE `time_logs` MODIFY `project_id` INT UNSIGNED NULL');
  }

  // Recurring tickets made before their person was added to task_assignees were invisible in that employee's task list
  // and showed "Accepted" with no request. Add the missing row once: accepted if it is their own or already started.
  const orphans = await db('tasks as t').whereNotNull('t.recurring_task_id').whereNotNull('t.assigned_to').whereNot('t.status', 'completed')
    .whereNotExists(function (this: any) { this.select(1).from('task_assignees as ta').whereRaw('ta.task_id = t.id'); })
    .select('t.id', 't.assigned_to', 't.created_by', 't.status');
  for (const t of orphans) {
    const accepted = Number(t.assigned_to) === Number(t.created_by) || t.status !== 'todo';
    await db('task_assignees').insert({ task_id: t.id, user_id: t.assigned_to, assignee_role: 'employee', acceptance_status: accepted ? 'accepted' : 'pending' });
  }
  if (orphans.length) console.log(`[migration] added the assignee to ${orphans.length} recurring ticket(s)`);

  // A permanent change log for projects and people: who created, changed (old → new) or deleted what, and when.
  // A deletion keeps a full copy of what was erased.
  if (!(await db.schema.hasTable('audit_log'))) {
    await db.schema.createTable('audit_log', (t) => {
      t.increments('id').primary();
      t.string('kind', 20).notNullable(); t.string('action', 20).notNullable(); t.integer('record_id').notNullable(); t.string('name', 255);
      t.integer('actor_id').nullable(); t.string('actor_name', 255);
      t.text('details', 'longtext');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.index(['kind', 'record_id']);
    });
  }

  // Manual scheduling: the day a person chose to start their stage (scheduler keeps it), and which slots came from it
  if (!(await db.schema.hasColumn('task_assignees', 'schedule_anchor'))) {
    await db.schema.table('task_assignees', (t) => { t.string('schedule_anchor', 10).nullable(); });
  }

  // task_assignees: per-task stage overrides (skip + reviewer flag)
  const hasStageSkipped = await db.schema.hasColumn('task_assignees', 'skipped');
  if (!hasStageSkipped) {
    await db.schema.table('task_assignees', (t) => { t.boolean('skipped').defaultTo(false); });
  }
  const hasStageIsReviewer = await db.schema.hasColumn('task_assignees', 'is_reviewer');
  if (!hasStageIsReviewer) {
    await db.schema.table('task_assignees', (t) => { t.boolean('is_reviewer').defaultTo(false); });
  }
  // Make task_assignees.user_id nullable so skipped manager/admin stages (no pre-assigned user) can store a row
  const isMySQL2 = (db.client as any).config?.client === 'mysql2';
  if (!isMySQL2) {
    // SQLite: check via pragma whether user_id is already nullable (notnull=0 means nullable)
    const pragmaRows: any[] = await db.raw("PRAGMA table_info(task_assignees)").then((r: any) => r);
    const userIdCol = pragmaRows.find((c: any) => c.name === 'user_id');
    if (userIdCol && userIdCol.notnull === 1) {
      // Recreate table with user_id nullable
      await db.schema.createTable('task_assignees_nullable', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('user_id').unsigned().nullable().references('id').inTable('users').onDelete('CASCADE');
        t.string('acceptance_status').defaultTo('pending');
        t.string('assignee_role').defaultTo('employee');
        t.integer('stage_idx').nullable();
        t.float('est_hours').nullable();
        t.boolean('skipped').defaultTo(false);
        t.boolean('is_reviewer').defaultTo(false);
        t.string('schedule_anchor', 10).nullable();
      });
      await db.raw('INSERT INTO task_assignees_nullable SELECT id, task_id, user_id, acceptance_status, assignee_role, stage_idx, est_hours, COALESCE(skipped, 0), COALESCE(is_reviewer, 0), schedule_anchor FROM task_assignees');
      await db.schema.dropTable('task_assignees');
      await db.schema.renameTable('task_assignees_nullable', 'task_assignees');
    }
  } else {
    // MySQL: ALTER COLUMN directly
    const [cols]: any[] = await db.raw('SHOW COLUMNS FROM task_assignees LIKE "user_id"');
    if (cols.length && cols[0].Null === 'NO') {
      await db.raw('ALTER TABLE task_assignees MODIFY user_id INT UNSIGNED NULL');
    }
  }
  if (!(await db.schema.hasColumn('task_assignees', 'stage_due_ms'))) await db.schema.table('task_assignees', (t) => { t.bigInteger('stage_due_ms').nullable(); });   // optional finish-by set for the stage at creation (after the SQLite rebuild above)
  // When a task was completed: used by the daily reports. Tasks completed before this column have none.
  if (!(await db.schema.hasColumn('tasks', 'completed_at'))) {
    await db.schema.table('tasks', (t) => { t.timestamp('completed_at').nullable(); });
  }
  // Re-check after the table rebuilds above, which recreate task_assignees from a fixed column list
  if (!(await db.schema.hasColumn('task_assignees', 'assigned_at'))) {
    await db.schema.table('task_assignees', (t) => { t.timestamp('assigned_at').nullable(); });
  }

  const hasPriority = await db.schema.hasColumn('tasks', 'priority');
  if (!hasPriority) {
    await db.schema.table('tasks', (t) => { t.string('priority').defaultTo('medium'); });
  }

  // Custom stage sets made from the create form; hidden from the template list
  if (!(await db.schema.hasColumn('xlr8_ticket_types', 'is_custom'))) {
    await db.schema.table('xlr8_ticket_types', (t) => { t.boolean('is_custom').defaultTo(false); t.integer('created_by').nullable(); });
  }

  // Why a held task needs approval: JSON [{ pod, text }]
  if (!(await db.schema.hasColumn('tasks', 'crosspod_reasons'))) {
    await db.schema.table('tasks', (t) => { t.text('crosspod_reasons').nullable(); });
  }

  // Cross-pod hold: JSON array of pods whose manager still has to approve; note = rejection reason
  if (!(await db.schema.hasColumn('tasks', 'crosspod_pods'))) {
    await db.schema.table('tasks', (t) => { t.text('crosspod_pods').nullable(); t.text('crosspod_note').nullable(); });
  }

  // Cross-pod reassignment waiting for approval: the assignees to apply, and the status to restore on decision
  if (!(await db.schema.hasColumn('tasks', 'pending_assign'))) {
    await db.schema.table('tasks', (t) => { t.text('pending_assign').nullable(); t.string('pending_prev_status', 20).nullable(); });
  }

  // Per-ticket choice to leave out the final admin approval and/or the client review
  if (!(await db.schema.hasColumn('tasks', 'skip_admin'))) {
    await db.schema.table('tasks', (t) => { t.boolean('skip_admin').defaultTo(false); t.boolean('skip_client').defaultTo(false); });
  }

  // Full create-form state of a draft, so reopening it restores stages, assignees and estimates
  if (!(await db.schema.hasColumn('tasks', 'draft_form'))) {
    await db.schema.table('tasks', (t) => { t.text('draft_form').nullable(); });
  }

  // Phase 2: Scheduling slots — one row per (task, user, day) chunk
  await db.schema.hasTable('task_schedule_slots').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('task_schedule_slots', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.integer('stage_idx').nullable();
        t.string('slot_date', 10).notNullable(); // YYYY-MM-DD
        t.float('hours').notNullable();
        t.float('custom_start_hour').nullable(); // null = auto-stack, float = pinned hour (e.g. 14.5 = 2:30pm)
        t.boolean('is_manual').defaultTo(false);
        t.index(['user_id', 'slot_date']);
      });
    } else {
      const hasCustomStart = await db.schema.hasColumn('task_schedule_slots', 'custom_start_hour');
      if (!hasCustomStart) await db.schema.table('task_schedule_slots', (t) => { t.float('custom_start_hour').nullable(); });
      if (!(await db.schema.hasColumn('task_schedule_slots', 'is_manual'))) await db.schema.table('task_schedule_slots', (t) => { t.boolean('is_manual').defaultTo(false); });
    }
  });

  // Task deliverables — files/links attached when employee marks work done
  await db.schema.hasTable('task_deliverables').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('task_deliverables', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('uploaded_by').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.string('type', 10).notNullable(); // 'file' | 'link'
        t.string('name', 500).notNullable();
        t.string('url', 2000).notNullable();
        t.timestamps(true, true);
      });
    }
    // XLR8 stage the ticket was on when this was attached (null for plain tasks / older rows)
    if (!(await db.schema.hasColumn('task_deliverables', 'stage_idx'))) {
      await db.schema.table('task_deliverables', (t) => t.integer('stage_idx').nullable());
    }
  });

  // password_resets — one-time "forgot password" links (only a hash of the token is stored)
  if (!(await db.schema.hasTable('password_resets'))) {
    await db.schema.createTable('password_resets', (t) => {
      t.increments('id').primary();
      t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
      t.string('token_hash', 64).notNullable().unique();
      t.timestamp('expires_at').notNullable();
      t.timestamp('used_at').nullable();
      t.timestamp('created_at').defaultTo(db.fn.now());
    });
  }

  // message_reads — last-seen timestamp per user per chat (internal) and per project (client messages)
  await db.schema.hasTable('message_reads').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('message_reads', (t) => {
        t.increments('id').primary();
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.integer('chat_id').nullable();
        t.integer('project_id').nullable();
        t.timestamp('last_read_at').notNullable();
        t.unique(['user_id', 'chat_id']);
        t.unique(['user_id', 'project_id']);
      });
    }
  });

  await db.schema.hasTable('regularisation_requests').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('regularisation_requests', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.text('reason').nullable();
        t.string('status').notNullable().defaultTo('pending');
        t.float('new_est_hours').nullable();
        t.integer('reviewed_by').unsigned().nullable().references('id').inTable('users').onDelete('SET NULL');
        t.timestamp('reviewed_at').nullable();
        t.timestamps(true, true);
      });
    }
  });

  // user_page_permissions — per-user page access control
  await db.schema.hasTable('user_page_permissions').then(async exists => {
    if (!exists) {
      await db.schema.createTable('user_page_permissions', t => {
        t.increments('id').primary();
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.string('page_slug', 100).notNullable();
        t.unique(['user_id', 'page_slug']);
      });
    }
  });

  // Add avatar_url to internal_chats (group photo)
  const hasChatAvatar = await db.schema.hasColumn('internal_chats', 'avatar_url');
  if (!hasChatAvatar) await db.schema.table('internal_chats', t => { t.string('avatar_url', 500).nullable(); });

  // internal_messages extra columns
  const [hasMsgReplyTo, hasMsgEditedAt, hasMsgDeletedAt, hasMsgForwardedFrom] = await Promise.all([
    db.schema.hasColumn('internal_messages', 'reply_to_id'),
    db.schema.hasColumn('internal_messages', 'edited_at'),
    db.schema.hasColumn('internal_messages', 'deleted_at'),
    db.schema.hasColumn('internal_messages', 'forwarded_from_id'),
  ]);
  if (!hasMsgReplyTo) await db.schema.table('internal_messages', t => { t.integer('reply_to_id').unsigned().nullable().references('id').inTable('internal_messages').onDelete('SET NULL'); });
  if (!hasMsgEditedAt) await db.schema.table('internal_messages', t => { t.timestamp('edited_at').nullable(); });
  if (!hasMsgDeletedAt) await db.schema.table('internal_messages', t => { t.timestamp('deleted_at').nullable(); });
  if (!hasMsgForwardedFrom) await db.schema.table('internal_messages', t => { t.integer('forwarded_from_id').nullable(); });

  // internal_message_reactions
  await db.schema.hasTable('internal_message_reactions').then(async exists => {
    if (!exists) {
      await db.schema.createTable('internal_message_reactions', t => {
        t.increments('id').primary();
        t.integer('message_id').unsigned().notNullable().references('id').inTable('internal_messages').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.string('emoji', 10).notNullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
        t.unique(['message_id', 'user_id', 'emoji']);
      });
    }
  });

  // is_pinned on internal_chat_members
  const hasChatPin = await db.schema.hasColumn('internal_chat_members', 'is_pinned');
  if (!hasChatPin) await db.schema.table('internal_chat_members', t => { t.boolean('is_pinned').notNullable().defaultTo(false); });

  const hasProjectDesc = await db.schema.hasColumn('projects', 'description');
  if (!hasProjectDesc) {
    await db.schema.table('projects', (t) => { t.text('description').nullable(); });
  }
  // Adhoc flag: a one-off project; otherwise behaves exactly like a normal project
  if (!(await db.schema.hasColumn('projects', 'is_adhoc'))) {
    await db.schema.table('projects', (t) => { t.boolean('is_adhoc').notNullable().defaultTo(false); });
  }

  await db.schema.hasTable('task_share_tokens').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('task_share_tokens', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.string('token', 64).notNullable().unique();
        t.timestamps(true, true);
      });
    }
  });

  await db.schema.hasTable('task_comments').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('task_comments', (t) => {
        t.increments('id').primary();
        t.integer('task_id').unsigned().notNullable().references('id').inTable('tasks').onDelete('CASCADE');
        t.integer('parent_id').unsigned().nullable().references('id').inTable('task_comments').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.text('comment').notNullable();
        t.timestamp('created_at').defaultTo(db.fn.now());
        t.timestamp('updated_at').nullable();
      });
    }
  });

  await db.schema.hasTable('recurring_task_overrides').then(async (exists) => {
    if (!exists) {
      await db.schema.createTable('recurring_task_overrides', (t) => {
        t.increments('id').primary();
        t.integer('recurring_task_id').unsigned().notNullable().references('id').inTable('recurring_tasks').onDelete('CASCADE');
        t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        t.string('date', 10).notNullable(); // YYYY-MM-DD
        t.float('custom_start_hour').notNullable();
        t.unique(['recurring_task_id', 'user_id', 'date']);
      });
    }
  });

  // Fix XLR8 tasks where initial manager approval didn't trigger advanceToStage
  // (old manager-approve route just set status='todo' but left xlr8_status='pending_approval')
  const stuckAfterInitialApproval = await db('tasks as t')
    .whereNotNull('t.ticket_type_id')
    .where('t.xlr8_status', 'pending_approval')
    .whereNot('t.status', 'pending_approval') // status was changed (approved/rejected) but xlr8_status wasn't
    .whereNot('t.status', 'draft')            // ignore rejected ones
    .select('t.id', 't.xlr8_stage_idx', 't.ticket_type_id');
  for (const t of stuckAfterInitialApproval) {
    const ticketType = await db('xlr8_ticket_types').where({ id: t.ticket_type_id }).first();
    if (!ticketType) continue;
    const pj2 = (v: any, fb: any) => { try { return v ? (typeof v === 'string' ? JSON.parse(v) : v) : fb; } catch { return fb; } };
    const stages: any[] = pj2(ticketType.stages, []);
    // Find first non-skipped stage
    const skippedIdxs = new Set((await db('task_assignees').where({ task_id: t.id, skipped: 1 }).pluck('stage_idx')).map(Number));
    let firstIdx = t.xlr8_stage_idx ?? 0;
    while (firstIdx < stages.length && skippedIdxs.has(firstIdx)) firstIdx++;
    if (firstIdx >= stages.length) continue;
    const stageType = (s: any) => s?.type === 'manager' ? 'manager' : s?.type === 'admin' ? 'admin' : 'employee';
    const nextStage = stages[firstIdx];
    const sType = stageType(nextStage);
    const assigneeRow = await db('task_assignees').where({ task_id: t.id, stage_idx: firstIdx }).whereNotNull('user_id').first();
    const assigneeId = assigneeRow?.user_id ?? null;
    const newXlr8Status = sType === 'manager' ? 'pending_manager' : sType === 'admin' ? 'pending_admin' : (assigneeId ? 'pending_assignee' : 'pending_assignee');
    await db('tasks').where({ id: t.id }).update({ xlr8_stage_idx: firstIdx, xlr8_status: newXlr8Status, xlr8_assignee_id: assigneeId, status: 'todo' });
  }

  // Tickets parked on a skipped stage are moved forward by repairSkippedStageTickets (routes/xlr8.ts) at startup

  // Fix tasks stuck in pending_assignee after a manager/admin rejection
  // (old code set pending_assignee; new code sets in_progress so employee sees rejection banner)
  const staleTasks = await db('tasks as t')
    .whereNotNull('t.ticket_type_id')
    .where('t.xlr8_status', 'pending_assignee')
    .whereExists(function () {
      this.from('xlr8_ticket_log as l')
        .whereRaw('l.task_id = t.id')
        .whereIn('l.action', ['manager_declined', 'admin_declined'])
        .whereNotExists(function () {
          // No progress log after the decline (would mean the decline is stale)
          this.from('xlr8_ticket_log as l2')
            .whereRaw('l2.task_id = t.id')
            .whereIn('l2.action', ['employee_accepted', 'manager_approved', 'admin_approved', 'next_stage'])
            .whereRaw('l2.created_at > l.created_at');
        });
    })
    .select('t.id', 't.xlr8_stage_idx', 't.xlr8_assignee_id');
  for (const t of staleTasks) {
    await db('tasks').where({ id: t.id }).update({ xlr8_status: 'in_progress', status: 'in_progress', xlr8_assignee_id: t.xlr8_assignee_id });
    if (t.xlr8_assignee_id) {
      // Update existing row (may have null user_id placeholder) or insert
      const updated = await db('task_assignees')
        .where({ task_id: t.id, stage_idx: t.xlr8_stage_idx })
        .where(function (this: any) { this.where('user_id', t.xlr8_assignee_id).orWhereNull('user_id'); })
        .update({ user_id: t.xlr8_assignee_id, acceptance_status: 'accepted' });
      if (!updated) {
        await db('task_assignees').insert({ task_id: t.id, user_id: t.xlr8_assignee_id, stage_idx: t.xlr8_stage_idx, assignee_role: 'employee', acceptance_status: 'accepted' }).catch(() => {});
      }
    }
  }

  // Sessions remember which stage they were for, so a person on two stages doesn't get one stage's time on the other
  if (!(await db.schema.hasColumn('task_sessions', 'stage_idx'))) {
    await db.schema.table('task_sessions', (t) => { t.integer('stage_idx').nullable(); });
    // Old sessions: the person's latest stage that the ticket had reached (best guess)
    const old = await db('task_sessions as ts').join('tasks as t', 't.id', 'ts.task_id').whereNotNull('t.ticket_type_id')
      .select('ts.id', 'ts.task_id', 'ts.user_id', 't.xlr8_stage_idx');
    for (const s of old) {
      const stages = (await db('task_assignees').where({ task_id: s.task_id, user_id: s.user_id }).whereNotNull('stage_idx').pluck('stage_idx')).map(Number).sort((a: number, b: number) => a - b);
      if (!stages.length) continue;
      const reached = stages.filter((i: number) => i <= (s.xlr8_stage_idx ?? 0));
      await db('task_sessions').where({ id: s.id }).update({ stage_idx: reached.length ? reached[reached.length - 1] : stages[0] });
    }
  }

  // Someone on two stages of a ticket who accepted one has accepted the ticket: accept their other stages too
  const halfAccepted = await db('task_assignees as ta')
    .join('tasks as t', 't.id', 'ta.task_id')
    .whereNotIn('t.status', ['completed', 'draft'])
    .where('ta.assignee_role', 'employee').whereNotNull('ta.user_id')
    .where((q: any) => q.whereNull('ta.skipped').orWhere('ta.skipped', 0))
    .where((q: any) => q.whereNull('ta.acceptance_status').orWhere('ta.acceptance_status', 'pending'))
    .whereExists(function (this: any) {
      this.from('task_assignees as o').whereRaw('o.task_id = ta.task_id AND o.user_id = ta.user_id').where('o.acceptance_status', 'accepted').where('o.assignee_role', 'employee');
    })
    .select('ta.id');
  if (halfAccepted.length) await db('task_assignees').whereIn('id', halfAccepted.map((r: any) => r.id)).update({ acceptance_status: 'accepted' });

  // Stale accept prompts: the creator's own stages, and stages the ticket already passed or finished
  const stalePrompts = await db('task_assignees as ta').join('tasks as t', 't.id', 'ta.task_id')
    .whereNotNull('t.ticket_type_id').where((q: any) => q.whereNull('ta.acceptance_status').orWhere('ta.acceptance_status', 'pending'))
    .where((q: any) => q.whereRaw('ta.user_id = t.created_by').orWhereRaw('ta.stage_idx < COALESCE(t.xlr8_stage_idx, 0)').orWhere('t.xlr8_status', 'completed'))
    .select('ta.id');
  if (stalePrompts.length) await db('task_assignees').whereIn('id', stalePrompts.map((r: any) => r.id)).update({ acceptance_status: 'accepted' });

  // Repair tickets stuck on "awaiting acceptance" although the current-stage assignee already accepted
  const stuck = await db('tasks as t')
    .join('task_assignees as ta', function (this: any) { this.on('ta.task_id', 't.id').andOn('ta.stage_idx', 't.xlr8_stage_idx'); })
    .where('t.xlr8_status', 'pending_assignee')
    .where('ta.acceptance_status', 'accepted')
    .whereNotNull('ta.user_id')
    .where((q: any) => q.whereNull('ta.skipped').orWhere('ta.skipped', 0))
    .select('t.id', 'ta.user_id');
  for (const r of stuck) {
    // Only when nobody else on this or later stages still has to accept (same rule as waitingOn in routes/xlr8.ts)
    const idx = (await db('tasks').where({ id: r.id }).select('xlr8_stage_idx').first())?.xlr8_stage_idx ?? 0;
    const waiting = await db('task_assignees as ta').join('users as u', 'u.id', 'ta.user_id')
      .where('ta.task_id', r.id).where('ta.stage_idx', '>=', idx).where('ta.assignee_role', 'employee').whereNot('u.role', 'admin')
      .where((q: any) => q.whereNull('ta.skipped').orWhere('ta.skipped', 0))
      .where((q: any) => q.whereNull('ta.acceptance_status').orWhereNotIn('ta.acceptance_status', ['accepted', 'pre_pending']))
      .first();
    if (waiting) continue;
    await db('tasks').where({ id: r.id, xlr8_status: 'pending_assignee' })
      .update({ xlr8_status: 'in_progress', status: 'in_progress', xlr8_assignee_id: r.user_id, assigned_to: r.user_id });
  }
}

async function seedAdmin(): Promise<void> {
  // Seed default employee categories (always, in all environments)
  const defaultCategories = [
    'Web Developer', 'UI/UX Designer', 'Social Media Manager',
    'Ads Specialist', 'Sales Executive', 'SEO Specialist', 'Graphic Designer',
  ];
  for (const name of defaultCategories) {
    const exists = await db('employee_categories').where({ name }).first();
    if (!exists) await db('employee_categories').insert({ name });
  }

  // In production, create the first admin from env vars if no users exist yet
  if (process.env.NODE_ENV === 'production') {
    const anyUser = await db('users').first();
    if (!anyUser && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 10);
      await db('users').insert({
        name: process.env.ADMIN_NAME || 'Admin',
        email: process.env.ADMIN_EMAIL,
        password_hash: hash,
        role: 'admin',
        avatar_color: '#6366f1',
        must_change_password: true,
      });
      console.log(`Production admin created: ${process.env.ADMIN_EMAIL}`);
    }
    return;
  }

  // Only seed demo users if the table is completely empty (first run only)
  const anyUser = await db('users').first();
  if (anyUser) return;

  // Demo accounts get random passwords. They are written to a private file (mode 600, git-ignored), never to the log.
  const demoUsers = [
    { name: 'Admin User', email: 'admin@agency.com', role: 'admin', avatar_color: '#E8424A' },
    { name: 'Sara Manager', email: 'manager@agency.com', role: 'manager', avatar_color: '#F47326' },
    { name: 'Alex Employee', email: 'employee@agency.com', role: 'employee', avatar_color: '#4A90E2' },
    { name: 'Client Corp', email: 'client@agency.com', role: 'client', avatar_color: '#4caf7d' },
  ];
  // Written only when a private path is configured. Nothing is written into the project by default.
  const credFile = process.env.DEMO_CREDENTIALS_FILE;
  const lines: string[] = [];
  for (const u of demoUsers) {
    const password = crypto.randomBytes(18).toString('base64url');
    lines.push(`${u.email} ${password}`);
    await db('users').insert({
      name: u.name, email: u.email,
      password_hash: await bcrypt.hash(password, 10), role: u.role, avatar_color: u.avatar_color, must_change_password: true,
    });
  }
  if (credFile) {
    fs.writeFileSync(credFile, lines.join('\n') + '\n', { mode: 0o600 });
    fs.chmodSync(credFile, 0o600);
    console.log('Demo users created. Their initial passwords are in the file set by DEMO_CREDENTIALS_FILE (not logged).');
  } else {
    console.log('Demo users created without a credentials file. Set DEMO_CREDENTIALS_FILE to receive their initial passwords.');
  }
}

// ── Transactions and post-commit work ──
// SQLite runs on one connection: a query on the global connection while a transaction is open waits for that
// transaction, which is waiting on the caller, so it hangs. Work that must not run inside a transaction (sending
// notifications, scheduling) is queued here and run only after a successful commit. A rolled-back transaction
// sends nothing.
type PostCommitJob = () => Promise<unknown>;
const postCommitScope = new AsyncLocalStorage<PostCommitJob[]>();

export function isInTransaction(conn: unknown): boolean {
  return !!(conn as any)?.isTransaction;
}

// Runs fn in a transaction. If conn is already a transaction, fn joins it and the outer caller commits.
export async function inTransaction<T>(conn: Knex | Knex.Transaction, fn: (trx: Knex.Transaction) => Promise<T>): Promise<T> {
  if (isInTransaction(conn)) return fn(conn as Knex.Transaction);
  const jobs: PostCommitJob[] = [];
  const result = await postCommitScope.run(jobs, () => (conn as Knex).transaction(fn));
  for (const job of jobs) {
    try { await job(); } catch (err) { console.error('[post-commit] step failed', err); }
  }
  return result;
}

// Queues work for after the current transaction commits. Outside a transaction it runs now.
export async function onCommit(job: PostCommitJob): Promise<void> {
  const jobs = postCommitScope.getStore();
  if (jobs) jobs.push(job);
  else await job();
}

// Never written to the change log
const HIDDEN = new Set(['password_hash', 'token_version', 'updated_at', 'created_at', 'last_login_at']);
const clean = (row: any) => Object.fromEntries(Object.entries(row ?? {}).filter(([k]) => !HIDDEN.has(k)));
/** Record a create, a change (only the fields that changed, old → new) or a deletion (call BEFORE deleting: keeps a full copy). */
export async function audit(kind: 'project' | 'user', action: 'create' | 'update' | 'delete', row: any, actor: { id: number; name?: string }, extra: Record<string, unknown> = {}, before?: any) {
  try {
    let details: any = action === 'update' ? {} : clean(row);
    if (action === 'update') {
      for (const [k, v] of Object.entries(clean(row))) if (String(v ?? '') !== String(clean(before)[k] ?? '')) details[k] = { from: clean(before)[k] ?? null, to: v ?? null };
      if (!Object.keys(details).length && !Object.keys(extra).length) return;   // saved with no changes
    }
    await getDB()('audit_log').insert({ kind, action, record_id: Number(row.id), name: String(row.name ?? '').slice(0, 255), actor_id: actor.id, actor_name: actor.name ?? null, details: JSON.stringify({ ...details, ...extra }) });
    console.log(`[audit] ${actor.name ?? actor.id} ${action}d ${kind} #${row.id} "${row.name}"`);
  } catch (e: any) {
    // A failed log must never be silent for a deletion (the caller stops); for create/update the change itself already happened
    if (action === 'delete') throw e;
    console.error(`[audit] could not record ${action} of ${kind} #${row?.id}: ${e?.message ?? e}`);
  }
}
/** Deleting needs the exact name typed in (case and outer spaces ignored). */
export const nameConfirmed = (typed: unknown, name: unknown) => String(typed ?? '').trim().toLowerCase() === String(name ?? '').trim().toLowerCase() && String(name ?? '').trim() !== '';

export async function createNotification(userId: number, message: string, type = 'info', projectId?: number | null): Promise<void> {
  // A notification must never fail the action that triggered it
  const send = async () => {
    try { await db('notifications').insert({ user_id: userId, message, type, ...(projectId ? { project_id: projectId } : {}) }); }
    catch (err) { console.error('[notify] failed for user', userId, err); }
  };
  await onCommit(send);
}

// Returns false if the recipient has disabled this pref key for any client in the project
export async function isNotifEnabled(
  recipientId: number,
  projectId: number,
  prefKey: 'approvals' | 'responses' | 'comments'
): Promise<boolean> {
  const project = await db('projects').where({ id: projectId }).select('client_company_id').first();
  const clients = project?.client_company_id
    ? await db('users').where({ role: 'client', client_company_id: project.client_company_id }).select('id as client_user_id')
    : await db('project_members as pm').join('users as u', 'pm.user_id', 'u.id')
        .where('pm.project_id', projectId).where('u.role', 'client').select('u.id as client_user_id');

  for (const c of clients) {
    const pref = await db('notification_preferences')
      .where({ user_id: recipientId, client_user_id: c.client_user_id, pref_key: prefKey })
      .first();
    if (pref && !pref.enabled) return false;
  }
  return true;
}

// One-time move of the old flat report rows into the campaign hierarchy, so Campaigns is the single source.
// Each old row becomes a campaign (LinkedIn: a campaign inside an "Imported campaigns" group) with one undated metric entry.
async function migrateLegacyAdsCampaigns(db: Knex): Promise<void> {
  const rows = await db('ads_manual_data').where((q) => q.where('campaigns_migrated', false).orWhereNull('campaigns_migrated'));
  for (const row of rows) {
    let cm: any = null;
    try { cm = row.campaigns_manual ? JSON.parse(row.campaigns_manual) : null; } catch { cm = null; }
    await db.transaction(async (trx) => {
      // Claim the row first so a second server process starting at the same time skips it
      const claimed = await trx('ads_manual_data').where({ id: row.id }).where((q) => q.where('campaigns_migrated', false).orWhereNull('campaigns_migrated')).update({ campaigns_migrated: true });
      if (!claimed) return;
      if (cm && typeof cm === 'object' && !Array.isArray(cm)) {
        for (const platform of ['google', 'meta', 'linkedin']) {
          const list = (cm[platform]?.campaigns || []).filter((c: any) => c && Object.values(c).some((v) => String(v ?? '').trim()));
          if (!list.length) continue;
          let parent_id: number | null = null;
          if (platform === 'linkedin') {
            const [gid] = await trx('ad_entities').insert({ client_id: row.client_id, platform, level: 1, name: 'Imported campaigns', status: 'active', notes: 'Created automatically from the previous report format' });
            parent_id = typeof gid === 'object' ? (gid as any).id : gid;
          }
          for (const c of list) {
            const [eid] = await trx('ad_entities').insert({ client_id: row.client_id, platform, level: platform === 'linkedin' ? 2 : 1, parent_id, name: String(c.name || '').trim() || 'Untitled campaign', status: 'active' });
            const num = (v: any) => { const n = Number(v); return v === '' || v == null || !Number.isFinite(n) ? null : n; };
            const m = { reach: num(c.reach), impressions: num(c.impressions), clicks: num(c.clicks), leads: num(c.leads), cost: num(c.cost), cost_per_lead: num(c.cost_per_lead) };
            if (Object.values(m).some((v) => v != null)) await trx('ad_entity_metrics').insert({ entity_id: typeof eid === 'object' ? (eid as any).id : eid, period_start: null, period_end: null, source: 'imported', ...m });
          }
        }
      }
    });
  }
}

// SQLite returns stored Dates as epoch ms; MySQL (dateStrings) returns 'YYYY-MM-DD HH:MM:SS' in the server's local time, as mysql2 wrote it.
export function toMs(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return new Date(v as any).getTime();
}

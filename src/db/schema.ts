import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { EnhancementPrompt } from '../image-prompter/image-prompter.schema';
import type {
  Decider,
  EnhancementSummary,
  GateRecord,
  RunOutcome,
} from '../agent/enhancement.types';

/**
 * Structural copy of the assessment scores. Kept local so drizzle-kit can load
 * this file without pulling in LangChain; the compiler still catches drift at
 * the point where an assessment is written.
 */
type AssessmentScores = {
  lighting: number;
  sharpness: number;
  composition: number;
  background: number;
  color: number;
  overall: number;
};

/** One row per image the quality agent looked at, successful or not. */
export const imageAssessments = pgTable(
  'image_assessments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Clerk `sub` of the caller. */
    userId: text('user_id').notNull(),
    source: text('source').$type<'url' | 'upload'>().notNull(),
    /** Where the image came from, or the CDN url it was stored at. */
    imageUrl: text('image_url'),
    fileName: text('file_name'),
    mimeType: text('mime_type'),
    byteSize: integer('byte_size'),

    status: text('status').$type<'completed' | 'failed'>().notNull(),
    /** Whose calls the gate and QA acted on. Runs before the switch were Gemini's. */
    decider: text('decider').$type<Decider>().notNull().default('gemini'),
    /** The gate's ENHANCE/KEEP call, with Gemini's shadow call on a Jev run. */
    gate: jsonb('gate').$type<GateRecord>(),
    label: text('label').$type<'ENHANCE' | 'KEEP'>(),
    requiresEnhancement: boolean('requires_enhancement'),
    needsReview: boolean('needs_review'),
    confidence: real('confidence'),
    scores: jsonb('scores').$type<AssessmentScores>(),
    issues: jsonb('issues').$type<string[]>(),
    reason: text('reason'),

    model: text('model'),
    latencyMs: integer('latency_ms'),
    errorMessage: text('error_message'),
    enhancementPrompt: jsonb('enhancement_prompt').$type<EnhancementPrompt>(),

    /** Second pass: every candidate, its QA verdict and the final check. */
    enhancement: jsonb('enhancement').$type<EnhancementSummary>(),
    outcome: text('outcome').$type<RunOutcome>(),
    outcomeReason: text('outcome_reason'),
    publishedImageUrl: text('published_image_url'),

    /** Ground truth for the confusion matrix, set by a person after the run. */
    humanLabel: text('human_label').$type<'ENHANCE' | 'KEEP'>(),
    humanLabeledAt: timestamp('human_labeled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('image_assessments_user_created_idx').on(
      table.userId,
      table.createdAt,
    ),
  ],
);

export type ImageAssessmentRow = typeof imageAssessments.$inferSelect;
export type NewImageAssessment = typeof imageAssessments.$inferInsert;

/** Events precede the final assessment row, so run_id is intentionally not a foreign key. */
export const pipelineEvents = pgTable(
  'pipeline_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id').notNull(),
    userId: text('user_id').notNull(),
    hopId: uuid('hop_id').notNull(),
    step: text('step').notNull(),
    status: text('status')
      .$type<'started' | 'completed' | 'failed'>()
      .notNull(),
    latencyMs: integer('latency_ms'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('pipeline_events_user_run_created_idx').on(
      table.userId,
      table.runId,
      table.createdAt,
    ),
  ],
);

export type PipelineEventRow = typeof pipelineEvents.$inferSelect;
export type NewPipelineEvent = typeof pipelineEvents.$inferInsert;

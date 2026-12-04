ALTER TABLE "image_assessments" ADD COLUMN "decider" text DEFAULT 'gemini' NOT NULL;--> statement-breakpoint
ALTER TABLE "image_assessments" ADD COLUMN "gate" jsonb;
ALTER TABLE "site_sandboxes" ADD COLUMN "failure_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "site_sandboxes" ADD COLUMN "last_failed_at" timestamp;
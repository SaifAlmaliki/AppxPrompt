CREATE TABLE "site_rate_limits" (
	"project_id" uuid NOT NULL,
	"bucket" text NOT NULL,
	"subject" text NOT NULL,
	"window_start" timestamp NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "site_rate_limits_project_id_bucket_subject_pk" PRIMARY KEY("project_id","bucket","subject")
);
--> statement-breakpoint
ALTER TABLE "server_route_calls" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD COLUMN "live_files" jsonb;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD COLUMN "upload_files" jsonb;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD COLUMN "env_stale" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD COLUMN "env_fingerprint" text;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD COLUMN "redeploy_day" date;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD COLUMN "redeploy_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "site_sandboxes" ADD COLUMN "credentials_fingerprint" text;--> statement-breakpoint
ALTER TABLE "site_rate_limits" ADD CONSTRAINT "site_rate_limits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_rate_limits_project_id_window_start_idx" ON "site_rate_limits" USING btree ("project_id","window_start");
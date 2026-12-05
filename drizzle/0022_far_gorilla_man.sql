CREATE TABLE "site_files" (
	"project_id" uuid NOT NULL,
	"path" text NOT NULL,
	"content" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "site_files_project_id_path_pk" PRIMARY KEY("project_id","path")
);
--> statement-breakpoint
CREATE TABLE "site_preview_usage" (
	"user_id" integer NOT NULL,
	"day" text NOT NULL,
	"usage_ms" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "site_preview_usage_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "site_sandboxes" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"sandbox_id" text,
	"domain" text,
	"starting_until" timestamp,
	"session_started_at" timestamp,
	"deadline_at" timestamp,
	"usage_day" text,
	"usage_ms" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "site_files" ADD CONSTRAINT "site_files_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_preview_usage" ADD CONSTRAINT "site_preview_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_sandboxes" ADD CONSTRAINT "site_sandboxes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_sandboxes" ADD CONSTRAINT "site_sandboxes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_sandboxes_deadline_at_idx" ON "site_sandboxes" USING btree ("deadline_at");
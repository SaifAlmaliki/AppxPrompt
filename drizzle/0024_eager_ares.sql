CREATE TABLE "site_builds" (
	"build_id" uuid PRIMARY KEY NOT NULL,
	"gate_rounds" integer DEFAULT 0 NOT NULL,
	"gate_passed" boolean DEFAULT false NOT NULL,
	"gate_step" text,
	"gate_failure" jsonb,
	"vm_waits" integer DEFAULT 0 NOT NULL,
	"vm_unavailable" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_pages" (
	"project_id" uuid NOT NULL,
	"page_id" text NOT NULL,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"access" text NOT NULL,
	"status" "screen_status" DEFAULT 'pending' NOT NULL,
	"stage" text DEFAULT 'write' NOT NULL,
	"fix_rounds" integer DEFAULT 0 NOT NULL,
	"review_notes" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "site_pages_project_id_page_id_pk" PRIMARY KEY("project_id","page_id")
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "site_plan" jsonb;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "title_by_owner" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "site_preview_usage" ADD COLUMN "build_usage_ms" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "site_sandboxes" ADD COLUMN "build_usage_day" text;--> statement-breakpoint
ALTER TABLE "site_sandboxes" ADD COLUMN "build_usage_ms" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "site_sandboxes" ADD COLUMN "charged_to" text DEFAULT 'preview' NOT NULL;--> statement-breakpoint
ALTER TABLE "site_builds" ADD CONSTRAINT "site_builds_build_id_builds_id_fk" FOREIGN KEY ("build_id") REFERENCES "public"."builds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_pages" ADD CONSTRAINT "site_pages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
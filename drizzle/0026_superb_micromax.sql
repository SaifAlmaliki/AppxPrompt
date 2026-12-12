CREATE TYPE "public"."site_publish_status" AS ENUM('idle', 'deploying', 'ready', 'failed', 'suspended');--> statement-breakpoint
CREATE TABLE "released_site_names" (
	"name" text PRIMARY KEY NOT NULL,
	"user_id" integer,
	"released_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_publish_usage" (
	"user_id" integer NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "site_publish_usage_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "site_publishes" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"vercel_project_id" text,
	"name" text,
	"status" "site_publish_status" DEFAULT 'idle' NOT NULL,
	"step" text,
	"gate_step" text,
	"attempt_id" uuid,
	"deployment_id" text,
	"live_url" text,
	"error" text,
	"error_output" text,
	"badge" boolean DEFAULT true NOT NULL,
	"custom_domain" text,
	"custom_domain_status" text,
	"started_at" timestamp,
	"checked_at" timestamp,
	"published_at" timestamp,
	"suspended_at" timestamp,
	"suspended_by" integer,
	"suspended_reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "released_site_names" ADD CONSTRAINT "released_site_names_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_publish_usage" ADD CONSTRAINT "site_publish_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD CONSTRAINT "site_publishes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD CONSTRAINT "site_publishes_suspended_by_users_id_fk" FOREIGN KEY ("suspended_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "site_publishes_name_idx" ON "site_publishes" USING btree ("name");
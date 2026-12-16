ALTER TABLE "site_publishes" ADD COLUMN "pending_domain" text;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD COLUMN "pending_domain_status" text;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD COLUMN "files_fingerprint" text;--> statement-breakpoint
CREATE UNIQUE INDEX "site_publishes_custom_domain_idx" ON "site_publishes" USING btree (lower(custom_domain)) WHERE custom_domain is not null and custom_domain_status <> 'verifying-ownership';--> statement-breakpoint
CREATE UNIQUE INDEX "site_publishes_pending_domain_idx" ON "site_publishes" USING btree (lower(pending_domain)) WHERE pending_domain is not null and pending_domain_status <> 'verifying-ownership';
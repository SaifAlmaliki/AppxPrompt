ALTER TABLE "site_publishes" ADD COLUMN "pending_domain" text;--> statement-breakpoint
ALTER TABLE "site_publishes" ADD COLUMN "files_fingerprint" text;--> statement-breakpoint
CREATE UNIQUE INDEX "site_publishes_custom_domain_idx" ON "site_publishes" USING btree (lower(custom_domain)) WHERE custom_domain is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "site_publishes_pending_domain_idx" ON "site_publishes" USING btree (lower(pending_domain)) WHERE pending_domain is not null;
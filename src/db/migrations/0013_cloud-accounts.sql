CREATE TABLE "core_platform"."cloud_account_apps" (
	"account_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_account_apps_pk" PRIMARY KEY("account_id","app_id")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."cloud_account_checks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"outcome" text NOT NULL,
	"reached_account" text,
	"reason" text,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"duration_ms" integer NOT NULL,
	"checked_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_account_checks_trigger_allowed" CHECK ("core_platform"."cloud_account_checks"."trigger" in ('connect', 'test', 'scheduled', 'use')),
	CONSTRAINT "cloud_account_checks_outcome_allowed" CHECK ("core_platform"."cloud_account_checks"."outcome" in ('ok', 'ok_with_warnings', 'refused', 'unreachable', 'wrong_account')),
	CONSTRAINT "cloud_account_checks_reason_length" CHECK ("core_platform"."cloud_account_checks"."reason" is null or (char_length("core_platform"."cloud_account_checks"."reason") between 0 and 500)),
	CONSTRAINT "cloud_account_checks_warnings_array" CHECK (jsonb_typeof("core_platform"."cloud_account_checks"."warnings") = 'array' and jsonb_array_length("core_platform"."cloud_account_checks"."warnings") <= 200),
	CONSTRAINT "cloud_account_checks_duration_valid" CHECK ("core_platform"."cloud_account_checks"."duration_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."cloud_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"account_id" uuid,
	"provider" text NOT NULL,
	"name" text NOT NULL,
	"expected_external_id" text,
	"scope" text NOT NULL,
	"app_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"default_region" text,
	"allowed_regions" text[] DEFAULT '{}'::text[] NOT NULL,
	"role_external_id" text NOT NULL,
	"template_modules" text[] DEFAULT '{}'::text[] NOT NULL,
	"role_ref" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_error" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_connections_role_external_id_unique" UNIQUE("role_external_id"),
	CONSTRAINT "cloud_connections_provider_allowed" CHECK ("core_platform"."cloud_connections"."provider" in ('aws', 'azure', 'gcp')),
	CONSTRAINT "cloud_connections_scope_allowed" CHECK ("core_platform"."cloud_connections"."scope" in ('org', 'apps')),
	CONSTRAINT "cloud_connections_status_allowed" CHECK ("core_platform"."cloud_connections"."status" in ('pending', 'completed', 'cancelled')),
	CONSTRAINT "cloud_connections_name_valid" CHECK (char_length(btrim("core_platform"."cloud_connections"."name")) between 1 and 200 and "core_platform"."cloud_connections"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "cloud_connections_expected_valid" CHECK ("core_platform"."cloud_connections"."expected_external_id" is null or char_length("core_platform"."cloud_connections"."expected_external_id") between 1 and 256),
	CONSTRAINT "cloud_connections_external_id_valid" CHECK ("core_platform"."cloud_connections"."role_external_id" ~ '^avrik-[a-z2-7]{26}$'),
	CONSTRAINT "cloud_connections_role_ref_length" CHECK ("core_platform"."cloud_connections"."role_ref" is null or (char_length("core_platform"."cloud_connections"."role_ref") between 0 and 2048)),
	CONSTRAINT "cloud_connections_default_region_valid" CHECK ("core_platform"."cloud_connections"."default_region" is null or "core_platform"."cloud_connections"."default_region" ~ '^[a-z]{2}(-[a-z]+)+-[0-9]$'),
	CONSTRAINT "cloud_connections_allowed_regions_valid" CHECK (coalesce(array_length("core_platform"."cloud_connections"."allowed_regions", 1), 0) <= 30),
	CONSTRAINT "cloud_connections_completed_pair" CHECK (("core_platform"."cloud_connections"."status" = 'completed') = ("core_platform"."cloud_connections"."completed_at" is not null and "core_platform"."cloud_connections"."role_ref" is not null and "core_platform"."cloud_connections"."account_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "scope" text DEFAULT 'org' NOT NULL;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "default_region" text;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "allowed_regions" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "connected_by" uuid;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "connected_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "simulated" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "status_reason" text;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "failing_since" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "last_checked_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "last_check_id" uuid;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "last_used_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "failure_emailed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "recovery_emailed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "disconnected_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD COLUMN "disconnected_by" uuid;
--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "cloud_default_region" text;
--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "cloud_template_modules" text[];
--> statement-breakpoint
-- additive: every row's id is already unique, so (id, org_id) is too
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_id_org_unique" UNIQUE("id","org_id");
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_account_apps" ADD CONSTRAINT "cloud_account_apps_account_same_org_fk" FOREIGN KEY ("account_id","org_id") REFERENCES "core_platform"."cloud_accounts"("id","org_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_account_apps" ADD CONSTRAINT "cloud_account_apps_app_same_org_fk" FOREIGN KEY ("app_id","org_id") REFERENCES "core_platform"."apps"("id","org_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_account_checks" ADD CONSTRAINT "cloud_account_checks_checked_by_users_id_fk" FOREIGN KEY ("checked_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_account_checks" ADD CONSTRAINT "cloud_account_checks_account_same_org_fk" FOREIGN KEY ("account_id","org_id") REFERENCES "core_platform"."cloud_accounts"("id","org_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_connections" ADD CONSTRAINT "cloud_connections_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_connections" ADD CONSTRAINT "cloud_connections_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_connections" ADD CONSTRAINT "cloud_connections_account_same_org_fk" FOREIGN KEY ("account_id","org_id") REFERENCES "core_platform"."cloud_accounts"("id","org_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "cloud_account_apps_org_app_idx" ON "core_platform"."cloud_account_apps" USING btree ("org_id","app_id");
--> statement-breakpoint
CREATE INDEX "cloud_account_checks_account_created_idx" ON "core_platform"."cloud_account_checks" USING btree ("account_id","created_at" DESC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "cloud_connections_org_status_idx" ON "core_platform"."cloud_connections" USING btree ("org_id","status");
--> statement-breakpoint
CREATE INDEX "cloud_connections_account_idx" ON "core_platform"."cloud_connections" USING btree ("account_id");
--> statement-breakpoint
-- additive: applies only to the new connected_by column, which is NULL in every existing row
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_connected_by_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- additive: applies only to the new disconnected_by column, which is NULL in every existing row
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_disconnected_by_users_id_fk" FOREIGN KEY ("disconnected_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- additive: nothing could write cloud accounts before feature 006, so no current rows share a name
CREATE UNIQUE INDEX "cloud_accounts_org_name_unique" ON "core_platform"."cloud_accounts" USING btree ("org_id",lower("name")) WHERE "core_platform"."cloud_accounts"."status" <> 'disconnected';
--> statement-breakpoint
CREATE INDEX "cloud_accounts_org_status_idx" ON "core_platform"."cloud_accounts" USING btree ("org_id","status");
--> statement-breakpoint
CREATE INDEX "cloud_accounts_check_due_idx" ON "core_platform"."cloud_accounts" USING btree ("last_checked_at") WHERE "core_platform"."cloud_accounts"."status" in ('connected', 'error');
--> statement-breakpoint
-- additive: applies only to the new scope column, whose default satisfies it
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_scope_allowed" CHECK ("core_platform"."cloud_accounts"."scope" in ('org', 'apps'));
--> statement-breakpoint
-- additive: applies only to the new default_region column, which is NULL in every existing row
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_default_region_valid" CHECK ("core_platform"."cloud_accounts"."default_region" is null or "core_platform"."cloud_accounts"."default_region" ~ '^[a-z]{2}(-[a-z]+)+-[0-9]$');
--> statement-breakpoint
-- additive: applies only to the new allowed_regions column, which is empty in every existing row
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_allowed_regions_valid" CHECK (coalesce(array_length("core_platform"."cloud_accounts"."allowed_regions", 1), 0) <= 30);
--> statement-breakpoint
-- additive: applies only to the new region columns, which every existing row satisfies
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_default_region_allowed" CHECK ("core_platform"."cloud_accounts"."default_region" is null or cardinality("core_platform"."cloud_accounts"."allowed_regions") = 0 or "core_platform"."cloud_accounts"."default_region" = any("core_platform"."cloud_accounts"."allowed_regions"));
--> statement-breakpoint
-- additive: applies only to the new disconnected columns, which are NULL in every existing row
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_disconnected_pair" CHECK (("core_platform"."cloud_accounts"."disconnected_at" is null) = ("core_platform"."cloud_accounts"."disconnected_by" is null));
--> statement-breakpoint
-- additive: applies only to the new status_reason column, which is NULL in every existing row
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_status_reason_length" CHECK ("core_platform"."cloud_accounts"."status_reason" is null or (char_length("core_platform"."cloud_accounts"."status_reason") between 0 and 500));
--> statement-breakpoint
-- additive: applies only to the new cloud_default_region column, which is NULL in every existing row
ALTER TABLE "core_platform"."orgs" ADD CONSTRAINT "orgs_cloud_default_region_valid" CHECK ("core_platform"."orgs"."cloud_default_region" is null or "core_platform"."orgs"."cloud_default_region" ~ '^[a-z]{2}(-[a-z]+)+-[0-9]$');
--> statement-breakpoint
-- Accounts that belonged to one App before feature 006 keep exactly that App (research R12), in the same migration
-- that adds scope, so no version sees the column with the wrong value. app_id is deprecated: feature 006 writes NULL
-- and reads scope and cloud_account_apps instead.
INSERT INTO "core_platform"."cloud_account_apps" ("account_id", "app_id", "org_id")
  SELECT "id", "app_id", "org_id" FROM "core_platform"."cloud_accounts" WHERE "app_id" IS NOT NULL
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "core_platform"."cloud_accounts" SET "scope" = 'apps' WHERE "app_id" IS NOT NULL;

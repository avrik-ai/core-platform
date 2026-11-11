CREATE TABLE "core_platform"."api_key_rate" (
	"key_id" uuid PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "api_key_rate_count_valid" CHECK ("core_platform"."api_key_rate"."count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."api_key_refusals" (
	"key_id" uuid NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "api_key_refusals_key_id_hour_pk" PRIMARY KEY("key_id","hour"),
	CONSTRAINT "api_key_refusals_count_valid" CHECK ("core_platform"."api_key_refusals"."count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."installation_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"audit_retention_days" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installation_settings_single_row" CHECK ("core_platform"."installation_settings"."id"),
	CONSTRAINT "installation_settings_audit_retention_days_allowed" CHECK ("core_platform"."installation_settings"."audit_retention_days" is null or "core_platform"."installation_settings"."audit_retention_days" in (365, 730, 1095, 2555))
);
--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD COLUMN "replaced_by_id" uuid;--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD COLUMN "expiry_warned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD COLUMN "created_by_type" text;--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD COLUMN "created_by_id" uuid;--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD COLUMN "created_by_label" text;--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "audit_retention_days" integer;--> statement-breakpoint
ALTER TABLE "core_platform"."service_accounts" ADD COLUMN "app_id" uuid;--> statement-breakpoint
ALTER TABLE "core_platform"."api_key_rate" ADD CONSTRAINT "api_key_rate_key_id_api_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "core_platform"."api_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."api_key_refusals" ADD CONSTRAINT "api_key_refusals_key_id_api_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "core_platform"."api_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- additive: applies only to the new app_id column, which is NULL in every existing row
ALTER TABLE "core_platform"."service_accounts" ADD CONSTRAINT "service_accounts_app_same_org_fk" FOREIGN KEY ("app_id","org_id") REFERENCES "core_platform"."apps"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Feature 008 (specs/008-api-keys-audit-packaging/data-model.md). Service account keys could only be made by the CLI
-- and tests before this feature; make any duplicate names among a service account's current keys unique, so the new
-- name rule holds. Expiry isn't backfilled: the expiry check applies only to keys feature 008's code writes.
UPDATE "core_platform"."api_keys" AS k SET "name" = left(k."name", 180) || ' (' || k."key_prefix" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "service_account_id", lower("name") ORDER BY "created_at", "id") AS n
    FROM "core_platform"."api_keys"
    WHERE "service_account_id" IS NOT NULL AND "revoked_at" IS NULL
  ) AS d
  WHERE k."id" = d."id" AND d.n > 1;--> statement-breakpoint
-- additive: duplicate names among current service account keys were made unique just above
CREATE UNIQUE INDEX "api_keys_service_account_name_unique" ON "core_platform"."api_keys" USING btree ("service_account_id",lower("name")) WHERE "core_platform"."api_keys"."service_account_id" is not null and "core_platform"."api_keys"."revoked_at" is null and "core_platform"."api_keys"."replaced_by_id" is null;--> statement-breakpoint
CREATE INDEX "audit_log_org_app_at_idx" ON "core_platform"."audit_log" USING btree ("org_id","app_id","at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "core_platform"."audit_log"."org_id" is not null;--> statement-breakpoint
CREATE INDEX "service_accounts_org_app_idx" ON "core_platform"."service_accounts" USING btree ("org_id","app_id") WHERE "core_platform"."service_accounts"."removed_at" is null;--> statement-breakpoint
-- additive: applies only to keys with the new created_by_type column set, which no existing row has
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_service_account_expiry" CHECK ("core_platform"."api_keys"."service_account_id" is null or "core_platform"."api_keys"."created_by_type" is null or ("core_platform"."api_keys"."expires_at" is not null and "core_platform"."api_keys"."expires_at" <= "core_platform"."api_keys"."created_at" + interval '1 year'));--> statement-breakpoint
-- additive: applies only to the new replaced_by_id column, which is NULL in every existing row
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_replaced_not_self" CHECK ("core_platform"."api_keys"."replaced_by_id" is distinct from "core_platform"."api_keys"."id");--> statement-breakpoint
-- additive: applies only to the new created_by_type column, which is NULL in every existing row
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_created_by_type_allowed" CHECK ("core_platform"."api_keys"."created_by_type" is null or "core_platform"."api_keys"."created_by_type" in ('user', 'service_account', 'system'));--> statement-breakpoint
-- additive: applies only to the new created_by_label column, which is NULL in every existing row
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_created_by_label_length" CHECK ("core_platform"."api_keys"."created_by_label" is null or (char_length("core_platform"."api_keys"."created_by_label") between 0 and 320));--> statement-breakpoint
-- additive: applies only to the new audit_retention_days column, which is NULL in every existing row
ALTER TABLE "core_platform"."orgs" ADD CONSTRAINT "orgs_audit_retention_days_allowed" CHECK ("core_platform"."orgs"."audit_retention_days" is null or "core_platform"."orgs"."audit_retention_days" in (365, 730, 1095, 2555));
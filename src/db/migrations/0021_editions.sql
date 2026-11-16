-- Editions and extension points (feature 012, specs/012-editions-extension-points/data-model.md).
CREATE TABLE "core_platform"."sign_in_requirements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"provider" text NOT NULL,
	"set_by" uuid,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sign_in_requirements_domain_unique" UNIQUE("domain"),
	CONSTRAINT "sign_in_requirements_domain_length" CHECK (char_length("core_platform"."sign_in_requirements"."domain") between 4 and 253),
	CONSTRAINT "sign_in_requirements_domain_valid" CHECK ("core_platform"."sign_in_requirements"."domain" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
	CONSTRAINT "sign_in_requirements_provider_valid" CHECK ("core_platform"."sign_in_requirements"."provider" ~ '^[a-z0-9-]{1,63}$')
);
--> statement-breakpoint
ALTER TABLE "core_platform"."module_registry" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'module' NOT NULL;--> statement-breakpoint
ALTER TABLE "core_platform"."org_members" ADD COLUMN IF NOT EXISTS "managed_by" text;--> statement-breakpoint
ALTER TABLE "core_platform"."teams" ADD COLUMN IF NOT EXISTS "managed_by" text;--> statement-breakpoint
ALTER TABLE "core_platform"."sign_in_requirements" ADD CONSTRAINT "sign_in_requirements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."sign_in_requirements" ADD CONSTRAINT "sign_in_requirements_set_by_users_id_fk" FOREIGN KEY ("set_by") REFERENCES "core_platform"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sign_in_requirements_org_idx" ON "core_platform"."sign_in_requirements" USING btree ("org_id");--> statement-breakpoint
-- additive: the new column defaults to 'module', which every existing row then holds
ALTER TABLE "core_platform"."module_registry" ADD CONSTRAINT "module_registry_kind_allowed" CHECK ("core_platform"."module_registry"."kind" in ('module', 'extension'));--> statement-breakpoint
-- additive: the new column is null in every existing row, which satisfies the check
ALTER TABLE "core_platform"."org_members" ADD CONSTRAINT "org_members_managed_by_valid" CHECK ("core_platform"."org_members"."managed_by" ~ '^[a-z0-9-]{1,63}:[A-Za-z0-9_-]{1,100}$');--> statement-breakpoint
-- additive: the new column is null in every existing row, which satisfies the check
ALTER TABLE "core_platform"."teams" ADD CONSTRAINT "teams_managed_by_valid" CHECK ("core_platform"."teams"."managed_by" ~ '^[a-z0-9-]{1,63}:[A-Za-z0-9_-]{1,100}$');--> statement-breakpoint
-- Feature 012, research R11: enterprise SSO, domain verification and SCIM leave core-platform. Their requirements and
-- managed marks are backfilled into core's own tables first, then the eleven tables are handed over to a neutral
-- schema for the enterprise edition to adopt, with every row, id and key, or dropped when they hold nothing.
-- handover: backfills the new table from org_domains, which still exists here
INSERT INTO "core_platform"."sign_in_requirements" ("id", "org_id", "domain", "provider")
SELECT gen_random_uuid(), "org_id", "domain", 'sso' FROM "core_platform"."org_domains"
WHERE "sso_required" AND "verified_at" IS NOT NULL
ON CONFLICT ("domain") DO NOTHING;--> statement-breakpoint
-- handover: members provisioned by an unrevoked SCIM token are managed by it
UPDATE "core_platform"."org_members" AS m SET "managed_by" = 'scim:' || t."id"::text
FROM "core_platform"."scim_users" AS u
JOIN "core_platform"."scim_tokens" AS t ON t."id"::text = u."connection_id" AND t."revoked_at" IS NULL
WHERE u."user_id" = m."user_id" AND t."org_id" = m."org_id" AND m."managed_by" IS NULL;--> statement-breakpoint
-- handover: teams linked to a SCIM group are managed by its token
UPDATE "core_platform"."teams" AS team SET "managed_by" = 'scim:' || l."scim_token_id"::text
FROM "core_platform"."team_scim_links" AS l
WHERE l."team_id" = team."id" AND team."managed_by" IS NULL;--> statement-breakpoint
-- handover: the guards of SSO connections and domains, which the enterprise edition brings itself
DROP TRIGGER IF EXISTS "sso_providers_check_domains" ON "core_platform"."sso_providers";--> statement-breakpoint
-- handover: as above
DROP TRIGGER IF EXISTS "org_domains_reject_in_use" ON "core_platform"."org_domains";--> statement-breakpoint
-- handover: as above
DROP FUNCTION IF EXISTS "core_platform"."check_sso_provider_domains"();--> statement-breakpoint
-- handover: as above
DROP FUNCTION IF EXISTS "core_platform"."reject_domain_in_use"();--> statement-breakpoint
-- handover: moves the eleven tables when any holds a row, and drops them otherwise. Moving keeps their foreign keys
-- into core_platform and their remaining triggers.
DO $$
DECLARE
  moved text[] := ARRAY['org_domains', 'sso_providers', 'scim_tokens', 'team_scim_links', 'scim_connection_bindings',
    'scim_subjects', 'scim_users', 'scim_groups', 'scim_group_members', 'scim_projection_grants',
    'scim_identity_tombstones'];
  name text;
  rows bigint := 0;
  found bigint;
BEGIN
  FOREACH name IN ARRAY moved LOOP
    EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM core_platform.%I LIMIT 1) AS t', name) INTO found;
    rows := rows + found;
  END LOOP;
  IF rows > 0 THEN
    CREATE SCHEMA IF NOT EXISTS "core_platform_handover";
    FOREACH name IN ARRAY moved LOOP
      EXECUTE format('ALTER TABLE core_platform.%I SET SCHEMA core_platform_handover', name);
    END LOOP;
  ELSE
    FOREACH name IN ARRAY moved LOOP
      EXECUTE format('DROP TABLE core_platform.%I CASCADE', name);
    END LOOP;
  END IF;
END $$;

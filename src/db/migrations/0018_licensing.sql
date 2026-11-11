CREATE TABLE "core_platform"."installation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installation_singleton_unique" UNIQUE("singleton"),
	CONSTRAINT "installation_singleton_true" CHECK ("core_platform"."installation"."singleton")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."license_notices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"kind" text NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "license_notices_claim_unique" UNIQUE("org_id","module_id","kind","ends_at"),
	CONSTRAINT "license_notices_module_id_valid" CHECK ("core_platform"."license_notices"."module_id" ~ '^[a-z][a-z0-9-]{0,62}$'),
	CONSTRAINT "license_notices_kind_allowed" CHECK ("core_platform"."license_notices"."kind" in ('expiring-30', 'expiring-7', 'expiring-1', 'grace', 'read-only', 'locked'))
);
--> statement-breakpoint
CREATE TABLE "core_platform"."licenses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid,
	"key" text NOT NULL,
	"license_id" text NOT NULL,
	"customer" text NOT NULL,
	"edition" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"claims" jsonb NOT NULL,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "licenses_license_id_length" CHECK (char_length("core_platform"."licenses"."license_id") between 1 and 100),
	CONSTRAINT "licenses_customer_length" CHECK (char_length("core_platform"."licenses"."customer") between 1 and 200),
	CONSTRAINT "licenses_edition_allowed" CHECK ("core_platform"."licenses"."edition" in ('pro', 'enterprise')),
	CONSTRAINT "licenses_claims_object" CHECK (jsonb_typeof("core_platform"."licenses"."claims") = 'object')
);
--> statement-breakpoint
CREATE TABLE "core_platform"."module_seats" (
	"org_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"assigned_by" uuid,
	CONSTRAINT "module_seats_pkey" PRIMARY KEY("org_id","module_id","user_id"),
	CONSTRAINT "module_seats_module_id_valid" CHECK ("core_platform"."module_seats"."module_id" ~ '^[a-z][a-z0-9-]{0,62}$')
);
--> statement-breakpoint
ALTER TABLE "core_platform"."apps" ADD COLUMN "modules_enabled_at" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "core_platform"."entitlements" ADD COLUMN "grace_days" integer;--> statement-breakpoint
ALTER TABLE "core_platform"."entitlements" ADD COLUMN "read_only_days" integer;--> statement-breakpoint
ALTER TABLE "core_platform"."license_notices" ADD CONSTRAINT "license_notices_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."licenses" ADD CONSTRAINT "licenses_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."licenses" ADD CONSTRAINT "licenses_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."module_seats" ADD CONSTRAINT "module_seats_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."module_seats" ADD CONSTRAINT "module_seats_member_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "core_platform"."org_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "licenses_org_unique" ON "core_platform"."licenses" USING btree ("org_id") WHERE "core_platform"."licenses"."org_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "licenses_installation_unique" ON "core_platform"."licenses" USING btree (("org_id" is null)) WHERE "core_platform"."licenses"."org_id" is null;--> statement-breakpoint
-- additive: applies only to the new modules_enabled_at column, which defaults to an empty object
ALTER TABLE "core_platform"."apps" ADD CONSTRAINT "apps_modules_enabled_at_object" CHECK (jsonb_typeof("core_platform"."apps"."modules_enabled_at") = 'object');--> statement-breakpoint
-- additive: applies only to the new grace_days column, which is NULL in every existing row
ALTER TABLE "core_platform"."entitlements" ADD CONSTRAINT "entitlements_grace_days_range" CHECK ("core_platform"."entitlements"."grace_days" is null or "core_platform"."entitlements"."grace_days" between 0 and 365);--> statement-breakpoint
-- additive: applies only to the new read_only_days column, which is NULL in every existing row
ALTER TABLE "core_platform"."entitlements" ADD CONSTRAINT "entitlements_read_only_days_range" CHECK ("core_platform"."entitlements"."read_only_days" is null or "core_platform"."entitlements"."read_only_days" between 0 and 365);--> statement-breakpoint
-- additive: NOT VALID, so existing rows aren't checked; nothing wrote limits before feature 009
ALTER TABLE "core_platform"."entitlements" ADD CONSTRAINT "entitlements_limits_shape" CHECK (("core_platform"."entitlements"."limits" - 'seats' - 'apps') = '{}'::jsonb and (case when "core_platform"."entitlements"."limits" -> 'seats' is null then true when jsonb_typeof("core_platform"."entitlements"."limits" -> 'seats') <> 'number' then false else ("core_platform"."entitlements"."limits" ->> 'seats')::numeric >= 1 and ("core_platform"."entitlements"."limits" ->> 'seats')::numeric = trunc(("core_platform"."entitlements"."limits" ->> 'seats')::numeric) end) and (case when "core_platform"."entitlements"."limits" -> 'apps' is null then true when jsonb_typeof("core_platform"."entitlements"."limits" -> 'apps') <> 'number' then false else ("core_platform"."entitlements"."limits" ->> 'apps')::numeric >= 1 and ("core_platform"."entitlements"."limits" ->> 'apps')::numeric = trunc(("core_platform"."entitlements"."limits" ->> 'apps')::numeric) end)) NOT VALID;--> statement-breakpoint
-- Feature 009 (specs/009-licensing-paid-modules/data-model.md): the hand-written part of this migration.
-- The installation's identity (research R3): one row, created here, never changed or removed.
INSERT INTO "core_platform"."installation" DEFAULT VALUES;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "core_platform"."installation_unchangeable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The installation row can''t be changed or removed' USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "installation_unchangeable" BEFORE UPDATE OR DELETE ON "core_platform"."installation"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."installation_unchangeable"();--> statement-breakpoint
-- License keys and seats reload the org's authorization snapshot (research R7). An installation key has a null org,
-- which bumps the built-ins and so reloads every org.
CREATE TRIGGER "licenses_bump_authz" AFTER INSERT OR UPDATE OR DELETE ON "core_platform"."licenses"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();--> statement-breakpoint
CREATE TRIGGER "module_seats_bump_authz" AFTER INSERT OR UPDATE OR DELETE ON "core_platform"."module_seats"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."bump_authz_version_for_row"();--> statement-breakpoint
-- additive: backfill of a new column. Modules already on take the App's created_at (research R9).
UPDATE "core_platform"."apps" SET "modules_enabled_at" = (
  SELECT coalesce(jsonb_object_agg(module, to_jsonb(to_char("created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))), '{}'::jsonb)
    FROM jsonb_array_elements_text("enabled_modules") AS module
) WHERE jsonb_typeof("enabled_modules") = 'array';--> statement-breakpoint
-- When each module was turned on in an App (research R9): stamped for modules newly in enabled_modules, kept for
-- modules still in it, and dropped for modules no longer in it. Covers the console, the CLI and seeds alike.
CREATE OR REPLACE FUNCTION "core_platform"."apps_modules_enabled_at"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous jsonb := CASE WHEN TG_OP = 'UPDATE' THEN OLD."modules_enabled_at" ELSE NEW."modules_enabled_at" END;
  stamped jsonb := '{}'::jsonb;
  module text;
BEGIN
  -- Anything but an array is refused by apps_enabled_modules_array; leave it for that check.
  IF jsonb_typeof(NEW."enabled_modules") <> 'array' THEN
    RETURN NEW;
  END IF;
  FOR module IN SELECT jsonb_array_elements_text(NEW."enabled_modules") LOOP
    stamped := stamped || jsonb_build_object(
      module,
      coalesce(previous -> module, to_jsonb(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
    );
  END LOOP;
  NEW."modules_enabled_at" := stamped;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "apps_modules_enabled_at" BEFORE INSERT OR UPDATE OF "enabled_modules" ON "core_platform"."apps"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."apps_modules_enabled_at"();--> statement-breakpoint
CREATE TRIGGER "licenses_set_updated_at" BEFORE UPDATE ON "core_platform"."licenses"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();

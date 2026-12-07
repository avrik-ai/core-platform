-- Single sign-on and SCIM provisioning (docs/identity-providers.md): email domains, connections and SCIM tokens, and
-- the tables @better-auth/scim writes. They stay empty in a console that doesn't use them.
CREATE TABLE "core_platform"."org_domains" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seal" text,
	CONSTRAINT "org_domains_org_domain_unique" UNIQUE("org_id","domain"),
	CONSTRAINT "org_domains_domain_length" CHECK (char_length("core_platform"."org_domains"."domain") between 4 and 253),
	CONSTRAINT "org_domains_domain_valid" CHECK ("core_platform"."org_domains"."domain" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
	CONSTRAINT "org_domains_verification_token_length" CHECK (char_length("core_platform"."org_domains"."verification_token") between 16 and 200)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."scim_connection_bindings" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"connection_key" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"decommissioned_at" timestamp with time zone,
	"decommission_status" text DEFAULT 'active' NOT NULL,
	"decommission_cursor_user_id" text,
	"decommission_reconciled_user_count" integer DEFAULT 0 NOT NULL,
	"decommission_batch_count" integer DEFAULT 0 NOT NULL,
	"decommission_revision" integer DEFAULT 0 NOT NULL,
	"decommission_completed_at" timestamp with time zone,
	"decommission_lease_id" text,
	"decommission_lease_expires_at" timestamp with time zone,
	CONSTRAINT "scim_connection_bindings_connection_key_unique" UNIQUE("connection_key")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."scim_group_members" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"group_id" text NOT NULL,
	"scim_user_id" text NOT NULL,
	"membership_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scim_group_members_membership_key_unique" UNIQUE("membership_key")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."scim_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"display_name" text NOT NULL,
	"display_name_key" text NOT NULL,
	"external_id" text,
	"external_id_key" text,
	"order_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scim_groups_display_name_key_unique" UNIQUE("display_name_key"),
	CONSTRAINT "scim_groups_external_id_key_unique" UNIQUE("external_id_key"),
	CONSTRAINT "scim_groups_order_key_unique" UNIQUE("order_key")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."scim_identity_tombstones" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"external_id" text NOT NULL,
	"external_id_key" text NOT NULL,
	"user_id" uuid NOT NULL,
	"profile" text NOT NULL,
	"deleted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scim_identity_tombstones_external_id_key_unique" UNIQUE("external_id_key")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."scim_projection_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"scim_user_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"source_kind" text NOT NULL,
	"source_id" text NOT NULL,
	"source_value" text,
	"role" text NOT NULL,
	"grant_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scim_projection_grants_grant_key_unique" UNIQUE("grant_key")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."scim_request_counts" (
	"token_id" uuid NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "scim_request_counts_pkey" PRIMARY KEY("token_id","window_start")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."scim_subjects" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"profile_source_id" text,
	"revision" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scim_subjects_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."scim_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seal" text,
	CONSTRAINT "scim_tokens_token_prefix_unique" UNIQUE("token_prefix"),
	CONSTRAINT "scim_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "scim_tokens_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "scim_tokens_name_valid" CHECK (char_length(btrim("core_platform"."scim_tokens"."name")) between 1 and 200 and "core_platform"."scim_tokens"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "scim_tokens_token_prefix_length" CHECK (char_length("core_platform"."scim_tokens"."token_prefix") between 8 and 32),
	CONSTRAINT "scim_tokens_hash_not_token" CHECK (strpos("core_platform"."scim_tokens"."token_hash", "core_platform"."scim_tokens"."token_prefix") = 0)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."scim_users" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"provisioning_domain_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"connection_user_key" text NOT NULL,
	"user_name" text NOT NULL,
	"user_name_key" text NOT NULL,
	"primary_email" text NOT NULL,
	"work_email_value_index" text NOT NULL,
	"email_value_index" text NOT NULL,
	"display_name" text NOT NULL,
	"formatted_name" text NOT NULL,
	"given_name" text,
	"family_name" text,
	"serialized_emails" text NOT NULL,
	"serialized_attributes" text,
	"external_id" text,
	"external_id_key" text,
	"active" boolean NOT NULL,
	"order_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scim_users_connection_user_key_unique" UNIQUE("connection_user_key"),
	CONSTRAINT "scim_users_user_name_key_unique" UNIQUE("user_name_key"),
	CONSTRAINT "scim_users_external_id_key_unique" UNIQUE("external_id_key"),
	CONSTRAINT "scim_users_order_key_unique" UNIQUE("order_key")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."sso_providers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"org_id" uuid NOT NULL,
	"issuer" text NOT NULL,
	"domain" text NOT NULL,
	"oidc_config" text,
	"saml_config" text,
	"domain_verified" boolean DEFAULT false NOT NULL,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seal" text,
	CONSTRAINT "sso_providers_provider_id_unique" UNIQUE("provider_id"),
	CONSTRAINT "sso_providers_provider_id_valid" CHECK ("core_platform"."sso_providers"."provider_id" ~ '^[a-z][a-z0-9-]{0,62}$'),
	CONSTRAINT "sso_providers_issuer_length" CHECK (char_length("core_platform"."sso_providers"."issuer") between 1 and 2000),
	CONSTRAINT "sso_providers_domain_length" CHECK (char_length("core_platform"."sso_providers"."domain") between 4 and 2000),
	CONSTRAINT "sso_providers_has_config" CHECK (num_nonnulls("core_platform"."sso_providers"."oidc_config", "core_platform"."sso_providers"."saml_config") >= 1)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."team_scim_links" (
	"team_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"scim_token_id" uuid NOT NULL,
	"scim_group_id" text NOT NULL,
	CONSTRAINT "team_scim_links_group_unique" UNIQUE("scim_token_id","scim_group_id")
);
--> statement-breakpoint
ALTER TABLE "core_platform"."org_domains" ADD CONSTRAINT "org_domains_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_group_members" ADD CONSTRAINT "scim_group_members_group_id_scim_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "core_platform"."scim_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_group_members" ADD CONSTRAINT "scim_group_members_scim_user_id_scim_users_id_fk" FOREIGN KEY ("scim_user_id") REFERENCES "core_platform"."scim_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_identity_tombstones" ADD CONSTRAINT "scim_identity_tombstones_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_projection_grants" ADD CONSTRAINT "scim_projection_grants_scim_user_id_scim_users_id_fk" FOREIGN KEY ("scim_user_id") REFERENCES "core_platform"."scim_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_projection_grants" ADD CONSTRAINT "scim_projection_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_request_counts" ADD CONSTRAINT "scim_request_counts_token_id_scim_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "core_platform"."scim_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_subjects" ADD CONSTRAINT "scim_subjects_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_tokens" ADD CONSTRAINT "scim_tokens_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."scim_users" ADD CONSTRAINT "scim_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."sso_providers" ADD CONSTRAINT "sso_providers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."sso_providers" ADD CONSTRAINT "sso_providers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."team_scim_links" ADD CONSTRAINT "team_scim_links_team_same_org_fk" FOREIGN KEY ("team_id","org_id") REFERENCES "core_platform"."teams"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."team_scim_links" ADD CONSTRAINT "team_scim_links_token_same_org_fk" FOREIGN KEY ("scim_token_id","org_id") REFERENCES "core_platform"."scim_tokens"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- locks: the table is created above, so it has no rows and no writers
CREATE UNIQUE INDEX "org_domains_domain_verified_unique" ON "core_platform"."org_domains" USING btree ("domain") WHERE "core_platform"."org_domains"."verified_at" is not null;--> statement-breakpoint
CREATE TRIGGER "org_domains_set_updated_at" BEFORE UPDATE ON "core_platform"."org_domains"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "sso_providers_set_updated_at" BEFORE UPDATE ON "core_platform"."sso_providers"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "scim_tokens_set_updated_at" BEFORE UPDATE ON "core_platform"."scim_tokens"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "scim_subjects_set_updated_at" BEFORE UPDATE ON "core_platform"."scim_subjects"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "scim_users_set_updated_at" BEFORE UPDATE ON "core_platform"."scim_users"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "scim_groups_set_updated_at" BEFORE UPDATE ON "core_platform"."scim_groups"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "scim_projection_grants_set_updated_at" BEFORE UPDATE ON "core_platform"."scim_projection_grants"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "org_domains_reject_removed" BEFORE INSERT ON "core_platform"."org_domains"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_link_to_removed"();
--> statement-breakpoint
CREATE TRIGGER "sso_providers_reject_removed" BEFORE INSERT ON "core_platform"."sso_providers"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_link_to_removed"();
--> statement-breakpoint
CREATE TRIGGER "scim_tokens_reject_removed" BEFORE INSERT ON "core_platform"."scim_tokens"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_link_to_removed"();
--> statement-breakpoint
-- A connection lists only its own org's domains.
CREATE OR REPLACE FUNCTION "core_platform"."check_sso_provider_domains"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  listed text;
BEGIN
  FOREACH listed IN ARRAY string_to_array(NEW.domain, ',') LOOP
    IF NOT EXISTS (
      SELECT 1 FROM "core_platform"."org_domains"
       WHERE org_id = NEW.org_id AND domain = lower(btrim(listed))
    ) THEN
      RAISE EXCEPTION 'The domain % isn''t one of this org''s domains. Add it first.', btrim(listed)
        USING ERRCODE = 'foreign_key_violation', TABLE = TG_TABLE_NAME;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "sso_providers_check_domains" BEFORE INSERT OR UPDATE OF domain, org_id ON "core_platform"."sso_providers"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."check_sso_provider_domains"();
--> statement-breakpoint
-- A domain a connection lists can't be removed.
CREATE OR REPLACE FUNCTION "core_platform"."reject_domain_in_use"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "core_platform"."sso_providers" p
     WHERE p.org_id = OLD.org_id
       AND OLD.domain = ANY (SELECT lower(btrim(d)) FROM unnest(string_to_array(p.domain, ',')) AS d)
  ) THEN
    RAISE EXCEPTION 'The domain % is used by an SSO connection. Remove the connection first.', OLD.domain
      USING ERRCODE = 'foreign_key_violation', TABLE = TG_TABLE_NAME;
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "org_domains_reject_in_use" BEFORE DELETE ON "core_platform"."org_domains"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_domain_in_use"();
--> statement-breakpoint
-- These records grant access, so they're sealed like the platform's other access records (docs/security.md).
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."org_domains"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."org_domains"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."domain", OLD."verification_token", OLD."verified_at", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."domain", NEW."verification_token", NEW."verified_at", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."sso_providers"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."sso_providers"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."provider_id", OLD."org_id", OLD."issuer", OLD."domain", OLD."oidc_config", OLD."saml_config", OLD."domain_verified", OLD."user_id", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."provider_id", NEW."org_id", NEW."issuer", NEW."domain", NEW."oidc_config", NEW."saml_config", NEW."domain_verified", NEW."user_id", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."scim_tokens"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."scim_tokens"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."org_id", OLD."name", OLD."token_prefix", OLD."token_hash", OLD."revoked_at", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."org_id", NEW."name", NEW."token_prefix", NEW."token_hash", NEW."revoked_at", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint

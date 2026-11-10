-- Triggers for feature 003's tables (specs/003-authentication/data-model.md). tests/db/auth/ covers each one.

-- Every mutable table keeps updated_at current, as in 0001_updated-at.
CREATE TRIGGER "sessions_set_updated_at" BEFORE UPDATE ON "core_platform"."sessions" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "accounts_set_updated_at" BEFORE UPDATE ON "core_platform"."accounts" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "verifications_set_updated_at" BEFORE UPDATE ON "core_platform"."verifications" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "org_domains_set_updated_at" BEFORE UPDATE ON "core_platform"."org_domains" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "sso_providers_set_updated_at" BEFORE UPDATE ON "core_platform"."sso_providers" FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();
--> statement-breakpoint

-- No new domain or SSO connection for a removed org, as in 0003_removal (002 FR-011c).
CREATE TRIGGER "org_domains_reject_removed" BEFORE INSERT ON "core_platform"."org_domains"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_link_to_removed"();
--> statement-breakpoint
CREATE TRIGGER "sso_providers_reject_removed" BEFORE INSERT ON "core_platform"."sso_providers"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_link_to_removed"();
--> statement-breakpoint

-- Each of an SSO connection's domains must be one of its org's domains (data-model.md, sso_providers.domain).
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

-- A domain that an SSO connection still lists can't be removed (removeOrgDomain returns "in-use").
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

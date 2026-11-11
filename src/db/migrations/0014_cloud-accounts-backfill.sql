-- Feature 006's rules that constraints can't express (specs/006-cloud-accounts/data-model.md).
-- tests/db/integrity/cloud.test.ts covers each one.

CREATE TRIGGER "cloud_connections_set_updated_at" BEFORE UPDATE ON "core_platform"."cloud_connections"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."set_updated_at"();

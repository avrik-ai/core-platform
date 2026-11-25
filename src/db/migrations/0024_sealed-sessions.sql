ALTER TABLE "core_platform"."sessions" ADD COLUMN "seal" text;--> statement-breakpoint
-- Sessions are sealed too, so a session row someone points at another person with SQL signs nobody in. Sessions from
-- before this have no seal and stop working: people sign in again.
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."sessions"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."sessions"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."user_id", OLD."token", OLD."expires_at", OLD."active_org_id", OLD."sso_provider_id", OLD."created_at") IS DISTINCT FROM ROW(NEW."id", NEW."user_id", NEW."token", NEW."expires_at", NEW."active_org_id", NEW."sso_provider_id", NEW."created_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
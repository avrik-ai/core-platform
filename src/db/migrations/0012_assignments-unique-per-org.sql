-- Feature 005: a role assignment is unique within its org, not across orgs. Built-in roles are shared by every org, so
-- the old rule let a person hold a built-in role, such as Org Owner, in only one org.
-- additive: replaced by a looser rule that every existing row still satisfies
ALTER TABLE "core_platform"."role_assignments" DROP CONSTRAINT "role_assignments_unique";--> statement-breakpoint
-- additive: every existing row is unique on these columns, since it was unique on fewer
ALTER TABLE "core_platform"."role_assignments" ADD CONSTRAINT "role_assignments_unique_per_org" UNIQUE NULLS NOT DISTINCT("org_id","role_id","user_id","team_id","service_account_id","app_id");
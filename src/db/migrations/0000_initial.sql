CREATE SCHEMA IF NOT EXISTS "core_platform";
--> statement-breakpoint
CREATE TABLE "core_platform"."api_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"service_account_id" uuid NOT NULL,
	"app_id" uuid,
	"name" text NOT NULL,
	"key_prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_key_prefix_unique" UNIQUE("key_prefix"),
	CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash"),
	CONSTRAINT "api_keys_name_valid" CHECK (char_length(btrim("core_platform"."api_keys"."name")) between 1 and 200 and "core_platform"."api_keys"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "api_keys_key_prefix_length" CHECK (char_length("core_platform"."api_keys"."key_prefix") between 8 and 32),
	CONSTRAINT "api_keys_key_hash_length" CHECK (char_length("core_platform"."api_keys"."key_hash") between 32 and 512),
	CONSTRAINT "api_keys_hash_not_key" CHECK (strpos("core_platform"."api_keys"."key_hash", "core_platform"."api_keys"."key_prefix") = 0)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."apps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"enabled_modules" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"module_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "apps_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "apps_name_valid" CHECK (char_length(btrim("core_platform"."apps"."name")) between 1 and 200 and "core_platform"."apps"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "apps_slug_valid" CHECK ("core_platform"."apps"."slug" ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "apps_description_length" CHECK ("core_platform"."apps"."description" is null or (char_length("core_platform"."apps"."description") between 0 and 1000)),
	CONSTRAINT "apps_enabled_modules_array" CHECK (jsonb_typeof("core_platform"."apps"."enabled_modules") = 'array'),
	CONSTRAINT "apps_module_config_object" CHECK (jsonb_typeof("core_platform"."apps"."module_config") = 'object')
);
--> statement-breakpoint
CREATE TABLE "core_platform"."audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"org_id" uuid,
	"app_id" uuid,
	"kind" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_label" text,
	"action" text NOT NULL,
	"resource_type" text,
	"resource_id" text,
	"decision" text,
	"determining_policies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "audit_log_kind_allowed" CHECK ("core_platform"."audit_log"."kind" in ('authorization', 'admin_change')),
	CONSTRAINT "audit_log_actor_type_allowed" CHECK ("core_platform"."audit_log"."actor_type" in ('user', 'service_account', 'system')),
	CONSTRAINT "audit_log_decision_allowed" CHECK ("core_platform"."audit_log"."decision" is null or "core_platform"."audit_log"."decision" in ('allow', 'deny')),
	CONSTRAINT "audit_log_decision_matches_kind" CHECK (("core_platform"."audit_log"."kind" = 'authorization' and "core_platform"."audit_log"."decision" is not null) or ("core_platform"."audit_log"."kind" = 'admin_change' and "core_platform"."audit_log"."decision" is null)),
	CONSTRAINT "audit_log_app_needs_org" CHECK ("core_platform"."audit_log"."org_id" is not null or "core_platform"."audit_log"."app_id" is null),
	CONSTRAINT "audit_log_actor_id_required" CHECK ("core_platform"."audit_log"."actor_type" = 'system' or "core_platform"."audit_log"."actor_id" is not null),
	CONSTRAINT "audit_log_actor_label_length" CHECK ("core_platform"."audit_log"."actor_label" is null or (char_length("core_platform"."audit_log"."actor_label") between 0 and 320)),
	CONSTRAINT "audit_log_action_length" CHECK (char_length("core_platform"."audit_log"."action") between 1 and 200),
	CONSTRAINT "audit_log_resource_type_length" CHECK ("core_platform"."audit_log"."resource_type" is null or (char_length("core_platform"."audit_log"."resource_type") between 0 and 200)),
	CONSTRAINT "audit_log_resource_id_length" CHECK ("core_platform"."audit_log"."resource_id" is null or (char_length("core_platform"."audit_log"."resource_id") between 0 and 200)),
	CONSTRAINT "audit_log_source_length" CHECK (char_length("core_platform"."audit_log"."source") between 1 and 100),
	CONSTRAINT "audit_log_determining_policies_array" CHECK (jsonb_typeof("core_platform"."audit_log"."determining_policies") = 'array'),
	CONSTRAINT "audit_log_details_object" CHECK (jsonb_typeof("core_platform"."audit_log"."details") = 'object')
);
--> statement-breakpoint
CREATE TABLE "core_platform"."cloud_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"app_id" uuid,
	"provider" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"credential_ref" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_accounts_org_provider_external_unique" UNIQUE("org_id","provider","external_id"),
	CONSTRAINT "cloud_accounts_provider_allowed" CHECK ("core_platform"."cloud_accounts"."provider" in ('aws', 'azure', 'gcp')),
	CONSTRAINT "cloud_accounts_status_allowed" CHECK ("core_platform"."cloud_accounts"."status" in ('pending', 'connected', 'error', 'disconnected')),
	CONSTRAINT "cloud_accounts_external_id_length" CHECK (char_length("core_platform"."cloud_accounts"."external_id") between 1 and 256),
	CONSTRAINT "cloud_accounts_credential_ref_length" CHECK (char_length("core_platform"."cloud_accounts"."credential_ref") between 1 and 1000),
	CONSTRAINT "cloud_accounts_name_valid" CHECK (char_length(btrim("core_platform"."cloud_accounts"."name")) between 1 and 200 and "core_platform"."cloud_accounts"."name" !~ '[[:cntrl:]]')
);
--> statement-breakpoint
CREATE TABLE "core_platform"."entitlements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entitlements_org_module_unique" UNIQUE("org_id","module_id"),
	CONSTRAINT "entitlements_module_id_valid" CHECK ("core_platform"."entitlements"."module_id" ~ '^[a-z][a-z0-9-]{0,62}$'),
	CONSTRAINT "entitlements_limits_object" CHECK (jsonb_typeof("core_platform"."entitlements"."limits") = 'object')
);
--> statement-breakpoint
CREATE TABLE "core_platform"."module_registry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"module_id" text NOT NULL,
	"version" text NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resource_types" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_registry_module_id_unique" UNIQUE("module_id"),
	CONSTRAINT "module_registry_module_id_valid" CHECK ("core_platform"."module_registry"."module_id" ~ '^[a-z][a-z0-9-]{0,62}$'),
	CONSTRAINT "module_registry_version_semver" CHECK ("core_platform"."module_registry"."version" ~ '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'),
	CONSTRAINT "module_registry_actions_array" CHECK (jsonb_typeof("core_platform"."module_registry"."actions") = 'array'),
	CONSTRAINT "module_registry_resource_types_array" CHECK (jsonb_typeof("core_platform"."module_registry"."resource_types") = 'array')
);
--> statement-breakpoint
CREATE TABLE "core_platform"."org_members" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_members_org_user_unique" UNIQUE("org_id","user_id"),
	CONSTRAINT "org_members_status_allowed" CHECK ("core_platform"."org_members"."status" in ('invited', 'active', 'suspended'))
);
--> statement-breakpoint
CREATE TABLE "core_platform"."orgs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"edition" text DEFAULT 'oss' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "orgs_name_valid" CHECK (char_length(btrim("core_platform"."orgs"."name")) between 1 and 200 and "core_platform"."orgs"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "orgs_slug_valid" CHECK ("core_platform"."orgs"."slug" ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "orgs_edition_allowed" CHECK ("core_platform"."orgs"."edition" in ('oss', 'pro', 'enterprise'))
);
--> statement-breakpoint
CREATE TABLE "core_platform"."policies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid,
	"kind" text NOT NULL,
	"cedar_text" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policies_kind_allowed" CHECK ("core_platform"."policies"."kind" in ('static', 'template')),
	CONSTRAINT "policies_cedar_text_not_empty" CHECK (char_length(btrim("core_platform"."policies"."cedar_text")) > 0),
	CONSTRAINT "policies_description_length" CHECK ("core_platform"."policies"."description" is null or (char_length("core_platform"."policies"."description") between 0 and 1000))
);
--> statement-breakpoint
CREATE TABLE "core_platform"."role_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"principal_type" text NOT NULL,
	"user_id" uuid,
	"team_id" uuid,
	"service_account_id" uuid,
	"app_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_assignments_unique" UNIQUE NULLS NOT DISTINCT("role_id","user_id","team_id","service_account_id","app_id"),
	CONSTRAINT "role_assignments_principal_type_allowed" CHECK ("core_platform"."role_assignments"."principal_type" in ('user', 'team', 'service_account')),
	CONSTRAINT "role_assignments_one_principal" CHECK (num_nonnulls("core_platform"."role_assignments"."user_id", "core_platform"."role_assignments"."team_id", "core_platform"."role_assignments"."service_account_id") = 1 and (
        ("core_platform"."role_assignments"."principal_type" = 'user' and "core_platform"."role_assignments"."user_id" is not null) or
        ("core_platform"."role_assignments"."principal_type" = 'team' and "core_platform"."role_assignments"."team_id" is not null) or
        ("core_platform"."role_assignments"."principal_type" = 'service_account' and "core_platform"."role_assignments"."service_account_id" is not null)))
);
--> statement-breakpoint
CREATE TABLE "core_platform"."roles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid,
	"name" text NOT NULL,
	"description" text,
	"scope" text NOT NULL,
	"template_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roles_name_valid" CHECK (char_length(btrim("core_platform"."roles"."name")) between 1 and 100 and "core_platform"."roles"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "roles_description_length" CHECK ("core_platform"."roles"."description" is null or (char_length("core_platform"."roles"."description") between 0 and 1000)),
	CONSTRAINT "roles_scope_allowed" CHECK ("core_platform"."roles"."scope" in ('org', 'app'))
);
--> statement-breakpoint
CREATE TABLE "core_platform"."service_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "service_accounts_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "service_accounts_name_valid" CHECK (char_length(btrim("core_platform"."service_accounts"."name")) between 1 and 200 and "core_platform"."service_accounts"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "service_accounts_description_length" CHECK ("core_platform"."service_accounts"."description" is null or (char_length("core_platform"."service_accounts"."description") between 0 and 1000)),
	CONSTRAINT "service_accounts_status_allowed" CHECK ("core_platform"."service_accounts"."status" in ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "core_platform"."team_members" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_members_team_user_unique" UNIQUE("team_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."teams" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "teams_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "teams_name_valid" CHECK (char_length(btrim("core_platform"."teams"."name")) between 1 and 200 and "core_platform"."teams"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "teams_description_length" CHECK ("core_platform"."teams"."description" is null or (char_length("core_platform"."teams"."description") between 0 and 1000))
);
--> statement-breakpoint
CREATE TABLE "core_platform"."users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "users_email_length" CHECK (char_length("core_platform"."users"."email") between 3 and 320),
	CONSTRAINT "users_email_has_at" CHECK (strpos("core_platform"."users"."email", '@') > 1),
	CONSTRAINT "users_status_allowed" CHECK ("core_platform"."users"."status" in ('active', 'suspended')),
	CONSTRAINT "users_name_valid" CHECK (char_length(btrim("core_platform"."users"."name")) between 1 and 200 and "core_platform"."users"."name" !~ '[[:cntrl:]]')
);
--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_service_account_same_org_fk" FOREIGN KEY ("service_account_id","org_id") REFERENCES "core_platform"."service_accounts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_app_same_org_fk" FOREIGN KEY ("app_id","org_id") REFERENCES "core_platform"."apps"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."apps" ADD CONSTRAINT "apps_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."cloud_accounts" ADD CONSTRAINT "cloud_accounts_app_same_org_fk" FOREIGN KEY ("app_id","org_id") REFERENCES "core_platform"."apps"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."entitlements" ADD CONSTRAINT "entitlements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."org_members" ADD CONSTRAINT "org_members_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."org_members" ADD CONSTRAINT "org_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."policies" ADD CONSTRAINT "policies_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."role_assignments" ADD CONSTRAINT "role_assignments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."role_assignments" ADD CONSTRAINT "role_assignments_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "core_platform"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."role_assignments" ADD CONSTRAINT "role_assignments_org_member_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "core_platform"."org_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."role_assignments" ADD CONSTRAINT "role_assignments_team_same_org_fk" FOREIGN KEY ("team_id","org_id") REFERENCES "core_platform"."teams"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."role_assignments" ADD CONSTRAINT "role_assignments_service_account_same_org_fk" FOREIGN KEY ("service_account_id","org_id") REFERENCES "core_platform"."service_accounts"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."role_assignments" ADD CONSTRAINT "role_assignments_app_same_org_fk" FOREIGN KEY ("app_id","org_id") REFERENCES "core_platform"."apps"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."roles" ADD CONSTRAINT "roles_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."roles" ADD CONSTRAINT "roles_template_id_policies_id_fk" FOREIGN KEY ("template_id") REFERENCES "core_platform"."policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."service_accounts" ADD CONSTRAINT "service_accounts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."team_members" ADD CONSTRAINT "team_members_team_same_org_fk" FOREIGN KEY ("team_id","org_id") REFERENCES "core_platform"."teams"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."team_members" ADD CONSTRAINT "team_members_org_member_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "core_platform"."org_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."teams" ADD CONSTRAINT "teams_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "apps_org_slug_unique" ON "core_platform"."apps" USING btree ("org_id","slug") WHERE "core_platform"."apps"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "audit_log_org_at_idx" ON "core_platform"."audit_log" USING btree ("org_id","at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "core_platform"."audit_log"."org_id" is not null;--> statement-breakpoint
CREATE INDEX "audit_log_installation_at_idx" ON "core_platform"."audit_log" USING btree ("at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "core_platform"."audit_log"."org_id" is null;--> statement-breakpoint
CREATE INDEX "audit_log_org_actor_at_idx" ON "core_platform"."audit_log" USING btree ("org_id","actor_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_log_org_action_at_idx" ON "core_platform"."audit_log" USING btree ("org_id","action","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_log_org_resource_at_idx" ON "core_platform"."audit_log" USING btree ("org_id","resource_type","resource_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_log_org_decision_at_idx" ON "core_platform"."audit_log" USING btree ("org_id","decision","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "orgs_slug_unique" ON "core_platform"."orgs" USING btree ("slug") WHERE "core_platform"."orgs"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "roles_builtin_name_unique" ON "core_platform"."roles" USING btree (lower("name")) WHERE "core_platform"."roles"."org_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "roles_org_name_unique" ON "core_platform"."roles" USING btree ("org_id",lower("name")) WHERE "core_platform"."roles"."org_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "service_accounts_org_name_unique" ON "core_platform"."service_accounts" USING btree ("org_id",lower("name")) WHERE "core_platform"."service_accounts"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "teams_org_name_unique" ON "core_platform"."teams" USING btree ("org_id",lower("name")) WHERE "core_platform"."teams"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "core_platform"."users" USING btree (lower("email")) WHERE "core_platform"."users"."removed_at" is null;
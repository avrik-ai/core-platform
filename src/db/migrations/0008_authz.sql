CREATE TABLE "core_platform"."authz_versions" (
	"key" text PRIMARY KEY NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "authz_versions_key_valid" CHECK ("core_platform"."authz_versions"."key" = 'builtins' or "core_platform"."authz_versions"."key" ~ '^org:[0-9a-f-]{36}$'),
	CONSTRAINT "authz_versions_version_positive" CHECK ("core_platform"."authz_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."backend_credentials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"key_prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "backend_credentials_key_prefix_unique" UNIQUE("key_prefix"),
	CONSTRAINT "backend_credentials_key_hash_unique" UNIQUE("key_hash"),
	CONSTRAINT "backend_credentials_name_valid" CHECK (char_length(btrim("core_platform"."backend_credentials"."name")) between 1 and 200 and "core_platform"."backend_credentials"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "backend_credentials_key_prefix_length" CHECK (char_length("core_platform"."backend_credentials"."key_prefix") between 8 and 32),
	CONSTRAINT "backend_credentials_key_hash_length" CHECK (char_length("core_platform"."backend_credentials"."key_hash") between 32 and 512),
	CONSTRAINT "backend_credentials_hash_not_key" CHECK (strpos("core_platform"."backend_credentials"."key_hash", "core_platform"."backend_credentials"."key_prefix") = 0)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."permission_set_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"permission_set_id" uuid NOT NULL,
	"org_id" uuid,
	"version" integer NOT NULL,
	"rules" jsonb NOT NULL,
	"guardrail" jsonb,
	"summary" text NOT NULL,
	"rolled_back_from" integer,
	"author_type" text NOT NULL,
	"author_id" uuid,
	"author_label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "permission_set_versions_set_version_unique" UNIQUE("permission_set_id","version"),
	CONSTRAINT "permission_set_versions_version_positive" CHECK ("core_platform"."permission_set_versions"."version" >= 1),
	CONSTRAINT "permission_set_versions_rules_array" CHECK (jsonb_typeof("core_platform"."permission_set_versions"."rules") = 'array'),
	CONSTRAINT "permission_set_versions_rules_count" CHECK (jsonb_array_length("core_platform"."permission_set_versions"."rules") between 1 and 200),
	CONSTRAINT "permission_set_versions_guardrail_object" CHECK ("core_platform"."permission_set_versions"."guardrail" is null or jsonb_typeof("core_platform"."permission_set_versions"."guardrail") = 'object'),
	CONSTRAINT "permission_set_versions_summary_length" CHECK (char_length("core_platform"."permission_set_versions"."summary") between 0 and 20000),
	CONSTRAINT "permission_set_versions_rolled_back_from_earlier" CHECK ("core_platform"."permission_set_versions"."rolled_back_from" is null or ("core_platform"."permission_set_versions"."rolled_back_from" >= 1 and "core_platform"."permission_set_versions"."rolled_back_from" < "core_platform"."permission_set_versions"."version")),
	CONSTRAINT "permission_set_versions_author_type_allowed" CHECK ("core_platform"."permission_set_versions"."author_type" in ('user', 'service_account', 'system')),
	CONSTRAINT "permission_set_versions_author_id_required" CHECK ("core_platform"."permission_set_versions"."author_type" = 'system' or "core_platform"."permission_set_versions"."author_id" is not null),
	CONSTRAINT "permission_set_versions_author_label_length" CHECK ("core_platform"."permission_set_versions"."author_label" is null or (char_length("core_platform"."permission_set_versions"."author_label") between 0 and 320))
);
--> statement-breakpoint
CREATE TABLE "core_platform"."permission_sets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"module_id" text,
	"builtin_key" text,
	"current_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "permission_sets_builtin_key_unique" UNIQUE("builtin_key"),
	CONSTRAINT "permission_sets_id_org_unique" UNIQUE("id","org_id"),
	CONSTRAINT "permission_sets_kind_allowed" CHECK ("core_platform"."permission_sets"."kind" in ('role', 'guardrail')),
	CONSTRAINT "permission_sets_name_valid" CHECK (char_length(btrim("core_platform"."permission_sets"."name")) between 1 and 100 and "core_platform"."permission_sets"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "permission_sets_description_length" CHECK ("core_platform"."permission_sets"."description" is null or (char_length("core_platform"."permission_sets"."description") between 0 and 1000)),
	CONSTRAINT "permission_sets_module_id_valid" CHECK ("core_platform"."permission_sets"."module_id" ~ '^[a-z][a-z0-9-]{0,62}$'),
	CONSTRAINT "permission_sets_builtin_key_length" CHECK ("core_platform"."permission_sets"."builtin_key" is null or (char_length("core_platform"."permission_sets"."builtin_key") between 1 and 100)),
	CONSTRAINT "permission_sets_builtin_key_when_builtin" CHECK (("core_platform"."permission_sets"."builtin_key" is null) = ("core_platform"."permission_sets"."org_id" is not null)),
	CONSTRAINT "permission_sets_guardrail_in_org" CHECK ("core_platform"."permission_sets"."kind" <> 'guardrail' or "core_platform"."permission_sets"."org_id" is not null),
	CONSTRAINT "permission_sets_current_version_positive" CHECK ("core_platform"."permission_sets"."current_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."role_permission_sets" (
	"role_id" uuid NOT NULL,
	"permission_set_id" uuid NOT NULL,
	"org_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_permission_sets_pk" PRIMARY KEY("role_id","permission_set_id")
);
--> statement-breakpoint
-- additive: replaced below by a check that also allows 'app_only'; every existing row still satisfies it
ALTER TABLE "core_platform"."roles" DROP CONSTRAINT "roles_scope_allowed";--> statement-breakpoint
ALTER TABLE "core_platform"."policies" ADD COLUMN "permission_set_version_id" uuid;--> statement-breakpoint
ALTER TABLE "core_platform"."policies" ADD COLUMN "rule_index" integer;--> statement-breakpoint
ALTER TABLE "core_platform"."policies" ADD COLUMN "system_key" text;--> statement-breakpoint
ALTER TABLE "core_platform"."roles" ADD COLUMN "module_id" text;--> statement-breakpoint
ALTER TABLE "core_platform"."roles" ADD COLUMN "builtin_key" text;--> statement-breakpoint
ALTER TABLE "core_platform"."permission_set_versions" ADD CONSTRAINT "permission_set_versions_permission_set_id_permission_sets_id_fk" FOREIGN KEY ("permission_set_id") REFERENCES "core_platform"."permission_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."permission_set_versions" ADD CONSTRAINT "permission_set_versions_set_same_org_fk" FOREIGN KEY ("permission_set_id","org_id") REFERENCES "core_platform"."permission_sets"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."permission_sets" ADD CONSTRAINT "permission_sets_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."role_permission_sets" ADD CONSTRAINT "role_permission_sets_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "core_platform"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."role_permission_sets" ADD CONSTRAINT "role_permission_sets_permission_set_id_permission_sets_id_fk" FOREIGN KEY ("permission_set_id") REFERENCES "core_platform"."permission_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "backend_credentials_name_unique" ON "core_platform"."backend_credentials" USING btree (lower("name")) WHERE "core_platform"."backend_credentials"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "permission_sets_org_name_unique" ON "core_platform"."permission_sets" USING btree ("org_id",lower("name")) WHERE "core_platform"."permission_sets"."org_id" is not null and "core_platform"."permission_sets"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "permission_sets_builtin_name_unique" ON "core_platform"."permission_sets" USING btree (lower("name")) WHERE "core_platform"."permission_sets"."org_id" is null;--> statement-breakpoint
-- additive: applies only to the new permission_set_version_id column, which is NULL in every existing row
ALTER TABLE "core_platform"."policies" ADD CONSTRAINT "policies_permission_set_version_id_permission_set_versions_id_fk" FOREIGN KEY ("permission_set_version_id") REFERENCES "core_platform"."permission_set_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- additive: applies only to the new system_key column, which is NULL in every existing row
ALTER TABLE "core_platform"."policies" ADD CONSTRAINT "policies_system_key_unique" UNIQUE("system_key");--> statement-breakpoint
-- additive: applies only to the new columns, which are NULL in every existing row
ALTER TABLE "core_platform"."policies" ADD CONSTRAINT "policies_version_rule_unique" UNIQUE("permission_set_version_id","rule_index");--> statement-breakpoint
-- additive: applies only to the new builtin_key column, which is NULL in every existing row
ALTER TABLE "core_platform"."roles" ADD CONSTRAINT "roles_builtin_key_unique" UNIQUE("builtin_key");--> statement-breakpoint
-- additive: applies only to the new rule_index column, which is NULL in every existing row
ALTER TABLE "core_platform"."policies" ADD CONSTRAINT "policies_rule_index_valid" CHECK ("core_platform"."policies"."rule_index" is null or "core_platform"."policies"."rule_index" >= 0);--> statement-breakpoint
-- additive: both new columns are NULL in every existing row
ALTER TABLE "core_platform"."policies" ADD CONSTRAINT "policies_rule_index_with_version" CHECK (("core_platform"."policies"."rule_index" is null) = ("core_platform"."policies"."permission_set_version_id" is null));--> statement-breakpoint
-- additive: applies only to the new system_key column, which is NULL in every existing row
ALTER TABLE "core_platform"."policies" ADD CONSTRAINT "policies_system_key_allowed" CHECK ("core_platform"."policies"."system_key" is null or "core_platform"."policies"."system_key" in ('org-boundary', 'app-limit'));--> statement-breakpoint
-- additive: holds whenever system_key is NULL, as it is in every existing row
ALTER TABLE "core_platform"."policies" ADD CONSTRAINT "policies_system_or_version" CHECK (("core_platform"."policies"."system_key" is not null and "core_platform"."policies"."org_id" is null and "core_platform"."policies"."permission_set_version_id" is null) or "core_platform"."policies"."system_key" is null);--> statement-breakpoint
-- additive: applies only to the new module_id column, which is NULL in every existing row
ALTER TABLE "core_platform"."roles" ADD CONSTRAINT "roles_module_id_valid" CHECK ("core_platform"."roles"."module_id" ~ '^[a-z][a-z0-9-]{0,62}$');--> statement-breakpoint
-- additive: applies only to the new builtin_key column, which is NULL in every existing row
ALTER TABLE "core_platform"."roles" ADD CONSTRAINT "roles_builtin_key_length" CHECK ("core_platform"."roles"."builtin_key" is null or (char_length("core_platform"."roles"."builtin_key") between 1 and 100));--> statement-breakpoint
-- additive: holds whenever builtin_key is NULL, as it is in every existing row
ALTER TABLE "core_platform"."roles" ADD CONSTRAINT "roles_builtin_key_only_builtin" CHECK ("core_platform"."roles"."builtin_key" is null or "core_platform"."roles"."org_id" is null);--> statement-breakpoint
-- additive: widens the allowed values
ALTER TABLE "core_platform"."roles" ADD CONSTRAINT "roles_scope_allowed" CHECK ("core_platform"."roles"."scope" in ('org', 'app', 'app_only'));
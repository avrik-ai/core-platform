CREATE TABLE "core_platform"."accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_provider_account_unique" UNIQUE("provider_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."jwks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"alg" text,
	"crv" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "core_platform"."org_domains" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"sso_required" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_domains_domain_unique" UNIQUE("domain"),
	CONSTRAINT "org_domains_domain_length" CHECK (char_length("core_platform"."org_domains"."domain") between 4 and 253),
	CONSTRAINT "org_domains_domain_valid" CHECK ("core_platform"."org_domains"."domain" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
	CONSTRAINT "org_domains_verification_token_length" CHECK (char_length("core_platform"."org_domains"."verification_token") between 16 and 200),
	CONSTRAINT "org_domains_sso_needs_verified" CHECK (not "core_platform"."org_domains"."sso_required" or "core_platform"."org_domains"."verified_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."rate_limits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL,
	CONSTRAINT "rate_limits_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"active_org_id" uuid,
	"sso_provider_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."sign_in_failures" (
	"account_key" text PRIMARY KEY NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"locked_until" timestamp with time zone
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
	CONSTRAINT "sso_providers_provider_id_unique" UNIQUE("provider_id"),
	CONSTRAINT "sso_providers_provider_id_valid" CHECK ("core_platform"."sso_providers"."provider_id" ~ '^[a-z][a-z0-9-]{0,62}$'),
	CONSTRAINT "sso_providers_issuer_length" CHECK (char_length("core_platform"."sso_providers"."issuer") between 1 and 2000),
	CONSTRAINT "sso_providers_domain_length" CHECK (char_length("core_platform"."sso_providers"."domain") between 4 and 2000),
	CONSTRAINT "sso_providers_has_config" CHECK (num_nonnulls("core_platform"."sso_providers"."oidc_config", "core_platform"."sso_providers"."saml_config") >= 1)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- additive: replaced below by a check that also allows 'authentication'; every existing row still satisfies it
ALTER TABLE "core_platform"."audit_log" DROP CONSTRAINT "audit_log_kind_allowed";--> statement-breakpoint
-- additive: replaced below by a check that also allows 'authentication' records with no decision
ALTER TABLE "core_platform"."audit_log" DROP CONSTRAINT "audit_log_decision_matches_kind";--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ALTER COLUMN "service_account_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "core_platform"."api_keys" ADD COLUMN "created_with_sso" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "core_platform"."org_members" ADD COLUMN "last_sso_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core_platform"."org_members" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core_platform"."users" ADD COLUMN "email_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "core_platform"."users" ADD COLUMN "image" text;--> statement-breakpoint
ALTER TABLE "core_platform"."accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."org_domains" ADD CONSTRAINT "org_domains_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."sessions" ADD CONSTRAINT "sessions_active_org_id_orgs_id_fk" FOREIGN KEY ("active_org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."sso_providers" ADD CONSTRAINT "sso_providers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."sso_providers" ADD CONSTRAINT "sso_providers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_user_id_idx" ON "core_platform"."accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "core_platform"."sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verifications_identifier_idx" ON "core_platform"."verifications" USING btree ("identifier");--> statement-breakpoint
-- additive: applies only to the new user_id column, which is NULL in every existing row
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_org_member_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "core_platform"."org_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- additive: every existing row has a service_account_id and no user_id, and nothing has been released
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_one_owner" CHECK (num_nonnulls("core_platform"."api_keys"."service_account_id", "core_platform"."api_keys"."user_id") = 1);--> statement-breakpoint
-- additive: applies only to personal tokens, and no existing row is one
ALTER TABLE "core_platform"."api_keys" ADD CONSTRAINT "api_keys_personal_expiry" CHECK ("core_platform"."api_keys"."user_id" is null or ("core_platform"."api_keys"."expires_at" is not null and "core_platform"."api_keys"."expires_at" <= "core_platform"."api_keys"."created_at" + interval '1 year'));--> statement-breakpoint
-- additive: widens the allowed values
ALTER TABLE "core_platform"."audit_log" ADD CONSTRAINT "audit_log_kind_allowed" CHECK ("core_platform"."audit_log"."kind" in ('authorization', 'admin_change', 'authentication'));--> statement-breakpoint
-- additive: widens the allowed values
ALTER TABLE "core_platform"."audit_log" ADD CONSTRAINT "audit_log_decision_matches_kind" CHECK (("core_platform"."audit_log"."kind" = 'authorization' and "core_platform"."audit_log"."decision" is not null) or ("core_platform"."audit_log"."kind" in ('admin_change', 'authentication') and "core_platform"."audit_log"."decision" is null));--> statement-breakpoint
-- additive: applies only to the new image column, which is NULL in every existing row
ALTER TABLE "core_platform"."users" ADD CONSTRAINT "users_image_length" CHECK ("core_platform"."users"."image" is null or (char_length("core_platform"."users"."image") between 0 and 2000));
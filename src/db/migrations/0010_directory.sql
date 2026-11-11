CREATE TABLE "core_platform"."images" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"user_id" uuid,
	"org_id" uuid,
	"content_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "images_kind_allowed" CHECK ("core_platform"."images"."kind" in ('avatar', 'org_logo')),
	CONSTRAINT "images_content_type_allowed" CHECK ("core_platform"."images"."content_type" in ('image/png', 'image/jpeg', 'image/webp')),
	CONSTRAINT "images_owner_matches_kind" CHECK (("core_platform"."images"."kind" = 'avatar' and "core_platform"."images"."user_id" is not null and "core_platform"."images"."org_id" is null) or ("core_platform"."images"."kind" = 'org_logo' and "core_platform"."images"."org_id" is not null and "core_platform"."images"."user_id" is null)),
	CONSTRAINT "images_size" CHECK (octet_length("core_platform"."images"."bytes") between 1 and 524288),
	CONSTRAINT "images_sha256_hex" CHECK ("core_platform"."images"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "core_platform"."invitations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"email" text NOT NULL,
	"email_key" text NOT NULL,
	"invited_by" uuid,
	"source_app_id" uuid,
	"roles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"message" text,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"email_sent_at" timestamp with time zone,
	"email_failed_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid,
	"skipped_roles" jsonb,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"replaced_at" timestamp with time zone,
	"expiry_recorded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "invitations_email_length" CHECK (char_length("core_platform"."invitations"."email") between 3 and 320),
	CONSTRAINT "invitations_email_has_at" CHECK (strpos("core_platform"."invitations"."email", '@') > 1),
	CONSTRAINT "invitations_email_key_normalized" CHECK ("core_platform"."invitations"."email_key" = lower(btrim("core_platform"."invitations"."email"))),
	CONSTRAINT "invitations_message_length" CHECK ("core_platform"."invitations"."message" is null or (char_length("core_platform"."invitations"."message") between 0 and 1000)),
	CONSTRAINT "invitations_token_hash_hex" CHECK ("core_platform"."invitations"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "invitations_roles_array" CHECK (jsonb_typeof("core_platform"."invitations"."roles") = 'array' and jsonb_array_length("core_platform"."invitations"."roles") <= 20),
	CONSTRAINT "invitations_app_roles_only" CHECK ("core_platform"."invitations"."source_app_id" is null or (jsonb_array_length("core_platform"."invitations"."roles") >= 1 and not jsonb_path_exists("core_platform"."invitations"."roles", '$[*] ? (@.appId == null)'))),
	CONSTRAINT "invitations_accepted_pair" CHECK (("core_platform"."invitations"."accepted_at" is null) = ("core_platform"."invitations"."accepted_by" is null)),
	CONSTRAINT "invitations_revoked_pair" CHECK (("core_platform"."invitations"."revoked_at" is null) = ("core_platform"."invitations"."revoked_by" is null)),
	CONSTRAINT "invitations_one_outcome" CHECK (num_nonnulls("core_platform"."invitations"."accepted_at", "core_platform"."invitations"."revoked_at", "core_platform"."invitations"."replaced_at") <= 1),
	CONSTRAINT "invitations_expiry_after_creation" CHECK ("core_platform"."invitations"."expires_at" > "core_platform"."invitations"."created_at")
);
--> statement-breakpoint
ALTER TABLE "core_platform"."org_members" ADD COLUMN "last_app_id" uuid;--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "logo_image_id" uuid;--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "timezone" text;--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "locale" text;--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "removed_by" uuid;--> statement-breakpoint
ALTER TABLE "core_platform"."orgs" ADD COLUMN "restorable_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core_platform"."users" ADD COLUMN "timezone" text;--> statement-breakpoint
ALTER TABLE "core_platform"."users" ADD COLUMN "locale" text;--> statement-breakpoint
ALTER TABLE "core_platform"."users" ADD COLUMN "preferences" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "core_platform"."images" ADD CONSTRAINT "images_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."images" ADD CONSTRAINT "images_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."invitations" ADD CONSTRAINT "invitations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."invitations" ADD CONSTRAINT "invitations_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."invitations" ADD CONSTRAINT "invitations_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core_platform"."invitations" ADD CONSTRAINT "invitations_source_app_same_org_fk" FOREIGN KEY ("source_app_id","org_id") REFERENCES "core_platform"."apps"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_open_per_address" ON "core_platform"."invitations" USING btree ("org_id","email_key") WHERE "core_platform"."invitations"."accepted_at" is null and "core_platform"."invitations"."revoked_at" is null and "core_platform"."invitations"."replaced_at" is null;--> statement-breakpoint
CREATE INDEX "invitations_org_created_idx" ON "core_platform"."invitations" USING btree ("org_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "invitations_inviter_created_idx" ON "core_platform"."invitations" USING btree ("invited_by","created_at" DESC NULLS LAST);--> statement-breakpoint
-- additive: applies only to the new created_by column, which is NULL in every existing row
ALTER TABLE "core_platform"."orgs" ADD CONSTRAINT "orgs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- additive: applies only to the new removed_by column, which is NULL in every existing row
ALTER TABLE "core_platform"."orgs" ADD CONSTRAINT "orgs_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "core_platform"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orgs_restorable_slug_idx" ON "core_platform"."orgs" USING btree ("slug") WHERE "core_platform"."orgs"."restorable_until" is not null;--> statement-breakpoint
-- additive: applies only to the new timezone column, which is NULL in every existing row
ALTER TABLE "core_platform"."orgs" ADD CONSTRAINT "orgs_timezone_length" CHECK ("core_platform"."orgs"."timezone" is null or (char_length("core_platform"."orgs"."timezone") between 0 and 64));--> statement-breakpoint
-- additive: applies only to the new locale column, which is NULL in every existing row
ALTER TABLE "core_platform"."orgs" ADD CONSTRAINT "orgs_locale_length" CHECK ("core_platform"."orgs"."locale" is null or (char_length("core_platform"."orgs"."locale") between 0 and 35));--> statement-breakpoint
-- additive: applies only to the new restorable_until column, which is NULL in every existing row
ALTER TABLE "core_platform"."orgs" ADD CONSTRAINT "orgs_restorable_only_removed" CHECK ("core_platform"."orgs"."restorable_until" is null or "core_platform"."orgs"."removed_at" is not null);--> statement-breakpoint
-- additive: applies only to the new timezone column, which is NULL in every existing row
ALTER TABLE "core_platform"."users" ADD CONSTRAINT "users_timezone_length" CHECK ("core_platform"."users"."timezone" is null or (char_length("core_platform"."users"."timezone") between 0 and 64));--> statement-breakpoint
-- additive: applies only to the new locale column, which is NULL in every existing row
ALTER TABLE "core_platform"."users" ADD CONSTRAINT "users_locale_length" CHECK ("core_platform"."users"."locale" is null or (char_length("core_platform"."users"."locale") between 0 and 35));--> statement-breakpoint
-- additive: applies only to the new preferences column, which defaults to an empty object
ALTER TABLE "core_platform"."users" ADD CONSTRAINT "users_preferences_object" CHECK (jsonb_typeof("core_platform"."users"."preferences") = 'object');
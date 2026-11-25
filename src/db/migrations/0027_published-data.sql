CREATE TABLE "core_platform"."audit_inbox" (
	"backend_id" uuid NOT NULL,
	"stream" uuid NOT NULL,
	"batch" bigint NOT NULL,
	"kind" text NOT NULL,
	"payload" text NOT NULL,
	"previous" text NOT NULL,
	"signature" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_inbox_pk" PRIMARY KEY("backend_id","stream","batch"),
	CONSTRAINT "audit_inbox_kind_valid" CHECK ("core_platform"."audit_inbox"."kind" in ('decisions', 'events')),
	CONSTRAINT "audit_inbox_payload_size" CHECK (octet_length("core_platform"."audit_inbox"."payload") <= 1048576)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."backend_identities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"public_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_batch_at" timestamp with time zone,
	"seal" text,
	CONSTRAINT "backend_identities_name_valid" CHECK (char_length(btrim("core_platform"."backend_identities"."name")) between 1 and 100 and "core_platform"."backend_identities"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "backend_identities_public_key_length" CHECK (char_length("core_platform"."backend_identities"."public_key") between 10 and 100)
);
--> statement-breakpoint
CREATE TABLE "core_platform"."inbox_streams" (
	"backend_id" uuid NOT NULL,
	"stream" uuid NOT NULL,
	"last_batch" bigint NOT NULL,
	"last_link" text NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_streams_pk" PRIMARY KEY("backend_id","stream")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."published_bundles" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"version" bigint NOT NULL,
	"key_version" integer NOT NULL,
	"nonce" text NOT NULL,
	"payload" text NOT NULL,
	"signature" text NOT NULL,
	"source" text NOT NULL,
	"refresh_at" timestamp with time zone,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core_platform"."published_keys" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"version" bigint NOT NULL,
	"key_version" integer NOT NULL,
	"jwks" text NOT NULL,
	"signature" text NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "published_keys_one_row" CHECK ("core_platform"."published_keys"."id")
);
--> statement-breakpoint
CREATE TABLE "core_platform"."published_manifest" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"key_version" integer NOT NULL,
	"body" text NOT NULL,
	"signature" text NOT NULL,
	CONSTRAINT "published_manifest_one_row" CHECK ("core_platform"."published_manifest"."id")
);
--> statement-breakpoint
ALTER TABLE "core_platform"."published_bundles" ADD CONSTRAINT "published_bundles_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "backend_identities_name_unique" ON "core_platform"."backend_identities" USING btree (lower("name")) WHERE "core_platform"."backend_identities"."revoked_at" is null;--> statement-breakpoint
-- Backend identities are sealed like the platform's other access records (docs/security.md).
CREATE TRIGGER "trust_touch" AFTER INSERT OR DELETE ON "core_platform"."backend_identities"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
CREATE TRIGGER "trust_touch_update" AFTER UPDATE ON "core_platform"."backend_identities"
  FOR EACH ROW WHEN (ROW(OLD."id", OLD."name", OLD."public_key", OLD."created_at", OLD."revoked_at") IS DISTINCT FROM ROW(NEW."id", NEW."name", NEW."public_key", NEW."created_at", NEW."revoked_at"))
  EXECUTE FUNCTION "core_platform"."trust_touch"('id');
--> statement-breakpoint
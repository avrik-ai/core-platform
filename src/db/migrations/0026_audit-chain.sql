CREATE TABLE "core_platform"."audit_segments" (
	"scope" text NOT NULL,
	"number" integer NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"last_id" text NOT NULL,
	"records" jsonb NOT NULL,
	"chain" text NOT NULL,
	"pre_protection" boolean DEFAULT false NOT NULL,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_segments_pk" PRIMARY KEY("scope","number")
);
--> statement-breakpoint
-- Segments are append-only, like the audit log itself.
CREATE OR REPLACE FUNCTION "core_platform"."reject_segment_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Audit segments are append-only: % isn''t allowed', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "audit_segments_append_only" BEFORE UPDATE OR DELETE ON "core_platform"."audit_segments"
  FOR EACH ROW EXECUTE FUNCTION "core_platform"."reject_segment_change"();

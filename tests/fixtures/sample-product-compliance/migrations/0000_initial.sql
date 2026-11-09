CREATE SCHEMA IF NOT EXISTS "compliance";
--> statement-breakpoint
CREATE TABLE "compliance"."findings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"summary" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "compliance"."findings" ADD CONSTRAINT "findings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "core_platform"."orgs"("id") ON DELETE no action ON UPDATE no action;
CREATE SCHEMA IF NOT EXISTS "insights";
--> statement-breakpoint
CREATE TABLE "insights"."data_sources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"app_id" uuid NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "insights"."data_sources" ADD CONSTRAINT "data_sources_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "core_platform"."apps"("id") ON DELETE no action ON UPDATE no action;
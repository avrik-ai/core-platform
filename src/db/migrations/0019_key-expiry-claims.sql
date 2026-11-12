-- A key's expiry warning is claimed, then marked sent, so a check that stops between the two doesn't lose it (code
-- review 2026-11-11, P1 #15). Additive: a nullable column.
ALTER TABLE "core_platform"."api_keys" ADD COLUMN "expiry_warning_claimed_at" timestamp with time zone;
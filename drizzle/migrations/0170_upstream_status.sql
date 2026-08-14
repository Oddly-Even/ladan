-- Upstream status: does the DESTINATION still hold what we provisioned?
--
-- A different axis from `provisioned_fingerprint`, which is a pure function of
-- the grant and deliberately never reads the remote. That leaves the opposite
-- failure invisible: somebody detaches Ladan's MCP server in Eneo's own UI, the
-- grant is untouched, and the channel reads "Sökbar" forever.
--
-- Cached on the row because the read is a network call the service page cannot
-- afford on every render. Existing bindings start `unknown` — never probed is
-- not the same claim as healthy.
ALTER TABLE "grant_target_binding" ADD COLUMN "upstream_state" text DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint
ALTER TABLE "grant_target_binding" ADD COLUMN "upstream_detail" text;
--> statement-breakpoint
ALTER TABLE "grant_target_binding" ADD COLUMN "upstream_checked_at" timestamp with time zone;

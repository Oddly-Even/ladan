-- Endpoint retirement. A published service channel serves its own derived
-- endpoint at /mcp/runtime/{channelRef}; configured `mcp_server` rows stop
-- being part of the normal product flow.
--
-- Deleted here (pre-production, wipe authorized — see docs/runtime-endpoint.md):
--   1. every auto-paired knowledge endpoint, identified by the pointer that is
--      about to be dropped;
--   2. every OAuth-mode endpoint, now superseded by enterprise_oauth channels.
--
-- Kept: `management` (the privileged control plane), `none`-auth endpoints
-- (public anonymous surfaces), and any hand-made api_key endpoint an operator
-- built deliberately. Those remain reachable at /mcp/{slug}.
DELETE FROM "mcp_server"
WHERE "id" IN (SELECT "paired_mcp_server_id" FROM "collection" WHERE "paired_mcp_server_id" IS NOT NULL);--> statement-breakpoint
DELETE FROM "mcp_server" WHERE "auth_mode" IN ('oauth', 'enterprise_oauth');--> statement-breakpoint
ALTER TABLE "collection" DROP CONSTRAINT "collection_paired_mcp_server_id_mcp_server_id_fk";--> statement-breakpoint
ALTER TABLE "collection" DROP COLUMN "paired_mcp_server_id";

ALTER TABLE "completion_endpoint" ADD COLUMN "grant_id" uuid;--> statement-breakpoint
-- Backfill: every existing completion endpoint gets its own chat-surface grant.
-- The bearer is unusable by construction (the stored hash never verifies and
-- the cleartext never existed); the lookup prefix is random — NEVER '' (the
-- empty-prefix bucket is scanned as a legacy fallback in resolveApiKey).
-- The prior attached-server reach is not expressible as a collection ceiling
-- in SQL, so backfilled grants are UNRESTRICTED — pre-production accepted
-- widening; operators re-scope from the endpoint form.
INSERT INTO "api_key" ("id", "name", "token_hash", "token_preview", "token_lookup_prefix", "surfaces", "origin", "group_label")
SELECT gen_random_uuid(), 'Chat endpoint — ' || ce."name", 'unusable:chat-grant', '—', substr(md5(random()::text), 1, 12), '["chat"]'::jsonb, 'completion-endpoint', ce."name"
FROM "completion_endpoint" ce;--> statement-breakpoint
UPDATE "completion_endpoint" ce SET "grant_id" = k."id"
FROM "api_key" k
WHERE k."origin" = 'completion-endpoint' AND k."name" = 'Chat endpoint — ' || ce."name" AND ce."grant_id" IS NULL;--> statement-breakpoint
ALTER TABLE "completion_endpoint" ALTER COLUMN "grant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "completion_endpoint" ADD CONSTRAINT "completion_endpoint_grant_id_api_key_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."api_key"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "completion_endpoint_server" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "completion_endpoint_server" CASCADE;

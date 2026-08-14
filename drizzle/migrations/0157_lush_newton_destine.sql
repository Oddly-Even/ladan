DROP TABLE "completion_endpoint" CASCADE;--> statement-breakpoint
-- Data cleanup for the same cut. Dropping the table leaves two kinds of row
-- outside the new type domain, and both would render as broken entries in the
-- operator UI:
--   * `service_channel.mode = 'completion_chat'` — the mode no longer exists.
--   * `api_key.surfaces = ["chat"]` — the `chat` surface no longer exists, and
--     those bearers were internal to the deleted endpoint (rejected on every
--     wire), so nothing outside Ladan can be holding one.
-- Channels go first: `service_channel.api_key_id` references `api_key`.
DELETE FROM "service_channel" WHERE "mode" = 'completion_chat';--> statement-breakpoint
DELETE FROM "api_key" WHERE "surfaces" @> '["chat"]'::jsonb;

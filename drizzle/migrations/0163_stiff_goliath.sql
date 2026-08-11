ALTER TABLE "instance_settings" ADD COLUMN "grounding_extra_context" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "management_dcat" jsonb;--> statement-breakpoint
-- The management + grounding surfaces become code-registered system mounts
-- (src/lib/mcp/system-mounts.ts). Move the grounding row's operator-edited
-- parameters and the management row's DCAT config into instance_settings,
-- then delete both seeded rows. COALESCE keeps any value the operator already
-- set on the settings page; NULLIF drops the seeder's blank org name.
INSERT INTO "instance_settings" ("id") VALUES ('singleton') ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "instance_settings" SET
  "instance_name" = COALESCE(
    "instance_name",
    NULLIF((SELECT "parameter_values"->>'organization_name' FROM "mcp_server" WHERE "slug" = 'grounding' AND "template_id" = 'grounding'), '')
  ),
  "timezone" = COALESCE(
    "timezone",
    (SELECT "parameter_values"->>'timezone' FROM "mcp_server" WHERE "slug" = 'grounding' AND "template_id" = 'grounding')
  ),
  "default_locale" = COALESCE(
    "default_locale",
    CASE
      WHEN (SELECT "parameter_values"->>'language' FROM "mcp_server" WHERE "slug" = 'grounding' AND "template_id" = 'grounding') LIKE 'en%' THEN 'en'
      WHEN (SELECT "parameter_values"->>'language' FROM "mcp_server" WHERE "slug" = 'grounding' AND "template_id" = 'grounding') LIKE 'sv%' THEN 'sv'
    END
  ),
  "grounding_extra_context" = NULLIF((SELECT "parameter_values"->>'extra_context' FROM "mcp_server" WHERE "slug" = 'grounding' AND "template_id" = 'grounding'), ''),
  "management_dcat" = (SELECT "dcat" FROM "mcp_server" WHERE "slug" = 'management' AND "template_id" = 'management')
WHERE "id" = 'singleton';
--> statement-breakpoint
DELETE FROM "mcp_server" WHERE ("slug" = 'management' AND "template_id" = 'management') OR ("slug" = 'grounding' AND "template_id" = 'grounding');

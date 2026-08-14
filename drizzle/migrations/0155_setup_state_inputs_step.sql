-- The builder's first step is no longer "knowledge" but "inputs": how content
-- reaches the service, of which a kunskapsyta is one option among several.
-- Hard-map in-flight drafts so a resumed builder opens on a step that exists.
UPDATE "service"
SET "setup_state" = jsonb_set("setup_state", '{step}', '"inputs"')
WHERE "setup_state" IS NOT NULL AND "setup_state" ->> 'step' = 'knowledge';

-- The Eneo publish target gained a `surface` union (space+assistant, or every
-- user's personal chat). Fold the old top-level `space` / `assistant` fields of
-- persisted intents into `surface: { kind: "space", ... }`. Not in production:
-- one forward rewrite, no dual shape.
UPDATE "service_channel"
SET "publication_target" = (
  jsonb_build_object(
    'type', 'eneo',
    'connectionId', "publication_target"->'connectionId',
    'surface', jsonb_strip_nulls(
      jsonb_build_object(
        'kind', 'space',
        'space', "publication_target"->'space',
        'assistant', "publication_target"->'assistant'
      )
    )
  ) || COALESCE(jsonb_strip_nulls(jsonb_build_object('perUserSso', "publication_target"->'perUserSso')), '{}'::jsonb)
)
WHERE "publication_target"->>'type' = 'eneo'
  AND "publication_target" ? 'space'
  AND NOT ("publication_target" ? 'surface');

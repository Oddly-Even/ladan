ALTER TABLE "service_channel" RENAME COLUMN "last_publish_attempt_at" TO "last_operation_attempt_at";--> statement-breakpoint
ALTER TABLE "service_channel" RENAME COLUMN "last_publish_error" TO "last_operation_error";--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "setup_state" jsonb;--> statement-breakpoint
ALTER TABLE "service_channel" ADD COLUMN "publication_presentation" jsonb;--> statement-breakpoint
ALTER TABLE "service_channel" ADD COLUMN "last_operation" text;--> statement-breakpoint
UPDATE "service_channel"
SET
  "publication_presentation" = jsonb_strip_nulls(jsonb_build_object(
    'integrationLabel', CASE "publication_target"->>'targetType'
      WHEN 'eneo' THEN 'Eneo'
      WHEN 'openwebui' THEN 'OpenWebUI'
      ELSE "publication_target"->>'targetType'
    END,
    'destinationLabel', COALESCE("publication_target"->>'targetName', "publication_target"->>'targetRef'),
    'surfaceLabel', "publication_target"->>'assistantName'
  )),
  "publication_target" = CASE "publication_target"->>'targetType'
    WHEN 'eneo' THEN jsonb_strip_nulls(jsonb_build_object(
      'type', 'eneo',
      'connectionId', "publication_target"->>'connectionId',
      'space', jsonb_build_object(
        'mode', 'existing',
        'spaceId', "publication_target"->>'targetRef'
      ),
      'assistant', CASE
        WHEN "publication_target" ? 'assistantRef' THEN jsonb_build_object(
          'mode', 'existing',
          'assistantId', "publication_target"->>'assistantRef'
        )
        ELSE NULL
      END
    ))
    WHEN 'openwebui' THEN jsonb_build_object(
      'type', 'openwebui',
      'connectionId', "publication_target"->>'connectionId',
      'model', jsonb_build_object(
        'mode', 'existing',
        'modelId', "publication_target"->>'targetRef'
      )
    )
    ELSE NULL
  END,
  "last_operation" = CASE
    WHEN "last_operation_attempt_at" IS NOT NULL THEN 'publish'
    ELSE NULL
  END
WHERE "publication_target" IS NOT NULL;

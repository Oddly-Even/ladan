ALTER TABLE "completion_model" ADD COLUMN "is_helper_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "tool_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "completion_model"
SET "is_helper_default" = true
WHERE "id" = (
	SELECT "id"
	FROM "completion_model"
	ORDER BY "created_at" ASC
	LIMIT 1
)
AND NOT EXISTS (
	SELECT 1
	FROM "completion_model"
	WHERE "is_helper_default" = true
);--> statement-breakpoint
CREATE UNIQUE INDEX "completion_model_one_helper_default" ON "completion_model" USING btree ("is_helper_default") WHERE "completion_model"."is_helper_default" = true;

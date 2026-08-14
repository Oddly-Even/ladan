-- The singleton `recipe_override` (one jsonb array, wholesale replace) becomes a
-- `recipe` overlay table with one row per recipe, so ownership sits at the grain
-- a bundle can actually manage: own one recipe, notice that the operator edited
-- THAT recipe, offer adopt-or-keep on it.
--
-- Resolution changes from replace to MERGE over the coded catalog
-- (src/lib/recipes/catalog.ts): a row overrides the coded default with the same
-- id in place, a row with a new id appends, and a TOMBSTONE (deleted_at set,
-- content columns null) suppresses a coded default the operator removed.
--
-- Equivalence for existing deployments is preserved by writing a tombstone for
-- every coded default the stored array omitted. What DOES change: a coded
-- default added in a future release now reaches a customized deployment, where
-- the wholesale array suppressed it forever. That is deliberate — it is the same
-- mechanism a bundle uses to add a recipe to a customized deployment.
CREATE TABLE "recipe" (
	"id" text PRIMARY KEY NOT NULL,
	"position" integer NOT NULL,
	"command" text,
	"title" text,
	"body" text,
	"requires_tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipe_content_or_tombstone" CHECK ("recipe"."deleted_at" IS NOT NULL OR ("recipe"."command" IS NOT NULL AND "recipe"."title" IS NOT NULL AND "recipe"."body" IS NOT NULL))
);
--> statement-breakpoint
-- One row per element of the stored array, keeping its authoring order.
INSERT INTO "recipe" ("id", "position", "command", "title", "body", "requires_tools")
SELECT
	e.value ->> 'id',
	(e.ordinality - 1)::integer,
	e.value ->> 'command',
	e.value ->> 'title',
	e.value ->> 'body',
	CASE WHEN jsonb_typeof(e.value -> 'requiresTools') = 'array'
		THEN e.value -> 'requiresTools' ELSE '[]'::jsonb END
FROM "recipe_override" o,
	LATERAL jsonb_array_elements(o."recipes") WITH ORDINALITY AS e(value, ordinality)
WHERE o."recipes" IS NOT NULL
	AND e.value ->> 'id' IS NOT NULL
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
-- Tombstone every coded default the stored array dropped, so the merge does not
-- resurrect it. The ids are a point-in-time snapshot of RECIPE_DEFAULTS; the
-- catalog lives in TypeScript and a migration cannot read it.
INSERT INTO "recipe" ("id", "position", "deleted_at")
SELECT d.id, (d.ordinality - 1)::integer, now()
FROM "recipe_override" o,
	LATERAL unnest(ARRAY[
		'discover', 'plan_space', 'fix_gaps', 'document', 'overview',
		'research', 'grounded_answer', 'factcheck', 'eservices', 'whats_new'
	]) WITH ORDINALITY AS d(id, ordinality)
WHERE o."recipes" IS NOT NULL
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
-- `recipes IS NULL` (or no row at all) wrote nothing above: a pristine
-- deployment stays on pure coded defaults, which an empty overlay resolves to.
DROP TABLE "recipe_override";

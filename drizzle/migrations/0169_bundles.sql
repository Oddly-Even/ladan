-- Bundles: a versioned, signed package that configures an agnostic instance for
-- a vertical. Applied by replication, never proxying — everything a bundle
-- carries lands as ordinary Ladan rows.
--
-- `bundle_resource` is where the three-way update engine lives:
-- `applied_fingerprint` / `applied_snapshot` are the BASE leg, compared against
-- the incoming manifest digest (upstream) and a freshly recomputed canonical
-- (local). All three come from one per-kind canonicalizer, so drift detection
-- cannot disagree with itself.
--
-- Ownership columns land on `recipe` and `catalog_entry` here, now that the FK
-- has something to point at. Existing rows keep their pre-bundle provenance via
-- the column defaults.
CREATE TABLE "bundle" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"publisher_name" text NOT NULL,
	"publisher_fingerprint" text NOT NULL,
	"installed_version" text NOT NULL,
	"installed_manifest" jsonb NOT NULL,
	"available_version" text,
	"available_manifest" jsonb,
	"channel_url" text,
	"entitlement" jsonb,
	"signature_state" text NOT NULL,
	"acknowledged_by" text,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bundle_resource" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bundle_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"resource_key" text NOT NULL,
	"group_key" text NOT NULL,
	"title" text NOT NULL,
	"state" text DEFAULT 'managed' NOT NULL,
	"target_type" text,
	"target_id" text,
	"applied_version" text,
	"applied_fingerprint" text,
	"applied_snapshot" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bundle_publisher" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fingerprint" text NOT NULL,
	"name" text NOT NULL,
	"public_key" text NOT NULL,
	"trusted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"trusted_by" text
);
--> statement-breakpoint
ALTER TABLE "bundle_resource" ADD CONSTRAINT "bundle_resource_bundle_id_bundle_id_fk" FOREIGN KEY ("bundle_id") REFERENCES "public"."bundle"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "bundle_key_uq" ON "bundle" USING btree ("key");
--> statement-breakpoint
CREATE UNIQUE INDEX "bundle_resource_key_uq" ON "bundle_resource" USING btree ("bundle_id","resource_key");
--> statement-breakpoint
CREATE INDEX "bundle_resource_state_idx" ON "bundle_resource" USING btree ("bundle_id","state");
--> statement-breakpoint
CREATE INDEX "bundle_resource_target_idx" ON "bundle_resource" USING btree ("target_type","target_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "bundle_publisher_fingerprint_uq" ON "bundle_publisher" USING btree ("fingerprint");
--> statement-breakpoint
ALTER TABLE "recipe" ADD COLUMN "source" text DEFAULT 'operator' NOT NULL;
--> statement-breakpoint
ALTER TABLE "recipe" ADD COLUMN "bundle_id" uuid;
--> statement-breakpoint
ALTER TABLE "recipe" ADD CONSTRAINT "recipe_bundle_id_bundle_id_fk" FOREIGN KEY ("bundle_id") REFERENCES "public"."bundle"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog_entry" ADD COLUMN "source" text DEFAULT 'builtin' NOT NULL;
--> statement-breakpoint
ALTER TABLE "catalog_entry" ADD COLUMN "bundle_id" uuid;
--> statement-breakpoint
ALTER TABLE "catalog_entry" ADD CONSTRAINT "catalog_entry_bundle_id_bundle_id_fk" FOREIGN KEY ("bundle_id") REFERENCES "public"."bundle"("id") ON DELETE set null ON UPDATE no action;

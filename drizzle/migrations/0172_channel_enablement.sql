-- Enablement rows: where a managed channel's registered server is enabled at
-- the destination. Mirrors the vendor's real model (Eneo registers a server
-- globally; spaces and assistants merely enable/disable it): the channel is
-- the connection — one grant, one registration — and these rows are its reach.
--
-- kind:   space | assistant (real surfaces; parent_ref ties assistant→space)
--         | server_duplicate (a copied registration on the same runtime URL)
-- origin: ladan (enabled by Ladan) | discovered (found by the upstream sweep,
--         awaiting a decision) | adopted (discovered + operator-approved)
-- wired:  whether the last destination read still saw the enablement in place
CREATE TABLE "channel_enablement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target_ref" text NOT NULL,
	"name" text,
	"parent_ref" text,
	"created" boolean DEFAULT false NOT NULL,
	"origin" text DEFAULT 'ladan' NOT NULL,
	"wired" boolean DEFAULT true NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_enablement" ADD CONSTRAINT "channel_enablement_channel_id_service_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."service_channel"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "channel_enablement_uq" ON "channel_enablement" USING btree ("channel_id","kind","target_ref");
--> statement-breakpoint
CREATE INDEX "channel_enablement_channel_idx" ON "channel_enablement" USING btree ("channel_id");

-- Per-service runtime policy: WHICH models and retrieval settings a service's
-- channels run on, as opposed to WHAT they may reach (that stays the grant's
-- ceiling). The configured-endpoint generation carried these as per-endpoint
-- template parameters; they died with `mcp_server` in 0166 and the derived
-- runtime surface has had no equivalent since, so every channel on a deployment
-- runs the same models and no channel reranks at all.
--
-- The table is OPTIONAL. No row means the deployment defaults, which is the
-- normal case and is bit-identical to the behaviour before this migration.
--
-- Each model axis is a (mode, model_id) pair rather than a nullable id, because
-- null would have to mean both "not configured" and "off". The three modes are
-- distinct operator intents: inherit the deployment default (and follow it when
-- it changes), disable the feature for this service, or pin an exact model.
--
-- The model references are ON DELETE RESTRICT: a model a service depends on
-- cannot be deleted out from under it. The operator-facing refusal lives in the
-- providers commands, which count these rows.
CREATE TABLE "service_runtime_policy" (
  "service_id" uuid PRIMARY KEY NOT NULL,
  "completion_mode" text DEFAULT 'inherit' NOT NULL,
  "completion_model_id" uuid,
  "transcription_mode" text DEFAULT 'inherit' NOT NULL,
  "transcription_model_id" uuid,
  "groundedness_mode" text DEFAULT 'inherit' NOT NULL,
  "groundedness_model_id" uuid,
  "rerank_mode" text DEFAULT 'inherit' NOT NULL,
  "rerank_model_id" uuid,
  "authority_floor" text,
  "no_mix" boolean DEFAULT false NOT NULL,
  "groundedness_sample_percent" smallint,
  "result_ui" boolean,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  -- A pinned axis must name a model, and a non-pinned one must not carry a
  -- stale id — otherwise `inherit` and `pinned` stop being distinguishable in
  -- the row and the resolver would have to guess which the operator meant.
  CONSTRAINT "service_runtime_policy_completion_pin" CHECK (("service_runtime_policy"."completion_mode" = 'pinned') = ("service_runtime_policy"."completion_model_id" IS NOT NULL)),
  CONSTRAINT "service_runtime_policy_transcription_pin" CHECK (("service_runtime_policy"."transcription_mode" = 'pinned') = ("service_runtime_policy"."transcription_model_id" IS NOT NULL)),
  CONSTRAINT "service_runtime_policy_groundedness_pin" CHECK (("service_runtime_policy"."groundedness_mode" = 'pinned') = ("service_runtime_policy"."groundedness_model_id" IS NOT NULL)),
  CONSTRAINT "service_runtime_policy_rerank_pin" CHECK (("service_runtime_policy"."rerank_mode" = 'pinned') = ("service_runtime_policy"."rerank_model_id" IS NOT NULL)),
  CONSTRAINT "service_runtime_policy_sample_percent_range" CHECK ("service_runtime_policy"."groundedness_sample_percent" IS NULL OR ("service_runtime_policy"."groundedness_sample_percent" >= 0 AND "service_runtime_policy"."groundedness_sample_percent" <= 100))
);
--> statement-breakpoint
ALTER TABLE "service_runtime_policy" ADD CONSTRAINT "service_runtime_policy_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_runtime_policy" ADD CONSTRAINT "service_runtime_policy_completion_model_id_completion_model_id_fk" FOREIGN KEY ("completion_model_id") REFERENCES "public"."completion_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_runtime_policy" ADD CONSTRAINT "service_runtime_policy_transcription_model_id_transcription_model_id_fk" FOREIGN KEY ("transcription_model_id") REFERENCES "public"."transcription_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_runtime_policy" ADD CONSTRAINT "service_runtime_policy_groundedness_model_id_completion_model_id_fk" FOREIGN KEY ("groundedness_model_id") REFERENCES "public"."completion_model"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_runtime_policy" ADD CONSTRAINT "service_runtime_policy_rerank_model_id_rerank_model_id_fk" FOREIGN KEY ("rerank_model_id") REFERENCES "public"."rerank_model"("id") ON DELETE restrict ON UPDATE no action;

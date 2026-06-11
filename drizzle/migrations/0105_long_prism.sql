CREATE TABLE "cost_cap" (
	"scope" text NOT NULL,
	"currency" text NOT NULL,
	"amount" numeric(18, 8) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cost_cap_scope_currency_pk" PRIMARY KEY("scope","currency"),
	CONSTRAINT "cost_cap_amount_positive" CHECK ("cost_cap"."amount" > 0),
	CONSTRAINT "cost_cap_currency_format" CHECK ("cost_cap"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "embedding_model" ADD COLUMN "standby_provider_credential_id" uuid;--> statement-breakpoint
ALTER TABLE "embedding_model" ADD COLUMN "failover_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transcription_model" ADD COLUMN "standby_provider_credential_id" uuid;--> statement-breakpoint
ALTER TABLE "transcription_model" ADD COLUMN "failover_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "embedding_model" ADD CONSTRAINT "embedding_model_standby_provider_credential_id_provider_credential_id_fk" FOREIGN KEY ("standby_provider_credential_id") REFERENCES "public"."provider_credential"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcription_model" ADD CONSTRAINT "transcription_model_standby_provider_credential_id_provider_credential_id_fk" FOREIGN KEY ("standby_provider_credential_id") REFERENCES "public"."provider_credential"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_model" ADD CONSTRAINT "embedding_model_standby_distinct" CHECK ("embedding_model"."standby_provider_credential_id" IS DISTINCT FROM "embedding_model"."provider_credential_id");--> statement-breakpoint
ALTER TABLE "transcription_model" ADD CONSTRAINT "transcription_model_standby_distinct" CHECK ("transcription_model"."standby_provider_credential_id" IS DISTINCT FROM "transcription_model"."provider_credential_id");
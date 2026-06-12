ALTER TABLE "api_key" DROP CONSTRAINT "api_key_completion_model_id_completion_model_id_fk";
--> statement-breakpoint
ALTER TABLE "api_key" DROP CONSTRAINT "api_key_transcription_model_id_transcription_model_id_fk";
--> statement-breakpoint
ALTER TABLE "completion_endpoint" ADD COLUMN "tool_completion_model_id" uuid;--> statement-breakpoint
ALTER TABLE "completion_endpoint" ADD COLUMN "transcription_model_id" uuid;--> statement-breakpoint
ALTER TABLE "completion_endpoint" ADD CONSTRAINT "completion_endpoint_tool_completion_model_id_completion_model_id_fk" FOREIGN KEY ("tool_completion_model_id") REFERENCES "public"."completion_model"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "completion_endpoint" ADD CONSTRAINT "completion_endpoint_transcription_model_id_transcription_model_id_fk" FOREIGN KEY ("transcription_model_id") REFERENCES "public"."transcription_model"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "completion_model_id";--> statement-breakpoint
ALTER TABLE "api_key" DROP COLUMN "transcription_model_id";
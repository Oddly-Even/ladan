ALTER TABLE "eneo_connection" DROP CONSTRAINT "eneo_connection_callback_api_key_id_api_key_id_fk";
--> statement-breakpoint
ALTER TABLE "eneo_connection" DROP COLUMN "callback_api_key_id";--> statement-breakpoint
ALTER TABLE "eneo_connection" DROP COLUMN "eneo_config";
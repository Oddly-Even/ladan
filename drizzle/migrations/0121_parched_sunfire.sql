ALTER TABLE "collection" DROP CONSTRAINT "collection_provisioned_grant_id_api_key_id_fk";
--> statement-breakpoint
ALTER TABLE "collection" DROP COLUMN "provisioned_grant_id";
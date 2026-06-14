CREATE TABLE "user_domain" (
	"user_id" uuid NOT NULL,
	"domain_key" text NOT NULL,
	CONSTRAINT "user_domain_user_id_domain_key_pk" PRIMARY KEY("user_id","domain_key")
);
--> statement-breakpoint
ALTER TABLE "user_domain" ADD CONSTRAINT "user_domain_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
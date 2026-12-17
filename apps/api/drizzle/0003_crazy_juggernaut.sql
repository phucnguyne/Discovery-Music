CREATE TABLE "followed_artists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"artist_id" text NOT NULL,
	"name" text NOT NULL,
	"genre" text,
	"profile_url" text,
	"followed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "followed_artists_user_artist_unique" UNIQUE("user_id","artist_id")
);
--> statement-breakpoint
ALTER TABLE "followed_artists" ADD CONSTRAINT "followed_artists_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "followed_artists_user_id_idx" ON "followed_artists" USING btree ("user_id");
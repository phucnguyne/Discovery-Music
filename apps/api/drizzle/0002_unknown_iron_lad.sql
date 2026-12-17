CREATE TABLE "favorites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"track_id" text NOT NULL,
	"title" text NOT NULL,
	"artist_id" text NOT NULL,
	"artist_name" text NOT NULL,
	"album_title" text,
	"cover_url" text,
	"preview_url" text,
	"duration_ms" integer,
	"genre" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "favorites_user_track_unique" UNIQUE("user_id","track_id")
);
--> statement-breakpoint
CREATE TABLE "playlist_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"playlist_id" uuid NOT NULL,
	"track_id" text NOT NULL,
	"title" text NOT NULL,
	"artist_id" text NOT NULL,
	"artist_name" text NOT NULL,
	"album_title" text,
	"cover_url" text,
	"preview_url" text,
	"duration_ms" integer,
	"genre" text,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playlist_tracks_playlist_track_unique" UNIQUE("playlist_id","track_id")
);
--> statement-breakpoint
CREATE TABLE "playlists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "listening_events" ADD COLUMN "track_id" text;--> statement-breakpoint
ALTER TABLE "listening_events" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "listening_events" ADD COLUMN "artist_name" text;--> statement-breakpoint
ALTER TABLE "listening_events" ADD COLUMN "album_title" text;--> statement-breakpoint
ALTER TABLE "listening_events" ADD COLUMN "cover_url" text;--> statement-breakpoint
ALTER TABLE "listening_events" ADD COLUMN "preview_url" text;--> statement-breakpoint
ALTER TABLE "listening_events" ADD COLUMN "duration_ms" integer;--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_tracks" ADD CONSTRAINT "playlist_tracks_playlist_id_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlists" ADD CONSTRAINT "playlists_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "favorites_user_id_idx" ON "favorites" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "playlist_tracks_playlist_id_idx" ON "playlist_tracks" USING btree ("playlist_id");--> statement-breakpoint
CREATE INDEX "playlists_user_id_idx" ON "playlists" USING btree ("user_id");
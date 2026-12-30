DROP INDEX "listening_events_rank_track_idx";--> statement-breakpoint
DROP INDEX "listening_events_rank_genre_idx";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar" text;--> statement-breakpoint
CREATE INDEX "listening_events_user_track_idx" ON "listening_events" USING btree ("user_id","track_id","played_at");
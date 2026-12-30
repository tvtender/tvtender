-- How often each playlist's channels are synced, in hours. Existing playlists keep the 12 hours they had.
ALTER TABLE "Source" ADD COLUMN "syncEveryHours" INTEGER NOT NULL DEFAULT 12;

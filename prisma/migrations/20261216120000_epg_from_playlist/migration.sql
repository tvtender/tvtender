-- Guide feeds added from a playlist's url-tvg links may only reach internet addresses.
ALTER TABLE "EpgSource" ADD COLUMN "fromPlaylist" BOOLEAN NOT NULL DEFAULT false;

-- Feeds added that way before this column existed.
UPDATE "EpgSource" SET "fromPlaylist" = true WHERE "sourceId" IS NOT NULL AND "url" IS NOT NULL AND "name" = 'Playlist guide (url-tvg)';

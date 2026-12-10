-- CreateTable
-- Episodes are learned when their series is opened, so a table starts empty on an existing database too: an
-- episode played before the series is opened again answers 404, as it did before this table existed.
CREATE TABLE "VodEpisode" (
    "sourceId" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "VodEpisode_pkey" PRIMARY KEY ("sourceId","episodeId")
);

-- AddForeignKey
ALTER TABLE "VodEpisode" ADD CONSTRAINT "VodEpisode_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "Source"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable
-- Starts empty on an existing database too. A film missing here is looked up at the provider on its first play
-- (and stored), so nothing changes for a film that hasn't been seen since the upgrade.
CREATE TABLE "VodFilm" (
    "sourceId" TEXT NOT NULL,
    "filmId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "VodFilm_pkey" PRIMARY KEY ("sourceId","filmId")
);

-- AddForeignKey
ALTER TABLE "VodFilm" ADD CONSTRAINT "VodFilm_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "Source"("id") ON DELETE CASCADE ON UPDATE CASCADE;


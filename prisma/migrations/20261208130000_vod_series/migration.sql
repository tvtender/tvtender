-- CreateEnum
CREATE TYPE "VodKind" AS ENUM ('FILM', 'SERIES');

-- AlterTable
ALTER TABLE "PlayerLogin" ADD COLUMN     "vodEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Source" ADD COLUMN     "vodEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "VodCategory" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "kind" "VodKind" NOT NULL,
    "extId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "hidden" BOOLEAN NOT NULL DEFAULT true,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VodCategory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VodCategory_sourceId_kind_idx" ON "VodCategory"("sourceId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "VodCategory_sourceId_kind_extId_key" ON "VodCategory"("sourceId", "kind", "extId");

-- AddForeignKey
ALTER TABLE "VodCategory" ADD CONSTRAINT "VodCategory_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "Source"("id") ON DELETE CASCADE ON UPDATE CASCADE;

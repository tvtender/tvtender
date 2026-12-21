-- A provider's channel list that suddenly came back much shorter: nothing is removed until it's confirmed.
ALTER TABLE "Source" ADD COLUMN "shortListAt" TIMESTAMP(3),
ADD COLUMN "shortListDetail" TEXT;

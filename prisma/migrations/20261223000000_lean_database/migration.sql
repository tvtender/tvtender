-- Only read by one lookup that doesn't need it, but updated with every channel.
DROP INDEX "Channel_epgChannelId_idx";

-- One-time clean-up: earlier versions rewrote these tables at every refresh and sync, which left them several times
-- larger than their contents. This writes them out again, in the order they are read.
CLUSTER "Program" USING "Program_epgSourceId_epgChannelId_start_idx";
CLUSTER "Channel" USING "Channel_sourceId_categoryId_idx";
CLUSTER "EpgChannel" USING "EpgChannel_epgSourceId_xmltvId_key";
ANALYZE;

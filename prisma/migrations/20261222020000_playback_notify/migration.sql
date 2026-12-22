-- Channels that wouldn't play, as TV Tender Player reports them.
CREATE TABLE "PlaybackProblem" (
    "id" TEXT NOT NULL,
    "loginId" TEXT NOT NULL,
    "channelId" TEXT,
    "channel" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "lastAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "recovered" BOOLEAN NOT NULL DEFAULT false,
    "clearedAt" TIMESTAMP(3),
    CONSTRAINT "PlaybackProblem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PlaybackProblem_loginId_lastAt_idx" ON "PlaybackProblem"("loginId", "lastAt");
CREATE INDEX "PlaybackProblem_lastAt_idx" ON "PlaybackProblem"("lastAt");
ALTER TABLE "PlaybackProblem" ADD CONSTRAINT "PlaybackProblem_loginId_fkey" FOREIGN KEY ("loginId") REFERENCES "PlayerLogin"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlaybackProblem" ADD CONSTRAINT "PlaybackProblem_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TYPE "AlertKind" ADD VALUE 'TV_PLAYBACK';
ALTER TYPE "AlertKind" ADD VALUE 'CHANNEL_DOWN';
ALTER TABLE "AlertSettings" ADD COLUMN "playback" BOOLEAN NOT NULL DEFAULT true;

-- Alerts on the admin's phone through ntfy (off until turned on).
CREATE TABLE "NotifySettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "server" TEXT NOT NULL DEFAULT 'https://ntfy.sh',
    "topicEnc" TEXT,
    "tokenEnc" TEXT,
    "details" BOOLEAN NOT NULL DEFAULT false,
    "resolved" BOOLEAN NOT NULL DEFAULT true,
    "lastSentAt" TIMESTAMP(3),
    "lastError" TEXT,
    CONSTRAINT "NotifySettings_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "Alert" ADD COLUMN "notifiedAt" TIMESTAMP(3),
ADD COLUMN "fixedNotifiedAt" TIMESTAMP(3);

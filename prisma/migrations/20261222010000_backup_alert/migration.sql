-- When the last backup worked, reported by backup.sh and the Windows launcher; "since" is when watching began.
CREATE TABLE "BackupStatus" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "okAt" TIMESTAMP(3),
    "okBytes" BIGINT,
    "failedAt" TIMESTAMP(3),
    CONSTRAINT "BackupStatus_pkey" PRIMARY KEY ("id")
);
INSERT INTO "BackupStatus" ("id") VALUES (1);

ALTER TYPE "AlertKind" ADD VALUE 'BACKUP_OLD';
ALTER TABLE "AlertSettings" ADD COLUMN "backupOld" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "backupDays" INTEGER NOT NULL DEFAULT 3;

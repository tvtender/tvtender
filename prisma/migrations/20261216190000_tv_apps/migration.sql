-- Settings → TV Tender apps, and one-time setup codes on players for the TV Tender app.
CREATE TABLE "AppSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "tvApps" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AppSettings_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "PlayerLogin" ADD COLUMN "appCodeHash" TEXT;
ALTER TABLE "PlayerLogin" ADD COLUMN "appCodeEnc" TEXT;
ALTER TABLE "PlayerLogin" ADD COLUMN "appCodeExpiresAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "PlayerLogin_appCodeHash_key" ON "PlayerLogin"("appCodeHash");

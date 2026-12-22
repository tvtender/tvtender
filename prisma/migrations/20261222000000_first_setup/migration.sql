-- A player's setup page (/tv/<token>): a link or QR code with the steps and login for one TV.
ALTER TABLE "PlayerLogin" ADD COLUMN "setupHash" TEXT,
ADD COLUMN "setupEnc" TEXT,
ADD COLUMN "setupAt" TIMESTAMP(3),
ADD COLUMN "setupExpiresAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "PlayerLogin_setupHash_key" ON "PlayerLogin"("setupHash");

-- "Set up your first TV" on Home: steps the admin said no to.
ALTER TABLE "AppSettings" ADD COLUMN "setupSkipped" TEXT[] DEFAULT ARRAY[]::TEXT[];

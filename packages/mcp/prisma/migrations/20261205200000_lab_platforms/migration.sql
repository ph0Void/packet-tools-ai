ALTER TABLE "DeviceProviderMcp" ADD COLUMN "insecureTls" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "DeviceProviderMcp" ADD COLUMN "defaultTarget" TEXT;

-- SQLite stores enums as TEXT without CHECK constraints, so the new
-- TypeDeviceMcp values EVE_NG, PNETLAB and CONTAINERLAB need no DDL.

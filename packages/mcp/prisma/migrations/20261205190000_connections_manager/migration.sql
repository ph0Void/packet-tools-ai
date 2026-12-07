ALTER TABLE "DeviceProviderMcp" ADD COLUMN "privateKey" TEXT;
ALTER TABLE "DeviceProviderMcp" ADD COLUMN "enablePassword" TEXT;
ALTER TABLE "DeviceProviderMcp" ADD COLUMN "isDefault" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "DeviceProviderMcp_protocol_isDefault_idx" ON "DeviceProviderMcp"("protocol", "isDefault");

CREATE TABLE "McpSetting" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

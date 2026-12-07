-- CreateTable
CREATE TABLE "CronJobDevice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cronJobId" TEXT NOT NULL,
    "deviceProviderId" TEXT NOT NULL,
    "orden" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CronJobDevice_cronJobId_fkey" FOREIGN KEY ("cronJobId") REFERENCES "CronJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CronJobDevice_deviceProviderId_fkey" FOREIGN KEY ("deviceProviderId") REFERENCES "DeviceProviders" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "CronJobDevice_deviceProviderId_idx" ON "CronJobDevice"("deviceProviderId");

-- CreateIndex
CREATE UNIQUE INDEX "CronJobDevice_cronJobId_deviceProviderId_key" ON "CronJobDevice"("cronJobId", "deviceProviderId");

-- Data migration: todo job con dispositivo legacy pasa a tener ese equipo en la pivote.
-- El id no tiene default en la BD (Prisma lo genera con cuid); aqui basta un hex unico.
INSERT INTO "CronJobDevice" ("id", "cronJobId", "deviceProviderId", "orden", "createdAt")
SELECT lower(hex(randomblob(12))), "id", "deviceProviderId", 0, CURRENT_TIMESTAMP
FROM "CronJob"
WHERE "deviceProviderId" IS NOT NULL;

-- AlterTable
ALTER TABLE "CronJob" ADD COLUMN "restrictToDevices" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: todo job que hoy tiene equipos en la pivote queda restringido a ellos. Los que
-- nunca tuvieron equipos conservan el comportamiento anterior (sin allowlist).
UPDATE "CronJob"
SET "restrictToDevices" = true
WHERE EXISTS (
  SELECT 1
  FROM "CronJobDevice"
  WHERE "CronJobDevice"."cronJobId" = "CronJob"."id"
);

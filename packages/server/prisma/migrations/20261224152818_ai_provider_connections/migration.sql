-- CreateTable
CREATE TABLE "AiProviderConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'CUSTOM',
    "baseUrl" TEXT,
    "apiKey" TEXT,
    "apiKeyEncrypted" TEXT,
    "headers" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ModelProvider" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'CUSTOM',
    "modelName" TEXT NOT NULL,
    "typeModel" TEXT NOT NULL DEFAULT 'CHAT',
    "baseUrl" TEXT,
    "apiKey" TEXT,
    "contextWindow" INTEGER,
    "temperature" REAL NOT NULL DEFAULT 0.7,
    "maxOutputTokens" INTEGER,
    "protocol" TEXT,
    "capabilities" JSONB,
    "headers" JSONB,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "fallbackGroup" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "apiKeyEncrypted" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "userPermission" TEXT NOT NULL DEFAULT 'STAFF,ADMIN,CLIENT',
    "configurationId" TEXT,
    "connectionId" TEXT,
    CONSTRAINT "ModelProvider_configurationId_fkey" FOREIGN KEY ("configurationId") REFERENCES "Configuration" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ModelProvider_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AiProviderConnection" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ModelProvider" ("apiKey", "apiKeyEncrypted", "baseUrl", "capabilities", "configurationId", "contextWindow", "createdAt", "fallbackGroup", "headers", "id", "isActive", "isDefault", "maxOutputTokens", "modelName", "name", "priority", "protocol", "provider", "temperature", "typeModel", "updatedAt", "userPermission") SELECT "apiKey", "apiKeyEncrypted", "baseUrl", "capabilities", "configurationId", "contextWindow", "createdAt", "fallbackGroup", "headers", "id", "isActive", "isDefault", "maxOutputTokens", "modelName", "name", "priority", "protocol", "provider", "temperature", "typeModel", "updatedAt", "userPermission" FROM "ModelProvider";
DROP TABLE "ModelProvider";
ALTER TABLE "new_ModelProvider" RENAME TO "ModelProvider";
CREATE INDEX "ModelProvider_connectionId_idx" ON "ModelProvider"("connectionId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- Backfill idempotente: agrupa las filas existentes con credenciales idénticas en una
-- conexión y las vincula. Si el grupo tiene una sola fila conserva su nombre; si agrupa
-- varias usa '<PROVIDER> connection'. `IS` compara NULL con NULL en SQLite.
INSERT INTO "AiProviderConnection" (
    "id",
    "name",
    "provider",
    "baseUrl",
    "apiKey",
    "apiKeyEncrypted",
    "headers",
    "createdAt",
    "updatedAt"
)
SELECT
    'conn_' || lower(hex(randomblob(12))),
    CASE
        WHEN COUNT(*) = 1 THEN MIN(m."name")
        ELSE MIN(m."provider") || ' connection'
    END,
    m."provider",
    m."baseUrl",
    m."apiKey",
    m."apiKeyEncrypted",
    m."headers",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "ModelProvider" m
WHERE m."connectionId" IS NULL
  AND NOT EXISTS (
      SELECT 1
      FROM "AiProviderConnection" c
      WHERE c."provider" = m."provider"
        AND c."baseUrl" IS m."baseUrl"
        AND c."apiKey" IS m."apiKey"
        AND c."apiKeyEncrypted" IS m."apiKeyEncrypted"
        AND c."headers" IS m."headers"
  )
GROUP BY m."provider", m."baseUrl", m."apiKey", m."apiKeyEncrypted", m."headers";

UPDATE "ModelProvider"
SET "connectionId" = (
    SELECT c."id"
    FROM "AiProviderConnection" c
    WHERE c."provider" = "ModelProvider"."provider"
      AND c."baseUrl" IS "ModelProvider"."baseUrl"
      AND c."apiKey" IS "ModelProvider"."apiKey"
      AND c."apiKeyEncrypted" IS "ModelProvider"."apiKeyEncrypted"
      AND c."headers" IS "ModelProvider"."headers"
    LIMIT 1
)
WHERE "connectionId" IS NULL;

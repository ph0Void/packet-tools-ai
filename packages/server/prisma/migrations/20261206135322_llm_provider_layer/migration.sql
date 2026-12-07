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
    CONSTRAINT "ModelProvider_configurationId_fkey" FOREIGN KEY ("configurationId") REFERENCES "Configuration" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_ModelProvider" ("apiKey", "baseUrl", "configurationId", "contextWindow", "createdAt", "id", "isActive", "modelName", "name", "provider", "temperature", "typeModel", "updatedAt", "userPermission") SELECT "apiKey", "baseUrl", "configurationId", "contextWindow", "createdAt", "id", "isActive", "modelName", "name", "provider", "temperature", "typeModel", "updatedAt", "userPermission" FROM "ModelProvider";
DROP TABLE "ModelProvider";
ALTER TABLE "new_ModelProvider" RENAME TO "ModelProvider";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

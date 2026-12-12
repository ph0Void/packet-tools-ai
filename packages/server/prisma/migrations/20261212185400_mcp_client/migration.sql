-- AlterTable
ALTER TABLE "Chat" ADD COLUMN "mcpServerIds" JSONB;

-- CreateTable
CREATE TABLE "McpServer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "transport" TEXT NOT NULL DEFAULT 'HTTP',
    "url" TEXT,
    "command" TEXT,
    "args" JSONB,
    "envEncrypted" TEXT,
    "headersEncrypted" TEXT,
    "autoLoad" BOOLEAN NOT NULL DEFAULT false,
    "autoApprove" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "lastError" TEXT,
    "lastCheckedAt" DATETIME,
    "syncedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "createdById" TEXT,
    CONSTRAINT "McpServer_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "McpTool" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "mcpServerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "description" TEXT,
    "inputSchema" JSONB,
    "annotations" JSONB,
    "readOnlyHint" BOOLEAN NOT NULL DEFAULT false,
    "destructiveHint" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "syncedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpTool_mcpServerId_fkey" FOREIGN KEY ("mcpServerId") REFERENCES "McpServer" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "McpServer_slug_key" ON "McpServer"("slug");

-- CreateIndex
CREATE INDEX "McpServer_enabled_autoLoad_idx" ON "McpServer"("enabled", "autoLoad");

-- CreateIndex
CREATE INDEX "McpTool_mcpServerId_enabled_idx" ON "McpTool"("mcpServerId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "McpTool_mcpServerId_name_key" ON "McpTool"("mcpServerId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "McpTool_mcpServerId_alias_key" ON "McpTool"("mcpServerId", "alias");

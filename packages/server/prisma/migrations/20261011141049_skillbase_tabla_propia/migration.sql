-- Migración de las skills a su tabla propia (SkillBase).
--
-- El enum `TypeDataBase` pierde el valor `SKILL`: en SQLite los enums son columnas TEXT
-- sin CHECK constraint, así que Prisma no emite SQL por ese cambio y las filas antigas
-- siguen escribiendo 'SKILL' hasta que se limpien. Eso es intencionado: el barrido de
-- datos lo hace `scripts/migrate-skills.ts`, NO esta migración.
--
-- Motivo de que el backfill viva en el script y no aquí: derivar el slug exige quitar
-- acentos y colapsar separadores, y SQLite no tiene REGEXP (el bundle de better-sqlite3
-- no lo registra), así que no se puede reproducir `slugify()` en SQL sin duplicar la
-- lógica en dos sitios y que diverjan. El script es idempotente y acepta --dry-run:
--
--   npx tsx scripts/migrate-skills.ts --dry-run   # siempre primero
--   npx tsx scripts/migrate-skills.ts
--
-- Hasta que corra, las skills antiguas siguen legibles en `KnowledgeBase WHERE
-- type='SKILL'` pero ningún código las lee: el agente ya consulta `SkillBase`.

-- CreateTable
CREATE TABLE "SkillBase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "content" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "createdById" TEXT,
    CONSTRAINT "SkillBase_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "SkillBase_slug_key" ON "SkillBase"("slug");

-- CreateIndex
CREATE INDEX "SkillBase_enabled_idx" ON "SkillBase"("enabled");

-- CreateIndex
CREATE INDEX "SkillBase_updatedAt_idx" ON "SkillBase"("updatedAt");

-- CreateIndex
CREATE INDEX "KnowledgeBase_type_idx" ON "KnowledgeBase"("type");

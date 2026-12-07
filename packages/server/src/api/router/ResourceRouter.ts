import { Router } from "express";
import { z } from "zod";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { authMiddleware } from "@/middleware/auth.middleware";
import { requireRoles } from "@/middleware/role.middleware";
import { Role } from "@/prisma/generated/enums";
import { Logger } from "@/utils/Logger";
import { encryptHeaderValues, encryptSecret } from "@/llm/secrets";

type Model = "user" | "chat" | "alert" | "deviceProviders" | "topology" | "modelProvider" | "configuration" | "cronJob" | "knowledgeBase";
const dataSchema = z.record(z.string(), z.any());
const MASKED_SECRET = "[configured]";

// No hay lista de cabeceras "sensibles": cualquier valor es un secreto potencial
// (`x-goog-api-key`, `api_key`, `X-Auth-Token`…). Se conservan las claves, nunca los valores.
function maskHeaders(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const masked: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    masked[key] = MASKED_SECRET;
  }
  return masked;
}

const safe = (value: any): any => {
  if (!value) return value;
  if (Array.isArray(value)) return value.map(safe);
  const copy = { ...value };
  delete copy.password;
  delete copy.token;
  if (copy.apiKeyEncrypted || copy.apiKey) copy.apiKey = MASKED_SECRET;
  delete copy.apiKeyEncrypted;
  if (copy.headers) copy.headers = maskHeaders(copy.headers);
  return copy;
};

function normalizeInt(value: unknown, min: number): number | undefined {
  if (value === "" || value === null || value === undefined) return undefined;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(parsed) || parsed < min) return undefined;
  return Math.round(parsed);
}

function parseObjectField(value: unknown): Record<string, unknown> | undefined {
  if (value === "" || value === null || value === undefined) return undefined;
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  return parsed as Record<string, unknown>;
}

function normalizeBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === 1 || value === "1") return true;
  if (value === "false" || value === 0 || value === "0") return false;
  return undefined;
}

export function resourceRouter(model: Model, options: { roles?: Role[]; ownerField?: string; scopeReads?: boolean; adminMutations?: boolean; afterWrite?: () => void | Promise<void> } = {}) {
  const router = Router();
  const db = () => (prismaClient as any)[model];
  const roles = options.roles ?? [Role.ADMIN, Role.STAFF, Role.USER];

  const sanitizePayload = (payload: Record<string, any>) => {
    if (model !== "modelProvider") return payload;
    const clean = { ...payload };
    // El cliente nunca escribe un ciphertext arbitrario: solo se cifra lo que llega en claro.
    delete clean.apiKeyEncrypted;

    if (typeof clean.apiKey === "string" && clean.apiKey.trim() && clean.apiKey.trim() !== MASKED_SECRET) {
      clean.apiKeyEncrypted = encryptSecret(clean.apiKey.trim());
      clean.apiKey = null;
    } else {
      delete clean.apiKey;
    }

    for (const field of ["contextWindow", "maxOutputTokens"] as const) {
      const parsed = normalizeInt(clean[field], 1);
      if (parsed === undefined) delete clean[field];
      else clean[field] = parsed;
    }

    const priority = normalizeInt(clean.priority, Number.NEGATIVE_INFINITY);
    if (priority === undefined) delete clean.priority;
    else clean.priority = priority;

    for (const field of ["headers", "capabilities"] as const) {
      if (!(field in clean)) continue;
      const parsed = parseObjectField(clean[field]);
      if (parsed === undefined) {
        delete clean[field];
        continue;
      }
      // Si el cliente reenvía una cabecera enmascarada, se ignora el campo para conservar las guardadas.
      if (field === "headers" && Object.values(parsed).includes(MASKED_SECRET)) {
        delete clean.headers;
        continue;
      }
      // Las cabeceras pueden llevar credenciales (x-goog-api-key, X-Auth-Token…):
      // se cifran en reposo igual que la API key, sin cambiar el esquema.
      clean[field] = field === "headers" ? encryptHeaderValues(parsed) : parsed;
    }

    if ("isDefault" in clean) {
      const normalized = normalizeBoolean(clean.isDefault);
      if (normalized === undefined) delete clean.isDefault;
      else clean.isDefault = normalized;
    }

    return clean;
  };

  const runAfterWrite = async () => {
    if (!options.afterWrite) return;
    try {
      await options.afterWrite();
    } catch (error) {

      Logger.error({ message: "resourceRouter: error en el callback afterWrite", data: error });
    }
  };

  router.use(authMiddleware);
  router.get("/", async (req, res, next) => { try { const where = options.scopeReads !== false && options.ownerField && req.user?.role !== Role.ADMIN && req.user?.role !== Role.STAFF ? { [options.ownerField]: req.user!.id } : {}; const rows = await db().findMany({ where, orderBy: { createdAt: "desc" } }); res.json({ success: true, message: "Datos obtenidos", data: safe(rows) }); } catch (e) { next(e); } });
  router.get("/:id", async (req, res, next) => { try { const row = await db().findUnique({ where: { id: req.params.id } }); if (!row) return res.status(404).json({ success: false, message: "Recurso no encontrado", data: null }); res.json({ success: true, message: "Dato obtenido", data: safe(row) }); } catch (e) { next(e); } });
  router.post("/", requireRoles(...roles), async (req, res, next) => { try { const input = dataSchema.parse(req.body); const data = { ...sanitizePayload(input) }; if (options.ownerField && !data[options.ownerField]) data[options.ownerField] = req.user!.id; const row = await db().create({ data }); await runAfterWrite(); res.status(201).json({ success: true, message: "Recurso creado", data: safe(row) }); } catch (e) { next(e); } });
  router.put("/:id", requireRoles(...roles), async (req, res, next) => { try { const row = await db().update({ where: { id: req.params.id }, data: sanitizePayload(dataSchema.parse(req.body)) }); await runAfterWrite(); res.json({ success: true, message: "Recurso actualizado", data: safe(row) }); } catch (e) { next(e); } });
  router.patch("/:id", requireRoles(...roles), async (req, res, next) => { try { const row = await db().update({ where: { id: req.params.id }, data: sanitizePayload(dataSchema.parse(req.body)) }); await runAfterWrite(); res.json({ success: true, message: "Recurso actualizado", data: safe(row) }); } catch (e) { next(e); } });
  router.delete("/:id", requireRoles(...roles), async (req, res, next) => { try { const row = await db().delete({ where: { id: req.params.id } }); await runAfterWrite(); res.json({ success: true, message: "Recurso eliminado", data: safe(row) }); } catch (e) { next(e); } });
  return router;
}

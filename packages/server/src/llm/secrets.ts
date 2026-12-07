import crypto from "node:crypto";
import { envConfig } from "@/config/EnvConfig";
import { Logger } from "@/utils/Logger";

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const MASKED_KEY = "[configured]";

let cachedKey: Buffer | null = null;
let warnedDerivedKey = false;

function parseConfiguredKey(raw: string, source: string): Buffer {
  const value = raw.trim();
  if (!value) throw new Error(`La variable ${source} está vacía.`);

  if (/^[a-f0-9]{64}$/i.test(value)) {
    return Buffer.from(value, "hex");
  }

  const base64 = Buffer.from(value, "base64");
  if (base64.length === KEY_BYTES && /^[A-Za-z0-9+/_=-]+$/.test(value)) {
    return base64;
  }

  if (value.length >= KEY_BYTES) {
    return crypto.createHash("sha256").update(value, "utf8").digest();
  }

  throw new Error(
    `La variable ${source} no es una clave válida: usa 32 bytes en base64, 64 caracteres hex o al menos 32 caracteres.`,
  );
}

function deriveFromJwt(): Buffer {
  if (!warnedDerivedKey) {
    warnedDerivedKey = true;
    Logger.warning({
      message:
        "[LLM_SECRETS] Usando una clave derivada de JWT_SECRET para cifrar las API keys de los proveedores. Configura LLM_SECRET_KEY (recomendado) en el .env.",
    });
  }
  return crypto
    .createHash("sha256")
    .update(`packet-tools-llm-secret:${envConfig.JWT_SECRET}`, "utf8")
    .digest();
}

function resolveKey(): Buffer {
  if (cachedKey) return cachedKey;
  if (envConfig.LLM_SECRET_KEY?.trim()) {
    cachedKey = parseConfiguredKey(envConfig.LLM_SECRET_KEY, "LLM_SECRET_KEY");
    return cachedKey;
  }
  if (envConfig.APP_SECRET_KEY?.trim()) {
    cachedKey = parseConfiguredKey(envConfig.APP_SECRET_KEY, "APP_SECRET_KEY");
    return cachedKey;
  }
  cachedKey = deriveFromJwt();
  return cachedKey;
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", resolveKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plain, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

export function decryptSecret(payload: string): string {
  try {
    const [version, ivB64, tagB64, dataB64] = payload.split(":");
    if (version !== VERSION || !ivB64 || !tagB64 || !dataB64) {
      throw new Error("formato inválido");
    }
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new Error("longitudes inválidas");
    }
    const decipher = crypto.createDecipheriv("aes-256-gcm", resolveKey(), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64")),
      decipher.final(),
    ]);
    return plain.toString("utf8");
  } catch {
    // Nunca se incluye el ciphertext ni la clave en el mensaje.
    throw new Error("No se pudo descifrar la API Key del proveedor.");
  }
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  if (!value) return false;
  const parts = value.split(":");
  return (
    parts.length === 4 &&
    parts[0] === VERSION &&
    parts.every((part) => part.length > 0)
  );
}

export function resolveProviderApiKey(record: {
  apiKey?: string | null;
  apiKeyEncrypted?: string | null;
}): string | null {
  if (record.apiKeyEncrypted?.trim()) {
    return decryptSecret(record.apiKeyEncrypted.trim());
  }
  const plain = record.apiKey?.trim();
  return plain ? plain : null;
}

/**
 * Cifra cada valor de cabecera para guardarlo en reposo. Solo conserva cadenas no vacías
 * y descarta la máscara (que significa "no tocar lo guardado").
 */
export function encryptHeaderValues(
  headers: Record<string, unknown>,
): Record<string, string> {
  const encrypted: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value !== "string") continue;
    const plain = value.trim();
    if (!plain || plain === MASKED_KEY) continue;
    encrypted[key] = encryptSecret(plain);
  }
  return encrypted;
}

/**
 * Devuelve las cabeceras en claro para usarlas en una petición: descifra los valores
 * cifrados y respeta el texto plano heredado (filas antiguas). `null` si no hay ninguna.
 */
export function resolveProviderHeaders(
  headers: unknown,
): Record<string, string> | null {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return null;
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (typeof value !== "string") continue;
    const raw = value.trim();
    if (!raw) continue;
    resolved[key] = isEncryptedSecret(raw) ? decryptSecret(raw) : raw;
  }
  return Object.keys(resolved).length > 0 ? resolved : null;
}

export function encryptProviderApiKey(
  plain: string | null | undefined,
): { apiKeyEncrypted: string | null; apiKey: null } {
  const value = plain?.trim();
  if (!value || value === MASKED_KEY) {
    return { apiKeyEncrypted: null, apiKey: null };
  }
  return { apiKeyEncrypted: encryptSecret(value), apiKey: null };
}

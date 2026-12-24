/**
 * Resolución centralizada de credenciales: un `ModelProvider` puede estar vinculado a una
 * `AiProviderConnection` (1:N). La conexión es la fuente autoritativa de `provider`,
 * `baseUrl`, `apiKey`, `apiKeyEncrypted` y `headers`; los campos legacy de la fila quedan
 * como fallback solo cuando no hay conexión.
 */
export const MASKED_SECRET = "[configured]";

export interface ProviderConnectionRecord {
  id?: string;
  name?: string | null;
  provider?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null;
  apiKeyEncrypted?: string | null;
  headers?: unknown;
}

export interface CredentialFields {
  provider?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null;
  apiKeyEncrypted?: string | null;
  headers?: unknown;
}

export interface WithConnectionFields extends CredentialFields {
  connection?: ProviderConnectionRecord | null;
}

/**
 * Devuelve una copia del registro donde, si `record.connection` existe, las credenciales
 * salen siempre de la conexión (aunque sus valores sean `null`). Sin conexión conserva los
 * campos de la fila. Nunca muta el registro recibido.
 */
export function withConnectionCredentials<T extends WithConnectionFields>(record: T): T {
  const connection = record.connection;
  if (!connection) return record;
  return {
    ...record,
    provider: connection.provider ?? record.provider,
    baseUrl: connection.baseUrl ?? null,
    apiKey: connection.apiKey ?? null,
    apiKeyEncrypted: connection.apiKeyEncrypted ?? null,
    headers: connection.headers ?? null,
  };
}

/** `true` si el registro (ya fusionado con su conexión) tiene API Key guardada. */
export function hasConfiguredApiKey(record: {
  apiKey?: string | null;
  apiKeyEncrypted?: string | null;
}): boolean {
  return Boolean(record.apiKeyEncrypted?.trim() || record.apiKey?.trim());
}

/** Enmascara las cabeceras conservando solo las claves, igual que `ResourceRouter`. */
export function maskHeaders(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value as Record<string, unknown>);
  if (keys.length === 0) return null;
  const masked: Record<string, string> = {};
  for (const key of keys) masked[key] = MASKED_SECRET;
  return masked;
}

export type LabErrorCode =
  | "AUTH"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "TIMEOUT"
  | "TLS"
  | "UNSUPPORTED"
  | "INVALID"
  | "OPERATION_FAILED"
  | "PROVIDER";

const STATUS_BY_CODE: Record<LabErrorCode, number> = {
  AUTH: 502,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TIMEOUT: 504,
  TLS: 502,
  UNSUPPORTED: 400,
  INVALID: 400,
  OPERATION_FAILED: 502,
  PROVIDER: 502,
};

export class LabError extends Error {
  readonly code: LabErrorCode;
  readonly statusCode: number;
  readonly detalle: string | null;

  constructor(code: LabErrorCode, message: string, detalle: string | null = null) {
    super(message);
    this.name = "LabError";
    this.code = code;
    this.statusCode = STATUS_BY_CODE[code];
    this.detalle = detalle;
  }
}

export function esErrorTls(mensaje: unknown): boolean {
  const texto = String(mensaje ?? "");
  return /(SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID|certificate|self[- ]signed|CERT_)/i.test(
    texto,
  );
}

export function errorDeRed(mensaje: unknown): LabError {
  const texto = String(mensaje ?? "error desconocido");
  if (esErrorTls(texto)) {
    return new LabError(
      "TLS",
      "El certificado TLS del servidor de laboratorio no es válido o es autofirmado. " +
        "Si el servidor es de confianza, desactiva la verificación TLS para ese servidor concreto.",
      texto,
    );
  }
  if (/timeout|ETIMEDOUT|timed out/i.test(texto)) {
    return new LabError(
      "TIMEOUT",
      "El servidor de laboratorio no respondió a tiempo. Comprueba que es accesible y que LAB_HTTP_TIMEOUT_MS es suficiente.",
      texto,
    );
  }
  return new LabError(
    "PROVIDER",
    `No se pudo conectar con el servidor de laboratorio: ${texto}`,
    texto,
  );
}

export function mensajeDeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "error desconocido");
}

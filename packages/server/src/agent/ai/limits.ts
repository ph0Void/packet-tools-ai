import { envConfig } from "@/config/EnvConfig";

/**
 * `AGENT_MAX_OUTPUT_TOKENS` es un tope DURO intencional (coste y latencia), no un valor
 * sugerido. Si el modelo declara un máximo menor, se usa el menor (`Math.min`): nunca se
 * pide más de lo que el modelo admite ni más de lo configurado.
 */
export function resolverMaxOutputTokens(
  maxDelModelo?: number | null,
): number {
  const tope = envConfig.AGENT_MAX_OUTPUT_TOKENS;
  if (
    typeof maxDelModelo === "number" &&
    Number.isFinite(maxDelModelo) &&
    maxDelModelo > 0
  ) {
    return Math.min(tope, maxDelModelo);
  }
  return tope;
}

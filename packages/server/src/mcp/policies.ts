import type { ToolPolicyEntry } from "@/agent/security/ToolPolicy";
import type { McpToolConServidor } from "./types";

const LIMITE_ETIQUETA = 120;

/**
 * Política de una tool MCP (D3): `readOnlyHint` se ejecuta directo, el resto pide HITL,
 * `autoApprove` del servidor salta la confirmación de lo reversible y `destructiveHint`
 * nunca se auto-aprueba. El mapa resultante se pasa a `buildTools` como `policies` para
 * que `withApproval` no caiga en el `getToolPolicy` fail-closed.
 *
 * Las dos anotaciones son campos **independientes**: un servidor puede declarar las dos a
 * la vez, y entonces gana la destructiva (`mutating` + `autoApprove: false` + `dangerous`).
 * Sin esta regla, `readOnlyHint: true` abría el atajo de `approval.ts` y se saltaba el
 * bloqueo de riesgo sin canal.
 */
export function politicaDeToolMcp({
  tool,
  servidor,
}: McpToolConServidor): ToolPolicyEntry {
  const destructiva = tool.destructiveHint === true;
  const soloLectura = tool.readOnlyHint === true && !destructiva;
  const etiqueta = `${servidor.name} · ${tool.name}`;

  return {
    access: soloLectura ? "readonly" : "mutating",
    kind: "mcp",
    label:
      etiqueta.length > LIMITE_ETIQUETA
        ? `${etiqueta.slice(0, LIMITE_ETIQUETA - 1)}…`
        : etiqueta,
    autoApprove: !destructiva && (soloLectura || servidor.autoApprove),
    ...(destructiva ? { risk: "dangerous" as const } : {}),
  };
}

/** Políticas por alias, listas para `ToolBuildOptions.policies`. */
export function politicasDeToolsMcp(
  entradas: readonly McpToolConServidor[],
): Record<string, ToolPolicyEntry> {
  const politicas: Record<string, ToolPolicyEntry> = {};
  for (const entrada of entradas) {
    if (!entrada.tool.enabled || !entrada.servidor.enabled) continue;
    politicas[entrada.tool.alias] = politicaDeToolMcp(entrada);
  }
  return politicas;
}

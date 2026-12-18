import { z } from "zod";
import type { ConnectionContext } from "../terminal/ConnectionResolver";

export const deepConnectionSchema = z.object({
  name: z.string().nullable().optional(),
  protocol: z.string().nullable().optional(),
  typeDevice: z.string().nullable().optional(),
  alive: z.boolean().default(false),
});

export const deepTurnContextSchema = z.object({

  role: z.string().default("ADMIN"),

  provider: z.string().optional(),

  connection: deepConnectionSchema.nullable().default(null),

  ragPrefetched: z.boolean().default(false),

  webRequired: z.boolean().default(false),

  // `@plan` pone el turno en modo planificación: el middleware de plan filtra las tools
  // mutantes y la delegación, y el supervisor investiga + propone sin ejecutar. Con
  // default (como las demás banderas) para que cron y el arnés de evals no tengan que
  // pasar el campo.
  planRequired: z.boolean().default(false),

  skillRequested: z.string().nullable().default(null),

  chatId: z.string().optional(),

  origin: z.string().default("chat"),

  // Slugs de los servidores MCP que el turno puede cargar (`@mcp:<slug>`, selector del
  // chat y `autoLoad`). Viaja como contexto para que el prompt y la estimación de tokens
  // sepan qué bloque MCP se inyectó.
  mcpServers: z.array(z.string()).default([]),

  // Allowlist de equipos del turno: cuando está activa (job agéntico CON equipos), ninguna
  // tool puede usar un `providerId` que no esté en la lista. `null` = sin restricción.
  deviceAllowlist: z.array(z.string()).nullable().default(null),
});

export type DeepTurnContext = z.infer<typeof deepTurnContextSchema>;
export type DeepConnection = z.infer<typeof deepConnectionSchema>;

export function toDeepConnection(
  connection: ConnectionContext | null | undefined,
): DeepConnection | null {
  if (!connection) return null;
  return {
    name: connection.name ?? null,
    protocol: connection.protocol ?? null,
    typeDevice: connection.typeDevice ?? null,
    alive: Boolean(connection.alive),
  };
}

export const DEFAULT_TURN_CONTEXT: DeepTurnContext = deepTurnContextSchema.parse({
  role: "ADMIN",
});

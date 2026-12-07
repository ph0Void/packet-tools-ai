/** Lógica pura del modo autónomo por conversación (sin React ni fetch). */

export function puedeCambiarModoAutonomo(role: string | null | undefined): boolean {
  return role === "ADMIN" || role === "STAFF";
}

export function resolverModoAutonomo(
  chatAutonomous: Readonly<Record<string, boolean>>,
  chatId: string | null,
  modoPorDefecto: boolean,
): boolean {
  return chatId ? (chatAutonomous[chatId] ?? modoPorDefecto) : modoPorDefecto;
}

export function urlModoAutonomo(apiBase: string, chatId: string): string {
  return `${apiBase.replace(/\/+$/, "")}/api/chats/${encodeURIComponent(chatId)}/autonomous`;
}

export function numeroAprobaciones(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : 0;
}

export function claveToastAprobaciones(count: number): "one" | "many" {
  return count === 1 ? "one" : "many";
}

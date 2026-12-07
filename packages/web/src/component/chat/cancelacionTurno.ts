/** Ruta exacta de cancelación del backend (directa, con cookie; sin rewrite). */
export function urlCancelarTurno(apiBase: string, chatId: string): string {
  const base = (apiBase ?? "").replace(/\/+$/, "");
  return `${base}/api/chats/${encodeURIComponent(chatId)}/cancel`;
}

export function opcionesCancelacionTurno(): RequestInit {
  return {
    method: "POST",
    credentials: "include",
    keepalive: true,
    cache: "no-store",
  };
}

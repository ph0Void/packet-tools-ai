declare global {
  interface Window {
    __PACKET_TOOLS_RUNTIME__?: {
      backendUrl?: string;
      version?: string;
      runtime?: string;
      updateToken?: string;
    };
  }
}

export function backendUrl(): string {
  const runtime =
    typeof window !== "undefined"
      ? window.__PACKET_TOOLS_RUNTIME__?.backendUrl
      : undefined;
  const raw =
    typeof runtime === "string" && runtime.trim().length > 0
      ? runtime
      : process.env.NEXT_PUBLIC_BACKEND_URL ?? "";
  return raw.replace(/\/+$/, "");
}

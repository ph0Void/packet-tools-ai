export function serverBackendUrl(): string {
  const raw =
    process.env.PACKET_TOOLS_BACKEND_URL ||
    process.env.NEXT_PUBLIC_BACKEND_URL ||
    "http://localhost:7531";
  return raw.replace(/\/+$/, "");
}

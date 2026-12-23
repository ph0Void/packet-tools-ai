export const DATA_EVENTS = {
  models: "packet-tools:models-changed",
  mcp: "packet-tools:mcp-changed",
} as const;

export function emitDataEvent(name: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(name));
}

export function subscribeDataEvent(
  name: string,
  listener: () => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => listener();
  window.addEventListener(name, handler);
  return () => window.removeEventListener(name, handler);
}

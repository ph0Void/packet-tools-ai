export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function compactText(
  text: string,
  maxChars: number,
  etiqueta = "output",
): string {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return text;
  if (text.length <= maxChars) return text;
  const cabeza = Math.ceil(maxChars * 0.6);
  const cola = Math.max(0, maxChars - cabeza);
  const omitidos = text.length - cabeza - cola;
  return (
    `${text.slice(0, cabeza)}\n` +
    `…[${etiqueta}: ${omitidos} chars omitted of ${text.length}]…\n` +
    `${cola > 0 ? text.slice(-cola) : ""}`
  );
}

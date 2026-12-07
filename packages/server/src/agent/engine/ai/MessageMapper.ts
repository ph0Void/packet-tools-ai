import type { ModelMessage } from "ai";

export interface PersistedMessageRow {
  role: string;
  content: string;
}

function roleOf(message: ModelMessage): string {
  return String(message.role);
}

export function toModelMessages(rows: PersistedMessageRow[]): ModelMessage[] {
  const messages: ModelMessage[] = [];
  for (const row of rows) {
    const content = row.content ?? "";
    if (row.role === "user") {
      messages.push({ role: "user", content });
    } else if (row.role === "assistant") {
      messages.push({ role: "assistant", content });
    } else if (row.role === "system") {
      messages.push({ role: "system", content });
    }
  }
  return messages;
}

export function textFromMessage(message: ModelMessage): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part !== "object" || part === null) return "";
      const text = (part as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

export function toPersistedRows(messages: ModelMessage[]): PersistedMessageRow[] {
  return messages
    .filter((message) => {
      const role = roleOf(message);
      return role === "user" || role === "assistant" || role === "system";
    })
    .map((message) => ({ role: roleOf(message), content: textFromMessage(message) }));
}

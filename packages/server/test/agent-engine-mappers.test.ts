import { describe, expect, it } from "vitest";
import {
  textFromMessage,
  toModelMessages,
  toPersistedRows,
} from "@/agent/engine/ai/MessageMapper";
import { mapFullStream } from "@/agent/engine/ai/EventMapper";
import {
  normalizeToolResult,
  toAiSdkTool,
} from "@/agent/engine/ai/ToolAdapter";

async function collect(parts: unknown[]) {
  async function* source() {
    for (const part of parts) yield part;
  }
  const events = [];
  for await (const event of mapFullStream(source())) events.push(event);
  return events;
}

describe("MessageMapper", () => {
  it("mapea filas de DB a ModelMessage y vuelve a filas", () => {
    const messages = toModelMessages([
      { role: "system", content: "sys" },
      { role: "user", content: "hola" },
      { role: "assistant", content: "respuesta" },
      { role: "tool", content: "ignorado" },
    ]);
    expect(messages).toHaveLength(3);
    expect(textFromMessage(messages[1])).toBe("hola");
    expect(toPersistedRows(messages)).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "hola" },
      { role: "assistant", content: "respuesta" },
    ]);
  });
});

describe("EventMapper", () => {
  it("traduce el fullStream a eventos de turno e ignora lo desconocido", async () => {
    const events = await collect([
      { type: "text-delta", text: "hola" },
      { type: "reasoning-delta", text: "pienso" },
      { type: "tool-call", toolCallId: "t1", toolName: "search", input: { q: "x" } },
      { type: "tool-result", toolCallId: "t1", toolName: "search", output: { ok: true } },
      { type: "tool-error", toolCallId: "t2", toolName: "bad", error: { status: 400 } },
      { type: "finish-step", usage: { inputTokens: 1 }, finishReason: "stop" },
      { type: "finish", finishReason: "stop", totalUsage: { totalTokens: 3 } },
      { type: "mystery-part" },
    ]);

    expect(events.map((event) => event.type)).toEqual([
      "text_delta",
      "reasoning",
      "tool_call_start",
      "tool_call_result",
      "tool_call_result",
      "agent_progress",
      "finish",
    ]);
    const failed = events[4].data as { success: boolean; status: string };
    expect(failed.success).toBe(false);
    expect(failed.status).toBe("error");
  });

  it("emite error y abort", async () => {
    const events = await collect([
      { type: "error", error: { status: 429 } },
      { type: "abort" },
    ]);
    expect(events[0].type).toBe("error");
    expect((events[0].data as { code: string }).code).toBe("RATE_LIMIT");
    expect(events[1].type).toBe("error");
  });
});

describe("ToolAdapter", () => {
  it("normaliza resultados heterogéneos", () => {
    expect(normalizeToolResult("texto")).toBe("texto");
    expect(normalizeToolResult({ content: "dentro" })).toBe("dentro");
    expect(normalizeToolResult({ a: 1 })).toBe('{"a":1}');
    expect(normalizeToolResult(42)).toBe("42");
    expect(normalizeToolResult(null)).toBe("");
  });

  it("invoca la tool original y devuelve texto", async () => {
    const adapted = toAiSdkTool({
      name: "echo",
      description: "eco",
      schema: { type: "object", properties: { value: { type: "string" } } },
      invoke: async (input) => ({ content: `eco:${(input as { value: string }).value}` }),
    });
    const execute = adapted.execute as (
      input: unknown,
      options: { abortSignal?: AbortSignal },
    ) => Promise<unknown>;
    await expect(execute({ value: "hola" }, {})).resolves.toBe("eco:hola");
  });
});

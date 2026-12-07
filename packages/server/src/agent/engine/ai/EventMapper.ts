import { classifyLlmError, messageOf } from "@/llm/errors";
import type { TurnEvent } from "../AgentEngine";

type StreamPart = Record<string, unknown>;

function asPart(value: unknown): StreamPart | null {
  return value && typeof value === "object" ? (value as StreamPart) : null;
}

function textOf(part: StreamPart): string {
  const text = part.text ?? part.delta ?? part.textDelta;
  return typeof text === "string" ? text : "";
}

function idOf(part: StreamPart): string {
  const id = part.toolCallId ?? part.id ?? part.tool_call_id;
  return typeof id === "string" ? id : "";
}

function nameOf(part: StreamPart): string {
  const name = part.toolName ?? part.name;
  return typeof name === "string" ? name : "";
}

export function normalizeToolOutput(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    const content = (value as { content?: unknown }).content;
    if (typeof content === "string") return content;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function inputOf(part: StreamPart): unknown {
  return part.input ?? part.args ?? {};
}

export async function* mapFullStream(
  stream: AsyncIterable<unknown>,
): AsyncIterable<TurnEvent> {
  for await (const raw of stream) {
    const part = asPart(raw);
    if (!part || typeof part.type !== "string") continue;

    switch (part.type) {
      case "text-delta": {
        const content = textOf(part);
        if (content) yield { type: "text_delta", data: { content } };
        break;
      }
      case "reasoning-delta": {
        const content = textOf(part);
        if (content) yield { type: "reasoning", data: { content } };
        break;
      }
      case "tool-call": {
        yield {
          type: "tool_call_start",
          data: { id: idOf(part), name: nameOf(part), input: inputOf(part) },
        };
        break;
      }
      case "tool-result": {
        yield {
          type: "tool_call_result",
          data: {
            id: idOf(part),
            name: nameOf(part),
            input: inputOf(part),
            output: normalizeToolOutput(part.output ?? part.result),
            status: "completed",
            success: true,
          },
        };
        break;
      }
      case "tool-error": {
        const error = classifyLlmError(part.error, { provider: null, model: null });
        yield {
          type: "tool_call_result",
          data: {
            id: idOf(part),
            name: nameOf(part),
            input: inputOf(part),
            output: messageOf(part.error),
            status: "error",
            success: false,
            code: error.code,
          },
        };
        break;
      }
      case "tool-approval-request": {
        yield {
          type: "tool_approval_required",
          data: { id: idOf(part), name: nameOf(part), input: inputOf(part) },
        };
        break;
      }
      case "finish-step": {
        yield {
          type: "agent_progress",
          data: { usage: part.usage ?? null, finishReason: part.finishReason ?? null },
        };
        break;
      }
      case "finish": {
        yield {
          type: "finish",
          data: {
            finishReason: part.finishReason ?? null,
            usage: part.totalUsage ?? part.usage ?? null,
          },
        };
        break;
      }
      case "error": {
        const error = classifyLlmError(part.error, { provider: null, model: null });
        yield {
          type: "error",
          data: { message: messageOf(part.error), code: error.code },
        };
        break;
      }
      case "abort": {
        yield { type: "error", data: { message: "Turno cancelado.", code: "cancelled" } };
        break;
      }
      default:
        break;
    }
  }
}

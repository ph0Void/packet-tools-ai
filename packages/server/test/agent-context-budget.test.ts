import { describe, expect, it } from "vitest";
import type { ModelMessage } from "ai";
import {
  LIMITE_CONTEXTO_DESCONOCIDO,
  estimarContextoDePaso,
  limiteDeContexto,
  podarContextoDePaso,
} from "@/agent/ai/contextBudget";
import { estimarTokensMensajes } from "@/agent/deep/metrics";

function contieneTipoDeTool(mensajes: ModelMessage[]): boolean {
  return JSON.stringify(mensajes).includes('"type":"tool-');
}

describe("limiteDeContexto", () => {
  it("aplica el 0.7 a ventanas conocidas", () => {
    expect(limiteDeContexto(128000)).toBe(89600);
  });

  it("impone un mínimo de 4000 tokens", () => {
    expect(limiteDeContexto(1000)).toBe(4000);
    expect(limiteDeContexto(4000)).toBe(4000);
  });

  it("usa el límite conservador si la ventana es desconocida", () => {
    expect(LIMITE_CONTEXTO_DESCONOCIDO).toBe(20_000);
    expect(limiteDeContexto(null)).toBe(20_000);
    expect(limiteDeContexto(undefined)).toBe(20_000);
    expect(limiteDeContexto(0)).toBe(20_000);
  });
});

describe("estimarContextoDePaso", () => {
  it("toma el máximo entre la estimación local y tokensUltimoPaso", () => {
    const messages: ModelMessage[] = [{ role: "user", content: "hola" }];
    const instructions = "x".repeat(400);

    const local = estimarContextoDePaso({ messages, instructions });
    expect(local).toBe(estimarTokensMensajes(messages) + 100);

    expect(
      estimarContextoDePaso({ messages, instructions, tokensUltimoPaso: 5000 }),
    ).toBe(5000);
    expect(
      estimarContextoDePaso({ messages, instructions, tokensUltimoPaso: 1 }),
    ).toBe(local);
  });
});

describe("podarContextoDePaso", () => {
  it("no poda si el contexto está bajo el límite", () => {
    const messages: ModelMessage[] = [
      { role: "user", content: "consulta" },
      { role: "assistant", content: "respuesta" },
    ];
    expect(
      podarContextoDePaso({ messages, contextWindow: 128000 }),
    ).toBeUndefined();
  });

  it("poda tool-calls/resultados antiguos cuando excede el límite", () => {
    const messages: ModelMessage[] = [
      { role: "user", content: "consulta inicial" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "tc-1",
            toolName: "ssh_execute",
            input: { command: "show running-config" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "tc-1",
            toolName: "ssh_execute",
            output: { type: "text", value: "R".repeat(60000) },
          },
        ],
      },
      { role: "assistant", content: "respuesta final" },
    ];

    const antes = estimarTokensMensajes(messages);
    expect(antes).toBeGreaterThan(limiteDeContexto(8000));
    expect(contieneTipoDeTool(messages)).toBe(true);

    const podados = podarContextoDePaso({ messages, contextWindow: 8000 });
    expect(podados).toBeDefined();
    expect(contieneTipoDeTool(podados!)).toBe(false);
    const ultimo = podados![podados!.length - 1];
    expect(ultimo.role).toBe("assistant");
    expect(ultimo.content).toBe("respuesta final");
    expect(estimarTokensMensajes(podados!)).toBeLessThan(antes);
  });

  it("devuelve undefined si solo hay texto y pruneMessages no reduce", () => {
    const messages: ModelMessage[] = [
      { role: "user", content: "T".repeat(100000) },
    ];
    expect(estimarTokensMensajes(messages)).toBeGreaterThan(
      limiteDeContexto(8000),
    );
    expect(podarContextoDePaso({ messages, contextWindow: 8000 })).toBeUndefined();
  });
});

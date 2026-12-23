import { describe, expect, it } from "vitest";
import { prepararHistorial, presupuestoHistorial } from "@/agent/deep/history";
import { limiteDeContexto } from "@/agent/ai/contextBudget";

function textoDe(mensaje: { content: unknown }): string {
  return typeof mensaje.content === "string"
    ? mensaje.content
    : JSON.stringify(mensaje.content);
}

describe("prepararHistorial", () => {
  it("recorta cada mensaje según su rol con compactText", () => {
    const largoUsuario = "u".repeat(1000);
    const largoAsistente = "a".repeat(1000);

    const resultado = prepararHistorial(
      [
        { role: "user", content: largoUsuario },
        { role: "assistant", content: largoAsistente },
      ],
      { maxTokens: 10000, maxUserChars: 100, maxAssistantChars: 50 },
    );

    expect(resultado).toHaveLength(2);
    const usuario = textoDe(resultado[0]);
    const asistente = textoDe(resultado[1]);
    expect(usuario).toContain("chars omitted");
    expect(usuario.length).toBeLessThan(largoUsuario.length);
    expect(usuario.length).toBeLessThanOrEqual(100 + 80);
    expect(asistente).toContain("chars omitted");
    expect(asistente.length).toBeLessThan(largoAsistente.length);
    expect(asistente.length).toBeLessThanOrEqual(50 + 80);
  });

  it("conserva los más recientes en orden cronológico y descarta los antiguos sin huecos", () => {
    const mensajes = [
      { role: "user" as const, content: `PRIMERO ${"a".repeat(392)}` },
      { role: "assistant" as const, content: `SEGUNDO ${"b".repeat(392)}` },
      { role: "user" as const, content: `TERCERO ${"c".repeat(392)}` },
      { role: "assistant" as const, content: `CUARTO ${"d".repeat(392)}` },
    ];

    const resultado = prepararHistorial(mensajes, {
      maxTokens: 250,
      maxUserChars: 10000,
      maxAssistantChars: 10000,
    });

    expect(resultado).toHaveLength(2);
    expect(resultado[0].role).toBe("user");
    expect(resultado[1].role).toBe("assistant");
    expect(textoDe(resultado[0])).toContain("TERCERO");
    expect(textoDe(resultado[1])).toContain("CUARTO");
    expect(resultado.some((m) => textoDe(m).includes("PRIMERO"))).toBe(false);
    expect(resultado.some((m) => textoDe(m).includes("SEGUNDO"))).toBe(false);
  });

  it("si el más reciente excede el presupuesto se trunca y queda solo", () => {
    const contenido = `RECIENTE ${"z".repeat(5000)}`;
    const resultado = prepararHistorial(
      [
        { role: "user", content: "antiguo" },
        { role: "user", content: contenido },
      ],
      { maxTokens: 200, maxUserChars: 10000, maxAssistantChars: 10000 },
    );

    expect(resultado).toHaveLength(1);
    expect(resultado[0].role).toBe("user");
    const texto = textoDe(resultado[0]);
    expect(texto).toContain("RECIENTE");
    expect(texto).toContain("chars omitted");
    expect(texto.length).toBeLessThan(contenido.length);
  });

  it("presupuesto <= 100 devuelve lista vacía", () => {
    const mensajes = [{ role: "user" as const, content: "hola" }];
    expect(
      prepararHistorial(mensajes, {
        maxTokens: 100,
        maxUserChars: 1000,
        maxAssistantChars: 1000,
      }),
    ).toEqual([]);
    expect(
      prepararHistorial(mensajes, {
        maxTokens: 42,
        maxUserChars: 1000,
        maxAssistantChars: 1000,
      }),
    ).toEqual([]);
    expect(
      prepararHistorial(mensajes, {
        maxTokens: 0,
        maxUserChars: 1000,
        maxAssistantChars: 1000,
      }),
    ).toEqual([]);
  });

  it("elimina el prefijo de mensajes assistant", () => {
    const resultado = prepararHistorial(
      [
        { role: "assistant", content: "inicio" },
        { role: "user", content: "pregunta" },
        { role: "assistant", content: "respuesta" },
      ],
      { maxTokens: 10000, maxUserChars: 1000, maxAssistantChars: 1000 },
    );

    expect(resultado).toHaveLength(2);
    expect(resultado[0].role).toBe("user");
    expect(resultado[0].content).toBe("pregunta");
    expect(resultado[1].role).toBe("assistant");
    expect(resultado[1].content).toBe("respuesta");
  });
});

describe("presupuestoHistorial", () => {
  it("acota al 50% del límite efectivo de la ventana", () => {
    expect(limiteDeContexto(8000)).toBe(5600);
    expect(presupuestoHistorial(10000, 8000)).toBe(2800);
  });

  it("usa el límite conservador cuando la ventana es desconocida", () => {
    expect(presupuestoHistorial(10000, null)).toBe(10000);
    expect(presupuestoHistorial(10000)).toBe(10000);
  });

  it("una ventana grande no supera maxTokens", () => {
    expect(presupuestoHistorial(10000, 128000)).toBe(10000);
  });

  it("maxTokens <= 0 devuelve 0", () => {
    expect(presupuestoHistorial(0, 128000)).toBe(0);
    expect(presupuestoHistorial(-10, 8000)).toBe(0);
  });

  it("maxTokens no finito usa el tope del modelo", () => {
    expect(presupuestoHistorial(Number.POSITIVE_INFINITY, 8000)).toBe(2800);
    expect(presupuestoHistorial(Number.NaN, 8000)).toBe(2800);
  });
});

import { describe, expect, it } from "vitest";
import {
  acumularUsoPaso,
  mantenerUsoMonotonico,
  mismoUso,
  toUsage,
  type AgentUsage,
  type ProviderUsage,
} from "@/agent/deep/turn";
import { payloadUsoEnVivo } from "@/api/router/usoEnVivo";

function uso(parcial: Partial<AgentUsage> = {}): AgentUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    contextTokens: 0,
    costUsd: null,
    model: "m",
    fallbackUsed: false,
    ...parcial,
  };
}

describe("acumulador de uso por paso", () => {
  it("primer paso: el acumulado es ese paso y totalTokens sale de entrada+salida", () => {
    const acumulado = acumularUsoPaso(undefined, {
      inputTokens: 120,
      outputTokens: 30,
      inputTokenDetails: { cacheReadTokens: 40, cacheWriteTokens: 5 },
      outputTokenDetails: { reasoningTokens: 10 },
    });
    expect(acumulado).toEqual({
      inputTokens: 120,
      outputTokens: 30,
      totalTokens: 150,
      inputTokenDetails: { cacheReadTokens: 40, cacheWriteTokens: 5 },
      outputTokenDetails: { reasoningTokens: 10 },
    });
  });

  it("varios pasos: los contadores se suman y no se pierden los detalles", () => {
    let acumulado: ProviderUsage | undefined;
    acumulado = acumularUsoPaso(acumulado, {
      inputTokens: 100,
      outputTokens: 20,
      inputTokenDetails: { cacheReadTokens: 30, cacheWriteTokens: 2 },
      outputTokenDetails: { reasoningTokens: 5 },
    });
    acumulado = acumularUsoPaso(acumulado, {
      inputTokens: 50,
      outputTokens: 10,
      inputTokenDetails: { cacheReadTokens: 10, cacheWriteTokens: 1 },
      outputTokenDetails: { reasoningTokens: 3 },
    });
    expect(acumulado).toEqual({
      inputTokens: 150,
      outputTokens: 30,
      totalTokens: 180,
      inputTokenDetails: { cacheReadTokens: 40, cacheWriteTokens: 3 },
      outputTokenDetails: { reasoningTokens: 8 },
    });
  });

  it("campos ausentes o inválidos cuentan como 0, nunca NaN", () => {
    const acumulado = acumularUsoPaso(
      { inputTokens: 10 },
      {
        outputTokens: undefined,
        inputTokenDetails: {},
        outputTokenDetails: undefined,
      } as ProviderUsage,
    );
    expect(acumulado.inputTokens).toBe(10);
    expect(acumulado.outputTokens).toBe(0);
    expect(acumulado.totalTokens).toBe(10);
    expect(acumulado.inputTokenDetails?.cacheReadTokens).toBe(0);
    expect(acumulado.outputTokenDetails?.reasoningTokens).toBe(0);
  });

  it("un paso que no declara totalTokens no deja el total del turno corto", () => {
    const primero = acumularUsoPaso(undefined, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    const segundo = acumularUsoPaso(primero, { inputTokens: 7, outputTokens: 3 });
    expect(segundo.totalTokens).toBe(25);
  });
});

describe("toUsage del turno", () => {
  it("contextTokens es el del ÚLTIMO paso y los totales son acumulativos", () => {
    const acumulado = acumularUsoPaso(
      acumularUsoPaso(undefined, { inputTokens: 900, outputTokens: 100 }),
      { inputTokens: 1200, outputTokens: 200 },
    );
    const ultimoPaso = { inputTokens: 1100, outputTokens: 250 };
    const result = toUsage(acumulado, ultimoPaso);
    expect(result.inputTokens).toBe(2100);
    expect(result.outputTokens).toBe(300);
    expect(result.totalTokens).toBe(2400);
    // Tamaño del contexto: solo el último paso, no la suma.
    expect(result.contextTokens).toBe(1350);
  });

  it("contextTokens no suma dos veces cache read/write ni reasoning", () => {
    const ultimoPaso = {
      inputTokens: 1100,
      outputTokens: 250,
      inputTokenDetails: { cacheReadTokens: 400, cacheWriteTokens: 50 },
      outputTokenDetails: { reasoningTokens: 30 },
    };
    const result = toUsage(ultimoPaso, ultimoPaso);
    expect(result.contextTokens).toBe(1350);
    expect(result.contextTokens).not.toBe(1830);
  });

  it("el total autoritativo del finish gana sobre el derivado", () => {
    const result = toUsage(
      { inputTokens: 30, outputTokens: 12, totalTokens: 50 },
      { inputTokens: 20, outputTokens: 10 },
    );
    expect(result.totalTokens).toBe(50);
    expect(result.contextTokens).toBe(30);
  });

  it("sin datos de proveedor devuelve ceros", () => {
    const result = toUsage(undefined, undefined);
    expect(result.totalTokens).toBe(0);
    expect(result.contextTokens).toBe(0);
    expect(result.costUsd).toBeNull();
  });
});

describe("monotonía y deduplicación de eventos usage", () => {
  it("un uso regresivo del proveedor no hace retroceder los acumulados", () => {
    const previo = uso({ inputTokens: 500, outputTokens: 100, totalTokens: 600, contextTokens: 700 });
    const actual = uso({ inputTokens: 200, outputTokens: 40, totalTokens: 240, contextTokens: 260 });
    const result = mantenerUsoMonotonico(previo, actual);
    expect(result.inputTokens).toBe(500);
    expect(result.outputTokens).toBe(100);
    expect(result.totalTokens).toBe(600);
    expect(result.contextTokens).toBe(260);
  });

  it("sin uso previo no se altera el actual", () => {
    const actual = uso({ inputTokens: 5, totalTokens: 5, contextTokens: 5 });
    expect(mantenerUsoMonotonico(null, actual)).toEqual(actual);
  });

  it("detecta el evento idéntico para no repetirlo", () => {
    const primero = uso({ inputTokens: 10, totalTokens: 10, contextTokens: 40 });
    expect(mismoUso(null, primero)).toBe(false);
    expect(mismoUso(primero, { ...primero })).toBe(true);
    expect(mismoUso(primero, { ...primero, contextTokens: 41 })).toBe(false);
    expect(mismoUso(primero, { ...primero, fallbackUsed: true })).toBe(false);
    expect(mismoUso(primero, { ...primero, model: "otro" })).toBe(false);
  });
});

describe("payload SSE de uso en vivo (nivel chat)", () => {
  it("suma el histórico del chat con el turno y usa el contexto actual", () => {
    const payload = payloadUsoEnVivo(
      { totalInputTokens: 1000, totalOutputTokens: 200, totalCachedInputTokens: 50, totalTokens: 1200 },
      uso({
        inputTokens: 300,
        outputTokens: 60,
        totalTokens: 360,
        cachedInputTokens: 20,
        contextTokens: 900,
        costUsd: 0.01,
      }),
      128000,
    );
    expect(payload.totalInputTokens).toBe(1300);
    expect(payload.totalOutputTokens).toBe(260);
    expect(payload.totalCachedInputTokens).toBe(70);
    expect(payload.totalTokens).toBe(1560);
    expect(payload.contextTokens).toBe(900);
    expect(payload.contextWindow).toBe(128000);
    expect(payload.costUsd).toBe(0.01);
    expect(payload.updatedAt).toBeInstanceOf(Date);
  });

  it("cada paso creciente del turno produce totales monótonos", () => {
    const chat = { totalInputTokens: 100, totalOutputTokens: 10, totalCachedInputTokens: 0, totalTokens: 110 };
    let acumulado: ProviderUsage | undefined;
    const valores: number[] = [];
    for (const paso of [
      { inputTokens: 80, outputTokens: 20 },
      { inputTokens: 120, outputTokens: 30 },
      { inputTokens: 150, outputTokens: 45 },
    ]) {
      acumulado = acumularUsoPaso(acumulado, paso);
      valores.push(payloadUsoEnVivo(chat, toUsage(acumulado, paso), null).totalTokens);
    }
    expect(valores).toEqual([210, 360, 555]);
    expect(valores).toEqual([...valores].sort((a, b) => a - b));
  });
});

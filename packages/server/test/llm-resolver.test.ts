import { describe, expect, it } from "vitest";
import { ModelResolver, selectModelRefs, toModelRef } from "@/llm/resolver";
import type { ProviderRecord } from "@/llm/types";

function record(overrides: Partial<ProviderRecord>): ProviderRecord {
  return {
    id: "id",
    name: "Provider",
    provider: "OPENAI",
    modelName: "gpt-4o",
    typeModel: "CHAT",
    isActive: true,
    ...overrides,
  };
}

const RECORDS: ProviderRecord[] = [
  record({ id: "openai-explicit", provider: "OPENAI", priority: 0 }),
  record({ id: "default", provider: "ANTHROPIC", modelName: "claude-sonnet", isDefault: true, priority: 0 }),
  record({ id: "high", provider: "DEEPSEEK", modelName: "deepseek-chat", priority: 10 }),
  record({ id: "embedding", typeModel: "EMBEDDING", provider: "OPENAI", modelName: "text-embedding-3-small" }),
  record({ id: "admin-only", provider: "GOOGLE", modelName: "gemini-2.5", userPermission: "ADMIN" }),
];

describe("ModelResolver", () => {
  it("prioriza el proveedor explícito", () => {
    const refs = selectModelRefs(RECORDS, { providerId: "openai-explicit", role: "STAFF" });
    expect(refs[0].providerId).toBe("openai-explicit");
  });

  it("usa el default antes que la prioridad", () => {
    const refs = selectModelRefs(RECORDS, { role: "STAFF" });
    expect(refs[0].providerId).toBe("default");
  });

  it("filtra por tipo y por rol", () => {
    const refs = selectModelRefs(RECORDS, { role: "USER", task: "specialist" });
    expect(refs.some((ref) => ref.providerId === "embedding")).toBe(false);
    expect(refs.some((ref) => ref.providerId === "admin-only")).toBe(false);

    const embeddingRefs = selectModelRefs(RECORDS, { role: "ADMIN", task: "embedding" });
    expect(embeddingRefs.map((ref) => ref.providerId)).toEqual(["embedding"]);
  });

  it("mapea protocolo, capacidades y precio del catálogo", () => {
    const ref = toModelRef(record({ id: "a", provider: "ANTHROPIC", modelName: "claude-sonnet" }));
    expect(ref.protocol).toBe("anthropic");
    expect(ref.capabilities.image).toBe(true);
    expect(ref.contextWindow).toBe(200000);
  });

  it("agrupa fallbacks dentro del mismo fallbackGroup", async () => {
    const resolver = new ModelResolver({
      listProviders: () => [
        record({ id: "primary", isDefault: true, fallbackGroup: "a", priority: 5 }),
        record({ id: "same", fallbackGroup: "a", priority: 4 }),
        record({ id: "other", fallbackGroup: "b", priority: 3 }),
        record({ id: "sin-grupo", priority: 2 }),
      ],
    });
    const resolved = await resolver.resolve({ role: "STAFF" });
    expect(resolved.primary.providerId).toBe("primary");
    expect(resolved.fallbacks.map((ref) => ref.providerId)).toEqual(["same"]);
  });

  it("sin fallbackGroup en el primario no hay respaldos", async () => {
    const resolver = new ModelResolver({
      listProviders: () => [
        record({ id: "primary", isDefault: true, priority: 5 }),
        record({ id: "grupo", fallbackGroup: "a", priority: 4 }),
        record({ id: "suelto", priority: 3 }),
      ],
    });
    const resolved = await resolver.resolve({ role: "STAFF" });
    expect(resolved.primary.providerId).toBe("primary");
    expect(resolved.fallbacks).toEqual([]);
  });

  it("excluye un respaldo del grupo que no soporta tools", async () => {
    const resolver = new ModelResolver({
      listProviders: () => [
        record({ id: "primary", isDefault: true, fallbackGroup: "a", priority: 5 }),
        record({
          id: "sin-tools",
          fallbackGroup: "a",
          priority: 4,
          capabilities: { tools: false },
        }),
        record({ id: "con-tools", fallbackGroup: "a", priority: 3 }),
      ],
    });
    const resolved = await resolver.resolve({ role: "STAFF" });
    expect(resolved.primary.capabilities.tools).toBe(true);
    expect(resolved.fallbacks.map((ref) => ref.providerId)).toEqual(["con-tools"]);
  });

  it("aplica permisos de rol fail-closed y el valor por defecto", () => {
    const sinPermiso = record({ id: "vacio", userPermission: "" });
    expect(selectModelRefs([sinPermiso], { role: "ADMIN" })).toEqual([]);
    expect(selectModelRefs([sinPermiso], { role: "USER" })).toEqual([]);

    const todos = record({ id: "todos", userPermission: "ALL" });
    expect(selectModelRefs([todos], { role: "USER" }).map((ref) => ref.providerId)).toEqual([
      "todos",
    ]);

    const sinCampo = record({ id: "sin-campo" });
    expect(
      selectModelRefs([sinCampo], { role: "STAFF" }).map((ref) => ref.providerId),
    ).toEqual(["sin-campo"]);
    expect(
      selectModelRefs([sinCampo], { role: "CLIENT" }).map((ref) => ref.providerId),
    ).toEqual(["sin-campo"]);
  });

  it("lanza UNSUPPORTED si no hay modelos activos", async () => {
    const resolver = new ModelResolver({ listProviders: () => [] });
    await expect(resolver.resolve({ role: "USER" })).rejects.toMatchObject({
      code: "UNSUPPORTED",
    });
  });
});

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { app } from "@/app";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { configService } from "@/service/ConfigService";
import { DiscoveryError, discoverModels } from "@/llm/discovery";
import { resolveProviderApiKey } from "@/llm/secrets";
import { adminBearer, createTestUser, publicApi, removeTestUser } from "./helpers";

const RUN_ID = `vitest_aiprov_${Date.now()}`;

const connectionIds: string[] = [];
const modelIds: string[] = [];
const createdUsers: string[] = [];

function stubFetch(payload: unknown, status = 200) {
  const fn = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

/** Devuelve un `Response` real: el AI SDK lee el cuerpo como stream. */
function stubFetchResponse(payload: unknown, status = 200) {
  const fn = vi.fn(
    async () =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

function leerCabecera(init: RequestInit | undefined, nombre: string): string | null {
  const headers = init?.headers as
    | Record<string, string>
    | { get?: (name: string) => string | null }
    | undefined;
  if (!headers) return null;
  if (typeof (headers as { get?: unknown }).get === "function") {
    return (headers as { get: (name: string) => string | null }).get(nombre);
  }
  const buscada = nombre.toLowerCase();
  for (const [clave, valor] of Object.entries(headers as Record<string, string>)) {
    if (clave.toLowerCase() === buscada) return String(valor);
  }
  return null;
}

async function loginCookie(user: { username: string; password: string }): Promise<string> {
  const login = await request(app).post("/api/auth/login").send(user);
  return (login.headers["set-cookie"]?.[0] ?? "").split(";")[0];
}

async function crearConexion(payload: Record<string, unknown>) {
  const res = await publicApi()
    .post("/api/ai-providers/connections")
    .set("Authorization", await adminBearer())
    .send(payload);
  if (res.status === 201 && res.body?.data?.connection?.id) {
    connectionIds.push(res.body.data.connection.id);
  }
  return res;
}

async function crearConexionDePrueba(
  opciones: {
    nombre?: string;
    provider?: string;
    baseUrl?: string | null;
    apiKey?: string | null;
    headers?: Record<string, string> | null;
    models?: Array<Record<string, unknown>>;
  } = {},
) {
  return crearConexion({
    name: opciones.nombre ?? `${RUN_ID} conexion`,
    provider: opciones.provider ?? "OPENAI",
    baseUrl: opciones.baseUrl === undefined ? "https://api.openai.com/v1" : opciones.baseUrl,
    apiKey: opciones.apiKey === undefined ? "sk-vieja" : opciones.apiKey,
    headers: opciones.headers === undefined ? { "X-Trace": "valor-real" } : opciones.headers,
    models: opciones.models ?? [
      { modelName: "gpt-4o-mini", name: `${RUN_ID} gpt-4o-mini` },
      {
        modelName: "text-embedding-3-small",
        name: `${RUN_ID} embedding`,
        typeModel: "EMBEDDING",
      },
    ],
  });
}

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const id of connectionIds.splice(0)) {
    await prismaClient.aiProviderConnection.delete({ where: { id } }).catch(() => undefined);
  }
  for (const id of modelIds.splice(0)) {
    await prismaClient.modelProvider.delete({ where: { id } }).catch(() => undefined);
  }
});

afterAll(async () => {
  await prismaClient.aiProviderConnection
    .deleteMany({ where: { name: { contains: RUN_ID } } })
    .catch(() => undefined);
  await prismaClient.modelProvider
    .deleteMany({ where: { name: { contains: RUN_ID } } })
    .catch(() => undefined);
  for (const username of createdUsers.splice(0)) await removeTestUser(username);
});

describe("discoverModels (adaptadores)", () => {
  it("OpenAI-compatible: URL /models, Bearer, inferencia EMBEDDING, filtrado y dedup", async () => {
    const fn = stubFetch({
      data: [
        { id: "gpt-4o-mini", owned_by: "openai" },
        { id: "text-embedding-3-small" },
        { id: "whisper-1" },
        { id: "tts-1" },
        { id: "dall-e-3" },
        { id: "gpt-4o-realtime-preview" },
        { id: "gpt-4o-mini" },
      ],
    });

    const result = await discoverModels({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1///",
      apiKey: " sk-or-test ",
    });

    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/models");
    expect(leerCabecera(init, "Authorization")).toBe("Bearer sk-or-test");

    expect(result.baseUrl).toBe("https://openrouter.ai/api/v1");
    expect(result.models.map((model) => model.id)).toEqual([
      "gpt-4o-mini",
      "text-embedding-3-small",
    ]);
    expect(result.models[0]).toMatchObject({ id: "gpt-4o-mini", name: "gpt-4o-mini", type: "CHAT" });
    expect(result.models[1]).toMatchObject({
      id: "text-embedding-3-small",
      type: "EMBEDDING",
    });
  });

  it("OpenAI-compatible: acepta array de strings y sin apiKey no envía Authorization", async () => {
    const fn = stubFetch(["gpt-4o", "tts-1", "bge-small-en", "gpt-4o"]);
    const { models } = await discoverModels({
      provider: "OLLAMA",
      baseUrl: "http://localhost:11434/v1",
    });
    expect(models.map((model) => `${model.id}:${model.type}`)).toEqual([
      "bge-small-en:EMBEDDING",
      "gpt-4o:CHAT",
    ]);
    const [, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(leerCabecera(init, "Authorization")).toBeNull();
  });

  it("Gemini: URL por defecto, x-goog-api-key, strip models/ y supportedGenerationMethods", async () => {
    const fn = stubFetch({
      models: [
        {
          name: "models/gemini-2.5-pro",
          displayName: "Gemini 2.5 Pro",
          supportedGenerationMethods: ["generateContent"],
          inputTokenLimit: 1048576,
        },
        {
          name: "models/text-embedding-004",
          displayName: "Text Embedding 004",
          supportedGenerationMethods: ["embedContent"],
          inputTokenLimit: 2048,
        },
        {
          name: "models/solo-conteo",
          supportedGenerationMethods: ["countTokens"],
        },
      ],
    });

    const { models, baseUrl } = await discoverModels({
      provider: "GOOGLE",
      apiKey: "goog-secreta",
    });

    expect(baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta");
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models");
    expect(url).not.toContain("goog-secreta");
    expect(leerCabecera(init, "x-goog-api-key")).toBe("goog-secreta");

    expect(models).toEqual([
      {
        id: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        type: "CHAT",
        contextWindow: 1048576,
        inputModalities: ["text", "image", "audio", "video", "pdf"],
      },
      {
        id: "text-embedding-004",
        name: "Text Embedding 004",
        type: "EMBEDDING",
        contextWindow: 2048,
        inputModalities: ["text"],
      },
    ]);
  });

  it("OpenRouter: architecture.input_modalities normaliza file→pdf y no filtra modelos con audio", async () => {
    stubFetch({
      data: [
        {
          id: "google/gemini-2.5-flash",
          architecture: {
            input_modalities: ["text", "image", "file", "audio"],
            modality: "text+image+file+audio->text",
          },
        },
        {
          id: "openai/gpt-4o-audio-preview",
          architecture: { modality: "text+audio->text" },
        },
        {
          id: "acme/custom-vision",
          input_modalities: ["IMAGE", "desconocida", "document"],
        },
        { id: "openai/whisper-1" },
        { id: "openai/tts-1" },
        { id: "openai/gpt-4o-realtime-preview" },
      ],
    });

    const { models } = await discoverModels({
      provider: "OPENROUTER",
      apiKey: "sk-or-test",
    });

    expect(models.map((model) => model.id)).toEqual([
      "acme/custom-vision",
      "google/gemini-2.5-flash",
      "openai/gpt-4o-audio-preview",
    ]);
    const porId = new Map(models.map((model) => [model.id, model.inputModalities]));
    expect(porId.get("google/gemini-2.5-flash")).toEqual(["text", "image", "audio", "pdf"]);
    expect(porId.get("openai/gpt-4o-audio-preview")).toEqual(["text", "audio"]);
    expect(porId.get("acme/custom-vision")).toEqual(["image", "pdf"]);
  });

  it("sin metadata infiere modalidades por catálogo, heurística o default de marca", async () => {
    stubFetch({
      data: [
        { id: "gpt-4o-mini" },
        { id: "text-embedding-3-small" },
        { id: "modelo-desconocido-vitest" },
        { id: "acme/llava-1.6" },
      ],
    });

    const { models } = await discoverModels({
      provider: "OPENROUTER",
      apiKey: "sk-or-test",
    });

    const porId = new Map(models.map((model) => [model.id, model.inputModalities]));
    expect(porId.get("gpt-4o-mini")).toEqual(["text", "image", "pdf"]);
    expect(porId.get("text-embedding-3-small")).toEqual(["text"]);
    expect(porId.get("modelo-desconocido-vitest")).toEqual(["text"]);
    expect(porId.get("acme/llava-1.6")).toEqual(["text", "image"]);
  });

  it("Anthropic: cabeceras, paginación con after_id y todos CHAT", async () => {
    const fn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: "claude-3-opus", display_name: "Claude 3 Opus" }],
          has_more: true,
          last_id: "claude-3-opus",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: "claude-3-haiku" }],
          has_more: false,
          last_id: "claude-3-haiku",
        }),
      });
    vi.stubGlobal("fetch", fn);

    const { models, baseUrl } = await discoverModels({
      provider: "ANTHROPIC",
      apiKey: "sk-ant-test",
    });

    expect(baseUrl).toBe("https://api.anthropic.com/v1");
    expect(fn).toHaveBeenCalledTimes(2);
    const [url1, init1] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url1).toContain("https://api.anthropic.com/v1/models?");
    expect(leerCabecera(init1, "x-api-key")).toBe("sk-ant-test");
    expect(leerCabecera(init1, "anthropic-version")).toBe("2023-06-01");
    const [url2] = fn.mock.calls[1] as unknown as [string];
    expect(url2).toContain("after_id=claude-3-opus");

    expect(models).toEqual([
      {
        id: "claude-3-haiku",
        name: "claude-3-haiku",
        type: "CHAT",
        contextWindow: null,
        inputModalities: ["text", "image", "pdf"],
      },
      {
        id: "claude-3-opus",
        name: "Claude 3 Opus",
        type: "CHAT",
        contextWindow: null,
        inputModalities: ["text", "image", "pdf"],
      },
    ]);
  });

  it("no llama a fetch si falta URL (CUSTOM) o API Key (OPENAI)", async () => {
    const fn = vi.fn(async () => {
      throw new Error("fetch no debería llamarse");
    });
    vi.stubGlobal("fetch", fn);

    await expect(
      discoverModels({ provider: "CUSTOM" }),
    ).rejects.toMatchObject({ code: "MISSING_BASE_URL", status: 400 });
    await expect(
      discoverModels({ provider: "OPENAI" }),
    ).rejects.toMatchObject({ code: "MISSING_API_KEY", status: 400 });
    await expect(
      discoverModels({ provider: "OPENAI", baseUrl: "no-es-una-url", apiKey: "sk-x" }),
    ).rejects.toMatchObject({ code: "INVALID_URL", status: 400 });
    expect(fn).not.toHaveBeenCalled();
  });

  it("mapea 401/403, 429, timeout y error de red a DiscoveryError tipados", async () => {
    stubFetch({ error: "no" }, 401);
    await expect(
      discoverModels({ provider: "OPENROUTER", apiKey: "sk-mala" }),
    ).rejects.toMatchObject({ code: "AUTH_ERROR", status: 401 });

    stubFetch({ error: "no" }, 403);
    await expect(
      discoverModels({ provider: "OPENROUTER", apiKey: "sk-mala" }),
    ).rejects.toMatchObject({ status: 403 });

    stubFetch({ error: "no" }, 429);
    await expect(
      discoverModels({ provider: "OPENROUTER", apiKey: "sk-mala" }),
    ).rejects.toMatchObject({ code: "RATE_LIMIT", status: 429 });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
      }),
    );
    await expect(
      discoverModels({ provider: "OPENROUTER", apiKey: "sk-mala" }),
    ).rejects.toMatchObject({ code: "TIMEOUT", status: 504 });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw Object.assign(new Error("fetch failed"), { code: "ECONNREFUSED" });
      }),
    );
    await expect(
      discoverModels({ provider: "OLLAMA", baseUrl: "http://127.0.0.1:1/v1" }),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR", status: 502 });
  });
});

describe("POST /api/ai-providers/discover-models", () => {
  it("usa las credenciales guardadas de la conexión y calcula alreadyAdded", async () => {
    const creada = await crearConexionDePrueba({
      nombre: `${RUN_ID} discover conn`,
      provider: "OPENROUTER",
      baseUrl: "https://openrouter.example.test/v1",
      apiKey: "sk-guardada",
      models: [{ modelName: "gpt-4o-mini", name: `${RUN_ID} ya esta` }],
    });
    expect(creada.status).toBe(201);
    const conexionId = creada.body.data.connection.id as string;

    const fn = stubFetch({
      data: [{ id: "gpt-4o-mini" }, { id: "nuevo/modelo" }],
    });

    const res = await publicApi()
      .post("/api/ai-providers/discover-models")
      .set("Authorization", await adminBearer())
      .send({ provider: "OPENROUTER", connectionId: conexionId });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.provider).toBe("OPENROUTER");
    expect(res.body.data.baseUrl).toBe("https://openrouter.example.test/v1");
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.example.test/v1/models");
    expect(leerCabecera(init, "Authorization")).toBe("Bearer sk-guardada");

    const porId = new Map(
      (res.body.data.models as Array<{ id: string; alreadyAdded: boolean }>).map((m) => [
        m.id,
        m.alreadyAdded,
      ]),
    );
    expect(porId.get("gpt-4o-mini")).toBe(true);
    expect(porId.get("nuevo/modelo")).toBe(false);

    const modelos = res.body.data.models as Array<{ id: string; inputModalities: string[] }>;
    expect(modelos.find((m) => m.id === "gpt-4o-mini")?.inputModalities).toEqual([
      "text",
      "image",
      "pdf",
    ]);
    expect(modelos.find((m) => m.id === "nuevo/modelo")?.inputModalities).toEqual(["text"]);

    // La respuesta nunca expone secretos.
    expect(JSON.stringify(res.body)).not.toContain("sk-guardada");
  });

  it("sin connectionId compara contra filas legacy del mismo provider/baseUrl", async () => {
    const legacy = await prismaClient.modelProvider.create({
      data: {
        name: `${RUN_ID} legacy`,
        provider: "OPENROUTER",
        modelName: "legacy-model",
        typeModel: "CHAT",
        baseUrl: "https://otro.example.test/v1",
        isActive: false,
        userPermission: "ADMIN",
      },
    });
    modelIds.push(legacy.id);

    stubFetch({ data: [{ id: "legacy-model" }, { id: "nuevo-model" }] });

    const res = await publicApi()
      .post("/api/ai-providers/discover-models")
      .set("Authorization", await adminBearer())
      .send({
        provider: "OPENROUTER",
        baseUrl: "https://otro.example.test/v1/",
        apiKey: "sk-temporal",
      });

    expect(res.status).toBe(200);
    expect(res.body.data.baseUrl).toBe("https://otro.example.test/v1");
    const porId = new Map(
      (res.body.data.models as Array<{ id: string; alreadyAdded: boolean }>).map((m) => [
        m.id,
        m.alreadyAdded,
      ]),
    );
    expect(porId.get("legacy-model")).toBe(true);
    expect(porId.get("nuevo-model")).toBe(false);
  });

  it("con connectionId y override de baseUrl calcula alreadyAdded contra el destino sobrescrito", async () => {
    const creada = await crearConexionDePrueba({
      nombre: `${RUN_ID} override conn`,
      provider: "OPENROUTER",
      baseUrl: "https://a.example.test/v1",
      apiKey: "sk-conn",
      models: [{ modelName: "modelo-en-a", name: `${RUN_ID} en a` }],
    });
    expect(creada.status).toBe(201);
    const conexionId = creada.body.data.connection.id as string;

    const legacy = await prismaClient.modelProvider.create({
      data: {
        name: `${RUN_ID} legacy b`,
        provider: "OPENROUTER",
        modelName: "modelo-en-b",
        typeModel: "CHAT",
        baseUrl: "https://b.example.test/v1",
        isActive: false,
        userPermission: "ADMIN",
      },
    });
    modelIds.push(legacy.id);

    const fn = stubFetch({ data: [{ id: "modelo-en-a" }, { id: "modelo-en-b" }] });
    const res = await publicApi()
      .post("/api/ai-providers/discover-models")
      .set("Authorization", await adminBearer())
      .send({ connectionId: conexionId, baseUrl: "https://b.example.test/v1" });

    expect(res.status).toBe(200);
    const [url] = fn.mock.calls[0] as unknown as [string];
    expect(url).toBe("https://b.example.test/v1/models");
    const porId = new Map(
      (res.body.data.models as Array<{ id: string; alreadyAdded: boolean }>).map((m) => [
        m.id,
        m.alreadyAdded,
      ]),
    );
    // El destino sobrescrito manda: el modelo de la conexión no cuenta como agregado.
    expect(porId.get("modelo-en-a")).toBe(false);
    expect(porId.get("modelo-en-b")).toBe(true);
  });

  it("devuelve 404 si la conexión no existe, 400 sin apiKey y 401 si el proveedor rechaza la clave", async () => {
    const sinConexion = await publicApi()
      .post("/api/ai-providers/discover-models")
      .set("Authorization", await adminBearer())
      .send({ provider: "OPENAI", connectionId: "conn-inexistente-vitest" });
    expect(sinConexion.status).toBe(404);
    expect(sinConexion.body.success).toBe(false);

    const fn = vi.fn(async () => {
      throw new Error("fetch no debería llamarse");
    });
    vi.stubGlobal("fetch", fn);
    const sinKey = await publicApi()
      .post("/api/ai-providers/discover-models")
      .set("Authorization", await adminBearer())
      .send({ provider: "OPENAI" });
    expect(sinKey.status).toBe(400);
    expect(sinKey.body.success).toBe(false);
    expect(String(sinKey.body.message)).toMatch(/API Key/i);
    expect(fn).not.toHaveBeenCalled();

    stubFetch({ error: "unauthorized" }, 401);
    const rechazada = await publicApi()
      .post("/api/ai-providers/discover-models")
      .set("Authorization", await adminBearer())
      .send({ provider: "OPENAI", apiKey: "sk-mala" });
    expect(rechazada.status).toBe(401);
    expect(rechazada.body.success).toBe(false);
    expect(String(rechazada.body.message)).toMatch(/API Key/i);
  });
});

describe("Conexiones de proveedor (/api/ai-providers)", () => {
  it("exige ADMIN: 401 sin token y 403 para USER y STAFF", async () => {
    const sinToken = await publicApi().get("/api/ai-providers/connections");
    expect(sinToken.status).toBe(401);

    const usuario = await createTestUser("USER");
    createdUsers.push(usuario.username);
    const cookieUsuario = await loginCookie(usuario);
    const comoUser = await publicApi()
      .get("/api/ai-providers/connections")
      .set("Cookie", cookieUsuario);
    expect(comoUser.status).toBe(403);

    const staff = await createTestUser("STAFF");
    createdUsers.push(staff.username);
    const cookieStaff = await loginCookie(staff);
    const comoStaff = await publicApi()
      .get("/api/ai-providers/connections")
      .set("Cookie", cookieStaff);
    expect(comoStaff.status).toBe(403);

    const crear = await publicApi()
      .post("/api/ai-providers/connections")
      .set("Cookie", cookieStaff)
      .send({
        name: `${RUN_ID} prohibida`,
        provider: "OPENAI",
        models: [{ modelName: "gpt-4o-mini" }],
      });
    expect(crear.status).toBe(403);
  });

  it("crea conexión + modelos en lote con secretos cifrados, deduplicados y sin exponerlos", async () => {
    const res = await crearConexion({
      name: `${RUN_ID} OpenRouter`,
      provider: "OPENROUTER",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-secreta",
      headers: { "X-Title": "Packet Tools" },
      models: [
        {
          modelName: "openai/gpt-4o-mini",
          name: "GPT-4o mini",
          typeModel: "CHAT",
          contextWindow: 128000,
          temperature: 0.5,
        },
        { modelName: "openai/gpt-4o-mini" },
        { modelName: "text-embedding-3-small", typeModel: "EMBEDDING" },
      ],
    });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    const conexion = res.body.data.connection;
    expect(conexion.name).toBe(`${RUN_ID} OpenRouter`);
    expect(conexion.provider).toBe("OPENROUTER");
    expect(conexion.baseUrl).toBe("https://openrouter.ai/api/v1");
    expect(conexion.apiKey).toBe("[configured]");
    expect(conexion.headers).toEqual({ "X-Title": "[configured]" });
    expect(conexion.modelCount).toBe(2);
    expect(res.body.data.skipped).toEqual(["openai/gpt-4o-mini"]);
    expect(JSON.stringify(res.body)).not.toContain("sk-or-secreta");
    expect(JSON.stringify(res.body)).not.toContain("apiKeyEncrypted");

    const [primero, segundo] = conexion.models;
    expect(primero).toMatchObject({
      name: "GPT-4o mini",
      provider: "OPENROUTER",
      modelName: "openai/gpt-4o-mini",
      typeModel: "CHAT",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "[configured]",
      contextWindow: 128000,
      temperature: 0.5,
      isActive: true,
      userPermission: "USER,STAFF,ADMIN",
      connectionId: conexion.id,
      connectionName: conexion.name,
      hasApiKey: true,
    });
    expect(segundo).toMatchObject({
      modelName: "text-embedding-3-small",
      typeModel: "EMBEDDING",
      name: "text-embedding-3-small",
      hasApiKey: true,
    });

    const fila = await prismaClient.aiProviderConnection.findUniqueOrThrow({
      where: { id: conexion.id },
    });
    expect(fila.apiKey).toBeNull();
    expect(fila.apiKeyEncrypted?.startsWith("v1:")).toBe(true);
    expect(fila.apiKeyEncrypted).not.toContain("sk-or-secreta");
    const cabeceras = fila.headers as Record<string, string>;
    expect(cabeceras["X-Title"]?.startsWith("v1:")).toBe(true);
    expect(JSON.stringify(cabeceras)).not.toContain("Packet Tools");

    const modelos = await prismaClient.modelProvider.findMany({
      where: { connectionId: conexion.id },
    });
    expect(modelos).toHaveLength(2);
    for (const modelo of modelos) {
      expect(modelo.provider).toBe("OPENROUTER");
      expect(modelo.baseUrl).toBeNull();
      expect(modelo.apiKey).toBeNull();
      expect(modelo.apiKeyEncrypted).toBeNull();
      expect(modelo.headers).toBeNull();
    }
  });

  it("PUT actualiza apiKey/baseUrl para todos los modelos y conserva la clave con vacío o [configured]", async () => {
    const creada = await crearConexionDePrueba();
    expect(creada.status).toBe(201);
    const conexionId = creada.body.data.connection.id as string;
    const modeloId = creada.body.data.connection.models[0].id as string;

    const antes = await prismaClient.aiProviderConnection.findUniqueOrThrow({
      where: { id: conexionId },
    });

    const actualizada = await publicApi()
      .put(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer())
      .send({ apiKey: "sk-nueva", baseUrl: "https://proxy.example.test/v1" });

    expect(actualizada.status).toBe(200);
    expect(actualizada.body.data.connection.baseUrl).toBe("https://proxy.example.test/v1");
    expect(actualizada.body.data.connection.apiKey).toBe("[configured]");
    expect(actualizada.body.data.connection.headers).toEqual({ "X-Trace": "[configured]" });
    expect(JSON.stringify(actualizada.body)).not.toContain("sk-nueva");

    const registros = await configService.listModelProvidersForResolution();
    const registro = registros.find((item) => item.id === modeloId);
    expect(registro).toBeTruthy();
    expect(registro?.baseUrl).toBe("https://proxy.example.test/v1");
    expect(registro?.apiKey).toBeNull();
    expect(resolveProviderApiKey(registro!)).toBe("sk-nueva");

    const fila = await prismaClient.aiProviderConnection.findUniqueOrThrow({
      where: { id: conexionId },
    });
    expect(fila.apiKeyEncrypted).not.toBe(antes.apiKeyEncrypted);
    expect(fila.apiKeyEncrypted?.startsWith("v1:")).toBe(true);

    // Vacío y la máscara conservan la clave cifrada guardada.
    for (const apiKey of ["", "[configured]"]) {
      const conserva = await publicApi()
        .put(`/api/ai-providers/connections/${conexionId}`)
        .set("Authorization", await adminBearer())
        .send({ apiKey });
      expect(conserva.status).toBe(200);
      const tras = await prismaClient.aiProviderConnection.findUniqueOrThrow({
        where: { id: conexionId },
      });
      expect(tras.apiKeyEncrypted).toBe(fila.apiKeyEncrypted);
    }

    // Cabeceras con máscara conservan las guardadas y añaden las nuevas cifradas.
    const cabeceras = await publicApi()
      .put(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer())
      .send({ headers: { "X-Trace": "[configured]", "X-Nueva": "nueva-real" } });
    expect(cabeceras.status).toBe(200);
    const trasCabeceras = await prismaClient.aiProviderConnection.findUniqueOrThrow({
      where: { id: conexionId },
    });
    const mapa = trasCabeceras.headers as Record<string, string>;
    expect(mapa["X-Trace"]).toBe((antes.headers as Record<string, string>)["X-Trace"]);
    expect(mapa["X-Nueva"]?.startsWith("v1:")).toBe(true);
    expect(JSON.stringify(cabeceras.body)).not.toContain("nueva-real");

    // Cambiar provider sincroniza el provider de todos los modelos vinculados.
    const cambioProvider = await publicApi()
      .put(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer())
      .send({ provider: "ANTHROPIC" });
    expect(cambioProvider.status).toBe(200);
    expect(cambioProvider.body.data.connection.provider).toBe("ANTHROPIC");
    expect(
      cambioProvider.body.data.connection.models.every(
        (modelo: { provider: string }) => modelo.provider === "ANTHROPIC",
      ),
    ).toBe(true);
    const modelos = await prismaClient.modelProvider.findMany({
      where: { connectionId: conexionId },
      select: { provider: true },
    });
    expect(modelos.every((modelo) => modelo.provider === "ANTHROPIC")).toBe(true);

    const inexistente = await publicApi()
      .put("/api/ai-providers/connections/conn-inexistente-vitest")
      .set("Authorization", await adminBearer())
      .send({ name: "x" });
    expect(inexistente.status).toBe(404);
  });

  it("PUT conserva las cabeceras no mencionadas, elimina solo la vacía y borra todo con {}", async () => {
    const creada = await crearConexionDePrueba({
      nombre: `${RUN_ID} cabeceras`,
      apiKey: "sk-cab",
      headers: { "X-Trace": "valor-real", "X-Otra": "otra-vieja" },
    });
    expect(creada.status).toBe(201);
    const conexionId = creada.body.data.connection.id as string;
    const antes = await prismaClient.aiProviderConnection.findUniqueOrThrow({
      where: { id: conexionId },
    });
    const cabecerasAntes = antes.headers as Record<string, string>;

    // Valor vacío elimina esa cabecera y conserva la otra sin tocarla.
    const soloUna = await publicApi()
      .put(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer())
      .send({ headers: { "X-Trace": "" } });
    expect(soloUna.status).toBe(200);
    expect(soloUna.body.data.connection.headers).toEqual({ "X-Otra": "[configured]" });
    const tras = await prismaClient.aiProviderConnection.findUniqueOrThrow({
      where: { id: conexionId },
    });
    const cabecerasTras = tras.headers as Record<string, string>;
    expect(cabecerasTras["X-Trace"]).toBeUndefined();
    expect(cabecerasTras["X-Otra"]).toBe(cabecerasAntes["X-Otra"]);

    // Un objeto sin máscara parte de las guardadas: añade la nueva sin perder las existentes.
    const anadida = await publicApi()
      .put(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer())
      .send({ headers: { "X-Nueva": "nueva-real" } });
    expect(anadida.status).toBe(200);
    expect(anadida.body.data.connection.headers).toEqual({
      "X-Otra": "[configured]",
      "X-Nueva": "[configured]",
    });
    expect(JSON.stringify(anadida.body)).not.toContain("nueva-real");

    // `{}` borra todas las cabeceras.
    const vacio = await publicApi()
      .put(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer())
      .send({ headers: {} });
    expect(vacio.status).toBe(200);
    expect(vacio.body.data.connection.headers).toBeNull();
  });

  it("PUT exige API Key cuando el proveedor final la requiere y la conexión no tiene", async () => {
    const creada = await crearConexion({
      name: `${RUN_ID} ollama sin key`,
      provider: "OLLAMA",
      baseUrl: "http://localhost:11434/v1",
      apiKey: null,
      headers: null,
      models: [{ modelName: "llama3", name: `${RUN_ID} llama3` }],
    });
    expect(creada.status).toBe(201);
    expect(creada.body.data.connection.apiKey).toBeNull();
    const conexionId = creada.body.data.connection.id as string;

    const sinKey = await publicApi()
      .put(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer())
      .send({ provider: "OPENAI" });
    expect(sinKey.status).toBe(400);
    expect(sinKey.body.success).toBe(false);
    expect(String(sinKey.body.message)).toMatch(/API Key/i);
    const trasRechazo = await prismaClient.aiProviderConnection.findUniqueOrThrow({
      where: { id: conexionId },
    });
    expect(trasRechazo.provider).toBe("OLLAMA");

    const conKey = await publicApi()
      .put(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer())
      .send({ provider: "OPENAI", apiKey: "sk-nueva-openai" });
    expect(conKey.status).toBe(200);
    expect(conKey.body.data.connection.provider).toBe("OPENAI");
    expect(conKey.body.data.connection.apiKey).toBe("[configured]");
  });

  it("POST /connections/:id/models agrega nuevos y omite duplicados (existentes y del lote)", async () => {
    const creada = await crearConexionDePrueba({
      models: [{ modelName: "gpt-4o-mini", name: `${RUN_ID} base` }],
    });
    const conexionId = creada.body.data.connection.id as string;

    const agregar = await publicApi()
      .post(`/api/ai-providers/connections/${conexionId}/models`)
      .set("Authorization", await adminBearer())
      .send({
        models: [
          { modelName: "gpt-4o-mini" },
          { modelName: "gpt-4.1" },
          { modelName: "gpt-4.1" },
          { modelName: "o4-mini", typeModel: "CHAT", temperature: 0.2 },
        ],
      });

    expect(agregar.status).toBe(200);
    expect(agregar.body.data.added).toBe(2);
    expect(agregar.body.data.skipped).toEqual(["gpt-4o-mini", "gpt-4.1"]);
    expect(agregar.body.data.connection.modelCount).toBe(3);

    const nuevo = agregar.body.data.connection.models.find(
      (modelo: { modelName: string }) => modelo.modelName === "o4-mini",
    );
    expect(nuevo).toMatchObject({
      provider: "OPENAI",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "[configured]",
      hasApiKey: true,
      temperature: 0.2,
      connectionId: conexionId,
    });

    const repetir = await publicApi()
      .post(`/api/ai-providers/connections/${conexionId}/models`)
      .set("Authorization", await adminBearer())
      .send({ models: [{ modelName: "o4-mini" }, { modelName: "gpt-4.1" }] });
    expect(repetir.status).toBe(200);
    expect(repetir.body.data.added).toBe(0);
    expect(repetir.body.data.skipped).toEqual(["o4-mini", "gpt-4.1"]);

    const inexistente = await publicApi()
      .post("/api/ai-providers/connections/conn-inexistente-vitest/models")
      .set("Authorization", await adminBearer())
      .send({ models: [{ modelName: "x" }] });
    expect(inexistente.status).toBe(404);
  });

  it("PATCH /models/:id edita solo campos permitidos y rechaza credenciales; DELETE borra solo el modelo", async () => {
    const creada = await crearConexionDePrueba();
    const conexionId = creada.body.data.connection.id as string;
    const modeloId = creada.body.data.connection.models[0].id as string;

    const patch = await publicApi()
      .patch(`/api/ai-providers/models/${modeloId}`)
      .set("Authorization", await adminBearer())
      .send({
        isActive: false,
        typeModel: "EMBEDDING",
        temperature: 0.2,
        contextWindow: 4096,
        userPermission: "ADMIN",
        name: `${RUN_ID} renombrado`,
      });
    expect(patch.status).toBe(200);
    expect(patch.body.data).toMatchObject({
      id: modeloId,
      name: `${RUN_ID} renombrado`,
      typeModel: "EMBEDDING",
      temperature: 0.2,
      contextWindow: 4096,
      userPermission: "ADMIN",
      isActive: false,
      provider: "OPENAI",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "[configured]",
      hasApiKey: true,
    });

    for (const cuerpo of [
      { provider: "ANTHROPIC" },
      { baseUrl: "https://otro.example.test/v1" },
      { apiKey: "sk-hack" },
      { headers: { "X-A": "b" } },
      { connectionId: conexionId },
      { campoDesconocido: true },
    ]) {
      const rechazo = await publicApi()
        .patch(`/api/ai-providers/models/${modeloId}`)
        .set("Authorization", await adminBearer())
        .send(cuerpo);
      expect(rechazo.status).toBe(400);
      expect(rechazo.body.success).toBe(false);
    }

    const inexistente = await publicApi()
      .patch("/api/ai-providers/models/cmp-inexistente-vitest")
      .set("Authorization", await adminBearer())
      .send({ isActive: true });
    expect(inexistente.status).toBe(404);

    const borrar = await publicApi()
      .delete(`/api/ai-providers/models/${modeloId}`)
      .set("Authorization", await adminBearer());
    expect(borrar.status).toBe(200);
    expect(borrar.body.data.id).toBe(modeloId);
    expect(await prismaClient.modelProvider.findUnique({ where: { id: modeloId } })).toBeNull();
    // La conexión y sus demás modelos siguen vivos.
    const conexion = await prismaClient.aiProviderConnection.findUnique({
      where: { id: conexionId },
      include: { models: true },
    });
    expect(conexion?.models).toHaveLength(1);

    const borrarOtraVez = await publicApi()
      .delete(`/api/ai-providers/models/${modeloId}`)
      .set("Authorization", await adminBearer());
    expect(borrarOtraVez.status).toBe(404);
  });

  it("DELETE /connections/:id elimina conexión y modelos vinculados con deletedModels", async () => {
    const creada = await crearConexionDePrueba();
    const conexionId = creada.body.data.connection.id as string;

    const borrada = await publicApi()
      .delete(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer());
    expect(borrada.status).toBe(200);
    expect(borrada.body.data).toEqual({ id: conexionId, deletedModels: 2 });
    expect(
      await prismaClient.aiProviderConnection.findUnique({ where: { id: conexionId } }),
    ).toBeNull();
    expect(
      await prismaClient.modelProvider.count({ where: { connectionId: conexionId } }),
    ).toBe(0);

    const otraVez = await publicApi()
      .delete(`/api/ai-providers/connections/${conexionId}`)
      .set("Authorization", await adminBearer());
    expect(otraVez.status).toBe(404);
  });

  it("GET /connections devuelve conexiones y huérfanos con secretos enmascarados", async () => {
    const creada = await crearConexionDePrueba({
      nombre: `${RUN_ID} listado`,
      apiKey: "sk-listado",
    });
    expect(creada.status).toBe(201);
    const conexionId = creada.body.data.connection.id as string;

    const huerfano = await prismaClient.modelProvider.create({
      data: {
        name: `${RUN_ID} huerfano`,
        provider: "OLLAMA",
        modelName: "llama3",
        typeModel: "CHAT",
        baseUrl: "http://localhost:11434/v1",
        apiKey: "clave-legacy",
        isActive: false,
        userPermission: "ADMIN",
      },
    });
    modelIds.push(huerfano.id);

    const res = await publicApi()
      .get("/api/ai-providers/connections")
      .set("Authorization", await adminBearer());
    expect(res.status).toBe(200);
    const conexiones = res.body.data.connections as Array<Record<string, any>>;
    const encontrada = conexiones.find((item) => item.id === conexionId);
    expect(encontrada).toBeTruthy();
    expect(encontrada?.apiKey).toBe("[configured]");
    expect(encontrada?.headers).toEqual({ "X-Trace": "[configured]" });
    expect(encontrada?.modelCount).toBe(2);

    const huerfanos = res.body.data.orphanModels as Array<Record<string, any>>;
    const huerfanoProyectado = huerfanos.find((item) => item.id === huerfano.id);
    expect(huerfanoProyectado).toMatchObject({
      modelName: "llama3",
      baseUrl: "http://localhost:11434/v1",
      apiKey: "[configured]",
      connectionId: null,
      connectionName: null,
      hasApiKey: true,
    });

    const texto = JSON.stringify(res.body);
    expect(texto).not.toContain("sk-listado");
    expect(texto).not.toContain("clave-legacy");
    expect(texto).not.toContain("apiKeyEncrypted");
  });
});

describe("Integración con endpoints legacy", () => {
  it("POST /api/config/models/test con [configured] usa la apiKey/baseUrl de la conexión", async () => {
    const creada = await crearConexionDePrueba({
      baseUrl: "https://proveedor.example.test/v1",
      apiKey: "sk-de-conexion",
      models: [{ modelName: "gpt-4o-mini", name: `${RUN_ID} test` }],
    });
    const modeloId = creada.body.data.connection.models[0].id as string;

    const fn = stubFetchResponse({
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 0,
      model: "gpt-4o-mini",
      choices: [
        { index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });

    // provider/baseUrl/headers obsoletos del cuerpo se ignoran: manda la conexión.
    const res = await publicApi()
      .post("/api/config/models/test")
      .set("Authorization", await adminBearer())
      .send({
        id: modeloId,
        provider: "OLLAMA",
        modelName: "gpt-4o-mini",
        typeModel: "CHAT",
        baseUrl: "http://127.0.0.1:1/v1",
        headers: { "X-Cuerpo": "ignorada" },
        apiKey: "[configured]",
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.provider).toBe("OPENAI");
    expect(fn).toHaveBeenCalled();
    const [entrada, init] = fn.mock.calls[0] as unknown as [
      string | { url?: string },
      RequestInit,
    ];
    const url = typeof entrada === "string" ? entrada : String(entrada?.url ?? "");
    expect(url.startsWith("https://proveedor.example.test/v1")).toBe(true);
    expect(url).not.toContain("127.0.0.1");
    expect(leerCabecera(init, "authorization")).toBe("Bearer sk-de-conexion");
    expect(leerCabecera(init, "x-cuerpo")).toBeNull();

    // Una apiKey en claro del cuerpo sigue sirviendo para probar una clave nueva.
    fn.mockClear();
    const conNueva = await publicApi()
      .post("/api/config/models/test")
      .set("Authorization", await adminBearer())
      .send({
        id: modeloId,
        provider: "OLLAMA",
        modelName: "gpt-4o-mini",
        apiKey: "sk-clave-nueva",
      });
    expect(conNueva.status).toBe(200);
    const [, initNueva] = fn.mock.calls[0] as unknown as [
      string | { url?: string },
      RequestInit,
    ];
    expect(leerCabecera(initNueva, "authorization")).toBe("Bearer sk-clave-nueva");
  });

  it("GET /api/config/available-models expone la apiKey enmascarada y la baseUrl de la conexión", async () => {
    const creada = await crearConexionDePrueba({
      baseUrl: "https://disponible.example.test/v1",
      apiKey: "sk-disponible",
      models: [{ modelName: "gpt-4o-mini", name: `${RUN_ID} disponible` }],
    });
    const modeloId = creada.body.data.connection.models[0].id as string;

    const res = await publicApi()
      .get("/api/config/available-models")
      .set("Authorization", await adminBearer());

    expect(res.status).toBe(200);
    const encontrado = (res.body.data as Array<Record<string, any>>).find(
      (item) => item.id === modeloId,
    );
    expect(encontrado).toBeTruthy();
    expect(encontrado?.provider).toBe("OPENAI");
    expect(encontrado?.baseUrl).toBe("https://disponible.example.test/v1");
    expect(encontrado?.apiKey).toBe("[configured]");
    expect(encontrado).not.toHaveProperty("apiKeyEncrypted");
    expect(encontrado).not.toHaveProperty("headers");
    expect(JSON.stringify(res.body)).not.toContain("sk-disponible");
  });
});

describe("DiscoveryError", () => {
  it("es una instancia de Error con code y status", () => {
    const error = new DiscoveryError("INVALID_URL", 400, "La URL base no es válida.");
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("INVALID_URL");
    expect(error.status).toBe(400);
  });
});

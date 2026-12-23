import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publicApi } from "./helpers";
import { compareVersions, isNewerVersion, normalizeVersion, parseVersion } from "@/utils/AppVersion";
import {
  getUpdateStatus,
  isValidUpdateToken,
  resetUpdateCacheForTests,
  setLauncherSenderForTests,
  type LauncherUpdateMessage,
} from "@/service/UpdateService";

const ENV_KEYS = [
  "PACKET_TOOLS_VERSION",
  "VERSION",
  "PACKET_TOOLS_RUNTIME",
  "PACKET_TOOLS_SELF_UPDATE",
  "PACKET_TOOLS_LAUNCHER_IPC",
  "PACKET_TOOLS_UPDATE_TOKEN",
  "PACKET_TOOLS_UPDATE_ERROR",
  "NAME",
] as const;

const baselineEnv: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) baselineEnv[key] = process.env[key];

function restoreEnv() {
  for (const key of ENV_KEYS) {
    if (baselineEnv[key] === undefined) delete process.env[key];
    else process.env[key] = baselineEnv[key];
  }
}

function stubFetch(payload: unknown, status = 200) {
  const fn = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timeout esperando la condición");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(() => {
  restoreEnv();
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.PACKET_TOOLS_VERSION = "1.4.2";
  resetUpdateCacheForTests();
});

afterEach(() => {
  resetUpdateCacheForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  restoreEnv();
});

describe("AppVersion helpers", () => {
  it("normaliza prefijos v/V y espacios", () => {
    expect(normalizeVersion(" v1.4.2 ")).toBe("1.4.2");
    expect(normalizeVersion("V2.0.0")).toBe("2.0.0");
    expect(normalizeVersion("")).toBe("");
  });

  it("parsea versiones semver con prerelease y build", () => {
    expect(parseVersion("1.4.2")).toEqual({ major: 1, minor: 4, patch: 2, prerelease: null, build: null });
    expect(parseVersion("v1.4.2-beta.1+abc")).toEqual({
      major: 1,
      minor: 4,
      patch: 2,
      prerelease: "beta.1",
      build: "abc",
    });
    expect(parseVersion("1.4")).toBeNull();
    expect(parseVersion("no-version")).toBeNull();
  });

  it("compara versiones con orden semver de prerelease", () => {
    expect(compareVersions("1.4.2", "1.4.10")).toBeLessThan(0);
    expect(compareVersions("v1.4.2", "1.4.2")).toBe(0);
    expect(compareVersions("1.4.2-beta.1", "1.4.2")).toBeLessThan(0);
    expect(compareVersions("1.4.2-beta.2", "1.4.2-beta.10")).toBeLessThan(0);
  });

  it("isNewerVersion detecta actualizaciones", () => {
    expect(isNewerVersion("1.4.3", "1.4.2")).toBe(true);
    expect(isNewerVersion("1.4.2", "1.4.2")).toBe(false);
    expect(isNewerVersion("1.4.1", "1.4.2")).toBe(false);
    expect(isNewerVersion("1.4.2", "1.4.2-beta.1")).toBe(true);
    expect(isNewerVersion("invalida", "1.4.2")).toBe(false);
  });
});

describe("UpdateService: fuentes de versión", () => {
  it("GitHub latest reporta actualización disponible en runtime web", async () => {
    const fetchMock = stubFetch({
      tag_name: "v1.4.3",
      html_url: "https://github.com/ph0Void/packet-tools-ai/releases/tag/v1.4.3",
      body: "Notas de la versión",
    });
    const status = await getUpdateStatus();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repos/ph0Void/packet-tools-ai/releases/latest");
    expect((options.headers as Record<string, string>).accept).toBe("application/vnd.github+json");
    expect(status).toMatchObject({
      runtime: "web",
      platform: process.platform,
      currentVersion: "1.4.2",
      latestVersion: "1.4.3",
      updateAvailable: true,
      canSelfUpdate: false,
      releaseUrl: "https://github.com/ph0Void/packet-tools-ai/releases/tag/v1.4.3",
      releaseNotes: "Notas de la versión",
      lastUpdateError: null,
    });
    expect(Number.isNaN(Date.parse(status.checkedAt))).toBe(false);
  });

  it("GitHub latest igual a la actual no marca actualización y trunca notas", async () => {
    stubFetch({ tag_name: "v1.4.2", body: "x".repeat(5000) });
    const status = await getUpdateStatus();
    expect(status.latestVersion).toBe("1.4.2");
    expect(status.updateAvailable).toBe(false);
    expect(status.releaseUrl).toContain("/releases/tag/");
    expect(status.releaseNotes).toHaveLength(4000);
  });

  it("GitHub ignora drafts/prereleases y tags inválidos", async () => {
    stubFetch({ tag_name: "v9.0.0", draft: true });
    let status = await getUpdateStatus();
    expect(status).toMatchObject({ latestVersion: null, updateAvailable: false, releaseUrl: null });

    resetUpdateCacheForTests();
    stubFetch({ tag_name: "v9.0.0", prerelease: true });
    status = await getUpdateStatus();
    expect(status).toMatchObject({ latestVersion: null, updateAvailable: false });

    resetUpdateCacheForTests();
    stubFetch({ tag_name: "no-semver" });
    status = await getUpdateStatus();
    expect(status).toMatchObject({ latestVersion: null, updateAvailable: false });
  });

  it("runtime app consulta el registro npm y habilita autoactualización solo con todas las variables", async () => {
    process.env.PACKET_TOOLS_RUNTIME = "app";
    process.env.PACKET_TOOLS_SELF_UPDATE = "1";
    process.env.PACKET_TOOLS_LAUNCHER_IPC = "1";
    process.env.PACKET_TOOLS_UPDATE_TOKEN = "token-local";
    const fetchMock = stubFetch({ version: "1.5.0" });
    const status = await getUpdateStatus();
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://registry.npmjs.org/${encodeURIComponent("@packet-tools-ai/app")}/latest`);
    expect((options.headers as Record<string, string>).accept).toBe("application/json");
    expect(status).toMatchObject({
      runtime: "app",
      latestVersion: "1.5.0",
      updateAvailable: true,
      canSelfUpdate: true,
      releaseUrl: "https://github.com/ph0Void/packet-tools-ai/releases",
      releaseNotes: null,
    });

    resetUpdateCacheForTests();
    delete process.env.PACKET_TOOLS_SELF_UPDATE;
    stubFetch({ version: "1.5.0" });
    const second = await getUpdateStatus();
    expect(second.canSelfUpdate).toBe(false);

    resetUpdateCacheForTests();
    process.env.PACKET_TOOLS_SELF_UPDATE = "1";
    delete process.env.PACKET_TOOLS_LAUNCHER_IPC;
    stubFetch({ version: "1.5.0" });
    expect((await getUpdateStatus()).canSelfUpdate).toBe(false);

    resetUpdateCacheForTests();
    process.env.PACKET_TOOLS_LAUNCHER_IPC = "1";
    delete process.env.PACKET_TOOLS_UPDATE_TOKEN;
    stubFetch({ version: "1.5.0" });
    expect((await getUpdateStatus()).canSelfUpdate).toBe(false);
  });

  it("isValidUpdateToken compara en tiempo constante y rechaza vacíos o no strings", async () => {
    process.env.PACKET_TOOLS_UPDATE_TOKEN = "token-local";
    expect(isValidUpdateToken("token-local")).toBe(true);
    expect(isValidUpdateToken("token-locaX")).toBe(false);
    expect(isValidUpdateToken("corto")).toBe(false);
    expect(isValidUpdateToken(undefined)).toBe(false);
    expect(isValidUpdateToken(["token-local"])).toBe(false);
    delete process.env.PACKET_TOOLS_UPDATE_TOKEN;
    expect(isValidUpdateToken("token-local")).toBe(false);
    expect(isValidUpdateToken("")).toBe(false);
  });

  it("falla en silencio ante errores de red o respuestas no OK", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    let status = await getUpdateStatus();
    expect(status).toMatchObject({
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: null,
      releaseNotes: null,
    });
    expect(Number.isNaN(Date.parse(status.checkedAt))).toBe(false);

    resetUpdateCacheForTests();
    stubFetch({}, 500);
    status = await getUpdateStatus();
    expect(status).toMatchObject({ latestVersion: null, updateAvailable: false });
  });

  it("reutiliza la caché 10 minutos y la invalida con force", async () => {
    const fetchMock = stubFetch({ tag_name: "v1.4.3" });
    await getUpdateStatus();
    await getUpdateStatus();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await getUpdateStatus({ force: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("expone PACKET_TOOLS_UPDATE_ERROR como lastUpdateError", async () => {
    process.env.PACKET_TOOLS_UPDATE_ERROR = "Fallo de instalación";
    stubFetch({ tag_name: "v1.4.3" });
    const status = await getUpdateStatus();
    expect(status.lastUpdateError).toBe("Fallo de instalación");
  });
});

describe("GET /api/update/status", () => {
  it("acepta refresh=1/force=1 y evita la caché de 10 minutos", async () => {
    const fetchMock = stubFetch({ tag_name: "v1.4.3" });
    const first = await publicApi().get("/api/update/status");
    expect(first.status).toBe(200);
    await publicApi().get("/api/update/status");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const refreshed = await publicApi().get("/api/update/status?refresh=1");
    expect(refreshed.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const forced = await publicApi().get("/api/update/status?force=1");
    expect(forced.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("responde 200 con el contrato acordado", async () => {
    process.env.PACKET_TOOLS_RUNTIME = "web";
    process.env.PACKET_TOOLS_VERSION = "v1.4.2";
    stubFetch({ tag_name: "v1.4.3", body: "Notas" });
    const response = await publicApi().get("/api/update/status");
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.message).toBe("Estado de actualizaciones");
    expect(response.body.data).toMatchObject({
      runtime: "web",
      currentVersion: "1.4.2",
      latestVersion: "1.4.3",
      updateAvailable: true,
      canSelfUpdate: false,
    });
  });
});

describe("POST /api/update/apply", () => {
  it("rechaza con 400 si falta la cabecera de acción", async () => {
    const response = await publicApi().post("/api/update/apply");
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ success: false, message: "Solicitud de actualización inválida" });
  });

  it("responde 403 si falta el token o no coincide", async () => {
    process.env.PACKET_TOOLS_UPDATE_TOKEN = "token-local";
    stubFetch({ tag_name: "v1.4.3" });

    const missing = await publicApi()
      .post("/api/update/apply")
      .set("x-packet-tools-action", "update");
    expect(missing.status).toBe(403);
    expect(missing.body).toEqual({ success: false, message: "Solicitud de actualización no autorizada" });

    const wrong = await publicApi()
      .post("/api/update/apply")
      .set("x-packet-tools-action", "update")
      .set("x-packet-tools-update-token", "otro-token");
    expect(wrong.status).toBe(403);
    expect(wrong.body).toEqual({ success: false, message: "Solicitud de actualización no autorizada" });

    delete process.env.PACKET_TOOLS_UPDATE_TOKEN;
    const noEnv = await publicApi()
      .post("/api/update/apply")
      .set("x-packet-tools-action", "update")
      .set("x-packet-tools-update-token", "token-local");
    expect(noEnv.status).toBe(403);
  });

  it("responde 409 si no hay actualización disponible", async () => {
    process.env.PACKET_TOOLS_UPDATE_TOKEN = "token-local";
    stubFetch({ tag_name: "v1.4.2" });
    const response = await publicApi()
      .post("/api/update/apply")
      .set("x-packet-tools-action", "update")
      .set("x-packet-tools-update-token", "token-local");
    expect(response.status).toBe(409);
    expect(response.body).toEqual({ success: false, message: "No hay una actualización disponible" });
  });

  it("responde 409 si el entorno no permite autoactualización", async () => {
    process.env.PACKET_TOOLS_RUNTIME = "web";
    process.env.PACKET_TOOLS_UPDATE_TOKEN = "token-local";
    stubFetch({ tag_name: "v1.4.3" });
    const response = await publicApi()
      .post("/api/update/apply")
      .set("x-packet-tools-action", "update")
      .set("x-packet-tools-update-token", "token-local");
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      success: false,
      message: "La actualización automática no está disponible en este entorno",
    });
  });

  it("responde 202, envía la solicitud al lanzador una sola vez y es idempotente", async () => {
    process.env.PACKET_TOOLS_RUNTIME = "app";
    process.env.PACKET_TOOLS_SELF_UPDATE = "1";
    process.env.PACKET_TOOLS_LAUNCHER_IPC = "1";
    process.env.PACKET_TOOLS_UPDATE_TOKEN = "token-local";
    stubFetch({ version: "1.4.3" });
    const sent: LauncherUpdateMessage[] = [];
    setLauncherSenderForTests((message) => {
      sent.push(message);
      return true;
    });

    const first = await publicApi()
      .post("/api/update/apply")
      .set("x-packet-tools-action", "update")
      .set("x-packet-tools-update-token", "token-local");
    expect(first.status).toBe(202);
    expect(first.body).toEqual({
      success: true,
      message: "Actualización iniciada",
      data: { latestVersion: "1.4.3" },
    });
    await waitFor(() => sent.length > 0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "packet-tools:update", version: "1.4.3" });
    expect(typeof sent[0].requestedAt).toBe("number");

    const second = await publicApi()
      .post("/api/update/apply")
      .set("x-packet-tools-action", "update")
      .set("x-packet-tools-update-token", "token-local");
    expect(second.status).toBe(202);
    expect(second.body.data).toEqual({ latestVersion: "1.4.3" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sent).toHaveLength(1);
  });

  it("reiniciar el intento limpia lastUpdateError del proceso actual", async () => {
    process.env.PACKET_TOOLS_RUNTIME = "app";
    process.env.PACKET_TOOLS_SELF_UPDATE = "1";
    process.env.PACKET_TOOLS_LAUNCHER_IPC = "1";
    process.env.PACKET_TOOLS_UPDATE_TOKEN = "token-local";
    process.env.PACKET_TOOLS_UPDATE_ERROR = "Fallo de instalación";
    stubFetch({ version: "1.4.3" });
    setLauncherSenderForTests(() => true);

    const before = await publicApi().get("/api/update/status");
    expect(before.body.data.lastUpdateError).toBe("Fallo de instalación");

    const apply = await publicApi()
      .post("/api/update/apply")
      .set("x-packet-tools-action", "update")
      .set("x-packet-tools-update-token", "token-local");
    expect(apply.status).toBe(202);

    const after = await publicApi().get("/api/update/status");
    expect(after.body.data.lastUpdateError).toBeNull();
  });
});

describe("GET /api/health con versión y runtime", () => {
  it("expone name, version y runtime leídos del entorno en cada petición", async () => {
    process.env.NAME = "Packet Tools Test";
    process.env.PACKET_TOOLS_VERSION = "v1.5.0-beta.1";
    process.env.PACKET_TOOLS_RUNTIME = "desktop";
    const response = await publicApi().get("/api/health");
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(typeof response.body.message).toBe("string");
    expect(response.body.data).toEqual({
      name: "Packet Tools Test",
      version: "1.5.0-beta.1",
      runtime: "desktop",
    });
  });
});

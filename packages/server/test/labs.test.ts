import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EveNgClient } from "@/labs/virtual/EveNgClient";
import { PnetLabClient } from "@/labs/virtual/PnetLabClient";
import { LabError } from "@/labs/virtual/errors";
import { startFakeLabServer, type FakeLabServer } from "./fakeLabServer";

describe("EVE-NG client", () => {
  let fake: FakeLabServer;

  beforeAll(async () => {
    fake = await startFakeLabServer("eve");
  });

  afterAll(async () => {
    await fake.close();
  });

  it("hace login, lista laboratorios y normaliza nodos y consola", async () => {
    const client = new EveNgClient({
      baseUrl: fake.url,
      username: "admin",
      password: "eve",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    await client.login();
    const labs = await client.listLabs();
    expect(labs.map((lab) => lab.externalId)).toContain("/User/lab1.unl");

    const nodes = await client.listNodes("/User/lab1.unl");
    expect(nodes).toHaveLength(1);
    expect(nodes[0].name).toBe("R1");
    expect(nodes[0].status).toBe("STOPPED");
    expect(nodes[0].console?.protocol).toBe("TELNET");
    expect(nodes[0].console?.port).toBe(32769);
    expect(nodes[0].console?.host).toBe("127.0.0.1");
  });

  it("enciende y apaga con el verbo GET de EVE-NG", async () => {
    const client = new EveNgClient({
      baseUrl: fake.url,
      username: "admin",
      password: "eve",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    await client.startNode("/User/lab1.unl", "1");
    expect(fake.getNodeStatus()).toBe(2);
    await client.stopNode("/User/lab1.unl", "1");
    expect(fake.getNodeStatus()).toBe(0);
  });

  it("lee y guarda la configuración de arranque", async () => {
    const client = new EveNgClient({
      baseUrl: fake.url,
      username: "admin",
      password: "eve",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    expect(await client.getNodeConfig("/User/lab1.unl", "1")).toContain("hostname R1");
    await client.pushNodeConfig("/User/lab1.unl", "1", "hostname R2");
  });

  it("normaliza credenciales inválidas como AUTH", async () => {
    const client = new EveNgClient({
      baseUrl: fake.url,
      username: "admin",
      password: "",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    await expect(client.login()).rejects.toMatchObject({ code: "AUTH" });
  });
});

describe("PNetLab client", () => {
  let fake: FakeLabServer;

  beforeAll(async () => {
    fake = await startFakeLabServer("pnet");
  });

  afterEach(() => {
    fake.setOfflineBootstrap(true);
    fake.setLoginMode("normal");
  });

  afterAll(async () => {
    await fake.close();
  });

  it("usa la API de sesión, lista labs y abre la topología", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    await client.login();
    expect(client.currentMode).toBe("session");

    const labs = await client.listLabs();
    expect(labs.map((lab) => lab.externalId)).toContain("/root.unl");

    const detail = await client.getLab("/root.unl");
    expect(detail.name).toBe("pnet-lab");
    expect(detail.nodes).toHaveLength(1);
    expect(detail.nodes[0].console?.port).toBe(30001);
  });

  it("envía el token XSRF del bootstrap en el login de sesión", async () => {
    fake.setOfflineBootstrap(true);
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    await client.login();
    expect(client.currentMode).toBe("session");
    expect(fake.getLastLoginHeaders()["x-xsrf-token"]).toBe("a=b");
  });

  it("inicia sesión aunque el bootstrap de login devuelva 404", async () => {
    fake.setOfflineBootstrap(false);
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    await client.login();
    expect(client.currentMode).toBe("session");
    expect(fake.getLastLoginHeaders()["x-xsrf-token"]).toBeUndefined();
  });

  it("añade la pista del CAPTCHA cuando PNetLab rechaza el login", async () => {
    fake.setLoginMode("captcha");
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    const error = await client.login().then(
      () => null,
      (causa: unknown) => causa,
    );
    expect(error).toBeInstanceOf(LabError);
    expect((error as LabError).code).toBe("AUTH");
    expect((error as LabError).message).toContain("Mode → Captcha");
  });

  it("rechaza el login sin cookie de sesión aunque responda 200", async () => {
    fake.setLoginMode("sinCookie");
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    await expect(client.login()).rejects.toMatchObject({ code: "AUTH" });
    expect(client.currentMode).toBeNull();
  });

  it("enciende y apaga nodos por la API de sesión", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    await client.startNode("/root.unl", "1");
    expect(fake.getNodeStatus()).toBe(2);
    await client.stopNode("/root.unl", "1");
    expect(fake.getNodeStatus()).toBe(0);
  });

  it("lee y guarda la startup-config del nodo", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    expect(await client.getNodeConfig("/root.unl", "1")).toContain("hostname R1");
    await client.pushNodeConfig("/root.unl", "1", "hostname R2");
  });

  it("elimina el laboratorio y limpia la sesión", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    await expect(client.deleteLab("/root.unl")).resolves.toBeUndefined();
  });

  it("devuelve AUTH cuando el login de sesión y el clásico fallan", async () => {
    fake.setEve(false);
    const client = new PnetLabClient({
      baseUrl: `${fake.url}/nada`,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 2_000,
    });
    await expect(client.login()).rejects.toBeInstanceOf(LabError);
    await expect(client.login()).rejects.toMatchObject({ code: "AUTH" });
  });
});

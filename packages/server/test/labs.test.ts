import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EveNgClient } from "@/labs/virtual/EveNgClient";
import { PnetLabClient, indiceInterfazIol } from "@/labs/virtual/PnetLabClient";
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
    fake.setEve(false);
    fake.setEmptyAddNodes(false);
    fake.setExpireNextAddOnce(false);
    fake.setRejectFilterOnce(false);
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

  it("convierte los nombres y los índices de interfaz IOL", () => {
    expect(indiceInterfazIol("e0/0")).toBe(0);
    expect(indiceInterfazIol("e0/1")).toBe(16);
    expect(indiceInterfazIol("0/2")).toBe(32);
    expect(indiceInterfazIol("Ethernet0/3")).toBe(48);
    expect(indiceInterfazIol("e1/0")).toBe(1);
    expect(indiceInterfazIol(16)).toBe(16);
    expect(() => indiceInterfazIol("no-es-una-interfaz")).toThrow();
  });

  it("lista plantillas instaladas y aplana las opciones de una plantilla", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    const plantillas = await client.listarPlantillas();
    expect(plantillas.map((plantilla) => plantilla.template)).not.toContain("roto");
    expect(plantillas.find((plantilla) => plantilla.template === "vios")?.name).toBe("vios");

    const opciones = await client.opcionesPlantilla("vios");
    expect(opciones).toMatchObject({ ram: 1024, ethernet: 2, image: "vios.bin" });
  });

  it("añade un nodo IOL con el cuerpo exacto y devuelve solo el nodo nuevo", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    const resultado = await client.anadirNodo("/root.unl", {
      template: "i86bi_linux_l3",
      name: "IOL1",
      nodeType: "iol",
      ethernet: 2,
      nvram: 2048,
    });
    expect(resultado.id).toBe("2");
    expect(resultado.name).toBe("IOL1");
    expect(resultado.type).toBe("iol");
    expect(resultado.consolePort).toBe(30002);
    expect(resultado.interfaces["16"]).toBe("e0/1");

    const peticion = fake.getLastRequest();
    expect(peticion?.path).toBe("/api/labs/session/nodes/add");
    const cuerpo = JSON.parse(peticion?.body ?? "{}") as Record<string, unknown>;
    expect(cuerpo).toMatchObject({
      config: "1",
      config_script: "embedded",
      cpulimit: 1,
      nvram: 2048,
      left: "100",
      top: "200",
    });
  });

  it("convierte la respuesta real {update.nodes} y rechaza un alta sin nodos", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    const alta = await client.anadirNodo("/root.unl", {
      template: "i86bi_linux_l2",
      name: "SW1",
      nodeType: "iol",
    });
    expect(alta.id).toBe("2");
    expect(alta.name).toBe("SW1");
    expect(alta).not.toHaveProperty("nodes");
    expect(alta).not.toHaveProperty("update");

    fake.setEmptyAddNodes(true);
    await expect(
      client.anadirNodo("/root.unl", { template: "i86bi_linux_l2", name: "SW2" }),
    ).rejects.toMatchObject({ code: "OPERATION_FAILED" });
    fake.setEmptyAddNodes(false);
  });

  it("rechaza ids de nodo no numéricos antes de llamar a PNetLab", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    await expect(client.startNode("/root.unl", "R1")).rejects.toMatchObject({ code: "INVALID" });
    await expect(client.getNodeConfig("/root.unl", "")).rejects.toMatchObject({ code: "INVALID" });
    await expect(client.wipeNode("/root.unl", "1a")).rejects.toMatchObject({ code: "INVALID" });
    await expect(client.eliminarNodo("/root.unl", "nodo-2")).rejects.toMatchObject({
      code: "INVALID",
    });
  });

  it("no repite nodes/add si la sesión caduca (no duplica nodos)", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    const antes = fake
      .getRequests()
      .filter((peticion) => peticion.path === "/api/labs/session/nodes/add").length;
    fake.setExpireNextAddOnce(true);
    await expect(
      client.anadirNodo("/root.unl", { template: "vpcs", name: "PC1", nodeType: "vpcs" }),
    ).rejects.toMatchObject({ code: "AUTH" });
    const despues = fake
      .getRequests()
      .filter((peticion) => peticion.path === "/api/labs/session/nodes/add").length;
    expect(despues - antes).toBe(1);
  });

  it("no reabre el laboratorio cuando currentLab ya coincide", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    const aperturas = () =>
      fake
        .getRequests()
        .filter((peticion) => peticion.path === "/api/labs/session/factory/create").length;

    const antes = aperturas();
    await client.listNodes("/root.unl");
    await client.listNodes("/root.unl");
    await client.getNodeConfig("/root.unl", "1");
    expect(aperturas() - antes).toBe(1);
  });

  it("conecta y desconecta interfaces por la API de redes p2p", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    await client.conectarNodos("/root.unl", {
      sourceNodeId: "1",
      sourceInterface: "e0/1",
      targetNodeId: "2",
      targetInterface: "e0/0",
    });
    const enlace = JSON.parse(fake.getLastRequest()?.body ?? "{}") as Record<string, unknown>;
    expect(enlace).toMatchObject({ name: "", src_id: 1, src_if: 16, dest_id: 2, dest_if: 0 });

    await client.desconectarNodo("/root.unl", "1", 0);
    const conexion = JSON.parse(fake.getLastRequest()?.body ?? "{}") as Record<string, unknown>;
    expect(conexion).toEqual({ id: 3 });

    await expect(client.desconectarNodo("/root.unl", "1", 16)).rejects.toMatchObject({
      code: "INVALID",
    });
  });

  it("crea y elimina carpetas de trabajo", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    await client.crearCarpeta("/User", "ofertas");
    const alta = JSON.parse(fake.getLastRequest()?.body ?? "{}") as Record<string, unknown>;
    expect(alta).toEqual({ path: "/User", name: "ofertas" });
    expect(fake.getLastRequest()?.path).toBe("/api/folders/add");

    await client.eliminarCarpeta("/User/ofertas");
    const baja = JSON.parse(fake.getLastRequest()?.body ?? "{}") as Record<string, unknown>;
    expect(baja).toEqual({ path: "/User/ofertas" });
    expect(fake.getLastRequest()?.path).toBe("/api/folders/delete");
    await expect(client.eliminarCarpeta("/")).rejects.toMatchObject({ code: "INVALID" });
  });

  it("exporta el laboratorio a bytes y lo reimporta por multipart", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    const copia = await client.descargarLab("/root.unl");
    expect(copia.filename).toBe("lab_export.zip");
    expect(copia.bytes.toString("utf8")).toContain("copia-falsa");
    const exportacion = fake
      .getRequests()
      .find((peticion) => peticion.path === "/api/export");
    expect(JSON.parse(exportacion?.body ?? "{}")).toEqual({ "0": "/root.unl", path: "/" });

    await client.subirLab(Buffer.from("PK\u0003\u0004zip"), "/", "subida.zip");
    const importacion = fake.getLastRequest();
    expect(importacion?.path).toBe("/api/import");
    expect(String(importacion?.headers["content-type"] ?? "")).toContain(
      "multipart/form-data",
    );
    expect(importacion?.body).toContain('name="path"');
    expect(importacion?.body).toContain('filename="subida.zip"');
  });

  it("lista las sesiones en ejecución y para el laboratorio en todos sus pods", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });

    const ejecucion = await client.listarLabsEnEjecucion();
    expect(ejecucion.map((lab) => lab.sessionId)).toEqual(["sess-1", "sess-2"]);
    expect(ejecucion[0].labPath).toBe("/root.unl");
    expect(ejecucion[0].runningNodes).toBe(2);
    const filtro = fake
      .getRequests()
      .find((peticion) => peticion.path === "/store/public/admin/lab_sessions/filter");
    expect(filtro?.headers["x-xsrf-token"]).toBe("a=b");
    expect(JSON.parse(filtro?.body ?? "{}")).toEqual({
      data: { page_number: 1, page_quantity: 500, page_total: 0, flag_filter_change: 1 },
    });

    const parada = await client.pararLab("/root.unl");
    expect(parada.stoppedSessions).toEqual(["sess-1"]);
    const rutas = fake.getRequests().map((peticion) => peticion.path);
    expect(rutas).toContain("/api/labs/session/factory/stopNodes");
    expect(rutas).toContain("/api/labs/session/factory/destroy");
  });

  it("describe el 419 CSRF del filtro de sesiones sin volcar el HTML", async () => {
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    await client.login();
    fake.setRejectFilterOnce(true);

    const error = await client.listarLabsEnEjecucion().then(
      () => null,
      (causa: unknown) => causa,
    );
    expect(error).toBeInstanceOf(LabError);
    expect((error as LabError).code).toBe("AUTH");
    expect((error as LabError).message).not.toContain("<html");
    expect((error as LabError).message).not.toContain("CSRF token mismatch");
    expect((error as LabError).message).toContain("Page Expired");
  });

  it("declara UNSUPPORTED en modo clásico para la edición de topología", async () => {
    fake.setEve(true);
    const client = new PnetLabClient({
      baseUrl: fake.url,
      username: "admin",
      password: "pnet",
      tlsVerify: true,
      timeoutMs: 5_000,
    });
    await client.login();
    expect(client.currentMode).toBe("classic");
    await expect(client.listarPlantillas()).rejects.toMatchObject({ code: "UNSUPPORTED" });
  });
});

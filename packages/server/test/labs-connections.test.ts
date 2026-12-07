import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { virtualLabService, type LabActor } from "@/labs/virtual/VirtualLabService";
import { deviceProviderService } from "@/service/DeviceProviderService";
import { startFakeLabServer, type FakeLabServer } from "./fakeLabServer";
import { adminBearer, createTestUser, publicApi, removeTestUser } from "./helpers";

const SUFIJO = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

describe("EVE-NG/PNetLab como conexiones de la app", () => {
  let fake: FakeLabServer;
  let providerId = "";
  let admin: LabActor;
  let adminName = "";
  let staffName = "";

  beforeAll(async () => {
    fake = await startFakeLabServer("eve");

    const adminUser = await createTestUser("ADMIN");
    adminName = adminUser.username;
    const adminRow = await prismaClient.user.findUnique({
      where: { username: adminUser.username },
    });
    admin = { id: adminRow?.id ?? "", role: "ADMIN" };

    const staffUser = await createTestUser("STAFF");
    staffName = staffUser.username;

    const provider = await prismaClient.deviceProviders.create({
      data: {
        name: `EVE integración ${SUFIJO}`,
        typeDevice: "EVE_NG",
        protocol: "SIMULATION",
        host: fake.url,
        username: "admin",
        password: "eve",
        status: "OFFLINE",
        insecureTls: false,
      },
    });
    providerId = provider.id;
  });

  afterAll(async () => {
    await prismaClient.deviceProviders.deleteMany({ where: { id: providerId } });
    await prismaClient.deviceProviders.deleteMany({
      where: { isTemporary: true, name: { startsWith: `Lab EVE integración ${SUFIJO} ·` } },
    });
    await prismaClient.log.deleteMany({
      where: { level: "LAB_ACTION", content: { contains: providerId } },
    });
    if (adminName) await removeTestUser(adminName);
    if (staffName) await removeTestUser(staffName);
    await fake.close();
  });

  it("lista la conexión guardada y sincroniza los laboratorios", async () => {
    const conexiones = await virtualLabService.listConnections(admin);
    expect(conexiones.map((conexion) => conexion.id)).toContain(providerId);

    const resultado = await virtualLabService.listLabs(admin, providerId);
    expect(resultado.connection.provider).toBe("EVE_NG");
    expect(resultado.labs.map((lab) => lab.name)).toContain("lab1");

    const estado = await prismaClient.deviceProviders.findUnique({ where: { id: providerId } });
    expect(estado?.status).toBe("ONLINE");
  });

  it("resuelve el lab y sus nodos con la consola real", async () => {
    const { lab } = await virtualLabService.resolverLab(admin, providerId, { labName: "lab1" });
    expect(lab.path).toBe("/User/lab1.unl");

    const detalle = await virtualLabService.getLab(admin, providerId, lab.path);
    expect(detalle.nodes).toHaveLength(1);
    expect(detalle.nodes[0].name).toBe("R1");
    expect(detalle.nodes[0].status).toBe("STOPPED");
    expect(detalle.nodes[0].console?.port).toBe(32769);
  });

  it("enciende y apaga el nodo confirmando el estado real", async () => {
    const encendido = await virtualLabService.accionNodo(admin, {
      providerId,
      labPath: "/User/lab1.unl",
      nodeId: "1",
      action: "start",
    });
    expect(encendido.confirmed).toBe(true);
    expect(encendido.node?.status).toBe("RUNNING");

    const apagado = await virtualLabService.accionNodo(admin, {
      providerId,
      labPath: "/User/lab1.unl",
      nodeId: "1",
      action: "stop",
    });
    expect(apagado.confirmed).toBe(true);
    expect(apagado.node?.status).toBe("STOPPED");
  });

  it("prepara la consola temporal reutilizando el terminal", async () => {
    await virtualLabService.accionNodo(admin, {
      providerId,
      labPath: "/User/lab1.unl",
      nodeId: "1",
      action: "start",
    });
    const preparado = await virtualLabService.prepararConsola(admin, {
      providerId,
      labPath: "/User/lab1.unl",
      nodeId: "1",
    });
    expect(preparado.protocol).toBe("TELNET");
    expect(preparado.host).toBe("127.0.0.1");
    expect(preparado.port).toBe(32769);
    expect(preparado.providerId).toBeTruthy();

    const provider = await prismaClient.deviceProviders.findUnique({
      where: { id: preparado.providerId },
    });
    expect(provider?.isTemporary).toBe(true);
    expect(provider?.protocol).toBe("TELNET");
  });

  it("lee y guarda la startup-config del nodo", async () => {
    const config = await virtualLabService.obtenerConfigNodo(admin, {
      providerId,
      labPath: "/User/lab1.unl",
      nodeId: "1",
    });
    expect(config.config).toContain("hostname R1");

    const guardado = await virtualLabService.guardarConfigNodo(admin, {
      providerId,
      labPath: "/User/lab1.unl",
      nodeId: "1",
      config: "hostname R2",
    });
    expect(guardado.message).toContain("próximo arranque");
  });

  it("si el turno tiene seleccionada una conexión que no es de laboratorio, usa la de laboratorio", async () => {
    const ssh = await prismaClient.deviceProviders.create({
      data: {
        name: `ssh-ajena-${SUFIJO}`,
        typeDevice: "CISCO",
        protocol: "SSH",
        host: "127.0.0.1",
        port: 22,
      },
    });
    try {
      const resultado = await virtualLabService.listLabs(admin, ssh.id);
      expect(resultado.connection.id).toBe(providerId);
      expect(resultado.connection.provider).toBe("EVE_NG");
    } finally {
      await prismaClient.deviceProviders.deleteMany({ where: { id: ssh.id } });
    }
  });

  it("un providerId inexistente no cae en otra conexión", async () => {
    await expect(
      virtualLabService.listLabs(admin, "provider-que-no-existe"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rechaza a un USER en las operaciones de laboratorio", async () => {
    await expect(
      virtualLabService.listLabs({ id: admin.id, role: "USER" }, providerId),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("la prueba de conexión del panel usa la conexión guardada", async () => {
    const respuesta = await publicApi()
      .post("/api/devices/test")
      .set("Authorization", await adminBearer())
      .send({ providerId });
    expect(respuesta.status).toBe(200);
    expect(respuesta.body.success).toBe(true);
    expect(respuesta.body.data.version).toBe("fake-5.4");
    expect(respuesta.body.data.mode).toBe("eve-ng");
  });

  it("permite probar con providerId y typeDevice aunque no se envíe host", async () => {
    const respuesta = await publicApi()
      .post("/api/devices/test")
      .set("Authorization", await adminBearer())
      .send({ providerId, typeDevice: "EVE_NG" });
    expect(respuesta.status).toBe(200);
    expect(respuesta.body.success).toBe(true);
  });

  it("no reutiliza credenciales guardadas con otro tipo o host", async () => {
    const token = await adminBearer();
    const tipoAjeno = await publicApi()
      .post("/api/devices/test")
      .set("Authorization", token)
      .send({ providerId, typeDevice: "CISCO" });
    expect(tipoAjeno.status).toBe(400);

    const hostAjeno = await publicApi()
      .post("/api/devices/test")
      .set("Authorization", token)
      .send({ providerId, host: "http://127.0.0.1:1" });
    expect(hostAjeno.status).toBe(400);
    expect(hostAjeno.body.message).toContain("otro host");
  });

  it("normaliza EVE-NG/PNetLab a protocolo SIMULATION en el servicio", async () => {
    const creado = await deviceProviderService.create({
      name: `lab-normalizado-${SUFIJO}`,
      typeDevice: "PNETLAB",
      protocol: "SSH",
      host: "http://127.0.0.1:1",
    } as never);
    expect(creado.success).toBe(true);
    expect(creado.data?.protocol).toBe("SIMULATION");
    if (creado.data?.id) {
      await prismaClient.deviceProviders.deleteMany({ where: { id: creado.data.id } });
    }
  });

  it("elimina el laboratorio con confirmación explícita", async () => {
    await virtualLabService.eliminarLab(admin, {
      providerId,
      labPath: "/User/lab1.unl",
      force: true,
    });
    const resultado = await virtualLabService.listLabs(admin, providerId);
    expect(resultado.labs.map((lab) => lab.name)).not.toContain("lab1");
  });
});

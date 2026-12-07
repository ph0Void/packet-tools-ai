import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyCommand, classifyCommands } from "@/agent/security/CommandClassifier";
import { getToolPolicy } from "@/agent/security/ToolPolicy";
import {
  ApprovalBroker,
  approvalBroker,
  type ApprovalRequestMeta,
} from "@/agent/approval/ApprovalBroker";
import {
  TerminalSessionHub,
  buildTerminalFingerprint,
  terminalSessionHub,
  type TerminalSessionRegistration,
} from "@/sockets/TerminalSessionHub";
import { buildSummary, withApproval } from "@/agent/ai/approval";
import { requestContext } from "@/utils/RequestContext";
import {
  cerrarAprobacionesAlTerminarTurno,
  modoAutonomoDeReintento,
  sembrarModoAutonomo,
} from "@/api/router/turnoStream";
import { createTestUser, adminBearer, publicApi, removeTestUser } from "./helpers";


function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}


async function loginWithCookie(user: { username: string; password: string }) {
  const response = await publicApi().post("/api/auth/login").send(user);
  const cookie = (response.headers["set-cookie"]?.[0] ?? "").split(";")[0];
  return { cookie, id: String(response.body?.data?.id ?? "") };
}


function approvalMeta(overrides: Partial<ApprovalRequestMeta> = {}): ApprovalRequestMeta {
  return {
    chatId: "chat-test",
    userId: "u1",
    toolCallId: `tc-${Math.random().toString(36).slice(2, 10)}`,
    toolName: "executeSshCommands",
    toolLabel: "Comandos SSH",
    ...overrides,
  };
}


function terminalRegistration(
  overrides: Partial<TerminalSessionRegistration> = {},
): TerminalSessionRegistration {
  return {
    socketId: "s1",
    userId: "u1",
    providerId: "p1",
    protocol: "SSH",
    deviceName: "Router1",
    fingerprint: null,
    write: () => {},
    isAlive: () => true,
    ...overrides,
  };
}

describe("CommandClassifier", () => {
  it("clasifica como readonly los comandos de consulta", () => {
    const commands = [
      "show ip interface brief",
      "ping 8.8.8.8",
      "display current-configuration",
      "traceroute 10.0.0.1",
    ];
    for (const command of commands) {
      expect(classifyCommand(command), command).toBe("readonly");
    }
  });

  it("clasifica como config los comandos que mutan estado", () => {
    const commands = [
      "configure terminal",
      "username admin2 privilege 15 secret Cisco123",
      "shutdown",
      "ip address 10.0.0.1 255.255.255.0",
      "write erase",
      "reload",
    ];
    for (const command of commands) {
      expect(classifyCommand(command), command).toBe("config");
    }
  });

  it("es fail-safe: comando vacío o desconocido es config", () => {
    expect(classifyCommand("")).toBe("config");
    expect(classifyCommand("   ")).toBe("config");
    expect(classifyCommand("comando-raro-xyz")).toBe("config");
  });

  it("respeta los límites de palabra entre prefijos similares", () => {

    expect(classifyCommand("ipconfig /all")).toBe("readonly");
    expect(classifyCommand("ip address 10.0.0.1 255.255.255.0")).toBe("config");

    expect(classifyCommand("do show version")).toBe("readonly");

    expect(classifyCommand("do write erase")).toBe("config");
  });

  it("classifyCommands marca readonly solo cuando TODOS los comandos lo son", () => {
    const onlyRead = classifyCommands(["show version", "ping 8.8.8.8"]);
    expect(onlyRead.level).toBe("readonly");
    expect(onlyRead.configCommands).toEqual([]);
  });

  it("classifyCommands marca config y lista los comandos mutantes", () => {
    const mixto = classifyCommands(["show version", "configure terminal"]);
    expect(mixto.level).toBe("config");
    expect(mixto.configCommands).toContain("configure terminal");
    expect(mixto.configCommands).toHaveLength(1);
  });
});

describe("ToolPolicy", () => {
  it("expone el campo de comandos según la herramienta CLI", () => {
    expect(getToolPolicy("executeSshCommands").commandsField).toBe("commands");
    expect(getToolPolicy("sendSerialCommand").commandsField).toBe("command");
  });

  it("las transferencias del supervisor son internas", () => {
    expect(getToolPolicy("transfer_to_ssh").kind).toBe("internal");
    expect(getToolPolicy("transfer_to_ssh").access).toBe("internal");
  });

  it("las herramientas de consulta de topología son readonly", () => {
    expect(getToolPolicy("getNetwork").access).toBe("readonly");
  });

  it("es fail-safe: una herramienta desconocida es mutating", () => {
    const policy = getToolPolicy("tool_inexistente");
    expect(policy.access).toBe("mutating");
    expect(policy.commandsField).toBeUndefined();
  });
});

describe("ApprovalBroker", () => {
  let broker: ApprovalBroker;

  beforeEach(() => {
    broker = new ApprovalBroker();
  });

  afterEach(() => {

    broker.clear();
  });

  it("request + resolve approved resuelve la promesa y actualiza el estado", async () => {
    const decisionPromise = broker.request(approvalMeta({ chatId: "chat-aprobado" }));
    const [input] = broker.listByChat("chat-aprobado");
    expect(input.status).toBe("pending");

    const resolved = await broker.resolve(input.approvalId, "approved", { id: "u1" });
    expect(resolved?.status).toBe("approved");

    await expect(decisionPromise).resolves.toBe("approved");
    expect(broker.get(input.approvalId)?.status).toBe("approved");
  });

  it("un actor ajeno no puede resolver y la promesa sigue pendiente", async () => {
    const decisionPromise = broker.request(approvalMeta({ chatId: "chat-actor" }));
    const [input] = broker.listByChat("chat-actor");

    let result: string | null = null;
    void decisionPromise.then((decision) => {
      result = decision;
    });


    expect(await broker.resolve(input.approvalId, "approved", { id: "otro-usuario" })).toBeNull();
    await delay(30);
    expect(result).toBeNull();
    expect(broker.get(input.approvalId)?.status).toBe("pending");


    expect((await broker.resolve(input.approvalId, "rejected", { id: "u1" }))?.status).toBe("rejected");
    await expect(decisionPromise).resolves.toBe("rejected");
  });

  it("expira la solicitud cuando vence el timeout", async () => {
    const decisionPromise = broker.request(
      approvalMeta({ chatId: "chat-timeout", timeoutMs: 40 }),
    );
    const [input] = broker.listByChat("chat-timeout");

    await delay(120);
    await expect(decisionPromise).resolves.toBe("expired");
    expect(broker.get(input.approvalId)?.status).toBe("expired");
  });

  it("cancelChat rechaza las pendientes del chat y respeta las de otros chats", async () => {
    const first = broker.request(approvalMeta({ chatId: "chat-cancelar", toolCallId: "tc-a" }));
    const second = broker.request(approvalMeta({ chatId: "chat-cancelar", toolCallId: "tc-b" }));
    const foreign = broker.request(approvalMeta({ chatId: "chat-otro", toolCallId: "tc-c" }));

    expect(broker.cancelChat("chat-cancelar", "client_abort")).toBe(2);
    await expect(first).resolves.toBe("rejected");
    await expect(second).resolves.toBe("rejected");


    const [inputAjena] = broker.listByChat("chat-otro");
    expect(inputAjena.status).toBe("pending");
    await broker.resolve(inputAjena.approvalId, "approved", { id: "u1" });
    await expect(foreign).resolves.toBe("approved");
  });

  it("resolver dos veces es idempotente: no cambia estado ni resultado", async () => {
    const decisionPromise = broker.request(approvalMeta({ chatId: "chat-idem" }));
    const [input] = broker.listByChat("chat-idem");

    expect((await broker.resolve(input.approvalId, "approved", { id: "u1" }))?.status).toBe("approved");

    expect((await broker.resolve(input.approvalId, "rejected", { id: "u1" }))?.status).toBe("approved");

    await expect(decisionPromise).resolves.toBe("approved");
    expect(broker.get(input.approvalId)?.status).toBe("approved");
  });
});

describe("ApprovalBroker modo autónomo en vivo", () => {
  let broker: ApprovalBroker;

  beforeEach(() => {
    broker = new ApprovalBroker();
  });

  afterEach(() => {
    broker.clear();
  });

  it("guarda y consulta el estado autónomo por chat", () => {
    expect(broker.isAutonomous("chat-live")).toBe(false);

    broker.setAutonomous("chat-live", true);
    expect(broker.isAutonomous("chat-live")).toBe(true);
    expect(broker.isAutonomous("otro-chat")).toBe(false);

    broker.setAutonomous("chat-live", false);
    expect(broker.isAutonomous("chat-live")).toBe(false);
  });

  it("approvePendingChat aprueba las config y NUNCA las dangerous", async () => {
    const configA = broker.request(approvalMeta({ chatId: "chat-live", toolCallId: "tc-a" }));
    const configB = broker.request(approvalMeta({ chatId: "chat-live", toolCallId: "tc-b" }));
    const dangerous = broker.request(
      approvalMeta({ chatId: "chat-live", toolCallId: "tc-c", risk: "dangerous" }),
    );
    const ajeno = broker.request(approvalMeta({ chatId: "chat-live-otro", toolCallId: "tc-d" }));

    broker.setAutonomous("chat-live", true);
    await expect(broker.approvePendingChat("chat-live")).resolves.toBe(2);

    await expect(configA).resolves.toBe("approved");
    await expect(configB).resolves.toBe("approved");
    const peligrosa = broker.listByChat("chat-live").find((entry) => entry.toolCallId === "tc-c");
    expect(peligrosa?.status).toBe("pending");

    await broker.resolve(peligrosa!.approvalId, "rejected");
    await expect(dangerous).resolves.toBe("rejected");

    const [ajena] = broker.listByChat("chat-live-otro");
    expect(ajena.status).toBe("pending");
    await broker.resolve(ajena.approvalId, "approved");
    await expect(ajeno).resolves.toBe("approved");
  });

  it("desactivar el modo no aprueba las pendientes", async () => {
    const pending = broker.request(approvalMeta({ chatId: "chat-live-off", toolCallId: "tc-off" }));

    broker.setAutonomous("chat-live-off", true);
    broker.setAutonomous("chat-live-off", false);

    const [entry] = broker.listByChat("chat-live-off");
    expect(entry.status).toBe("pending");
    expect(broker.isAutonomous("chat-live-off")).toBe(false);

    await broker.resolve(entry.approvalId, "rejected");
    await expect(pending).resolves.toBe("rejected");
  });
});

describe("Resumen de aprobaciones", () => {
  it("dos addDevice distintos generan resúmenes distintos", () => {
    const policy = getToolPolicy("addDevice");
    const primero = buildSummary("addDevice", policy, [], null, {
      deviceName: "Router0",
      deviceModel: "2911",
      x: 100,
      y: 100,
    });
    const segundo = buildSummary("addDevice", policy, [], null, {
      deviceName: "Switch1",
      deviceModel: "2960-24TT",
      x: 300,
      y: 100,
    });

    expect(primero).not.toBe(segundo);
    expect(primero).toContain("Router0");
    expect(primero).toContain("2911");
    expect(segundo).toContain("Switch1");
    expect(segundo).toContain("2960-24TT");
  });

  it("addModule incluye dispositivo y módulo", () => {
    const policy = getToolPolicy("addModule");
    const resumen = buildSummary("addModule", policy, [], null, {
      deviceName: "Router0",
      slot: 1,
      model: "HWIC-2T",
    });
    expect(resumen).toContain("Router0");
    expect(resumen).toContain("HWIC-2T");
  });

  it("sin argumentos concretos cae en la etiqueta genérica", () => {
    const policy = getToolPolicy("addDevice");
    expect(buildSummary("addDevice", policy, [], null, {})).toContain(policy.label);
  });
});

describe("withApproval: modo autónomo vivo y rol", () => {
  const emit = () => {};

  afterEach(() => {
    approvalBroker.clear();
  });

  it("STAFF auto-aprueba con el broker activo, sin dejar pendientes", async () => {
    approvalBroker.setAutonomous("chat-auto-staff", true);
    let ejecutada = false;

    const resultado = await requestContext.run(
      {
        id: "u1",
        username: "staff",
        role: "STAFF",
        approvalChannel: { emit, chatId: "chat-auto-staff" },
      },
      () =>
        withApproval(
          "addDevice",
          { deviceName: "R1", deviceModel: "2911" },
          "tc-auto-1",
          async () => {
            ejecutada = true;
            return "ok";
          },
        ),
    );

    expect(resultado).toBe("ok");
    expect(ejecutada).toBe(true);
    expect(approvalBroker.listByChat("chat-auto-staff")).toHaveLength(0);
  });

  it("USER nunca auto-aprueba aunque el broker esté activo", async () => {
    approvalBroker.setAutonomous("chat-auto-user", true);
    let ejecutada = false;

    const resultado = await requestContext.run(
      {
        id: "u1",
        username: "user",
        role: "USER",
        approvalChannel: { emit, chatId: "chat-auto-user" },
      },
      () =>
        withApproval(
          "addDevice",
          { deviceName: "R1", deviceModel: "2911" },
          "tc-auto-2",
          async () => {
            ejecutada = true;
            return "ok";
          },
        ),
    );

    expect(ejecutada).toBe(false);
    expect(String(resultado)).toContain("[BLOQUEADO_ROL]");
    expect(approvalBroker.listByChat("chat-auto-user")).toHaveLength(0);
  });

  it("STAFF sin modo autónomo sí pasa por HITL", async () => {
    let ejecutada = false;

    const promesa = requestContext.run(
      {
        id: "u1",
        username: "staff",
        role: "STAFF",
        approvalChannel: { emit, chatId: "chat-auto-off" },
      },
      () =>
        withApproval(
          "addDevice",
          { deviceName: "R2", deviceModel: "2960-24TT" },
          "tc-auto-3",
          async () => {
            ejecutada = true;
            return "ok";
          },
        ),
    );

    await delay(80);
    const [pendiente] = approvalBroker.listByChat("chat-auto-off");
    expect(pendiente?.status).toBe("pending");
    expect(ejecutada).toBe(false);

    await approvalBroker.resolve(pendiente.approvalId, "rejected");
    await expect(promesa).resolves.toContain("[APROBACION_RECHAZADA]");
    expect(ejecutada).toBe(false);
  });
});

describe("Siembra y rehidratación del modo autónomo", () => {
  afterEach(() => {
    approvalBroker.clear();
  });

  it("turno nuevo siembra el interruptor y false lo resetea", () => {
    sembrarModoAutonomo("chat-seed", true, "STAFF");
    expect(approvalBroker.isAutonomous("chat-seed")).toBe(true);

    sembrarModoAutonomo("chat-seed", false, "STAFF");
    expect(approvalBroker.isAutonomous("chat-seed")).toBe(false);
  });

  it("no siembra nada para un USER", () => {
    sembrarModoAutonomo("chat-seed-user", true, "USER");
    expect(approvalBroker.isAutonomous("chat-seed-user")).toBe(false);
  });

  it("el reintento sin autonomousMode usa el estado vivo del chat", () => {
    approvalBroker.setAutonomous("chat-retry", true);
    expect(modoAutonomoDeReintento(undefined, "chat-retry")).toBe(true);
    expect(modoAutonomoDeReintento(false, "chat-retry")).toBe(false);
    expect(modoAutonomoDeReintento(true, "chat-retry")).toBe(true);
    expect(modoAutonomoDeReintento(undefined, "chat-retry-sin-estado")).toBe(false);
  });
});

describe("Cierre de aprobaciones al terminar el turno", () => {
  afterEach(() => {
    approvalBroker.clear();
  });

  it("rechaza las pendientes del chat y respeta las de otros chats", async () => {
    const primera = approvalBroker.request(
      approvalMeta({ chatId: "chat-fin", toolCallId: "tc-fin-a" }),
    );
    const segunda = approvalBroker.request(
      approvalMeta({ chatId: "chat-fin", toolCallId: "tc-fin-b" }),
    );
    const ajena = approvalBroker.request(
      approvalMeta({ chatId: "chat-fin-otro", toolCallId: "tc-fin-c" }),
    );

    expect(cerrarAprobacionesAlTerminarTurno("chat-fin")).toBe(2);
    await expect(primera).resolves.toBe("rejected");
    await expect(segunda).resolves.toBe("rejected");

    const [pendienteAjena] = approvalBroker.listByChat("chat-fin-otro");
    expect(pendienteAjena.status).toBe("pending");
    await approvalBroker.resolve(pendienteAjena.approvalId, "approved");
    await expect(ajena).resolves.toBe("approved");

    // Idempotente: una segunda pasada no encuentra nada que cerrar.
    expect(cerrarAprobacionesAlTerminarTurno("chat-fin")).toBe(0);
  });
});

describe("approvePendingChat concurrente", () => {
  it("dos llamadas simultáneas devuelven un conteo total veraz", async () => {
    const broker = new ApprovalBroker();
    const a = broker.request(approvalMeta({ chatId: "chat-lock", toolCallId: "tc-lock-a" }));
    const b = broker.request(approvalMeta({ chatId: "chat-lock", toolCallId: "tc-lock-b" }));

    const [primero, segundo] = await Promise.all([
      broker.approvePendingChat("chat-lock"),
      broker.approvePendingChat("chat-lock"),
    ]);

    expect(primero + segundo).toBe(2);
    await expect(a).resolves.toBe("approved");
    await expect(b).resolves.toBe("approved");
    broker.clear();
  });
});

describe("TerminalSessionHub", () => {
  let hub: TerminalSessionHub;

  beforeEach(() => {
    hub = new TerminalSessionHub();
  });

  afterEach(() => {
    hub.clear();
  });

  it("registra la sesión y la encuentra por usuario + proveedor", () => {
    hub.register(terminalRegistration());

    const match = hub.findMatch("u1", "p1");
    expect(match?.socketId).toBe("s1");
    expect(hub.hasMatch("u1", "p1")).toBe(true);
    expect(hub.findMatch("u1", "p2")).toBeNull();
    expect(hub.hasMatch("otro-usuario", "p1")).toBe(false);
  });

  it("ante dos sesiones del mismo proveedor no enruta (ambigüedad)", () => {
    hub.register(terminalRegistration({ socketId: "s1" }));
    hub.register(terminalRegistration({ socketId: "s2" }));

    expect(hub.findMatch("u1", "p1")).toBeNull();
    expect(hub.hasMatch("u1", "p1")).toBe(false);
  });

  it("hace fallback de matching por fingerprint cuando no hay providerId", () => {
    const fingerprint = buildTerminalFingerprint({
      protocol: "SERIAL",
      serialPort: "COM3",
      baudRate: 9600,
    });
    hub.register(
      terminalRegistration({ providerId: null, protocol: "SERIAL", fingerprint }),
    );

    expect(hub.findMatch("u1", null, fingerprint)?.socketId).toBe("s1");
    expect(hub.findMatch("u1", null, "SSH:OTRO:22")).toBeNull();
  });

  it("buildTerminalFingerprint normaliza SERIAL y devuelve null sin datos", () => {
    const fingerprint = buildTerminalFingerprint({
      protocol: "SERIAL",
      serialPort: "COM3",
      baudRate: 9600,
    });
    expect(fingerprint).not.toBeNull();
    expect(fingerprint).toContain("COM3");

    expect(buildTerminalFingerprint({})).toBeNull();

    expect(buildTerminalFingerprint({ protocol: "SSH" })).toBeNull();
  });

  it("runCommands escribe el comando y devuelve la salida capturada", async () => {
    hub.register(
      terminalRegistration({
        write: () => {
          setTimeout(() => hub.recordData("s1", "Router#ok\r\n"), 10);
        },
      }),
    );

    hub.recordData("s1", "Router# ");
    const session = hub.findMatch("u1", "p1");
    expect(session).not.toBeNull();

    const output = await hub.runCommands(session!, ["show version"], {
      idleMs: 50,
      maxMs: 1000,
    });
    expect(output).toContain("ok");
    expect(output).toContain("Router#");
  });

  it("rechaza una segunda ejecución simultánea mientras la consola está ocupada", async () => {
    hub.register(
      terminalRegistration({
        write: () => {
          setTimeout(() => hub.recordData("s1", "Router#ok\r\n"), 10);
        },
      }),
    );
    hub.recordData("s1", "Router# ");
    const session = hub.findMatch("u1", "p1")!;


    const first = hub.runCommands(session, ["show version"], { idleMs: 400, maxMs: 2000 });
    await delay(30);
    await expect(
      hub.runCommands(session, ["show version"], { idleMs: 50, maxMs: 200 }),
    ).rejects.toThrow(/utilizada|operación/i);


    await expect(first).resolves.toContain("ok");
  });
});

describe("POST /api/chats/approvals/:approvalId", () => {
  const createdUsers: string[] = [];

  afterEach(() => {

    approvalBroker.clear();
  });

  afterAll(async () => {
    approvalBroker.clear();
    terminalSessionHub.clear();
    for (const username of createdUsers) await removeTestUser(username);
  });

  it("USER autenticado no puede resolver aprobaciones (403)", async () => {
    const user = await createTestUser("USER");
    createdUsers.push(user.username);
    const { cookie } = await loginWithCookie(user);

    const reply = await publicApi()
      .post("/api/chats/approvals/aprobacion-inexistente")
      .set("Cookie", cookie)
      .send({ decision: "approve" });

    expect(reply.status).toBe(403);
    expect(reply.body.success).toBe(false);
  });

  it("STAFF con approvalId inexistente recibe 404", async () => {
    const staff = await createTestUser("STAFF");
    createdUsers.push(staff.username);
    const { cookie } = await loginWithCookie(staff);

    const reply = await publicApi()
      .post("/api/chats/approvals/approval-no-existe")
      .set("Cookie", cookie)
      .send({ decision: "approve" });

    expect(reply.status).toBe(404);
    expect(reply.body.data).toBeNull();
  });

  it("solo el dueño puede aprobar y el POST repetido es idempotente", async () => {
    const staff = await createTestUser("STAFF");
    createdUsers.push(staff.username);
    const { cookie, id: staffId } = await loginWithCookie(staff);

    const foreign = await createTestUser("STAFF");
    createdUsers.push(foreign.username);
    const { cookie: cookieAjena } = await loginWithCookie(foreign);

    let approvalId = "";
    const decisionPromise = approvalBroker.request(
      {
        chatId: "test-chat",
        userId: staffId,
        toolCallId: "tc-1",
        toolName: "executeSshCommands",
        toolLabel: "Comandos SSH",
      },
      {
        onPending: (snapshot) => {
          approvalId = snapshot.approvalId;
        },
      },
    );
    await delay(50);
    expect(approvalId).not.toBe("");


    const noAutorizado = await publicApi()
      .post(`/api/chats/approvals/${approvalId}`)
      .set("Cookie", cookieAjena)
      .send({ decision: "approve" });
    expect(noAutorizado.status).toBe(404);
    expect(approvalBroker.get(approvalId)?.status).toBe("pending");


    const approved = await publicApi()
      .post(`/api/chats/approvals/${approvalId}`)
      .set("Cookie", cookie)
      .send({ decision: "approve" });
    expect(approved.status).toBe(200);
    expect(approved.body.success).toBe(true);
    expect(approved.body.data.decision).toBe("approved");
    await expect(decisionPromise).resolves.toBe("approved");


    const repetida = await publicApi()
      .post(`/api/chats/approvals/${approvalId}`)
      .set("Cookie", cookie)
      .send({ decision: "approve" });
    expect(repetida.status).toBe(200);
    expect(repetida.body.data.decision).toBe("approved");
    expect(approvalBroker.get(approvalId)?.status).toBe("approved");
  });
});

describe("POST/GET /api/chats/:id/autonomous", () => {
  const createdUsers: string[] = [];
  const createdChats: string[] = [];

  afterEach(() => {
    approvalBroker.clear();
  });

  afterAll(async () => {
    approvalBroker.clear();
    const bearer = await adminBearer();
    for (const id of createdChats) {
      await publicApi().delete(`/api/chats/${id}`).set("Authorization", bearer).catch(() => undefined);
    }
    for (const username of createdUsers) await removeTestUser(username);
  });

  it("el dueño STAFF activa el modo: aprueba las config pendientes y no las dangerous", async () => {
    const staff = await createTestUser("STAFF");
    createdUsers.push(staff.username);
    const { cookie, id: staffId } = await loginWithCookie(staff);

    const chat = await publicApi().post("/api/chats").set("Cookie", cookie).send({});
    expect(chat.status).toBe(201);
    const chatId = chat.body.data.id;
    createdChats.push(chatId);

    const config = approvalBroker.request({
      chatId,
      userId: staffId,
      toolCallId: "tc-live-1",
      toolName: "addDevice",
      toolLabel: "Agregar dispositivo",
    });
    const dangerous = approvalBroker.request({
      chatId,
      userId: staffId,
      toolCallId: "tc-live-2",
      toolName: "removeDevice",
      toolLabel: "Eliminar dispositivo",
      risk: "dangerous",
    });

    const activado = await publicApi()
      .post(`/api/chats/${chatId}/autonomous`)
      .set("Cookie", cookie)
      .send({ enabled: true });
    expect(activado.status).toBe(200);
    expect(activado.body.data).toMatchObject({ enabled: true, approved: 1 });
    await expect(config).resolves.toBe("approved");

    const peligrosa = approvalBroker
      .listByChat(chatId)
      .find((entry) => entry.toolCallId === "tc-live-2");
    expect(peligrosa?.status).toBe("pending");

    const estado = await publicApi()
      .get(`/api/chats/${chatId}/autonomous`)
      .set("Cookie", cookie);
    expect(estado.status).toBe(200);
    expect(estado.body.data.enabled).toBe(true);

    const desactivado = await publicApi()
      .post(`/api/chats/${chatId}/autonomous`)
      .set("Cookie", cookie)
      .send({ enabled: false });
    expect(desactivado.status).toBe(200);
    expect(desactivado.body.data).toMatchObject({ enabled: false, approved: 0 });

    await approvalBroker.resolve(peligrosa!.approvalId, "rejected");
    await expect(dangerous).resolves.toBe("rejected");
  });

  it("un chat ajeno responde 404 y un USER recibe 403", async () => {
    const owner = await createTestUser("STAFF");
    createdUsers.push(owner.username);
    const { cookie } = await loginWithCookie(owner);
    const chat = await publicApi().post("/api/chats").set("Cookie", cookie).send({});
    const chatId = chat.body.data.id;
    createdChats.push(chatId);

    const foreign = await createTestUser("STAFF");
    createdUsers.push(foreign.username);
    const { cookie: foreignCookie } = await loginWithCookie(foreign);
    const ajeno = await publicApi()
      .post(`/api/chats/${chatId}/autonomous`)
      .set("Cookie", foreignCookie)
      .send({ enabled: true });
    expect(ajeno.status).toBe(404);

    const user = await createTestUser("USER");
    createdUsers.push(user.username);
    const { cookie: userCookie } = await loginWithCookie(user);
    const sinRol = await publicApi()
      .post(`/api/chats/${chatId}/autonomous`)
      .set("Cookie", userCookie)
      .send({ enabled: true });
    expect(sinRol.status).toBe(403);
  });
});

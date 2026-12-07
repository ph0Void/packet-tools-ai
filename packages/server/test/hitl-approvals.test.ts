import { afterAll, afterEach, describe, expect, it } from "vitest";
import { approvalBroker } from "@/agent/approval/ApprovalBroker";
import {
  asentarAprobacion,
  crearAprobacion,
  listarPendientesPorChat,
} from "@/service/ApprovalRequestService";
import { registrarTurnosEnCurso, type ReservaTurno } from "@/api/router/turnoEnCurso";
import { debeConservarTurnoAlCerrar } from "@/api/router/turnoStream";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { createTestUser, publicApi, removeTestUser } from "./helpers";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cookieDe(headers: Record<string, unknown>): string {
  const raw = headers["set-cookie"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first ?? "").split(";")[0] ?? "";
}

async function crearStaffConChat(): Promise<{
  username: string;
  cookie: string;
  userId: string;
  chatId: string;
}> {
  const user = await createTestUser("STAFF");
  const login = await publicApi().post("/api/auth/login").send(user);
  const cookie = cookieDe(login.headers as unknown as Record<string, unknown>);
  const userId = String(login.body?.data?.id ?? "");

  const creado = await publicApi()
    .post("/api/chats")
    .set("Cookie", cookie)
    .send({ title: "Chat HITL" });
  if (creado.status !== 201) {
    throw new Error(`No se pudo crear el chat: ${JSON.stringify(creado.body)}`);
  }
  return { username: user.username, cookie, userId, chatId: creado.body.data.id };
}

async function pedirAprobacion(
  chatId: string,
  userId: string,
  overrides: Partial<Parameters<typeof approvalBroker.request>[0]> = {},
): Promise<{ approvalId: string; promise: Promise<string> }> {
  let approvalId = "";
  const promise = approvalBroker.request(
    {
      chatId,
      userId,
      toolCallId: `tc-${Math.random().toString(36).slice(2, 12)}`,
      toolName: "executeSshCommands",
      toolLabel: "Comandos SSH",
      risk: "config",
      commands: ["show version"],
      summary: "Comandos SSH: show version",
      ...overrides,
    },
    {
      onPending: (snapshot) => {
        approvalId = snapshot.approvalId;
      },
    },
  );
  await delay(60);
  return { approvalId, promise };
}

describe("HITL: persistencia y rehidratación", () => {
  const usernames: string[] = [];
  const chatIds: string[] = [];
  const reservas: ReservaTurno[] = [];

  afterEach(() => {
    approvalBroker.clear();
    for (const reserva of reservas.splice(0)) reserva.liberar();
  });

  afterAll(async () => {
    approvalBroker.clear();
    if (chatIds.length > 0) {
      await prismaClient.chat.deleteMany({ where: { id: { in: chatIds } } });
    }
    for (const username of usernames) await removeTestUser(username);
  });

  async function contexto() {
    const ctx = await crearStaffConChat();
    usernames.push(ctx.username);
    chatIds.push(ctx.chatId);
    return ctx;
  }

  it("persiste la aprobación pendiente y GET /:id/approvals la rehidrata", async () => {
    const { cookie, userId, chatId } = await contexto();
    const { approvalId, promise } = await pedirAprobacion(chatId, userId, {
      risk: "dangerous",
      commands: ["write erase"],
      deviceName: "R1",
      providerId: "prov-1",
    });

    expect(approvalId).not.toBe("");

    const fila = await prismaClient.approvalRequest.findUnique({
      where: { approvalId },
    });
    expect(fila?.status).toBe("pending");
    expect(fila?.risk).toBe("dangerous");
    expect(fila?.chatId).toBe(chatId);

    const respuesta = await publicApi()
      .get(`/api/chats/${chatId}/approvals`)
      .set("Cookie", cookie);
    expect(respuesta.status).toBe(200);
    expect(respuesta.body.success).toBe(true);
    expect(respuesta.body.data.approvals).toHaveLength(1);

    const aprobacion = respuesta.body.data.approvals[0];
    expect(aprobacion.approvalId).toBe(approvalId);
    expect(aprobacion.name).toBe("executeSshCommands");
    expect(aprobacion.level).toBe("config");
    expect(aprobacion.status).toBe("pending");
    expect(aprobacion.risk).toBe("dangerous");
    expect(aprobacion.commands).toEqual(["write erase"]);
    expect(aprobacion.deviceName).toBe("R1");
    expect(typeof aprobacion.createdAt).toBe("string");
    expect(typeof aprobacion.expiresAt).toBe("string");

    await approvalBroker.resolve(approvalId, "approved", { id: userId });
    await promise.catch(() => undefined);
  });

  it("settle actualiza la fila a approved/rejected con resolvedAt", async () => {
    const { userId, chatId } = await contexto();

    const aprobado = await pedirAprobacion(chatId, userId);
    const trasAprobar = await approvalBroker.resolve(aprobado.approvalId, "approved", {
      id: userId,
    });
    expect(trasAprobar?.status).toBe("approved");
    const filaAprobada = await prismaClient.approvalRequest.findUnique({
      where: { approvalId: aprobado.approvalId },
    });
    expect(filaAprobada?.status).toBe("approved");
    expect(filaAprobada?.resolvedAt).not.toBeNull();

    const rechazado = await pedirAprobacion(chatId, userId);
    await approvalBroker.resolve(rechazado.approvalId, "rejected", { id: userId });
    const filaRechazada = await prismaClient.approvalRequest.findUnique({
      where: { approvalId: rechazado.approvalId },
    });
    expect(filaRechazada?.status).toBe("rejected");
    expect(filaRechazada?.resolvedAt).not.toBeNull();
  });

  it("expira las pendientes vencidas y no las lista", async () => {
    const { userId, chatId } = await contexto();
    const approvalId = `exp-${Math.random().toString(36).slice(2, 12)}`;

    await crearAprobacion({
      approvalId,
      chatId,
      userId,
      toolCallId: "tc-exp",
      toolName: "executeSshCommands",
      toolLabel: "Comandos SSH",
      risk: "config",
      summary: "vencida",
      commands: [],
      deviceName: null,
      providerId: null,
      expiresAt: new Date(Date.now() - 1000),
    });

    const pendientes = await listarPendientesPorChat(chatId);
    expect(pendientes.some((fila) => fila.approvalId === approvalId)).toBe(false);

    const fila = await prismaClient.approvalRequest.findUnique({
      where: { approvalId },
    });
    expect(fila?.status).toBe("expired");
  });

  it("GET no devuelve pendientes sin entry en el broker y las marca expired", async () => {
    const { cookie, userId, chatId } = await contexto();
    const approvalId = `sin-entry-${Math.random().toString(36).slice(2, 12)}`;

    await crearAprobacion({
      approvalId,
      chatId,
      userId,
      toolCallId: "tc-sin-entry",
      toolName: "executeSshCommands",
      toolLabel: "Comandos SSH",
      risk: "config",
      summary: "sin entry en broker",
      commands: ["show version"],
      deviceName: null,
      providerId: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const respuesta = await publicApi()
      .get(`/api/chats/${chatId}/approvals`)
      .set("Cookie", cookie);
    expect(respuesta.status).toBe(200);
    expect(respuesta.body.data.approvals).toHaveLength(0);

    const fila = await prismaClient.approvalRequest.findUnique({
      where: { approvalId },
    });
    expect(fila?.status).toBe("expired");
    expect(fila?.resolvedAt).not.toBeNull();
  });

  it("GET devuelve solo pendientes del chat y nunca de otro chat", async () => {
    const { cookie, userId, chatId } = await contexto();
    const otro = await contexto();

    const pendiente = await pedirAprobacion(chatId, userId);
    const resuelta = await pedirAprobacion(chatId, userId);
    await asentarAprobacion(resuelta.approvalId, "approved");
    await pedirAprobacion(otro.chatId, otro.userId);

    const respuesta = await publicApi()
      .get(`/api/chats/${chatId}/approvals`)
      .set("Cookie", cookie);
    expect(respuesta.status).toBe(200);
    const ids = (respuesta.body.data.approvals as Array<{ approvalId: string }>).map(
      (a) => a.approvalId,
    );
    expect(ids).toContain(pendiente.approvalId);
    expect(ids).not.toContain(resuelta.approvalId);
    expect(ids).toHaveLength(1);

    await approvalBroker.resolve(pendiente.approvalId, "rejected", { id: userId });
  });

  it("un usuario ajeno no puede leer ni cancelar el chat", async () => {
    const { chatId } = await contexto();
    const ajeno = await contexto();

    const lectura = await publicApi()
      .get(`/api/chats/${chatId}/approvals`)
      .set("Cookie", ajeno.cookie);
    expect(lectura.status).toBe(404);

    const cancelacion = await publicApi()
      .post(`/api/chats/${chatId}/cancel`)
      .set("Cookie", ajeno.cookie)
      .send({});
    expect(cancelacion.status).toBe(404);
  });

  it("un cierre de SSE con aprobación pendiente conserva el turno; un aborto explícito no", async () => {
    const { userId, chatId } = await contexto();
    const { approvalId, promise } = await pedirAprobacion(chatId, userId);

    expect(debeConservarTurnoAlCerrar(chatId, false)).toBe(true);
    expect(debeConservarTurnoAlCerrar(chatId, true)).toBe(false);

    await approvalBroker.resolve(approvalId, "rejected", { id: userId });
    await promise.catch(() => undefined);
  });

  it("POST /:id/cancel aborta el turno y las aprobaciones pendientes", async () => {
    const { cookie, userId, chatId } = await contexto();

    const reserva = registrarTurnosEnCurso.reservar(chatId);
    expect(reserva).not.toBeNull();
    reservas.push(reserva!);
    const controller = new AbortController();
    reserva!.registrarAbort(controller);

    const { approvalId, promise } = await pedirAprobacion(chatId, userId);

    const respuesta = await publicApi()
      .post(`/api/chats/${chatId}/cancel`)
      .set("Cookie", cookie)
      .send({});
    expect(respuesta.status).toBe(200);
    expect(respuesta.body.data.turnoCancelado).toBe(true);
    expect(respuesta.body.data.aprobacionesCanceladas).toBeGreaterThanOrEqual(1);
    expect(controller.signal.aborted).toBe(true);

    await expect(promise).resolves.toBe("rejected");
    const fila = await prismaClient.approvalRequest.findUnique({
      where: { approvalId },
    });
    expect(fila?.status).toBe("rejected");
  });
});

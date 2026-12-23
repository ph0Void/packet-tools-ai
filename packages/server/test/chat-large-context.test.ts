import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

interface TurnCapturado {
  messages: Array<{ role: string; content: unknown }>;
}

const estado = vi.hoisted(() => ({
  turns: [] as TurnCapturado[],
  fallarPrimero: false,
}));

vi.mock("@/agent/deep/turn", () => ({
  createTurnStream: async (args: { messages: Array<{ role: string; content: unknown }> }) => {
    estado.turns.push({ messages: args.messages });
    const debeFallar = estado.fallarPrimero && estado.turns.length === 1;
    const stream = (async function* () {
      if (debeFallar) {
        yield {
          type: "error",
          message: "El proveedor de IA devolvió un error (HTTP 503) tras 3 intentos.",
          cause: {
            name: "AI_APICallError",
            statusCode: 503,
            responseBody: JSON.stringify({
              error: { message: "Provider returned error" },
            }),
          },
        };
        return;
      }
      yield { type: "text", content: "Respuesta OK" };
    })();
    return { stream, deep: true, contextWindow: 8000 };
  },
}));

const { publicApi, createTestUser, removeTestUser } = await import("./helpers");
const { prismaClient } = await import("@/prisma/lib/PrismaClient");
const { envConfig } = await import("@/config/EnvConfig");
const { AVISO_TURNO_ERROR } = await import("@/api/router/continuation");
const { contieneAvisoDeCorte } = await import("@/api/router/corteTurno");
const { estimarTokensMensajes } = await import("@/agent/deep/metrics");

const createdUsers: string[] = [];
const createdChatIds: string[] = [];

async function userWithSession() {
  const owner = await createTestUser("USER");
  createdUsers.push(owner.username);
  const login = await publicApi().post("/api/auth/login").send(owner);
  const cookie = (login.headers["set-cookie"]?.[0] ?? "").split(";")[0];
  return { owner, cookie };
}

async function chatEmpty(cookie: string): Promise<string> {
  const created = await publicApi()
    .post("/api/chats")
    .set("Cookie", cookie)
    .send({});
  const id = created.body.data.id as string;
  createdChatIds.push(id);
  return id;
}

function textoDe(mensaje: { content: unknown }): string {
  if (typeof mensaje.content === "string") return mensaje.content;
  if (Array.isArray(mensaje.content)) {
    return mensaje.content
      .map((bloque: any) =>
        bloque?.type === "text" ? String(bloque.text ?? "") : "",
      )
      .join("\n");
  }
  return "";
}

afterEach(() => {
  estado.turns.length = 0;
  estado.fallarPrimero = false;
});

afterAll(async () => {
  for (const id of createdChatIds) {
    await prismaClient.chat.delete({ where: { id } }).catch(() => undefined);
  }
  for (const username of createdUsers) await removeTestUser(username);
});

describe("Historial grande en POST /:id/messages", () => {
  it("recorta por rol, respeta el presupuesto y excluye mensajes posteriores", async () => {
    const { cookie } = await userWithSession();
    const chatId = await chatEmpty(cookie);

    const base = Date.now() - 60 * 60 * 1000;
    let cursor = base;
    const insertar = async (role: "user" | "assistant", content: string) => {
      const createdAt = new Date(cursor);
      cursor += 1000;
      return prismaClient.message.create({
        data: { chatId, role, content, createdAt },
      });
    };

    for (let i = 0; i < 12; i += 1) {
      const role = i % 2 === 0 ? "user" : "assistant";
      if (i === 0) {
        await insertar(role, `MARCA-${i} ` + "u".repeat(100_000));
      } else if (i === 1) {
        await insertar(role, `MARCA-${i} ` + "a".repeat(50_000));
      } else if (i === 10) {
        await insertar(role, `MARCA-${i} mensaje reciente`);
      } else if (i === 11) {
        await insertar(role, `MARCA-${i} respuesta reciente`);
      } else {
        await insertar(role, `MARCA-${i} ` + "x".repeat(6000));
      }
    }

    await prismaClient.message.create({
      data: {
        chatId,
        role: "user",
        content: "MARCA-FUTURA no debe colarse",
        createdAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    estado.turns.length = 0;
    const res = await publicApi()
      .post(`/api/chats/${chatId}/messages`)
      .set("Cookie", cookie)
      .send({ content: "mensaje actual", stream: true });
    expect(res.status).toBe(200);
    expect(estado.turns).toHaveLength(1);

    const capturados = estado.turns[0].messages;
    const actual = capturados[capturados.length - 1];
    expect(actual.role).toBe("user");
    expect(textoDe(actual)).toContain("mensaje actual");

    const historial = capturados.slice(0, -1);
    expect(historial.length).toBeGreaterThan(0);
    expect(historial[0].role).toBe("user");

    for (const mensaje of historial) {
      const texto = textoDe(mensaje);
      const maxChars =
        mensaje.role === "user"
          ? envConfig.AGENT_USER_MESSAGE_CHARS
          : envConfig.AGENT_CONTENT_CHARS;
      expect(texto.length).toBeLessThanOrEqual(maxChars + 100);
      expect(texto).not.toContain("MARCA-FUTURA");
    }

    const todo = historial.map(textoDe).join("\n");
    const presentes: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      if (todo.includes(`MARCA-${i} `)) presentes.push(i);
    }
    expect(presentes.length).toBeGreaterThan(0);
    expect(presentes[0]).toBeGreaterThan(0);
    for (let k = 1; k < presentes.length; k += 1) {
      expect(presentes[k]).toBe(presentes[k - 1] + 1);
    }
    expect(presentes[presentes.length - 1]).toBe(11);

    expect(estimarTokensMensajes(historial)).toBeLessThanOrEqual(
      envConfig.AGENT_CONTEXT_TOKENS,
    );
  });
});

describe("Turno fallido sin texto y reintento", () => {
  it("persiste el aviso durable y permite reintentar sin arrastrar el error al historial", async () => {
    const { cookie } = await userWithSession();
    const chatId = await chatEmpty(cookie);

    estado.turns.length = 0;
    estado.fallarPrimero = true;

    const envio = await publicApi()
      .post(`/api/chats/${chatId}/messages`)
      .set("Cookie", cookie)
      .send({ content: "hola reintento", stream: true });
    expect(envio.status).toBe(200);
    expect(estado.turns).toHaveLength(1);

    const asistenteError = await prismaClient.message.findFirst({
      where: { chatId, role: "assistant" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    expect(asistenteError).not.toBeNull();
    expect(asistenteError!.content).toContain(AVISO_TURNO_ERROR);
    expect(contieneAvisoDeCorte(asistenteError!.content)).toBe(true);

    const mensajeUsuario = await prismaClient.message.findFirst({
      where: { chatId, role: "user" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    expect(mensajeUsuario).not.toBeNull();

    const retry = await publicApi()
      .post(`/api/chats/${chatId}/messages/${mensajeUsuario!.id}/retry`)
      .set("Cookie", cookie)
      .send({});
    expect(retry.status).toBe(200);
    expect(estado.turns).toHaveLength(2);

    const segundoTurno = estado.turns[1].messages;
    expect(segundoTurno).toHaveLength(1);
    expect(segundoTurno[0].role).toBe("user");
    expect(textoDe(segundoTurno[0])).toBe("hola reintento");
    expect(JSON.stringify(segundoTurno)).not.toContain(AVISO_TURNO_ERROR);
  });
});

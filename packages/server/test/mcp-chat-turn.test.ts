import { afterAll, describe, expect, it } from "vitest";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { adminBearer, publicApi } from "./helpers";

const servidoresCreados: string[] = [];
const chatsCreados: string[] = [];

function sufijo(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

async function crearServidor(enabled = true) {
  const slug = `mcp-turno-${sufijo()}`;
  const fila = await prismaClient.mcpServer.create({
    data: {
      slug,
      name: `MCP Turno ${slug}`,
      transport: "HTTP",
      url: "http://127.0.0.1:9/mcp",
      enabled,
    },
  });
  servidoresCreados.push(fila.id);
  return fila;
}

async function crearChat(): Promise<string> {
  const res = await publicApi()
    .post("/api/chats")
    .set("Authorization", await adminBearer())
    .send({});
  if (res.status !== 201) throw new Error(`No se pudo crear el chat: ${JSON.stringify(res.body)}`);
  const id = res.body.data.id as string;
  chatsCreados.push(id);
  return id;
}

function mensajesDe(res: { text: string }): string {
  return res.text ?? "";
}

afterAll(async () => {
  if (servidoresCreados.length > 0) {
    await prismaClient.mcpServer.deleteMany({ where: { id: { in: servidoresCreados } } });
  }
  for (const id of chatsCreados) {
    await prismaClient.chat.delete({ where: { id } }).catch(() => undefined);
  }
});

describe("mcpServerIds en el turno del chat", () => {
  it("el body conserva la clave y rechaza un slug inexistente", async () => {
    const chatId = await crearChat();
    const res = await publicApi()
      .post(`/api/chats/${chatId}/messages`)
      .set("Authorization", await adminBearer())
      .send({ content: "hola", mcpServerIds: ["no-existe"] });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(
      "mcpServerIds: el servidor 'no-existe' no existe o está deshabilitado",
    );
    expect(await prismaClient.message.count({ where: { chatId } })).toBe(0);
  });

  it("rechaza un servidor deshabilitado", async () => {
    const servidor = await crearServidor(false);
    const chatId = await crearChat();
    const res = await publicApi()
      .post(`/api/chats/${chatId}/messages`)
      .set("Authorization", await adminBearer())
      .send({ content: "hola", mcpServerIds: [servidor.slug] });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(
      `mcpServerIds: el servidor '${servidor.slug}' no existe o está deshabilitado`,
    );
  });

  it("el primer turno carga por el body el servidor sin persistirlo en el chat", async () => {
    const servidor = await crearServidor(true);
    const chatId = await crearChat();

    const res = await publicApi()
      .post(`/api/chats/${chatId}/messages`)
      .set("Authorization", await adminBearer())
      .send({ content: "hola", mcpServerIds: [servidor.slug] });

    expect(res.status).toBe(200);
    const cuerpo = mensajesDe(res);
    expect(cuerpo).toContain("event: mcp_server_loading");
    expect(cuerpo).toContain("event: mcp_server_loaded");
    expect(cuerpo).toContain(servidor.slug);

    const chat = await prismaClient.chat.findUnique({
      where: { id: chatId },
      select: { mcpServerIds: true },
    });
    expect(chat?.mcpServerIds ?? []).toEqual([]);
  });

  it("el reintento acepta el campo, lo valida y lo propaga", async () => {
    const servidor = await crearServidor(true);
    const chatId = await crearChat();

    const usuario = await prismaClient.chat.findUniqueOrThrow({
      where: { id: chatId },
      select: { userId: true },
    });
    const mensaje = await prismaClient.message.create({
      data: { chatId, role: "user", content: "reintenta" },
    });
    expect(usuario.userId).toBeTruthy();

    const invalido = await publicApi()
      .post(`/api/chats/${chatId}/messages/${mensaje.id}/retry`)
      .set("Authorization", await adminBearer())
      .send({ mcpServerIds: ["no-existe"] });
    expect(invalido.status).toBe(400);
    expect(invalido.body.message).toBe(
      "mcpServerIds: el servidor 'no-existe' no existe o está deshabilitado",
    );

    const valido = await publicApi()
      .post(`/api/chats/${chatId}/messages/${mensaje.id}/retry`)
      .set("Authorization", await adminBearer())
      .send({ mcpServerIds: [servidor.slug] });
    expect(valido.status).toBe(200);
    const cuerpo = mensajesDe(valido);
    expect(cuerpo).toContain("event: mcp_server_loading");
    expect(cuerpo).toContain(servidor.slug);
  });
});

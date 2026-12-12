import { afterAll, describe, expect, it } from "vitest";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { decryptSecret } from "@/llm/secrets";
import { cargarConexion, crearServidor } from "@/mcp";
import { adminBearer, createTestUser, publicApi, removeTestUser } from "./helpers";

const servidoresCreados: string[] = [];
const usuariosCreados: string[] = [];
const chatsCreados: string[] = [];

function sufijo(): string {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

async function cookieDe(role: "ADMIN" | "STAFF" | "USER"): Promise<string> {
  const usuario = await createTestUser(role);
  usuariosCreados.push(usuario.username);
  const login = await publicApi().post("/api/auth/login").send(usuario);
  if (!login.ok) throw new Error(`Login falló: ${JSON.stringify(login.body)}`);
  return (login.headers["set-cookie"]?.[0] ?? "").split(";")[0];
}

afterAll(async () => {
  if (servidoresCreados.length > 0) {
    await prismaClient.mcpServer.deleteMany({ where: { id: { in: servidoresCreados } } });
  }
  for (const id of chatsCreados) {
    await prismaClient.chat.delete({ where: { id } }).catch(() => undefined);
  }
  for (const username of usuariosCreados) await removeTestUser(username);
});

describe("API /api/mcp", () => {
  it("responde 401 sin sesión", async () => {
    const res = await publicApi().get("/api/mcp");
    expect(res.status).toBe(401);
  });

  it("reserva stdio a ADMIN y deja a STAFF crear HTTP", async () => {
    const staff = await cookieDe("STAFF");

    const stdio = await publicApi()
      .post("/api/mcp")
      .set("Cookie", staff)
      .send({ name: `Staff Stdio ${sufijo()}`, command: "node", args: ["server.js"] });
    expect(stdio.status).toBe(403);

    const http = await publicApi()
      .post("/api/mcp")
      .set("Cookie", staff)
      .send({
        name: `Staff Http ${sufijo()}`,
        transport: "HTTP",
        url: "http://127.0.0.1:9/mcp",
      });
    expect(http.status).toBe(201);
    servidoresCreados.push(http.body.data.id);

    const aStdio = await publicApi()
      .put(`/api/mcp/${http.body.data.id}`)
      .set("Cookie", staff)
      .send({ transport: "STDIO", command: "node" });
    expect(aStdio.status).toBe(403);
    expect(aStdio.body.data).toBeNull();
  });

  it("devuelve 404 uniforme para un id ajeno o inexistente", async () => {
    const bearer = await adminBearer();
    const inexistente = "cmcp_inexistente_000";

    const detalle = await publicApi().get(`/api/mcp/${inexistente}`).set("Authorization", bearer);
    const test = await publicApi().post(`/api/mcp/${inexistente}/test`).set("Authorization", bearer);
    const sync = await publicApi().post(`/api/mcp/${inexistente}/sync`).set("Authorization", bearer);
    const tool = await publicApi()
      .patch(`/api/mcp/tools/${inexistente}`)
      .set("Authorization", bearer)
      .send({ enabled: false });

    for (const res of [detalle, test, sync, tool]) {
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.data).toBeNull();
    }
  });

  it("responde 409 cuando el slug ya existe", async () => {
    const bearer = await adminBearer();
    const nombre = `MCP Duplicado ${sufijo()}`;

    const primero = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({ name: nombre, transport: "HTTP", url: "http://127.0.0.1:9/mcp" });
    expect(primero.status).toBe(201);
    servidoresCreados.push(primero.body.data.id);

    const segundo = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({ name: nombre, transport: "HTTP", url: "http://127.0.0.1:10/mcp" });
    expect(segundo.status).toBe(409);
  });

  it("previsualiza los tres formatos sin persistir nada", async () => {
    const bearer = await adminBearer();
    const claude = JSON.stringify({
      mcpServers: {
        [`claude-${sufijo()}`]: { command: "npx", args: ["-y", "server"] },
        [`sse-${sufijo()}`]: { type: "sse", url: "https://ejemplo.com/sse" },
      },
    });
    const suelto = JSON.stringify({
      name: `Suelto ${sufijo()}`,
      url: "http://localhost:7999/mcp",
    });
    const array = JSON.stringify([
      { name: `Array A ${sufijo()}`, command: "node" },
      { name: `Array B ${sufijo()}`, url: "https://b.ejemplo.com/mcp" },
    ]);

    const antes = await prismaClient.mcpServer.count();
    for (const [json, esperados] of [
      [claude, 2],
      [suelto, 1],
      [array, 2],
    ] as const) {
      const res = await publicApi().post("/api/mcp/preview").set("Authorization", bearer).send({ json });
      expect(res.status).toBe(200);
      expect(res.body.data.servidores).toHaveLength(esperados);
      expect(res.body.data.errores).toEqual([]);
      expect(res.body.data.servidores[0].slug).toMatch(/^[a-z0-9-]+$/);
    }
    expect(await prismaClient.mcpServer.count()).toBe(antes);

    const roto = await publicApi()
      .post("/api/mcp/preview")
      .set("Authorization", bearer)
      .send({ json: "{ mcpServers: " });
    expect(roto.status).toBe(400);
    expect(roto.body.data.errores[0]).toMatch(/JSON no es válido/);
  });

  it("rechaza por formulario cualquier url que no sea http(s) (SSRF)", async () => {
    const bearer = await adminBearer();
    const marca = sufijo();
    const malas = [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "uda://servidor/mcp",
      "gopher://127.0.0.1:70/_x",
      "ftp://ejemplo.com/mcp",
    ];

    for (const [indice, url] of malas.entries()) {
      const res = await publicApi()
        .post("/api/mcp")
        .set("Authorization", bearer)
        .send({ name: `MCP Ssrf ${marca} ${indice}`, transport: "HTTP", url });
      expect(res.status).toBe(400);
    }
    expect(await prismaClient.mcpServer.count({ where: { url: { in: malas } } })).toBe(0);

    const valida = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({
        name: `MCP Ssrf Ok ${marca}`,
        transport: "HTTP",
        url: `https://ejemplo.com/mcp/${marca}`,
      });
    expect(valida.status).toBe(201);
    servidoresCreados.push(valida.body.data.id);
  });

  it("la segunda barrera del servicio rechaza file:// y command con control", async () => {
    const marca = sufijo();
    await expect(
      crearServidor({ name: `Barrera Url ${marca}`, transport: "HTTP", url: "file:///etc/passwd" }),
    ).rejects.toMatchObject({ codigo: "CONFIG" });

    await expect(
      crearServidor({
        name: `Barrera Cmd ${marca}`,
        transport: "STDIO",
        command: "node\nrm -rf /",
      }),
    ).rejects.toMatchObject({ codigo: "CONFIG" });
  });

  it("el preview enmascara el userinfo y el token del draft", async () => {
    const bearer = await adminBearer();
    const res = await publicApi()
      .post("/api/mcp/preview")
      .set("Authorization", bearer)
      .send({
        json: JSON.stringify({
          name: `MCP Preview Seguro ${sufijo()}`,
          url: "https://user:supersecreto@host/mcp?token=abcdef",
        }),
      });

    expect(res.status).toBe(200);
    const cuerpo = JSON.stringify(res.body);
    expect(cuerpo).not.toContain("supersecreto");
    expect(cuerpo).not.toContain("abcdef");
    expect(res.body.data.servidores[0].url).toBe(
      "https://[configured]@host/mcp?token=[configured]",
    );
  });

  it("importa en lote y reporta el conflicto de slug sin abortar el resto", async () => {
    const bearer = await adminBearer();
    const existente = `Import Existente ${sufijo()}`;
    const nuevo = `Import Nuevo ${sufijo()}`;

    const primero = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({ name: existente, transport: "HTTP", url: "http://127.0.0.1:9/mcp" });
    expect(primero.status).toBe(201);
    servidoresCreados.push(primero.body.data.id);

    const res = await publicApi()
      .post("/api/mcp/import")
      .set("Authorization", bearer)
      .send({
        json: JSON.stringify([
          { name: existente, url: "http://127.0.0.1:9/mcp" },
          { name: nuevo, url: "http://127.0.0.1:11/mcp" },
        ]),
      });

    expect(res.status).toBe(200);
    expect(res.body.data.creados).toBe(1);
    expect(res.body.data.conflictos).toHaveLength(1);
    expect(res.body.data.errores).toEqual([]);

    const creado = await prismaClient.mcpServer.findFirst({ where: { name: nuevo } });
    if (creado) servidoresCreados.push(creado.id);
  });

  it("nunca devuelve el valor de un secreto (no-leak, también anidado)", async () => {
    const bearer = await adminBearer();
    const secreto = `tok_${sufijo()}_s3cr3t`;
    const nombre = `MCP Secreto ${sufijo()}`;

    const creado = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({
        name: nombre,
        transport: "HTTP",
        url: "http://127.0.0.1:9/mcp",
        env: { TOKEN: secreto },
        headers: { Authorization: `Bearer ${secreto}` },
      });

    expect(creado.status).toBe(201);
    const id = creado.body.data.id;
    servidoresCreados.push(id);
    expect(creado.body.data.env).toEqual({ TOKEN: "[configured]" });
    expect(creado.body.data.headers).toEqual({ Authorization: "[configured]" });
    expect(JSON.stringify(creado.body)).not.toContain(secreto);

    const detalle = await publicApi().get(`/api/mcp/${id}`).set("Authorization", bearer);
    expect(detalle.status).toBe(200);
    expect(JSON.stringify(detalle.body)).not.toContain(secreto);

    const lista = await publicApi().get("/api/mcp").set("Authorization", bearer);
    expect(lista.status).toBe(200);
    expect(JSON.stringify(lista.body)).not.toContain(secreto);

    const preview = await publicApi()
      .post("/api/mcp/preview")
      .set("Authorization", bearer)
      .send({
        json: JSON.stringify({
          name: `MCP Preview ${sufijo()}`,
          url: "http://127.0.0.1:9/mcp",
          headers: { Authorization: `Bearer ${secreto}` },
        }),
      });
    expect(preview.status).toBe(200);
    expect(JSON.stringify(preview.body)).not.toContain(secreto);
  });

  it("el detalle devuelve las claves de env/headers enmascaradas, nunca la cadena", async () => {
    const bearer = await adminBearer();

    const creado = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({
        name: `MCP Claves ${sufijo()}`,
        transport: "HTTP",
        url: "http://127.0.0.1:9/mcp",
        env: { TOKEN: "xyz" },
        headers: { Authorization: "Bearer XYZ", "X-Api-Key": "abc" },
      });
    expect(creado.status).toBe(201);
    const id = creado.body.data.id;
    servidoresCreados.push(id);

    const detalle = await publicApi().get(`/api/mcp/${id}`).set("Authorization", bearer);
    expect(detalle.status).toBe(200);
    expect(detalle.body.data.headers).toEqual({
      Authorization: "[configured]",
      "X-Api-Key": "[configured]",
    });
    expect(detalle.body.data.env).toEqual({ TOKEN: "[configured]" });

    const cuerpo = JSON.stringify(detalle.body);
    expect(cuerpo).not.toContain("XYZ");
    expect(cuerpo).not.toContain("abc");
  });

  it("?resumidas=1 omite el inputSchema de las tools", async () => {
    const bearer = await adminBearer();
    const nombre = `MCP Resumen ${sufijo()}`;
    const creado = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({ name: nombre, transport: "HTTP", url: "http://127.0.0.1:9/mcp" });
    expect(creado.status).toBe(201);
    const id = creado.body.data.id;
    servidoresCreados.push(id);

    await prismaClient.mcpTool.create({
      data: {
        mcpServerId: id,
        name: "get_topology",
        alias: `mcp__${creado.body.data.slug}__get_topology`,
        description: "Topología",
        inputSchema: { type: "object", properties: { depth: { type: "number" } } },
      },
    });

    const conSchema = await publicApi().get(`/api/mcp/${id}`).set("Authorization", bearer);
    expect(conSchema.body.data.toolCount).toBe(1);
    expect(conSchema.body.data.tools[0].inputSchema).toMatchObject({ type: "object" });

    const resumidas = await publicApi()
      .get("/api/mcp?resumidas=1")
      .set("Authorization", bearer);
    const fila = resumidas.body.data.find((item: any) => item.id === id);
    expect(fila.toolCount).toBe(1);
    expect(fila.tools[0].inputSchema).toBeUndefined();
  });

  it("el selector de MCP del chat exige servidores existentes y habilitados", async () => {
    const bearer = await adminBearer();
    const chat = await publicApi().post("/api/chats").set("Authorization", bearer).send({});
    expect(chat.status).toBe(201);
    const chatId = chat.body.data.id;
    chatsCreados.push(chatId);

    const inexistente = await publicApi()
      .patch(`/api/chats/${chatId}`)
      .set("Authorization", bearer)
      .send({ mcpServerIds: ["no-existe-mcp"] });
    expect(inexistente.status).toBe(400);

    const nombre = `MCP Selector ${sufijo()}`;
    const servidor = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({ name: nombre, transport: "HTTP", url: "http://127.0.0.1:9/mcp" });
    expect(servidor.status).toBe(201);
    servidoresCreados.push(servidor.body.data.id);

    const ok = await publicApi()
      .patch(`/api/chats/${chatId}`)
      .set("Authorization", bearer)
      .send({ mcpServerIds: [servidor.body.data.slug] });
    expect(ok.status).toBe(200);
    expect(ok.body.data.mcpServerIds).toEqual([servidor.body.data.slug]);
  });

  it("nunca expone el userinfo ni el token del query de la url", async () => {
    const bearer = await adminBearer();
    const marca = sufijo();
    const usuario = `usuario_${marca}`;
    const clave = `clave_${marca}`;
    const token = `token_${marca}`;
    const urlCompleta = `https://${usuario}:${clave}@mcp.ejemplo.com/mcp?token=${token}&page=2`;
    const urlEsperada = "https://[configured]@mcp.ejemplo.com/mcp?token=[configured]&page=2";

    const creado = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({ name: `MCP Url ${marca}`, transport: "HTTP", url: urlCompleta });
    expect(creado.status).toBe(201);
    const id = creado.body.data.id;
    servidoresCreados.push(id);
    expect(creado.body.data.url).toBe(urlEsperada);

    const detalle = await publicApi().get(`/api/mcp/${id}`).set("Authorization", bearer);
    const lista = await publicApi().get("/api/mcp").set("Authorization", bearer);
    expect(detalle.status).toBe(200);
    expect(lista.status).toBe(200);

    for (const res of [creado, detalle, lista]) {
      const cuerpo = JSON.stringify(res.body);
      expect(cuerpo).not.toContain(usuario);
      expect(cuerpo).not.toContain(clave);
      expect(cuerpo).not.toContain(token);
    }
    expect(detalle.body.data.url).toBe(urlEsperada);

    const fila = await prismaClient.mcpServer.findUnique({
      where: { id },
      select: { url: true },
    });
    expect(fila?.url).toBe(urlCompleta);
  });

  it("reenviar la url enmascarada conserva la guardada y una url limpia la reemplaza", async () => {
    const bearer = await adminBearer();
    const marca = sufijo();
    const original = `https://usuario_${marca}:clave_${marca}@mcp.ejemplo.com/mcp?token=tok_${marca}`;
    const publica = "https://[configured]@mcp.ejemplo.com/mcp?token=[configured]";

    const creado = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({ name: `MCP Enmascarada ${marca}`, transport: "HTTP", url: original });
    expect(creado.status).toBe(201);
    const id = creado.body.data.id;
    servidoresCreados.push(id);
    expect(creado.body.data.url).toBe(publica);

    const reenvio = await publicApi()
      .put(`/api/mcp/${id}`)
      .set("Authorization", bearer)
      .send({ url: publica });
    expect(reenvio.status).toBe(200);

    const guardada = await prismaClient.mcpServer.findUnique({
      where: { id },
      select: { url: true, slug: true },
    });
    expect(guardada?.url).toBe(original);
    const conexion = await cargarConexion(String(guardada?.slug));
    expect(conexion?.url).toBe(original);
    expect(new URL(String(conexion?.url)).host).toBe("mcp.ejemplo.com");

    const identica = await publicApi()
      .put(`/api/mcp/${id}`)
      .set("Authorization", bearer)
      .send({ url: original });
    expect(identica.status).toBe(200);
    const trasIdentica = await prismaClient.mcpServer.findUnique({
      where: { id },
      select: { url: true },
    });
    expect(trasIdentica?.url).toBe(original);

    const nueva = "https://nuevo.ejemplo.com/mcp";
    const reemplazo = await publicApi()
      .put(`/api/mcp/${id}`)
      .set("Authorization", bearer)
      .send({ url: nueva });
    expect(reemplazo.status).toBe(200);
    expect(reemplazo.body.data.url).toBe(nueva);
    const trasReemplazo = await prismaClient.mcpServer.findUnique({
      where: { id },
      select: { url: true },
    });
    expect(trasReemplazo?.url).toBe(nueva);
  });

  it("borra secretos con removeEnvKeys/removeHeaderKeys y con null", async () => {
    const bearer = await adminBearer();
    const marca = sufijo();

    const creado = await publicApi()
      .post("/api/mcp")
      .set("Authorization", bearer)
      .send({
        name: `MCP Borrado ${marca}`,
        transport: "HTTP",
        url: "http://127.0.0.1:9/mcp",
        env: { ALPHA: "uno", BETA: "dos" },
        headers: { Authorization: "Bearer abc", "X-Extra": "extra" },
      });
    expect(creado.status).toBe(201);
    const id = creado.body.data.id;
    servidoresCreados.push(id);

    const secretos = async () => {
      const fila = await prismaClient.mcpServer.findUnique({
        where: { id },
        select: { envEncrypted: true, headersEncrypted: true },
      });
      const descifrar = (payload: string | null) =>
        payload ? (JSON.parse(decryptSecret(payload)) as Record<string, string>) : null;
      return {
        env: descifrar(fila?.envEncrypted ?? null),
        headers: descifrar(fila?.headersEncrypted ?? null),
      };
    };

    const partial = await publicApi()
      .put(`/api/mcp/${id}`)
      .set("Authorization", bearer)
      .send({ removeEnvKeys: ["ALPHA"], removeHeaderKeys: ["X-Extra"] });
    expect(partial.status).toBe(200);
    expect(await secretos()).toEqual({
      env: { BETA: "dos" },
      headers: { Authorization: "Bearer abc" },
    });
    expect(partial.body.data.env).toEqual({ BETA: "[configured]" });
    expect(partial.body.data.headers).toEqual({ Authorization: "[configured]" });

    const reemplazo = await publicApi()
      .put(`/api/mcp/${id}`)
      .set("Authorization", bearer)
      .send({ removeEnvKeys: ["BETA"], env: { BETA: "tres" } });
    expect(reemplazo.status).toBe(200);
    expect((await secretos()).env).toEqual({ BETA: "tres" });

    const sinHeaders = await publicApi()
      .put(`/api/mcp/${id}`)
      .set("Authorization", bearer)
      .send({ headers: null });
    expect(sinHeaders.status).toBe(200);
    expect(sinHeaders.body.data.headers).toBeNull();
    expect((await secretos()).headers).toBeNull();

    const sinEnv = await publicApi()
      .put(`/api/mcp/${id}`)
      .set("Authorization", bearer)
      .send({ env: null });
    expect(sinEnv.status).toBe(200);
    expect(sinEnv.body.data.env).toBeNull();
    expect((await secretos()).env).toBeNull();

    const vacia = await publicApi()
      .put(`/api/mcp/${id}`)
      .set("Authorization", bearer)
      .send({ removeEnvKeys: [""] });
    expect(vacia.status).toBe(400);

    const demasiadas = await publicApi()
      .put(`/api/mcp/${id}`)
      .set("Authorization", bearer)
      .send({ removeHeaderKeys: Array.from({ length: 51 }, (_, i) => `K${i}`) });
    expect(demasiadas.status).toBe(400);
  });
});

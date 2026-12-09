import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";


let failures = 0;


function check(description: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`  OK   ${description}`);
  } else {
    failures++;
    console.log(
      `  FALLO ${description}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`,
    );
  }
}


function rejects(action: () => unknown): boolean {
  try {
    action();
    return false;
  } catch {
    return true;
  }
}


async function rejectsAsync(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return false;
  } catch {
    return true;
  }
}


async function rejectionCode(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
    return "";
  } catch (error) {
    return (error as { code?: string }).code ?? "SIN_CODIGO";
  }
}


async function rejectionInfo(action: () => Promise<unknown>): Promise<{ code: string; message: string; suggestion: string }> {
  try {
    await action();
    return { code: "", message: "", suggestion: "" };
  } catch (error) {
    const candidate = error as { code?: string; message?: string; suggestion?: string };
    return {
      code: candidate.code ?? "SIN_CODIGO",
      message: candidate.message ?? "",
      suggestion: candidate.suggestion ?? "",
    };
  }
}


interface Recorded {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}


const ZIP_BYTES = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("labs-zip-body")]);
const CSRF_TOKEN = "tok-123";
const SESSION_COOKIE = "pnetlab_session=sess-cookie";
let expectedCsrf = CSRF_TOKEN;


function jsonResponse(response: http.ServerResponse, status: number, payload: unknown): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  response.writeHead(status, { "Content-Type": "application/json", "Content-Length": String(body.length) });
  response.end(body);
}


function bodyJson(entry: Recorded | undefined): Record<string, unknown> {
  if (!entry) return {};
  try {
    return JSON.parse(entry.body.toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}


function lastRequest(requests: Recorded[], method: string, pathname: string): Recorded | undefined {
  return [...requests].reverse().find((entry) => entry.method === method && new URL(entry.url, "http://127.0.0.1").pathname === pathname);
}


function countRequests(requests: Recorded[], method: string, pathname: string): number {
  return requests.filter((entry) => entry.method === method && new URL(entry.url, "http://127.0.0.1").pathname === pathname).length;
}


async function startFakeServer(): Promise<{
  server: http.Server;
  port: number;
  requests: Recorded[];
}> {
  const requests: Recorded[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const entry: Recorded = {
        method: (request.method ?? "").toUpperCase(),
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks),
      };
      requests.push(entry);
      respond(entry, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("El servidor falso no tiene puerto.");
  return { server, port: address.port, requests };
}


function respond(entry: Recorded, response: http.ServerResponse): void {
  const url = new URL(entry.url, "http://127.0.0.1");
  const route = `${entry.method} ${url.pathname}`;

  if (route === "GET /store/public/auth/login/offline") {
    response.writeHead(200, {
      "Content-Type": "text/html",
      "Set-Cookie": [`XSRF-TOKEN=${CSRF_TOKEN}; Path=/`, "_session=bootstrap; Path=/"],
    });
    response.end("<html>offline</html>");
    return;
  }
  if (route === "POST /store/public/auth/login/login") {
    if (entry.headers["x-xsrf-token"] !== CSRF_TOKEN) {
      jsonResponse(response, 419, { message: "CSRF token mismatch" });
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": [`${SESSION_COOKIE}; Path=/`] });
    response.end(JSON.stringify({ result: true }));
    return;
  }
  if (route === "GET /api/auth") {
    jsonResponse(response, 200, { code: 200, data: { version: "5.3.0", folder: "/", lab: null } });
    return;
  }
  if (route === "GET /api/folders") {
    jsonResponse(response, 200, {
      code: 200,
      data: {
        labs: [{ file: "base.unl", path: "/base.unl", name: "base", mtime: 1700000000, description: "lab base" }],
        folders: [{ name: "User", path: "/User" }],
      },
    });
    return;
  }
  if (route === "GET /api/folders/User") {
    jsonResponse(response, 200, { code: 200, data: { labs: [], folders: [] } });
    return;
  }
  if (route === "POST /api/labs/session/factory/create") {
    jsonResponse(response, 200, { code: 200, data: { path: bodyJson(entry).path ?? null } });
    return;
  }
  if (route === "GET /api/labs/session/topology") {
    jsonResponse(response, 200, {
      code: 200,
      data: {
        labinfo: { name: "base", filename: "base.unl" },
        nodes: {
          "1": {
            id: 1,
            name: "R1",
            type: "iol",
            template: "i86bi_linux_l3",
            status: 0,
            port: 32769,
            ethernets: { "0": { name: "e0/0", network_id: 0 }, "16": { name: "e0/1", network_id: 0 } },
          },
          "2": {
            id: 2,
            name: "PC1",
            type: "vpcs",
            template: "vpcs",
            status: 0,
            port: 32770,
            ethernets: { "0": { name: "eth0", network_id: 0 } },
          },
        },
        networks: {},
      },
    });
    return;
  }
  if (route === "GET /api/list/templates/") {
    jsonResponse(response, 200, {
      code: 200,
      data: {
        vpcs: "Virtual PC",
        i86bi_linux_l3: "Cisco IOL L3",
        "x86_64.missing": "x86_64.missing",
      },
    });
    return;
  }
  if (route === "GET /api/list/templates/i86bi_linux_l3") {
    jsonResponse(response, 200, {
      code: 200,
      data: { options: { ram: { value: 1024 }, ethernet: { value: 2 }, image: { value: "i86bi-linux-l3.bin" } } },
    });
    return;
  }
  if (route === "POST /api/labs/session/nodes/add") {
    const body = bodyJson(entry);
    if (body.template === "sin-nodos") {
      jsonResponse(response, 201, { code: 201, status: "success", update: {} });
      return;
    }
    jsonResponse(response, 201, {
      code: 201,
      status: "success",
      update: {
        nodes: {
          "1": { id: 1, name: "R1", type: "iol", template: "i86bi_linux_l3" },
          "4": {
            id: 4,
            name: body.name ?? "IOL",
            type: body.type,
            template: body.template,
            port: 32769,
            ethernets: {
              "0": { name: "e0/0", network_id: 0 },
              "16": { name: "e0/1", network_id: 0 },
              "32": { name: "e0/2", network_id: 0 },
              "48": { name: "e0/3", network_id: 0 },
            },
          },
        },
      },
    });
    return;
  }
  if (
    route === "POST /api/labs/session/networks/p2p" ||
    route === "POST /api/labs/session/networks/delete" ||
    route === "POST /api/labs/session/nodes/delete" ||
    route === "POST /api/labs/session/factory/stopNodes" ||
    route === "POST /api/labs/session/factory/destroy" ||
    route === "POST /api/folders/add" ||
    route === "POST /api/folders/delete" ||
    route === "POST /api/labs" ||
    route === "POST /api/labs/move" ||
    route === "POST /api/labs/edit"
  ) {
    jsonResponse(response, 200, { code: 200, data: {} });
    return;
  }
  if (route === "POST /store/public/admin/lab_sessions/filter") {
    if (entry.headers["x-xsrf-token"] !== expectedCsrf) {
      const html = "<!DOCTYPE html><html><body><h1>419</h1><p>CSRF token mismatch</p><script>stack()</script></body></html>";
      response.writeHead(419, { "Content-Type": "text/html" });
      response.end(html);
      return;
    }
    jsonResponse(response, 200, {
      result: true,
      status: "202",
      data: {
        data_table: [
          {
            lab_session_id: "sess-1",
            lab_session_path: "/base.unl",
            lab_session_lid: "10",
            lab_session_pod: "pod-1",
            lab_session_running: 2,
          },
          {
            lab_session_id: "sess-2",
            lab_session_path: "/otro.unl",
            lab_session_lid: "11",
            lab_session_pod: "pod-2",
            lab_session_running: 1,
          },
        ],
        page_number: 1,
        page_total: 0,
      },
    });
    return;
  }
  if (route === "POST /api/export") {
    jsonResponse(response, 200, { code: 200, data: "/Exports/base_export.zip" });
    return;
  }
  if (route === "GET /Exports/base_export.zip") {
    response.writeHead(200, { "Content-Type": "application/zip", "Content-Length": String(ZIP_BYTES.length) });
    response.end(ZIP_BYTES);
    return;
  }
  if (route === "POST /api/import") {
    jsonResponse(response, 200, { code: 200, message: "UNetLab file imported (80080)" });
    return;
  }

  jsonResponse(response, 404, { code: 404, message: `Sin ruta falsa para ${route}` });
}


async function main(): Promise<void> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "labs-mcp-test-"));
  process.env.MCP_DATA_DIR = dataDir;
  process.env.DATABASE_URL_MCP = `file:${path.join(dataDir, "labs-test.db")}`;

  const { LabsMcpClient, iolInterfaceIndex } = await import("../src/domains/labs/LabsMcpClient");
  const { server, port, requests } = await startFakeServer();
  const baseUrl = `http://127.0.0.1:${port}`;
  const connection = {
    id: null,
    name: "pnetlab-falso",
    provider: "PNETLAB" as const,
    baseUrl,
    username: "admin",
    password: "pnet",
    tlsVerify: true,
  };

  try {
    console.log("\n=== 1. Login con bootstrap CSRF ===");
    const client = new LabsMcpClient(connection);
    check("login termina en modo session", (await client.login(), client.mode === "session"), client.mode);
    const offlineIndex = requests.findIndex(
      (entry) => entry.method === "GET" && entry.url.startsWith("/store/public/auth/login/offline"),
    );
    const loginIndex = requests.findIndex(
      (entry) => entry.method === "POST" && entry.url.startsWith("/store/public/auth/login/login"),
    );
    check("el bootstrap CSRF se pide antes del login", offlineIndex >= 0 && offlineIndex < loginIndex, {
      offlineIndex,
      loginIndex,
    });
    check(
      "el login envía el token X-XSRF-TOKEN",
      requests[loginIndex]?.headers["x-xsrf-token"] === CSRF_TOKEN,
    );
    const loginBody = bodyJson(requests[loginIndex]);
    check(
      "el login envía usuario y captcha vacío",
      loginBody.username === "admin" && loginBody.captcha === "",
      loginBody,
    );

    console.log("\n=== 2. Plantillas e imágenes ===");
    const images = await client.listImages();
    check("se listan las plantillas instaladas", images.length === 2, images);
    check(
      "las plantillas .missing se filtran",
      !images.some((image) => image.name.includes("missing") || image.label.includes("missing")),
      images,
    );
    check("se conserva la etiqueta de la plantilla", images.find((image) => image.name === "vpcs")?.label === "Virtual PC", images);
    const options = await client.templateOptions("i86bi_linux_l3");
    check(
      "labs_template_options extrae los valores por defecto",
      options.ram === 1024 && options.ethernet === 2 && options.image === "i86bi-linux-l3.bin",
      options,
    );

    console.log("\n=== 3. Añadir nodo y cablear con índices IOL ===");
    const added = await client.addNode("/base.unl", { template: "i86bi_linux_l3", type: "iol", name: "R3" });
    check("add_node devuelve el nodo nuevo", added.id === 4 && added.name === "R3", added);
    check("add_node compacta la respuesta (sin sobre crudo)", !("nodes" in added) && !("code" in added), added);
    check("add_node expone el mapa de interfaces", String((added.interfaces as Record<string, string>)?.["16"]) === "e0/1", added.interfaces);
    check("add_node devuelve el puerto de consola", added.consolePort === 32769, added);
    const addBody = bodyJson(lastRequest(requests, "POST", "/api/labs/session/nodes/add"));
    check("add_node envía type iol y config 1", addBody.type === "iol" && addBody.config === "1", addBody);
    check("add_node activa el startup-config", addBody.config_script === "embedded", addBody);
    check("add_node no envía image vacía", !("image" in addBody), addBody);
    check("add_node incluye nvram en IOL", typeof addBody.nvram === "number", addBody);

    const createCallsAfterFirst = countRequests(requests, "POST", "/api/labs/session/factory/create");
    await client.addNode("/base.unl", { template: "i86bi_linux_l3", type: "iol", name: "R4" });
    check(
      "no se reabre el laboratorio ya abierto",
      countRequests(requests, "POST", "/api/labs/session/factory/create") === createCallsAfterFirst,
      { before: createCallsAfterFirst, after: countRequests(requests, "POST", "/api/labs/session/factory/create") },
    );
    check(
      "add_node sin nodos en la respuesta falla con OPERATION_FAILED",
      (await rejectionCode(() => client.addNode("/base.unl", { template: "sin-nodos", type: "iol" }))) === "OPERATION_FAILED",
    );
    const addCalls = countRequests(requests, "POST", "/api/labs/session/nodes/add");
    check(
      "add_node no reintenta la creación (evita duplicados)",
      addCalls === 3,
      { addCalls },
    );
    check(
      "nodeAction rechaza un id no numérico",
      (await rejectionCode(() => client.nodeAction("/base.unl", "R1", "start"))) === "VALIDATION",
    );
    check(
      "deleteNode rechaza un id no numérico",
      (await rejectionCode(() => client.deleteNode("/base.unl", "PC1"))) === "VALIDATION",
    );

    check("iolInterfaceIndex(e0/0) = 0", iolInterfaceIndex("e0/0") === 0);
    check("iolInterfaceIndex(e0/1) = 16", iolInterfaceIndex("e0/1") === 16);
    check("iolInterfaceIndex(e0/2) = 32", iolInterfaceIndex("e0/2") === 32);
    check("iolInterfaceIndex(e0/3) = 48", iolInterfaceIndex("e0/3") === 48);
    check("iolInterfaceIndex(1/0) = 1", iolInterfaceIndex("1/0") === 1);
    check("iolInterfaceIndex acepta un índice numérico", iolInterfaceIndex(16) === 16);
    check("iolInterfaceIndex rechaza una interfaz inválida", rejects(() => iolInterfaceIndex("gi0/1")));

    await client.connectNodes("/base.unl", "1", iolInterfaceIndex("e0/1"), "4", iolInterfaceIndex("e0/0"));
    const p2p = bodyJson(lastRequest(requests, "POST", "/api/labs/session/networks/p2p"));
    check("el enlace usa src_if 16 para e0/1", p2p.src_if === 16, p2p);
    check("el enlace usa dest_if 0 para e0/0", p2p.dest_if === 0, p2p);
    check("el enlace identifica ambos nodos", p2p.src_id === 1 && p2p.dest_id === 4 && p2p.name === "", p2p);
    check(
      "el laboratorio se abrió antes de cablear",
      requests.some((entry) => entry.method === "POST" && entry.url.startsWith("/api/labs/session/factory/create")),
    );

    console.log("\n=== 4. Laboratorios en ejecución y parada ===");
    const running = await client.listRunningLabs();
    check("se listan las dos sesiones en ejecución", running.length === 2, running);
    check(
      "se mapean sesión, ruta y nodos encendidos",
      running[0]?.sessionId === "sess-1" && running[0]?.labPath === "/base.unl" && running[0]?.runningNodes === 2,
      running[0],
    );
    const filterRequest = lastRequest(requests, "POST", "/store/public/admin/lab_sessions/filter");
    check(
      "el filtro envía X-XSRF-TOKEN con el token de la cookie",
      filterRequest?.headers["x-xsrf-token"] === CSRF_TOKEN,
      filterRequest?.headers["x-xsrf-token"],
    );
    const filterBody = bodyJson(filterRequest);
    check(
      "el filtro usa el payload anidado que exige PNetLab",
      (filterBody.data as Record<string, unknown> | undefined)?.page_quantity === 500,
      filterBody,
    );
    check(
      "el parseo usa data.data_table de la respuesta real",
      (filterRequest?.headers["content-type"] ?? "").includes("application/json") && running.length === 2,
    );

    expectedCsrf = "otro-token";
    const csrfFailure = await rejectionInfo(() => client.listRunningLabs());
    expectedCsrf = CSRF_TOKEN;
    check("un 419 se reporta como OPERATION_FAILED", csrfFailure.code === "OPERATION_FAILED", csrfFailure);
    check(
      "el error de 419 no expone el HTML ni el stacktrace",
      !csrfFailure.message.includes("<") && !csrfFailure.message.includes("stack()") && csrfFailure.message.length < 240,
      csrfFailure.message,
    );
    check(
      "el error de 419 es accionable",
      /labs_test_connection|sesión|CSRF/i.test(csrfFailure.suggestion),
      csrfFailure.suggestion,
    );
    const stopped = await client.stopLab("/base.unl");
    check("solo se para la sesión del laboratorio pedido", stopped.stoppedSessions.length === 1 && stopped.stoppedSessions[0] === "sess-1", stopped);
    const stopBody = bodyJson(lastRequest(requests, "POST", "/api/labs/session/factory/stopNodes"));
    check("stopNodes recibe el lab_session correcto", stopBody.lab_session === "sess-1", stopBody);
    const destroyBody = bodyJson(lastRequest(requests, "POST", "/api/labs/session/factory/destroy"));
    check("destroy recibe el lab_session correcto", destroyBody.lab_session === "sess-1", destroyBody);

    console.log("\n=== 5. Respaldo y restauración .zip ===");
    const backup = await client.downloadLab("/base.unl");
    check("el respaldo se llama como el zip del servidor", backup.filename === "base_export.zip", backup);
    check("el respaldo se guarda dentro del DATA_DIR del MCP", backup.filePath.startsWith(path.join(dataDir, "labs")), backup.filePath);
    check("el respaldo tiene el tamaño del zip", backup.sizeBytes === ZIP_BYTES.length, backup);
    const written = await fs.readFile(backup.filePath);
    check("el zip descargado conserva los bytes", written.equals(ZIP_BYTES));
    const exportBody = bodyJson(lastRequest(requests, "POST", "/api/export"));
    check(
      "el export incluye la ruta del laboratorio y su carpeta",
      exportBody["0"] === "/base.unl" && exportBody.path === "/",
      exportBody,
    );
    check(
      "upload rechaza un nombre con espacios",
      await rejectsAsync(() => client.uploadLab("bad name.zip", "/")),
    );
    check(
      "upload rechaza un archivo que no existe",
      await rejectsAsync(() => client.uploadLab("no-existe.zip", "/")),
    );
    const imported = await client.uploadLab("base_export.zip", "/User");
    check("upload devuelve nombre, carpeta y tamaño", imported.filename === "base_export.zip" && imported.folder === "/User" && imported.sizeBytes === ZIP_BYTES.length, imported);
    const importRequest = lastRequest(requests, "POST", "/api/import");
    check(
      "upload usa multipart/form-data",
      String(importRequest?.headers["content-type"] ?? "").startsWith("multipart/form-data; boundary="),
      importRequest?.headers["content-type"],
    );
    check(
      "upload envía el campo path y el nombre del archivo",
      (importRequest?.body.includes(Buffer.from('name="path"')) ?? false) &&
        (importRequest?.body.includes(Buffer.from("/User")) ?? false) &&
        (importRequest?.body.includes(Buffer.from('filename="base_export.zip"')) ?? false),
    );
    check("upload envía los bytes del zip", importRequest?.body.includes(ZIP_BYTES) ?? false);

    console.log("\n=== 6. Edición no soportada en la API clásica ===");
    const classic = new LabsMcpClient({ ...connection, provider: "EVE_NG" });
    classic.mode = "classic";
    check(
      "add_node devuelve UNSUPPORTED en modo classic",
      (await rejectionCode(() => classic.addNode("/base.unl", { template: "vpcs" }))) === "UNSUPPORTED",
    );
    check(
      "connect_nodes devuelve UNSUPPORTED en modo classic",
      (await rejectionCode(() => classic.connectNodes("/base.unl", "1", 0, "2", 0))) === "UNSUPPORTED",
    );

    console.log("\n=== 7. Registro y confirmaciones de tools ===");
    const { toolRegistry } = await import("../src/core/ToolRegistry");
    const { registerDomains } = await import("../src/domains/registry");
    registerDomains();
    const module = toolRegistry.getModules().find((candidate) => candidate.id === "labs");
    check("el dominio labs está registrado", Boolean(module));
    check("el prefijo es labs_", module?.prefix === "labs_");
    check("el dominio expone 39 tools", module?.tools.length === 39, { total: module?.tools.length });

    const names = new Set(module?.tools.map((tool) => tool.name) ?? []);
    const expected = [
      "labs_images_list",
      "labs_template_options",
      "labs_running_list",
      "labs_node_add",
      "labs_node_delete",
      "labs_link_connect",
      "labs_link_disconnect",
      "labs_folder_create",
      "labs_folder_delete",
      "labs_clone",
      "labs_move",
      "labs_rename",
      "labs_backup_download",
      "labs_backup_upload",
      "labs_stop",
      "labs_console_send",
      "labs_console_read",
    ];
    const missing = expected.filter((name) => !names.has(name));
    check("están las 17 tools nuevas", missing.length === 0, missing);
    check("todas las tools llevan el prefijo labs_", [...names].every((name) => name.startsWith("labs_")));
    check("no hay nombres duplicados", names.size === module?.tools.length);

    const linkTool = toolRegistry.getTools().find((tool) => tool.name === "labs_link_connect");
    const addTool = toolRegistry.getTools().find((tool) => tool.name === "labs_node_add");
    check(
      "labs_link_connect explica los índices IOL",
      linkTool?.description.includes("0, 16, 32 y 48") ?? false,
      linkTool?.description,
    );
    check(
      "labs_node_add avisa de VPCS y de no editar tras cablear",
      (addTool?.description.includes("VPCS") ?? false) &&
        (addTool?.description.includes("ANTES de cablear") ?? false),
    );

    const confirmationCases: Array<[string, Record<string, unknown>, string]> = [
      ["labs_node_delete", { lab: "/base.unl", nodeId: "1" }, "delete"],
      ["labs_folder_delete", { folderPath: "/User" }, "delete"],
      ["labs_link_disconnect", { lab: "/base.unl", nodeId: "1", nodeInterface: "e0/0" }, "disconnect"],
      ["labs_stop", { lab: "/base.unl" }, "stop"],
      ["labs_backup_upload", { file: "base_export.zip" }, "import"],
    ];
    for (const [name, base, literal] of confirmationCases) {
      const tool = toolRegistry.getTools().find((candidate) => candidate.name === name);
      const schema = tool ? z.object(tool.inputSchema) : null;
      check(
        `${name} rechaza un literal distinto`,
        Boolean(schema) && schema.safeParse({ ...base, confirmation: "otro" }).success === false,
      );
      check(
        `${name} acepta '${literal}'`,
        Boolean(schema) && schema.safeParse({ ...base, confirmation: literal }).success === true,
      );
    }

    const nodeDeleteTool = toolRegistry.getTools().find((tool) => tool.name === "labs_node_delete");
    const nodeDeleteSchema = nodeDeleteTool ? z.object(nodeDeleteTool.inputSchema) : null;
    check(
      "labs_node_delete rechaza un nodeId no numérico",
      Boolean(nodeDeleteSchema) &&
        nodeDeleteSchema.safeParse({ lab: "/base.unl", nodeId: "PC1", confirmation: "delete" }).success === false,
    );
    check(
      "labs_node_delete acepta un nodeId numérico",
      Boolean(nodeDeleteSchema) &&
        nodeDeleteSchema.safeParse({ lab: "/base.unl", nodeId: "4", confirmation: "delete" }).success === true,
    );
    const linkToolSchema = linkTool ? z.object(linkTool.inputSchema) : null;
    check(
      "labs_link_connect rechaza un nodeId no numérico",
      Boolean(linkToolSchema) &&
        linkToolSchema.safeParse({ lab: "/base.unl", node1Id: "R1", node1Interface: "e0/0", node2Id: "4", node2Interface: "e0/0" }).success === false,
    );
    const consoleReadTool = toolRegistry.getTools().find((tool) => tool.name === "labs_console_read");
    check(
      "labs_console_read advierte del scroll",
      consoleReadTool?.description.includes("scroll") ?? false,
      consoleReadTool?.description,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      const { disconnectPrisma } = await import("../src/prisma/lib/PrismaClient");
      await disconnectPrisma();
    } catch {
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  }

  console.log(
    failures === 0
      ? "\n✅ Todas las comprobaciones de EVE-NG/PNetLab pasaron.\n"
      : `\n❌ ${failures} comprobación(es) fallaron.\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
}


main().catch((error) => {
  console.error("\n❌ La prueba de EVE-NG/PNetLab falló con una excepción:", error);
  process.exit(1);
});

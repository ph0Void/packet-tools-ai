import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import {
  crearServidor,
  probarServidor,
  sincronizarServidor,
} from "@/mcp/McpService";
import { mcpClientPool } from "@/mcp/McpClientPool";

const PREFIJO = "Python MCP vitest";
const idsCreados: string[] = [];
let tempDir: string | null = null;

function detectarPython(): { bin: string; baseArgs: string[] } | null {
  const candidatos = [
    { bin: "python", baseArgs: [] as string[] },
    { bin: "py", baseArgs: ["-3"] as string[] },
  ];
  for (const candidato of candidatos) {
    const version = spawnSync(candidato.bin, ["--version"], { encoding: "utf8" });
    if (version.status !== 0) continue;
    const prueba = spawnSync(
      candidato.bin,
      [...candidato.baseArgs, "-c", "print('ok')"],
      { encoding: "utf8" },
    );
    if (prueba.status === 0) return candidato;
  }
  return null;
}

const python = detectarPython();

const PYTHON_MCP_SERVER = [
  "import sys, json, os",
  "",
  "def send(obj):",
  "    print(json.dumps(obj), flush=True)",
  "",
  "for line in sys.stdin:",
  "    line = line.strip()",
  "    if not line:",
  "        continue",
  "    try:",
  "        msg = json.loads(line)",
  "    except Exception:",
  "        continue",
  "    if not isinstance(msg, dict):",
  "        continue",
  "    method = msg.get('method')",
  "    tiene_id = 'id' in msg and msg.get('id') is not None",
  "    msg_id = msg.get('id')",
  "    params = msg.get('params') or {}",
  "    if method == 'notifications/initialized':",
  "        continue",
  "    if not tiene_id:",
  "        continue",
  "    if method == 'server/discover':",
  "        send({'jsonrpc': '2.0', 'id': msg_id, 'error': {'code': -32601, 'message': 'Method not found'}})",
  "        continue",
  "    if method == 'initialize':",
  "        send({",
  "            'jsonrpc': '2.0',",
  "            'id': msg_id,",
  "            'result': {",
  "                'protocolVersion': params.get('protocolVersion') or '2025-11-25',",
  "                'capabilities': {'tools': {}},",
  "                'serverInfo': {'name': 'py-test-mcp', 'version': '1.0.0'},",
  "            },",
  "        })",
  "    elif method == 'ping':",
  "        send({'jsonrpc': '2.0', 'id': msg_id, 'result': {}})",
  "    elif method == 'tools/list':",
  "        send({",
  "            'jsonrpc': '2.0',",
  "            'id': msg_id,",
  "            'result': {",
  "                'tools': [{",
  "                    'name': 'echo',",
  "                    'description': 'Echo text',",
  "                    'inputSchema': {",
  "                        'type': 'object',",
  "                        'properties': {'text': {'type': 'string'}},",
  "                        'required': ['text'],",
  "                    },",
  "                }],",
  "            },",
  "        })",
  "    elif method == 'tools/call':",
  "        if params.get('name') == 'echo':",
  "            args = params.get('arguments') or {}",
  "            text = args.get('text', '')",
  "            saludo = os.environ.get('MCP_TEST_GREETING', '')",
  "            send({",
  "                'jsonrpc': '2.0',",
  "                'id': msg_id,",
  "                'result': {",
  "                    'content': [{'type': 'text', 'text': f'{text}|{saludo}'}],",
  "                },",
  "            })",
  "        else:",
  "            send({'jsonrpc': '2.0', 'id': msg_id, 'error': {'code': -32601, 'message': 'Tool not found'}})",
  "    else:",
  "        send({'jsonrpc': '2.0', 'id': msg_id, 'error': {'code': -32601, 'message': 'Method not found'}})",
  "",
].join("\n");

afterAll(async () => {
  await mcpClientPool.closeAll().catch(() => undefined);
  for (const id of idsCreados.splice(0)) {
    await prismaClient.mcpServer
      .delete({ where: { id } })
      .catch(() => undefined);
  }
  if (tempDir) {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    tempDir = null;
  }
});

describe.skipIf(!python)("MCP STDIO con servidor Python real", () => {
  it("crea, prueba, sincroniza y llama la tool echo con las variables env", async () => {
    const sufijo = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const name = `${PREFIJO} ${sufijo}`;

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "packet-tools-mcp-py-"));
    const scriptPath = path.join(tempDir, "server.py");
    await fs.writeFile(scriptPath, PYTHON_MCP_SERVER, "utf8");

    let fila: { id: string; slug: string } | null = null;
    try {
      fila = await crearServidor(
        {
          name,
          transport: "STDIO",
          command: python!.bin,
          args: [...python!.baseArgs, scriptPath],
          env: { MCP_TEST_GREETING: "hola-python" },
          enabled: true,
        },
        null,
      );
      idsCreados.push(fila.id);

      const prueba = await probarServidor(fila.id);
      expect(prueba.ok, prueba.message).toBe(true);
      expect(prueba.tools.some((tool) => tool.name === "echo")).toBe(true);

      const sync = await sincronizarServidor(fila.id);
      expect(sync.ok, sync.message).toBe(true);
      expect(sync.tools).toBe(1);

      const toolsDb = await prismaClient.mcpTool.findMany({
        where: { mcpServerId: fila.id },
      });
      expect(toolsDb).toHaveLength(1);
      expect(toolsDb[0].name).toBe("echo");
      expect(toolsDb[0].alias).toBe(`mcp__${fila.slug}__echo`);

      const respuesta = await mcpClientPool.llamarTool(fila.slug, "echo", {
        text: "mundo",
      });
      expect(respuesta.isError).toBe(false);
      expect(JSON.stringify(respuesta.content)).toContain("mundo|hola-python");
    } finally {
      if (fila) {
        mcpClientPool.invalidar(fila.slug);
        await mcpClientPool.closeAll().catch(() => undefined);
        // Espera breve para que el proceso hijo de Windows suelte el script antes de borrarlo.
        await new Promise((resolve) => setTimeout(resolve, 200));
        await prismaClient.mcpServer
          .delete({ where: { id: fila.id } })
          .catch(() => undefined);
        const idx = idsCreados.indexOf(fila.id);
        if (idx >= 0) idsCreados.splice(idx, 1);
      }
      if (tempDir) {
        await fs
          .rm(tempDir, { recursive: true, force: true })
          .catch(() => undefined);
        tempDir = null;
      }
    }
  }, 30000);
});

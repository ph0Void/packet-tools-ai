import type { MCPClient } from "@ai-sdk/mcp";
import { createMCPClient } from "@ai-sdk/mcp";
import { StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";
import { Logger } from "@/utils/Logger";
import { envConfig } from "@/config/EnvConfig";
import { redactarUrlEnTexto } from "./dto";
import {
  McpError,
  type McpConexion,
  type McpListadoTools,
  type McpRespuestaTool,
  type McpToolRemoto,
} from "./types";

const INTERVALO_LIMPIEZA_MS = 60_000;
const MAX_PAGINAS_TOOLS = 20;

export type ResolutorConexionMcp = (slug: string) => Promise<McpConexion | null>;

interface EntradaPool {
  cliente: MCPClient;
  expira: number;
}

function conTiempo<T>(
  promesa: Promise<T>,
  ms: number,
  mensaje: string,
  url?: string | null,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const temporizador = setTimeout(() => {
      reject(new McpError("TIMEOUT", `${mensaje}: sin respuesta en ${ms} ms.`));
    }, ms);
    temporizador.unref?.();
    promesa.then(
      (valor) => {
        clearTimeout(temporizador);
        resolve(valor);
      },
      (error) => {
        clearTimeout(temporizador);
        reject(
          error instanceof McpError
            ? error
            : new McpError(
                "CONEXION",
                `${mensaje}: ${descripcionDeError(error, url)}`,
              ),
        );
      },
    );
  });
}

/**
 * Mensaje corto y sin secretos: acota a 300 caracteres y redacta la URL del servidor
 * (nunca se loguea el cuerpo de la petición ni sus credenciales).
 */
function descripcionDeError(error: unknown, url?: string | null): string {
  const crudo =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : String(error ?? "error desconocido");
  return redactarUrlEnTexto(crudo, url).slice(0, 300);
}

function anotacionBooleana(
  annotations: Record<string, unknown> | null | undefined,
  clave: string,
): boolean {
  return annotations?.[clave] === true;
}

/**
 * Clientes MCP vivos por slug. La conexión se abre bajo demanda (ejecutar una tool, probar
 * o sincronizar) y se cierra sola: el turno nunca paga un handshake para pintar el catálogo,
 * porque el catálogo es el snapshot de `McpTool`.
 */
export class McpClientPool {
  private readonly entradas = new Map<string, EntradaPool>();
  private readonly enCurso = new Map<string, Promise<MCPClient>>();
  /** URL real por slug, solo para redactarla de los mensajes de error. */
  private readonly urls = new Map<string, string>();
  private resolutor: ResolutorConexionMcp | null = null;
  private temporizador: NodeJS.Timeout | null = null;

  /** `McpService` es quien sabe descifrar `env`/`headers`; el pool no conoce Prisma. */
  registrarResolutor(resolutor: ResolutorConexionMcp): void {
    this.resolutor = resolutor;
  }

  async obtener(slug: string): Promise<MCPClient> {
    const entrada = this.entradas.get(slug);
    if (entrada) {
      if (entrada.expira > Date.now()) {
        entrada.expira = Date.now() + envConfig.MCP_IDLE_TTL_MS;
        return entrada.cliente;
      }
      this.descartar(slug);
    }

    const pendiente = this.enCurso.get(slug);
    if (pendiente) return pendiente;

    const conexion = this.conectar(slug).finally(() => {
      this.enCurso.delete(slug);
    });
    this.enCurso.set(slug, conexion);
    return conexion;
  }

  /** Listado completo del servidor; `completo` es lo que habilita el borrado en `sync`. */
  async listarTools(slug: string): Promise<McpListadoTools> {
    const cliente = await this.obtener(slug);
    const acumuladas: McpToolRemoto[] = [];
    let cursor: string | undefined;
    let completo = false;

    for (let pagina = 0; pagina < MAX_PAGINAS_TOOLS; pagina += 1) {
      const resultado = await conTiempo(
        cliente.listTools(cursor ? { params: { cursor } } : undefined),
        envConfig.MCP_CONNECT_TIMEOUT_MS,
        `No se pudo listar las tools de '${slug}'`,
        this.urls.get(slug),
      );
      for (const tool of resultado.tools ?? []) {
        acumuladas.push(aToolRemota(tool));
      }
      cursor = resultado.nextCursor ?? undefined;
      if (!cursor) {
        completo = true;
        break;
      }
    }

    return { tools: acumuladas, completo };
  }

  async llamarTool(
    slug: string,
    nombre: string,
    argumentos: Record<string, unknown>,
  ): Promise<McpRespuestaTool> {
    const cliente = await this.obtener(slug);
    const resultado = (await conTiempo(
      cliente.callTool({ name: nombre, arguments: argumentos }),
      envConfig.MCP_CALL_TIMEOUT_MS,
      `La tool '${nombre}' de '${slug}' no respondió`,
      this.urls.get(slug),
    )) as Record<string, unknown>;

    return {
      content: Array.isArray(resultado?.content) ? resultado.content : [],
      ...(resultado?.structuredContent !== undefined
        ? { structuredContent: resultado.structuredContent }
        : {}),
      ...(resultado?.toolResult !== undefined
        ? { toolResult: resultado.toolResult }
        : {}),
      isError: resultado?.isError === true,
    };
  }

  /** Cierra el cliente del slug (edición/borrado del servidor o `sync`). */
  invalidar(slug: string): void {
    this.descartar(slug);
  }

  invalidarTodo(): void {
    for (const slug of [...this.entradas.keys()]) this.descartar(slug);
  }

  estaAbierto(slug: string): boolean {
    const entrada = this.entradas.get(slug);
    return Boolean(entrada && entrada.expira > Date.now());
  }

  /**
   * Idempotente: se llama en el shutdown y en los tests. Cierra también los clientes **en
   * vuelo**: si un handshake estaba en curso, su cliente se cerraría igualmente (si no,
   * un proceso hijo stdio quedaría huérfano al apagar).
   */
  async closeAll(): Promise<void> {
    if (this.temporizador) {
      clearInterval(this.temporizador);
      this.temporizador = null;
    }

    const clientes = new Set<MCPClient>(
      [...this.entradas.values()].map((entrada) => entrada.cliente),
    );
    this.entradas.clear();

    const pendientes = [...this.enCurso.values()];
    this.enCurso.clear();
    for (const resultado of await Promise.allSettled(pendientes)) {
      if (resultado.status === "fulfilled") clientes.add(resultado.value);
    }
    // Un handshake que resolvió durante el `await` dejó su entrada nueva: también se cierra.
    for (const entrada of this.entradas.values()) clientes.add(entrada.cliente);
    this.entradas.clear();
    this.urls.clear();

    await Promise.allSettled([...clientes].map((cliente) => cliente.close()));
  }

  /** Cierra solo los clientes vencidos; el intervalo de 60 s llama aquí. */
  closeIdle(): void {
    const ahora = Date.now();
    for (const [slug, entrada] of [...this.entradas.entries()]) {
      if (entrada.expira <= ahora) this.descartar(slug);
    }
  }

  private async conectar(slug: string): Promise<MCPClient> {
    if (!this.resolutor) {
      throw new McpError(
        "SIN_RESOLUTOR",
        "El pool de MCP no tiene resolución de configuración registrada.",
      );
    }

    const conexion = await this.resolutor(slug);
    if (!conexion) {
      throw new McpError("NO_ENCONTRADO", `No existe el servidor MCP '${slug}'.`);
    }
    if (conexion.url) this.urls.set(slug, conexion.url);

    let cliente: MCPClient;
    try {
      const creado = await conTiempo(
        createMCPClient({ transport: this.transporteDe(conexion) }),
        envConfig.MCP_CONNECT_TIMEOUT_MS,
        `No se pudo conectar al servidor MCP '${slug}'`,
        conexion.url,
      );
      cliente = creado as MCPClient;
    } catch (error) {
      Logger.warning({
        message: `[MCP] Fallo al conectar con '${slug}'.`,
        data: {
          slug,
          transport: conexion.transport,
          error: descripcionDeError(error, conexion.url),
        },
      });
      throw error instanceof McpError
        ? error
        : new McpError("CONEXION", descripcionDeError(error, conexion.url));
    }

    this.entradas.set(slug, { cliente, expira: Date.now() + envConfig.MCP_IDLE_TTL_MS });
    this.asegurarLimpieza();
    return cliente;
  }

  private transporteDe(conexion: McpConexion) {
    if (conexion.transport === "STDIO") {
      // Segunda barrera: la bandera se aplicaba solo al crear/editar/importar, así que un
      // servidor stdio ya guardado se ejecutaba igual con MCP_ALLOW_STDIO=false.
      if (!envConfig.MCP_ALLOW_STDIO) {
        throw new McpError(
          "CONFIG",
          `El servidor MCP '${conexion.slug}' usa stdio y el transporte está desactivado (MCP_ALLOW_STDIO=false).`,
        );
      }
      if (!conexion.command) {
        throw new McpError(
          "CONFIG",
          `El servidor MCP '${conexion.slug}' es stdio y no declara 'command'.`,
        );
      }
      return new StdioMCPTransport({
        command: conexion.command,
        ...(conexion.args ? { args: conexion.args } : {}),
        ...(conexion.env ? { env: conexion.env } : {}),
        // Sin lector del pipe el proceso hijo se bloquearía al llenar el buffer.
        stderr: "ignore",
      });
    }

    if (!conexion.url) {
      throw new McpError(
        "CONFIG",
        `El servidor MCP '${conexion.slug}' es ${conexion.transport} y no declara 'url'.`,
      );
    }
    return {
      type: conexion.transport === "SSE" ? ("sse" as const) : ("http" as const),
      url: conexion.url,
      ...(conexion.headers ? { headers: conexion.headers } : {}),
    };
  }

  private descartar(slug: string): void {
    const entrada = this.entradas.get(slug);
    if (!entrada) return;
    this.entradas.delete(slug);
    entrada.cliente.close().catch((error: unknown) => {
      Logger.warning({
        message: `[MCP] No se pudo cerrar el cliente de '${slug}'.`,
        data: { slug, error: descripcionDeError(error) },
      });
    });
  }

  private asegurarLimpieza(): void {
    if (this.temporizador) return;
    this.temporizador = setInterval(() => {
      // Ningún fallo del recolector puede convertirse en un unhandled rejection.
      try {
        this.closeIdle();
      } catch {
        /* el pool nunca tumba el proceso */
      }
    }, INTERVALO_LIMPIEZA_MS);
    this.temporizador.unref?.();
  }
}

function aToolRemota(tool: unknown): McpToolRemoto {
  const crudo = (tool ?? {}) as Record<string, unknown>;
  const annotations =
    typeof crudo.annotations === "object" && crudo.annotations !== null
      ? (crudo.annotations as Record<string, unknown>)
      : null;

  return {
    name: String(crudo.name ?? ""),
    description:
      typeof crudo.description === "string" ? crudo.description.trim() : null,
    inputSchema:
      typeof crudo.inputSchema === "object" && crudo.inputSchema !== null
        ? (crudo.inputSchema as McpToolRemoto["inputSchema"])
        : null,
    annotations,
    readOnlyHint: anotacionBooleana(annotations, "readOnlyHint"),
    destructiveHint: anotacionBooleana(annotations, "destructiveHint"),
  };
}

/** Singleton del proceso; se cierra en el shutdown de `app.ts`. */
export const mcpClientPool = new McpClientPool();

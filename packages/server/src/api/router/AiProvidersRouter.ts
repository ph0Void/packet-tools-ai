import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { AiProvider, Role } from "@/prisma/generated/enums";
import { Prisma } from "@/prisma/generated/client";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { authMiddleware } from "@/middleware/auth.middleware";
import { requireRoles } from "@/middleware/role.middleware";
import { mustHaveApiKey } from "@/config/ModelProviderConfig";
import { PROTOCOLS, registryEntry } from "@/llm/registry";
import {
  MASKED_SECRET,
  hasConfiguredApiKey,
  maskHeaders,
  withConnectionCredentials,
  type ProviderConnectionRecord,
} from "@/llm/connections";
import {
  DiscoveryError,
  discoverModels,
  resolveDiscoveryBaseUrl,
} from "@/llm/discovery";
import {
  encryptHeaderValues,
  encryptProviderApiKey,
  encryptSecret,
  resolveProviderApiKey,
  resolveProviderHeaders,
} from "@/llm/secrets";
import { vectorStoreService } from "@/service/VectorStoreService";
import { emitRealtimeEvent } from "@/sockets/realtime";

/**
 * Conexiones de proveedor de IA (`/api/ai-providers`): credenciales centralizadas y
 * descubrimiento de modelos. Todas las rutas son ADMIN.
 */

const router = Router();

class HttpError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

type Manejador = (req: Request, res: Response) => Promise<unknown>;

function ruta(manejador: Manejador) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await manejador(req, res);
    } catch (error) {
      if (error instanceof HttpError) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      if (error instanceof DiscoveryError) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      next(error);
    }
  };
}

const VALORES_PROVEEDOR = Object.values(AiProvider) as string[];
const PROVEEDORES_DISPONIBLES = VALORES_PROVEEDOR.filter(
  (item) => registryEntry(item as AiProvider).available !== false,
);
const MENSAJE_URL_INVALIDA = "La URL base no es válida. Usa una URL http o https.";
const USER_PERMISSION_DEFECTO = "USER,STAFF,ADMIN";

function validarProveedor(valor: string): AiProvider {
  const marca = String(valor ?? "").trim().toUpperCase();
  if (!VALORES_PROVEEDOR.includes(marca)) {
    throw new HttpError(
      400,
      `Proveedor '${valor}' no válido. Proveedores válidos: ${PROVEEDORES_DISPONIBLES.join(", ")}.`,
    );
  }
  const proveedor = marca as AiProvider;
  if (registryEntry(proveedor).available === false) {
    throw new HttpError(
      400,
      `El proveedor '${proveedor}' no está disponible en esta instalación. Proveedores válidos: ${PROVEEDORES_DISPONIBLES.join(", ")}.`,
    );
  }
  return proveedor;
}

function validarBaseUrl(valor: string | null | undefined): string | null {
  if (valor === undefined || valor === null) return null;
  const limpia = valor.trim();
  if (!limpia) return null;
  let url: URL;
  try {
    url = new URL(limpia);
  } catch {
    throw new HttpError(400, MENSAJE_URL_INVALIDA);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HttpError(400, MENSAJE_URL_INVALIDA);
  }
  return limpia;
}

function efectosDeEscritura(payload: Record<string, unknown>): void {
  try {
    vectorStoreService.resetMemoryStore();
  } catch {
    // El índice en memoria se repone por pereza; un fallo aquí no invalida la mutación.
  }
  emitRealtimeEvent("models:changed", payload);
}

interface ModeloFila {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  typeModel: string;
  baseUrl: string | null;
  apiKey: string | null;
  apiKeyEncrypted: string | null;
  headers: unknown;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  temperature: number;
  protocol: string | null;
  capabilities: unknown;
  isDefault: boolean;
  fallbackGroup: string | null;
  priority: number;
  isActive: boolean;
  userPermission: string;
  connectionId?: string | null;
  connection?: ProviderConnectionRecord | null;
}

interface ConexionFila {
  id: string;
  name: string;
  provider: string;
  baseUrl: string | null;
  apiKey: string | null;
  apiKeyEncrypted: string | null;
  headers: unknown;
  createdAt: Date;
  updatedAt: Date;
  models: ModeloFila[];
}

/** Proyección segura de un modelo: nunca devuelve secretos, solo la máscara. */
function proyectarModelo(
  model: ModeloFila,
  conexion: ProviderConnectionRecord | null = null,
): Record<string, unknown> {
  const vinculo = conexion ?? model.connection ?? null;
  const fusionado = withConnectionCredentials({ ...model, connection: vinculo });
  const conKey = hasConfiguredApiKey(fusionado);
  return {
    id: model.id,
    name: model.name,
    provider: fusionado.provider,
    modelName: model.modelName,
    typeModel: model.typeModel,
    baseUrl: fusionado.baseUrl ?? null,
    apiKey: conKey ? MASKED_SECRET : null,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    temperature: model.temperature,
    protocol: model.protocol,
    capabilities: model.capabilities ?? null,
    isDefault: model.isDefault,
    fallbackGroup: model.fallbackGroup,
    priority: model.priority,
    isActive: model.isActive,
    userPermission: model.userPermission,
    connectionId: model.connectionId ?? (vinculo as { id?: string } | null)?.id ?? null,
    connectionName: vinculo?.name ?? null,
    hasApiKey: conKey,
  };
}

/** Proyección segura de una conexión: `apiKey` y cada cabecera se enmascaran. */
function proyectarConexion(connection: ConexionFila): Record<string, unknown> {
  return {
    id: connection.id,
    name: connection.name,
    provider: connection.provider,
    baseUrl: connection.baseUrl ?? null,
    apiKey: hasConfiguredApiKey(connection) ? MASKED_SECRET : null,
    headers: maskHeaders(connection.headers),
    modelCount: connection.models.length,
    models: connection.models.map((modelo) => proyectarModelo(modelo, connection)),
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
  };
}

async function primeraConfiguracionId(): Promise<string | null> {
  const config = await prismaClient.configuration.findFirst({ select: { id: true } });
  return config?.id ?? null;
}

/**
 * Cifra las cabeceras nuevas: solo valores no vacíos y no enmascarados. Devuelve `null`
 * si no queda ninguna.
 */
function cifrarCabecerasNuevas(
  headers: Record<string, string> | null | undefined,
): Record<string, string> | null {
  if (!headers) return null;
  const cifradas = encryptHeaderValues(headers);
  return Object.keys(cifradas).length > 0 ? cifradas : null;
}

/**
 * Fusiona cabeceras entrantes con las guardadas (ya cifradas). `null` o `{}` borran todas;
 * en cualquier otro caso se parte de las guardadas: la máscara `[configured]` conserva la
 * clave existente, un valor vacío elimina esa cabecera y un valor no vacío se cifra y
 * reemplaza (las guardadas que no se mencionan se conservan).
 */
function fusionarCabeceras(
  existentes: unknown,
  entrantes: Record<string, string> | null,
): Record<string, string> | null {
  if (entrantes === null) return null;
  if (Object.keys(entrantes).length === 0) return null;
  const fusionadas: Record<string, string> =
    existentes && typeof existentes === "object" && !Array.isArray(existentes)
      ? { ...(existentes as Record<string, string>) }
      : {};
  for (const [clave, valor] of Object.entries(entrantes)) {
    const texto = valor.trim();
    if (texto === MASKED_SECRET) continue;
    if (!texto) {
      delete fusionadas[clave];
      continue;
    }
    fusionadas[clave] = encryptSecret(texto);
  }
  return Object.keys(fusionadas).length > 0 ? fusionadas : null;
}

async function nombresExistentes(
  proveedor: AiProvider,
  baseUrl: string,
): Promise<Set<string>> {
  const filas = await prismaClient.modelProvider.findMany({
    where: {
      OR: [
        { connection: { provider: proveedor } },
        { connectionId: null, provider: proveedor },
      ],
    },
    select: {
      modelName: true,
      baseUrl: true,
      connection: { select: { baseUrl: true } },
    },
  });
  const nombres = new Set<string>();
  for (const fila of filas) {
    let urlFila: string;
    try {
      urlFila = resolveDiscoveryBaseUrl(
        proveedor,
        fila.connection ? fila.connection.baseUrl : fila.baseUrl,
      );
    } catch {
      continue;
    }
    if (urlFila === baseUrl) nombres.add(fila.modelName);
  }
  return nombres;
}

const MODELO_INPUT = z.object({
  modelName: z.string().trim().min(1).max(300),
  name: z.string().trim().min(1).max(200).optional(),
  typeModel: z.enum(["CHAT", "EMBEDDING"]).optional(),
  contextWindow: z.number().int().min(1).nullable().optional(),
  maxOutputTokens: z.number().int().min(1).nullable().optional(),
  temperature: z.number().min(0).max(2).optional(),
  isActive: z.boolean().optional(),
  userPermission: z.string().trim().min(1).max(120).optional(),
});

type ModeloInput = z.infer<typeof MODELO_INPUT>;

function datosNuevoModelo(
  modelo: ModeloInput,
  conexion: { id: string; provider: AiProvider },
  configurationId: string | null,
) {
  return {
    name: modelo.name?.trim() || modelo.modelName,
    provider: conexion.provider,
    modelName: modelo.modelName,
    typeModel: modelo.typeModel ?? "CHAT",
    // Credenciales y URL viven solo en la conexión; los campos legacy quedan en null.
    baseUrl: null,
    apiKey: null,
    apiKeyEncrypted: null,
    headers: Prisma.DbNull,
    contextWindow: modelo.contextWindow ?? null,
    maxOutputTokens: modelo.maxOutputTokens ?? null,
    temperature: modelo.temperature ?? 0.7,
    isDefault: false,
    priority: 0,
    isActive: modelo.isActive ?? true,
    userPermission: modelo.userPermission?.trim() || USER_PERMISSION_DEFECTO,
    connectionId: conexion.id,
    configurationId,
  };
}

const DESCUBRIR_INPUT = z.object({
  provider: z.string().trim().min(1).max(60).optional(),
  baseUrl: z.string().trim().max(500).nullable().optional(),
  apiKey: z.string().max(1000).nullable().optional(),
  connectionId: z.string().trim().max(120).nullable().optional(),
});

router.post(
  "/discover-models",
  authMiddleware,
  requireRoles(Role.ADMIN),
  ruta(async (req, res) => {
    const datos = DESCUBRIR_INPUT.parse(req.body ?? {});
    const conexionId = datos.connectionId?.trim() || null;

    let proveedorBruto = datos.provider?.trim() ?? "";
    let baseUrlBruta: string | null | undefined = datos.baseUrl;
    let apiKey = typeof datos.apiKey === "string" ? datos.apiKey.trim() || null : null;
    let headers: Record<string, string> | null = null;
    let conexion: {
      provider: string;
      baseUrl: string | null;
      models: Array<{ modelName: string }>;
    } | null = null;

    if (conexionId) {
      const encontrada = await prismaClient.aiProviderConnection.findUnique({
        where: { id: conexionId },
        include: { models: { select: { modelName: true } } },
      });
      if (!encontrada) throw new HttpError(404, "Conexión de proveedor no encontrada.");
      conexion = encontrada;
      if (!proveedorBruto) proveedorBruto = encontrada.provider;
      if (baseUrlBruta === undefined) baseUrlBruta = encontrada.baseUrl;
      if (!apiKey || apiKey === MASKED_SECRET) {
        try {
          const descifrada = resolveProviderApiKey(encontrada);
          apiKey = descifrada && descifrada !== MASKED_SECRET ? descifrada : null;
        } catch {
          throw new HttpError(
            400,
            "No se pudieron descifrar las credenciales guardadas del proveedor.",
          );
        }
      }
      try {
        headers = resolveProviderHeaders(encontrada.headers);
      } catch {
        throw new HttpError(
          400,
          "No se pudieron descifrar las cabeceras guardadas del proveedor.",
        );
      }
    }

    if (!proveedorBruto) throw new HttpError(400, "El campo provider es obligatorio.");
    const proveedor = validarProveedor(proveedorBruto);
    if (apiKey === MASKED_SECRET) apiKey = null;

    const { models, baseUrl } = await discoverModels({
      provider: proveedor,
      baseUrl: baseUrlBruta ?? null,
      apiKey,
      headers,
    });

    // Con una conexión, `alreadyAdded` sale de sus modelos; si el cuerpo sobrescribe
    // provider o baseUrl (previsualización de cambios) se compara contra el destino real.
    const proveedorSobrescrito = conexion ? conexion.provider !== proveedor : false;
    const baseUrlSobrescrita =
      conexion && datos.baseUrl !== undefined
        ? (datos.baseUrl?.trim() || null) !== (conexion.baseUrl?.trim() || null)
        : false;
    const existentes =
      conexion && !proveedorSobrescrito && !baseUrlSobrescrita
        ? new Set(conexion.models.map((modelo) => modelo.modelName))
        : await nombresExistentes(proveedor, baseUrl);

    res.json({
      success: true,
      message: "Modelos descubiertos",
      data: {
        models: models.map((model) => ({
          id: model.id,
          name: model.name,
          type: model.type,
          alreadyAdded: existentes.has(model.id),
          contextWindow: model.contextWindow ?? null,
          inputModalities: model.inputModalities,
        })),
        provider: proveedor,
        baseUrl,
      },
    });
  }),
);

router.get(
  "/connections",
  authMiddleware,
  requireRoles(Role.ADMIN),
  ruta(async (_req, res) => {
    const [conexiones, huerfanos] = await Promise.all([
      prismaClient.aiProviderConnection.findMany({
        include: { models: { orderBy: { createdAt: "asc" } } },
        orderBy: { createdAt: "asc" },
      }),
      prismaClient.modelProvider.findMany({
        where: { connectionId: null },
        orderBy: { createdAt: "asc" },
      }),
    ]);
    res.json({
      success: true,
      message: "Conexiones de proveedor",
      data: {
        connections: conexiones.map((conexion) => proyectarConexion(conexion)),
        orphanModels: huerfanos.map((modelo) => proyectarModelo(modelo)),
      },
    });
  }),
);

const CREAR_CONEXION = z.object({
  name: z.string().trim().min(1).max(200),
  provider: z.string().trim().min(1).max(60),
  baseUrl: z.string().trim().max(500).nullable().optional(),
  apiKey: z.string().max(1000).nullable().optional(),
  headers: z.record(z.string().max(200), z.string().max(4000)).nullable().optional(),
  models: z.array(MODELO_INPUT).min(1).max(500),
});

router.post(
  "/connections",
  authMiddleware,
  requireRoles(Role.ADMIN),
  ruta(async (req, res) => {
    const datos = CREAR_CONEXION.parse(req.body ?? {});
    const proveedor = validarProveedor(datos.provider);
    const baseUrl = validarBaseUrl(datos.baseUrl);
    const clave = encryptProviderApiKey(datos.apiKey ?? null);
    const cabeceras = cifrarCabecerasNuevas(datos.headers);

    // Duplicados dentro del lote: se conserva la primera aparición y se reportan en `skipped`.
    const vistos = new Set<string>();
    const unicos: ModeloInput[] = [];
    const skipped: string[] = [];
    for (const modelo of datos.models) {
      if (vistos.has(modelo.modelName)) {
        skipped.push(modelo.modelName);
        continue;
      }
      vistos.add(modelo.modelName);
      unicos.push(modelo);
    }

    const configuracionId = await primeraConfiguracionId();

    const conexion = await prismaClient.$transaction(async (tx) => {
      const creada = await tx.aiProviderConnection.create({
        data: {
          name: datos.name,
          provider: proveedor,
          baseUrl,
          apiKey: null,
          apiKeyEncrypted: clave.apiKeyEncrypted,
          headers: cabeceras ? (cabeceras as Prisma.InputJsonValue) : Prisma.DbNull,
        },
      });
      await tx.modelProvider.createMany({
        data: unicos.map((modelo) =>
          datosNuevoModelo(modelo, { id: creada.id, provider: proveedor }, configuracionId),
        ),
      });
      return tx.aiProviderConnection.findUniqueOrThrow({
        where: { id: creada.id },
        include: { models: { orderBy: { createdAt: "asc" } } },
      });
    });

    efectosDeEscritura({ action: "written" });
    res.status(201).json({
      success: true,
      message: "Conexión de proveedor creada",
      data: { connection: proyectarConexion(conexion), skipped },
    });
  }),
);

const ACTUALIZAR_CONEXION = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  provider: z.string().trim().min(1).max(60).optional(),
  baseUrl: z.string().trim().max(500).nullable().optional(),
  apiKey: z.string().max(1000).nullable().optional(),
  headers: z.record(z.string().max(200), z.string().max(4000)).nullable().optional(),
});

router.put(
  "/connections/:id",
  authMiddleware,
  requireRoles(Role.ADMIN),
  ruta(async (req, res) => {
    const id = String(req.params.id);
    const existente = await prismaClient.aiProviderConnection.findUnique({ where: { id } });
    if (!existente) throw new HttpError(404, "Conexión de proveedor no encontrada.");

    const datos = ACTUALIZAR_CONEXION.parse(req.body ?? {});
    const cambios: Prisma.AiProviderConnectionUpdateInput = {};
    let nuevoProveedor: AiProvider | null = null;

    if (datos.name !== undefined) cambios.name = datos.name;
    if (datos.provider !== undefined) {
      nuevoProveedor = validarProveedor(datos.provider);
      cambios.provider = nuevoProveedor;
    }
    const baseUrlFinal =
      datos.baseUrl !== undefined ? validarBaseUrl(datos.baseUrl) : existente.baseUrl;
    if (datos.baseUrl !== undefined) cambios.baseUrl = baseUrlFinal;
    const claveEntrante = typeof datos.apiKey === "string" ? datos.apiKey.trim() : "";
    if (claveEntrante && claveEntrante !== MASKED_SECRET) {
      // Vacío o la máscara conservan la clave guardada; un valor nuevo reemplaza.
      const cifrada = encryptProviderApiKey(claveEntrante);
      cambios.apiKeyEncrypted = cifrada.apiKeyEncrypted;
      cambios.apiKey = null;
    }
    if (datos.headers !== undefined) {
      const cabeceras = fusionarCabeceras(existente.headers, datos.headers);
      cambios.headers = cabeceras ? (cabeceras as Prisma.InputJsonValue) : Prisma.DbNull;
    }

    // El proveedor/URL finales exigen API Key si no queda ninguna (guardada o nueva).
    const proveedorFinal = nuevoProveedor ?? existente.provider;
    const enviaClave = Boolean(claveEntrante && claveEntrante !== MASKED_SECRET);
    if (
      !enviaClave &&
      !hasConfiguredApiKey(existente) &&
      mustHaveApiKey(proveedorFinal, baseUrlFinal)
    ) {
      throw new HttpError(
        400,
        `Falta la API Key para el proveedor ${proveedorFinal}. Envía una apiKey para guardarla en la conexión.`,
      );
    }

    const actualizada = await prismaClient.$transaction(async (tx) => {
      if (Object.keys(cambios).length > 0) {
        await tx.aiProviderConnection.update({ where: { id }, data: cambios });
      }
      if (nuevoProveedor && nuevoProveedor !== existente.provider) {
        // Los modelos copian el provider para filtros/UI; la conexión sigue siendo la fuente.
        await tx.modelProvider.updateMany({
          where: { connectionId: id },
          data: { provider: nuevoProveedor },
        });
      }
      return tx.aiProviderConnection.findUniqueOrThrow({
        where: { id },
        include: { models: { orderBy: { createdAt: "asc" } } },
      });
    });

    efectosDeEscritura({ action: "updated", id });
    res.json({
      success: true,
      message: "Conexión de proveedor actualizada",
      data: { connection: proyectarConexion(actualizada) },
    });
  }),
);

router.delete(
  "/connections/:id",
  authMiddleware,
  requireRoles(Role.ADMIN),
  ruta(async (req, res) => {
    const id = String(req.params.id);
    const existente = await prismaClient.aiProviderConnection.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existente) throw new HttpError(404, "Conexión de proveedor no encontrada.");

    const borrados = await prismaClient.$transaction(async (tx) => {
      // Explícito (además del ON DELETE CASCADE) para contar los modelos eliminados.
      const modelos = await tx.modelProvider.deleteMany({ where: { connectionId: id } });
      await tx.aiProviderConnection.delete({ where: { id } });
      return modelos.count;
    });

    efectosDeEscritura({ action: "deleted", id });
    res.json({
      success: true,
      message: "Conexión de proveedor eliminada",
      data: { id, deletedModels: borrados },
    });
  }),
);

const AGREGAR_MODELOS = z.object({
  models: z.array(MODELO_INPUT).min(1).max(500),
});

router.post(
  "/connections/:id/models",
  authMiddleware,
  requireRoles(Role.ADMIN),
  ruta(async (req, res) => {
    const id = String(req.params.id);
    const existente = await prismaClient.aiProviderConnection.findUnique({
      where: { id },
      include: { models: { orderBy: { createdAt: "asc" } } },
    });
    if (!existente) throw new HttpError(404, "Conexión de proveedor no encontrada.");

    const datos = AGREGAR_MODELOS.parse(req.body ?? {});
    const yaPresentes = new Set(existente.models.map((modelo) => modelo.modelName));
    const nuevos: ModeloInput[] = [];
    const skipped: string[] = [];
    for (const modelo of datos.models) {
      if (yaPresentes.has(modelo.modelName)) {
        skipped.push(modelo.modelName);
        continue;
      }
      yaPresentes.add(modelo.modelName);
      nuevos.push(modelo);
    }

    if (nuevos.length === 0) {
      return res.json({
        success: true,
        message: "No hay modelos nuevos que agregar a la conexión.",
        data: {
          connection: proyectarConexion(existente),
          added: 0,
          skipped,
        },
      });
    }

    const configuracionId = await primeraConfiguracionId();
    const actualizada = await prismaClient.$transaction(async (tx) => {
      await tx.modelProvider.createMany({
        data: nuevos.map((modelo) =>
          datosNuevoModelo(modelo, { id, provider: existente.provider }, configuracionId),
        ),
      });
      return tx.aiProviderConnection.findUniqueOrThrow({
        where: { id },
        include: { models: { orderBy: { createdAt: "asc" } } },
      });
    });

    efectosDeEscritura({ action: "written" });
    res.json({
      success: true,
      message: `${nuevos.length} modelo(s) agregado(s) a la conexión`,
      data: {
        connection: proyectarConexion(actualizada),
        added: nuevos.length,
        skipped,
      },
    });
  }),
);

const CAMPOS_CREDENCIALES = new Set([
  "provider",
  "baseUrl",
  "apiKey",
  "apiKeyEncrypted",
  "headers",
  "connectionId",
  "connection",
]);

const CAMPOS_MODELO_EDITABLES = new Set([
  "name",
  "typeModel",
  "temperature",
  "contextWindow",
  "maxOutputTokens",
  "protocol",
  "capabilities",
  "isDefault",
  "fallbackGroup",
  "priority",
  "userPermission",
  "isActive",
]);

const ACTUALIZAR_MODELO = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  typeModel: z.enum(["CHAT", "EMBEDDING"]).optional(),
  temperature: z.number().min(0).max(2).optional(),
  contextWindow: z.number().int().min(1).nullable().optional(),
  maxOutputTokens: z.number().int().min(1).nullable().optional(),
  protocol: z.enum(PROTOCOLS as [string, ...string[]]).nullable().optional(),
  capabilities: z.record(z.string(), z.any()).nullable().optional(),
  isDefault: z.boolean().optional(),
  fallbackGroup: z.string().trim().max(120).nullable().optional(),
  priority: z.number().int().optional(),
  userPermission: z.string().trim().min(1).max(120).optional(),
  isActive: z.boolean().optional(),
});

router.patch(
  "/models/:id",
  authMiddleware,
  requireRoles(Role.ADMIN),
  ruta(async (req, res) => {
    const id = String(req.params.id);
    const cuerpo =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};

    const credenciales = Object.keys(cuerpo).filter((clave) =>
      CAMPOS_CREDENCIALES.has(clave),
    );
    if (credenciales.length > 0) {
      throw new HttpError(
        400,
        `Los campos ${credenciales.join(", ")} se editan en la conexión del proveedor (afectan a todos sus modelos), no en el modelo.`,
      );
    }
    const noEditables = Object.keys(cuerpo).filter(
      (clave) => !CAMPOS_MODELO_EDITABLES.has(clave),
    );
    if (noEditables.length > 0) {
      throw new HttpError(400, `Campos no editables en el modelo: ${noEditables.join(", ")}.`);
    }

    const datos = ACTUALIZAR_MODELO.parse(cuerpo);
    const actual = await prismaClient.modelProvider.findUnique({
      where: { id },
      include: { connection: true },
    });
    if (!actual) throw new HttpError(404, "Modelo no encontrado.");

    const cambios: Prisma.ModelProviderUpdateInput = {};
    if (datos.name !== undefined) cambios.name = datos.name;
    if (datos.typeModel !== undefined) cambios.typeModel = datos.typeModel;
    if (datos.temperature !== undefined) cambios.temperature = datos.temperature;
    if (datos.contextWindow !== undefined) cambios.contextWindow = datos.contextWindow;
    if (datos.maxOutputTokens !== undefined) cambios.maxOutputTokens = datos.maxOutputTokens;
    if (datos.protocol !== undefined) cambios.protocol = datos.protocol;
    if (datos.capabilities !== undefined) {
      cambios.capabilities =
        datos.capabilities === null
          ? Prisma.DbNull
          : (datos.capabilities as Prisma.InputJsonValue);
    }
    if (datos.isDefault !== undefined) cambios.isDefault = datos.isDefault;
    if (datos.fallbackGroup !== undefined) cambios.fallbackGroup = datos.fallbackGroup;
    if (datos.priority !== undefined) cambios.priority = datos.priority;
    if (datos.userPermission !== undefined) cambios.userPermission = datos.userPermission;
    if (datos.isActive !== undefined) cambios.isActive = datos.isActive;

    const actualizado = await prismaClient.$transaction(async (tx) => {
      const fila = await tx.modelProvider.update({ where: { id }, data: cambios });
      if (datos.isDefault === true) {
        await tx.modelProvider.updateMany({
          where: { id: { not: id } },
          data: { isDefault: false },
        });
      }
      return fila;
    });

    efectosDeEscritura({ action: "updated", id });
    res.json({
      success: true,
      message: "Modelo actualizado",
      data: proyectarModelo(
        { ...actualizado, connection: actual.connection },
        actual.connection,
      ),
    });
  }),
);

router.delete(
  "/models/:id",
  authMiddleware,
  requireRoles(Role.ADMIN),
  ruta(async (req, res) => {
    const id = String(req.params.id);
    const actual = await prismaClient.modelProvider.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!actual) throw new HttpError(404, "Modelo no encontrado.");
    await prismaClient.modelProvider.delete({ where: { id } });

    efectosDeEscritura({ action: "deleted", id });
    res.json({
      success: true,
      message: "Modelo eliminado",
      data: { id },
    });
  }),
);

export default router;

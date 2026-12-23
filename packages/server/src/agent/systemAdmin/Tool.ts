import { tool } from "@/agent/tools/defineTool";
import { z } from "zod";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { cronJobService, MAX_EQUIPOS_POR_JOB } from "@/service/CronJobService";
import { configService } from "@/service/ConfigService";
import { requestContext } from "@/utils/RequestContext";
import {
  AdminError,
  auditar,
  exigeAdmin,
  exigeStaff,
  responder,
} from "./AdminSupport";
import { CONNECTION_ADMIN_TOOLS, CONNECTION_ADMIN_TOOLS_STAFF } from "@/agent/connections/Tool";
import { MCP_ADMIN_TOOLS, MCP_ADMIN_TOOLS_STAFF } from "./McpTools";
import {
  MODEL_PROVIDER_ADMIN_TOOLS,
  MODEL_PROVIDER_ADMIN_TOOLS_STAFF,
} from "./ModelProviderTools";

const listCronJobsTool = tool(
  async ({ filter }) => {
    const jobs = await prismaClient.cronJob.findMany({
      where: {
        ...(filter?.isActive === undefined ? {} : { isActive: filter.isActive }),
        ...(filter?.actionType ? { actionType: filter.actionType } : {}),
      },
      select: {
        id: true,
        name: true,
        description: true,
        cronExpression: true,
        scheduledAt: true,
        actionType: true,
        isActive: true,
        status: true,
        nextRun: true,
        lastRun: true,
        topologyId: true,
        deviceProviderId: true,
        devices: {
          select: {
            deviceProviderId: true,
            deviceProvider: { select: { name: true, typeDevice: true } },
          },
          orderBy: { orden: "asc" },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return JSON.stringify({ success: true, count: jobs.length, jobs });
  },
  {
    name: "listCronJobs",
    description:
      "Lista las tareas programadas (cronjobs) del sistema con su estado, próxima ejecución y objetivo. Úsala antes de crear o modificar una para evitar duplicados.",
    schema: z.object({
      filter: z
        .object({
          isActive: z.boolean().optional(),
          actionType: z.enum(["STANDARD", "INTELLIGENT"]).optional(),
        })
        .optional(),
    }),
  },
);

const createCronJobTool = tool(
  async (args) =>
    responder(async () => {
      exigeStaff("createCronJob");

      const existente = await prismaClient.cronJob.findFirst({
        where: { name: args.name },
      });
      if (existente) {
        return {
          success: true,
          created: false,
          reason: "Ya existe una tarea con ese nombre; se devuelve la existente.",
          job: existente,
        };
      }
      const resultado = await cronJobService.create({
        name: args.name,
        description: args.description,
        prompt: args.prompt,
        cronExpression: args.cronExpression,
        scheduledAt: args.scheduledAt ? new Date(args.scheduledAt) : undefined,
        actionType: args.actionType ?? (args.prompt ? "INTELLIGENT" : "STANDARD"),
        payload: args.payload ? JSON.stringify(args.payload) : undefined,
        isActive: args.isActive ?? true,
        topologyId: args.topologyId,
        devices: args.devices,
        deviceProviderId: args.deviceProviderId,
        userId: requestContext.getStore()?.id,
      } as never);
      if (!resultado.success) throw new AdminError(resultado.message);
      await auditar({
        accion: "createCronJob",
        objetivo: args.name,
        resultado: "ok",
        detalle: { id: resultado.data?.id },
      });
      return { success: true, created: true, job: resultado.data };
    }),
  {
    name: "createCronJob",
    description:
      "Crea una tarea programada. Usa cronExpression para tareas recurrentes (p.ej. '0 3 * * *' = todos los días a las 3:00) o scheduledAt para una ejecución única. Si actionType es INTELLIGENT, `prompt` es la instrucción que ejecutará el agente. Es idempotente por nombre.",
    schema: z.object({
      name: z.string().min(1).max(200),
      description: z.string().max(500).optional(),
      cronExpression: z
        .string()
        .optional()
        .describe("Expresión cron de 5 campos. Omitir para ejecución única."),
      scheduledAt: z
        .string()
        .optional()
        .describe("ISO date para ejecución única. Omitir si hay cronExpression."),
      actionType: z.enum(["STANDARD", "INTELLIGENT"]).optional(),
      prompt: z
        .string()
        .max(4000)
        .optional()
        .describe("Instrucción para el agente cuando actionType=INTELLIGENT"),
      payload: z.record(z.string(), z.unknown()).optional(),
      topologyId: z.string().optional(),
      devices: z
        .array(z.string().min(1))
        .max(MAX_EQUIPOS_POR_JOB)
        .optional()
        .describe(
          "Ids de los equipos (DeviceProviders) que comandará el job, en orden. Una tarea STANDARD necesita al menos uno y todos de la misma marca; una INTELLIGENT admite varios o ninguno (sin equipos = sin restricción).",
        ),
      deviceProviderId: z
        .string()
        .optional()
        .describe("Alias legacy de un solo equipo; equivale a devices:[id]."),
      isActive: z.boolean().optional(),
    }),
  },
);

const updateCronJobTool = tool(
  async (args) =>
    responder(async () => {
      exigeStaff("updateCronJob");
      const actual = await cronJobService.findById(args.id);
      if (!actual.success || !actual.data) {
        throw new AdminError(`CronJob '${args.id}' no encontrado.`);
      }
      const resultado = await cronJobService.update(args.id, {
        name: args.name,
        description: args.description,
        prompt: args.prompt,
        cronExpression: args.cronExpression,

        scheduledAt: args.scheduledAt ? new Date(args.scheduledAt) : undefined,
        actionType: args.actionType,
        isActive: args.isActive,
        devices: args.devices,
        deviceProviderId: args.deviceProviderId,
      } as never);
      if (!resultado.success) throw new AdminError(resultado.message);
      await auditar({
        accion: "updateCronJob",
        objetivo: args.name ?? actual.data.name,
        resultado: "ok",
      });
      return { success: true, job: resultado.data };
    }),
  {
    name: "updateCronJob",
    description:
      "Actualiza una tarea programada existente. Solo se modifican los campos indicados; el resto se conserva. Usa `cronExpression` para cambiar la recurrencia o `scheduledAt` (ISO) para reprogramar una ejecución única.",
    schema: z.object({
      id: z.string().min(1),
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(500).optional(),
      prompt: z.string().max(4000).optional(),
      cronExpression: z.string().optional(),
      scheduledAt: z
        .string()
        .optional()
        .describe("ISO date futura para una ejecución única. Sustituye al cronExpression."),
      actionType: z.enum(["STANDARD", "INTELLIGENT"]).optional(),
      isActive: z.boolean().optional(),
      devices: z
        .array(z.string().min(1))
        .max(MAX_EQUIPOS_POR_JOB)
        .optional()
        .describe(
          "Lista completa de equipos del job (reemplaza la anterior). Mismas reglas que createCronJob; `[]` solo vale en INTELLIGENT para vaciarla.",
        ),
      deviceProviderId: z
        .string()
        .optional()
        .describe("Alias legacy de un solo equipo; equivale a devices:[id]."),
    }),
  },
);

const toggleCronJobTool = tool(
  async ({ id, isActive }) =>
    responder(async () => {
      exigeStaff("toggleCronJob");
      const resultado = await cronJobService.toggleStatus(id, isActive);
      if (!resultado.success) throw new AdminError(resultado.message);
      await auditar({
        accion: isActive ? "enableCronJob" : "disableCronJob",
        objetivo: id,
        resultado: "ok",
      });
      return { success: true, job: resultado.data };
    }),
  {
    name: "toggleCronJob",
    description: "Activa o desactiva una tarea programada sin eliminarla.",
    schema: z.object({
      id: z.string().min(1),
      isActive: z.boolean(),
    }),
  },
);

const deleteCronJobTool = tool(
  async ({ id }) =>
    responder(async () => {

      exigeAdmin("deleteCronJob");
      const actual = await cronJobService.findById(id);
      if (!actual.success || !actual.data) {
        throw new AdminError(`CronJob '${id}' no encontrado.`);
      }
      const resultado = await cronJobService.delete(id);
      if (!resultado.success) throw new AdminError(resultado.message);
      await auditar({
        accion: "deleteCronJob",
        objetivo: actual.data.name,
        resultado: "ok",
      });
      return { success: true, deletedId: id };
    }),
  {
    name: "deleteCronJob",
    description:
      "Elimina permanentemente una tarea programada. Es destructivo: requiere rol ADMIN y confirmación del usuario.",
    schema: z.object({ id: z.string().min(1) }),
  },
);

const updateGlobalSystemPromptTool = tool(
  async ({ systemPrompt }) =>
    responder(async () => {

      exigeAdmin("updateGlobalSystemPrompt");
      const config = await prismaClient.configuration.findFirst();
      if (!config) {
        throw new AdminError(
          "No existe la fila de configuración; créala desde /dashboard/configuration.",
        );
      }
      await configService.updateConfiguration(config.id, systemPrompt);
      await auditar({
        accion: "updateGlobalSystemPrompt",
        objetivo: "Configuration.systemPrompt",
        resultado: "ok",
        detalle: { chars: systemPrompt.length },
      });
      return { success: true, updated: true };
    }),
  {
    name: "updateGlobalSystemPrompt",
    description:
      "Reemplaza las instrucciones globales del sistema (se aplican a todos los agentes del sistema). Es un cambio de alcance GLOBAL: requiere rol ADMIN y confirmación.",
    schema: z.object({ systemPrompt: z.string().max(20000) }),
  },
);

const setAgentLogsEnabledTool = tool(
  async ({ enabled }) =>
    responder(async () => {
      exigeStaff("setAgentLogsEnabled");
      await configService.setAgentLogsEnabled(enabled);
      await auditar({
        accion: "setAgentLogsEnabled",
        objetivo: "Configuration.agentLogsEnabled",
        resultado: "ok",
        detalle: { enabled },
      });
      return { success: true, agentLogsEnabled: enabled };
    }),
  {
    name: "setAgentLogsEnabled",
    description:
      "Activa o desactiva el registro de la traza del agente agéntico (inicio/fin de turno, plan, delegación, tools, skills, RAG y aprobaciones) en el historial de auditoría. No borra la traza existente; solo deja de capturar la nueva. Es reversible y no necesita confirmación.",
    schema: z.object({ enabled: z.boolean() }),
  },
);

const getSystemMetricsTool = tool(
  async () =>
    responder(async () => {
      exigeStaff("getSystemMetrics");
      const [dispositivos, cronjobs, skills, datos, logs, usuarios] =
        await Promise.all([
          prismaClient.deviceProviders.count(),
          prismaClient.cronJob.count(),
          prismaClient.skillBase.count(),
          prismaClient.knowledgeBase.count({ where: { type: "DATA" } }),
          prismaClient.log.count({ where: { level: "ADMIN_ACTION" } }),
          prismaClient.user.count(),
        ]);
      const activos = await prismaClient.cronJob.count({ where: { isActive: true } });
      return {
        success: true,
        metrics: {
          dispositivos,
          cronjobs,
          cronjobsActivos: activos,
          skills,
          documentosRag: datos,
          accionesAdminAuditadas: logs,
          usuarios,
        },
      };
    }),
  {
    name: "getSystemMetrics",
    description:
      "Devuelve contadores de estado del sistema (dispositivos, cronjobs, skills, documentos, acciones auditadas). Útil para responder preguntas como '¿qué hay dado de alta?'.",
    schema: z.object({}),
  },
);

export const SYSTEM_ADMIN_TOOLS = [
  listCronJobsTool,
  createCronJobTool,
  updateCronJobTool,
  toggleCronJobTool,
  deleteCronJobTool,
  ...CONNECTION_ADMIN_TOOLS,
  ...MCP_ADMIN_TOOLS,
  ...MODEL_PROVIDER_ADMIN_TOOLS,
  updateGlobalSystemPromptTool,
  setAgentLogsEnabledTool,
  getSystemMetricsTool,
] as const;

export const SYSTEM_ADMIN_TOOLS_ADMIN = SYSTEM_ADMIN_TOOLS;

export const SYSTEM_ADMIN_TOOLS_STAFF = [
  listCronJobsTool,
  createCronJobTool,
  updateCronJobTool,
  toggleCronJobTool,
  ...CONNECTION_ADMIN_TOOLS_STAFF,
  ...MCP_ADMIN_TOOLS_STAFF,
  ...MODEL_PROVIDER_ADMIN_TOOLS_STAFF,
  updateGlobalSystemPromptTool,
  setAgentLogsEnabledTool,
  getSystemMetricsTool,
] as const;

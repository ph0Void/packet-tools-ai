import { createCiscoPacketTracerAgent } from "../ciscoPacketTracer/Agent";
import { createGns3Agent } from "../gns3/Agent";
import { createLabsAgent } from "../labs/Agent";
import { createSshAgent } from "../ssh/Agent";
import { createTelnetAgent } from "../telnet/Agent";
import { createSerialPortAgent } from "../serialPort/Agent";
import { createKnowledgeAgent } from "../knowledge/Agent";
import { createSystemAdminAgent } from "../systemAdmin/Agent";
import { createReportAgent } from "../report/Agent";
import type { SpecialistAgent } from "../ai/specialists";
import type { DeepConnection } from "./context";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { envConfig } from "@/config/EnvConfig";
import { esTurnoDeCron } from "../security/TurnScope";

export interface SubAgentsOptions {
  modelProviderId?: string;
  role: string;
  connection?: DeepConnection | null;
}

const DESCRIPCIONES = {
  packetTracer:
    "Topologías y dispositivos en Cisco Packet Tracer: crear/editar Redes, añadir módulos, enlaces, configurar IP de PC e IOS, simular PDUs y diagnosticar conectividad.",
  gns3: "Laboratorios GNS3: proyectos, nodos, enlaces, snapshots, plantillas, capturas, consola de nodos y exportación/importación de proyectos.",
  labs: "Laboratorios EVE-NG/PNetLab guardados en el módulo de Conexiones y laboratorios Containerlab file-based (.clab.yml sobre Linux local, WSL2 o SSH): nodos, energía, consolas, configuraciones de arranque, snapshots, topologías YAML, despliegue y enlaces.",
  ssh: "Equipos reales accesibles por SSH: ejecutar comandos de configuración o diagnóstico sobre la consola abierta del dispositivo.",
  telnet: "Equipos reales accesibles por Telnet (legacy): ejecutar comandos sobre la consola del dispositivo.",
  serial: "Equipos reales accesibles por puerto serie (RS-232/USB-serial): comandos uno a uno sobre la consola del dispositivo.",
  knowledge:
    "Base de conocimiento y documentación: RAG interno, documentos de fabricante y búsqueda en internet cuando la base local no basta.",
  systemAdmin:
    "Administración de la propia plataforma: skills (crear, editar, listar y eliminar playbooks), tareas programadas (cronjobs), conexiones/dispositivos, servidores MCP, proveedores de modelos (LLM/embeddings), configuración global y contadores del sistema.",
  report:
    "Informes descargables (PDF/DOCX): redacta el documento en Markdown, investiga la red antes de escribirlo y lo entrega como tarjeta en el chat.",
} as const;

let cacheLabs = { at: 0, activo: false };

async function hayServidoresDeLabsActivos(): Promise<boolean> {
  if (!envConfig.LABS_ENABLED) return false;
  if (envConfig.CONTAINERLAB_ENABLED) return true;
  if (Date.now() - cacheLabs.at < 30_000) return cacheLabs.activo;
  try {
    const total = await prismaClient.deviceProviders.count({
      where: {
        typeDevice: { in: ["EVE_NG", "PNETLAB"] },
        protocol: "SIMULATION",
      },
    });
    cacheLabs = { at: Date.now(), activo: total > 0 };
  } catch {
    cacheLabs = { at: Date.now(), activo: false };
  }
  return cacheLabs.activo;
}

export async function buildNetworkSubAgents(
  options: SubAgentsOptions,
): Promise<SpecialistAgent[]> {
  const { modelProviderId, role, connection } = options;
  const privileged = role === "ADMIN" || role === "STAFF";
  const labsActivos =
    privileged && !esTurnoDeCron() ? await hayServidoresDeLabsActivos() : false;

  const [packetTracer, gns3, labs, ssh, telnet, serial, knowledge, systemAdmin, report] =
    await Promise.all([
      createCiscoPacketTracerAgent(modelProviderId, role),
      createGns3Agent(
        modelProviderId,
        role,
        connection
          ? {
              name: connection.name,
              host: null,
              typeDevice: connection.typeDevice,
            }
          : null,
      ),
      labsActivos ? createLabsAgent(modelProviderId, role) : null,
      createSshAgent(modelProviderId, role),
      createTelnetAgent(modelProviderId, role),
      createSerialPortAgent(modelProviderId, role),
      createKnowledgeAgent(modelProviderId, role),
      privileged ? createSystemAdminAgent(modelProviderId, role) : null,
      privileged ? createReportAgent(modelProviderId, role) : null,
    ]);

  const subagents: SpecialistAgent[] = [
    packetTracer,
    gns3,
    ssh,
    telnet,
    serial,
    knowledge,
  ];

  if (labs) subagents.push(labs);
  if (systemAdmin) subagents.push(systemAdmin);
  if (report) subagents.push(report);

  return subagents;
}

export const NETWORK_SUBAGENT_NAMES = [
  "packet_tracer_specialist",
  "gns3_specialist",
  "lab_specialist",
  "ssh_specialist",
  "telnet_specialist",
  "serial_specialist",
  "knowledge_specialist",
  "system_admin_specialist",
  "report_specialist",
] as const;

export function puedeAdministrarSistema(role: string): boolean {
  return role === "ADMIN" || role === "STAFF";
}

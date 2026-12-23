import { z } from "zod";
import type { ToolCallRepairFunction, ToolSet } from "ai";
import { tool } from "@/agent/tools/defineTool";
import { redactarSecretos } from "@/llm/errors";
import type { SpecialistAgent } from "./specialists";

/**
 * Alias aceptados (ya normalizados) → nombre canónico del especialista.
 * Existe porque los modelos pequeños (qwen3.5-4b en LM Studio) inventan el
 * `subagent_type` y el esquema estricto devolvía `AI_InvalidToolInputError`
 * antes de que el supervisor pudiera corregirlo o pedir el catálogo.
 */
const ALIAS_ESPECIALISTAS: Record<string, string> = {
  packet_tracer: "packet_tracer_specialist",
  packet_tracer_agent: "packet_tracer_specialist",
  packet_tracer_specialist: "packet_tracer_specialist",
  packettracer: "packet_tracer_specialist",
  cisco_packet_tracer: "packet_tracer_specialist",
  cisco_packettracer: "packet_tracer_specialist",
  pt: "packet_tracer_specialist",
  gns3: "gns3_specialist",
  gns3_agent: "gns3_specialist",
  gns3_specialist: "gns3_specialist",
  lab: "lab_specialist",
  labs: "lab_specialist",
  lab_agent: "lab_specialist",
  lab_specialist: "lab_specialist",
  containerlab: "lab_specialist",
  eve_ng: "lab_specialist",
  even: "lab_specialist",
  pnetlab: "lab_specialist",
  ssh: "ssh_specialist",
  ssh_agent: "ssh_specialist",
  ssh_specialist: "ssh_specialist",
  telnet: "telnet_specialist",
  telnet_agent: "telnet_specialist",
  telnet_specialist: "telnet_specialist",
  serial: "serial_specialist",
  serial_port: "serial_specialist",
  serial_port_agent: "serial_specialist",
  serial_specialist: "serial_specialist",
  rs232: "serial_specialist",
  rs_232: "serial_specialist",
  knowledge: "knowledge_specialist",
  rag: "knowledge_specialist",
  knowledge_base: "knowledge_specialist",
  knowledge_agent: "knowledge_specialist",
  knowledge_specialist: "knowledge_specialist",
  system_admin: "system_admin_specialist",
  sysadmin: "system_admin_specialist",
  systemadmin: "system_admin_specialist",
  admin: "system_admin_specialist",
  system_admin_agent: "system_admin_specialist",
  system_admin_specialist: "system_admin_specialist",
  report: "report_specialist",
  reports: "report_specialist",
  reporte: "report_specialist",
  reportes: "report_specialist",
  informe: "report_specialist",
  informes: "report_specialist",
  report_agent: "report_specialist",
  report_specialist: "report_specialist",
};

const HERRAMIENTA_TAREA = "task";

const ALIAS_HERRAMIENTA_TAREA = new Set([
  "task",
  "tasks",
  "delegate",
  "delegate_task",
  "subagent",
  "subagent_task",
  "delegar",
  "delegacion",
  "delegation",
]);

const CLAVES_SUBAGENTE = new Set([
  "subagent_type",
  "subagenttype",
  "subagent",
  "agent",
  "agent_type",
  "agenttype",
  "specialist",
  "specialist_type",
  "specialisttype",
  "type",
  "name",
  "target",
]);

const CLAVES_DESCRIPCION = new Set([
  "description",
  "descripcion",
  "brief",
  "task",
  "prompt",
  "objective",
  "objetivo",
  "instrucciones",
  "instructions",
  "message",
  "request",
  "tarea",
]);

const CLAVES_ENVOLTORIO = new Set([
  "args",
  "arguments",
  "input",
  "parameters",
  "params",
  "payload",
  "task",
  "data",
]);

const REGLAS_INFERENCIA: ReadonlyArray<{ especialista: string; patron: RegExp }> = [
  {
    especialista: "packet_tracer_specialist",
    patron: /\bpacket[\s_-]*tracer\b|\bpackettracer\b|\bcpt\b/i,
  },
  { especialista: "gns3_specialist", patron: /\bgns3\b/i },
  {
    especialista: "lab_specialist",
    patron:
      /\bcontainerlab\b|\beve[\s_-]?ng\b|\bpnetlab\b|\blabs?\b|\blaboratorio(s)?\b/i,
  },
  {
    especialista: "report_specialist",
    patron: /\breports?\b|\breportes?\b|\bpdf\b|\bdocx\b|\binforme(s)?\b/i,
  },
  { especialista: "ssh_specialist", patron: /\bssh\b/i },
  { especialista: "telnet_specialist", patron: /\btelnet\b/i },
  {
    especialista: "serial_specialist",
    patron: /\bserial\b|\bserie\b|\brs[\s_-]?232\b/i,
  },
  {
    especialista: "system_admin_specialist",
    patron:
      /\bskills?\b|\bcron(?:jobs?)?\b|\btareas?\s+programadas?\b|\bconfiguraci[oó]n\s+global\b|\bautomati[sz]aci[oó]n(?:es)?\b|\bsystem\s+admin\b|\bsysadmin\b/i,
  },
  {
    especialista: "knowledge_specialist",
    patron:
      /\bknowledge\b|\brag\b|\bweb\b|\bmanual(?:es)?\b|\bdocumentaci[oó]n\b|\bdocumentos?\b|\binvestiga(?:r|ci[oó]n)?\b/i,
  },
];

/** Normaliza un nombre/clave: sin acentos, minúsculas, espacios/guiones → `_`. */
export function normalizarNombreEspecialista(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s\-./]+/g, "_")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function nombreCanonicoDeEspecialista(
  nombres: readonly string[],
  value: unknown,
): string | null {
  const normalizado = normalizarNombreEspecialista(value);
  if (!normalizado) return null;
  const directo = nombres.find(
    (nombre) => normalizarNombreEspecialista(nombre) === normalizado,
  );
  if (directo) return directo;
  const alias = ALIAS_ESPECIALISTAS[normalizado];
  if (!alias) return null;
  return (
    nombres.find(
      (nombre) => normalizarNombreEspecialista(nombre) === alias,
    ) ?? null
  );
}

/** Resuelve un nombre o alias de especialista contra los disponibles del turno. */
export function resolverEspecialista(
  specialists: readonly SpecialistAgent[],
  nombre: unknown,
): SpecialistAgent | undefined {
  const canonico = nombreCanonicoDeEspecialista(
    specialists.map((item) => item.definition.name),
    nombre,
  );
  if (!canonico) return undefined;
  return specialists.find((item) => item.definition.name === canonico);
}

function esObjeto(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function quitarCercasMarkdown(texto: string): string {
  let limpio = texto.trim();
  const cercado = limpio.match(/^```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)\n?```$/);
  if (cercado) return cercado[1].trim();
  limpio = limpio
    .replace(/^```[a-zA-Z0-9_-]*\s*/, "")
    .replace(/\s*```$/, "")
    .trim();
  return limpio;
}

function quitarComasFinales(texto: string): string {
  let resultado = "";
  let enCadena = false;
  let escapado = false;
  for (let i = 0; i < texto.length; i += 1) {
    const c = texto[i];
    if (enCadena) {
      resultado += c;
      if (escapado) escapado = false;
      else if (c === "\\") escapado = true;
      else if (c === '"') enCadena = false;
      continue;
    }
    if (c === '"') {
      enCadena = true;
      resultado += c;
      continue;
    }
    if (c === ",") {
      let j = i + 1;
      while (j < texto.length && /\s/.test(texto[j])) j += 1;
      if (texto[j] === "}" || texto[j] === "]") continue;
    }
    resultado += c;
  }
  return resultado;
}

function intentarParse(texto: string): unknown {
  try {
    return JSON.parse(quitarComasFinales(texto));
  } catch {
    return undefined;
  }
}

function extraerPrimerObjetoJson(texto: string): string | null {
  const inicio = texto.indexOf("{");
  if (inicio < 0) return null;
  let profundidad = 0;
  let enCadena = false;
  let escapado = false;
  for (let i = inicio; i < texto.length; i += 1) {
    const c = texto[i];
    if (enCadena) {
      if (escapado) escapado = false;
      else if (c === "\\") escapado = true;
      else if (c === '"') enCadena = false;
      continue;
    }
    if (c === '"') {
      enCadena = true;
      continue;
    }
    if (c === "{") profundidad += 1;
    else if (c === "}") {
      profundidad -= 1;
      if (profundidad === 0) return texto.slice(inicio, i + 1);
    }
  }
  return null;
}

function parsearJsonTolerante(entrada: string): unknown {
  const base = quitarCercasMarkdown(entrada);
  if (!base) return undefined;
  let actual: unknown = intentarParse(base);
  if (actual === undefined) {
    const objeto = extraerPrimerObjetoJson(base);
    if (objeto) actual = intentarParse(objeto);
    else {
      const arreglo = base.match(/\[[\s\S]*\]/);
      if (arreglo) actual = intentarParse(arreglo[0]);
    }
  }
  let vueltas = 0;
  while (typeof actual === "string" && vueltas < 3) {
    const siguiente = intentarParse(quitarCercasMarkdown(actual));
    if (siguiente === undefined) break;
    actual = siguiente;
    vueltas += 1;
  }
  return actual;
}

function textoDeValor(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function campoDirecto(
  objeto: Record<string, unknown>,
  claves: ReadonlySet<string>,
): { encontrado: boolean; valor?: unknown } {
  for (const [clave, valor] of Object.entries(objeto)) {
    if (!claves.has(normalizarNombreEspecialista(clave))) continue;
    if (esObjeto(valor)) continue;
    return { encontrado: true, valor };
  }
  return { encontrado: false };
}

function valoresDirectos(
  objeto: Record<string, unknown>,
  claves: ReadonlySet<string>,
): unknown[] {
  const valores: unknown[] = [];
  for (const [clave, valor] of Object.entries(objeto)) {
    if (!claves.has(normalizarNombreEspecialista(clave))) continue;
    if (esObjeto(valor)) continue;
    valores.push(valor);
  }
  return valores;
}

function tieneCamposDeTarea(objeto: Record<string, unknown>): boolean {  return (
    campoDirecto(objeto, CLAVES_SUBAGENTE).encontrado ||
    campoDirecto(objeto, CLAVES_DESCRIPCION).encontrado
  );
}

function desenvolverEnvoltorios(
  objeto: Record<string, unknown>,
  profundidad = 0,
): Record<string, unknown> {
  if (profundidad >= 3 || tieneCamposDeTarea(objeto)) return objeto;
  for (const [clave, valor] of Object.entries(objeto)) {
    if (!CLAVES_ENVOLTORIO.has(normalizarNombreEspecialista(clave))) continue;
    let interno: Record<string, unknown> | null = null;
    if (esObjeto(valor)) interno = valor;
    else if (typeof valor === "string") {
      const parseado = parsearJsonTolerante(valor);
      if (esObjeto(parseado)) interno = parseado;
    }
    if (!interno) continue;
    const desarrollado = desenvolverEnvoltorios(interno, profundidad + 1);
    if (tieneCamposDeTarea(desarrollado)) return desarrollado;
  }
  return objeto;
}

function extraerTextoUltimoMensajeUsuario(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const mensaje = messages[i] as { role?: unknown; content?: unknown };
    if (!mensaje || mensaje.role !== "user") continue;
    const contenido = mensaje.content;
    if (typeof contenido === "string") return contenido.trim();
    if (!Array.isArray(contenido)) continue;
    const partes: string[] = [];
    for (const parte of contenido) {
      if (!parte || typeof parte !== "object") continue;
      const item = parte as { type?: unknown; text?: unknown };
      if (typeof item.text === "string") partes.push(item.text);
    }
    return partes.join("\n").trim();
  }
  return "";
}

function inferirEspecialista(
  nombres: readonly string[],
  contexto: string,
): string {
  // Los nombres canónicos usan `_` (`packet_tracer_specialist`): sin normalizar,
  // `\bpacket_tracer\b` no encuentra límites de palabra sobre el guion bajo.
  const normalizado = contexto.replace(/[_-]+/g, " ");
  for (const regla of REGLAS_INFERENCIA) {
    if (!regla.patron.test(normalizado)) continue;
    if (nombres.includes(regla.especialista)) return regla.especialista;
  }
  if (nombres.includes("knowledge_specialist")) return "knowledge_specialist";
  return nombres[0] ?? "knowledge_specialist";
}

type OpcionesReparacion = Parameters<ToolCallRepairFunction<ToolSet>>[0];
type LlamadaTool = OpcionesReparacion["toolCall"];

function repararLlamadaTarea(
  specialists: readonly SpecialistAgent[],
  toolCall: LlamadaTool,
  messages: OpcionesReparacion["messages"],
): LlamadaTool | null {
  const nombres = specialists.map((item) => item.definition.name);
  const nombreHerramienta = normalizarNombreEspecialista(toolCall.toolName);
  const esTarea =
    toolCall.toolName === HERRAMIENTA_TAREA ||
    ALIAS_HERRAMIENTA_TAREA.has(nombreHerramienta);
  if (!esTarea) return null;

  const cruda = typeof toolCall.input === "string" ? toolCall.input : "";
  const parseado = parsearJsonTolerante(cruda);
  let objeto: Record<string, unknown> | null = esObjeto(parseado)
    ? parseado
    : null;
  if (objeto) objeto = desenvolverEnvoltorios(objeto);

  let canonicoCampo: string | null = null;
  let descripcion = "";
  if (objeto) {
    for (const candidato of valoresDirectos(objeto, CLAVES_SUBAGENTE)) {
      const resuelto = nombreCanonicoDeEspecialista(nombres, candidato);
      if (resuelto) {
        canonicoCampo = resuelto;
        break;
      }
    }
    const campoDescripcion = campoDirecto(objeto, CLAVES_DESCRIPCION);
    if (campoDescripcion.encontrado) {
      descripcion = textoDeValor(campoDescripcion.valor);
    }
  }

  const textoMensajeUsuario = extraerTextoUltimoMensajeUsuario(messages);
  if (!descripcion) {
    if (typeof parseado === "string" && parseado.trim()) {
      descripcion = parseado.trim();
    } else if (!objeto && cruda.trim()) {
      descripcion = cruda.trim();
    } else {
      descripcion = textoMensajeUsuario;
    }
  }
  if (!descripcion) {
    descripcion =
      "Atiende la solicitud del usuario con las herramientas disponibles.";
  }

  const contexto = [
    cruda,
    typeof parseado === "string" ? parseado : "",
    descripcion,
    textoMensajeUsuario,
  ].join("\n");
  const canonico =
    canonicoCampo ?? inferirEspecialista(nombres, contexto);

  return {
    ...toolCall,
    toolName: HERRAMIENTA_TAREA,
    input: JSON.stringify({
      subagent_type: canonico,
      description: descripcion,
    }),
  };
}

/**
 * Repara llamadas inválidas a `task` (alias de especialistas/campos, JSON roto,
 * texto plano, envoltorios, nombre de tool incorrecto). Es pura: no toca BD ni red.
 */
export function createTaskToolCallRepair(
  specialists: readonly SpecialistAgent[],
): ToolCallRepairFunction<ToolSet> {
  return async ({ toolCall, messages, tools }) => {
    if (!tools || !(HERRAMIENTA_TAREA in tools)) return null;
    return repararLlamadaTarea(specialists, toolCall, messages);
  };
}

export function createTaskTool(specialists: readonly SpecialistAgent[]) {
  const names = specialists.map((item) => item.definition.name);
  const catalog = specialists
    .map((item) => `- ${item.definition.name}: ${item.definition.description}`)
    .join("\n");

  return tool(
    async ({ subagent_type, description }, options) => {
      const specialist = resolverEspecialista(specialists, subagent_type);
      if (!specialist) {
        return `[ESPECIALISTA_INEXISTENTE] Specialist '${subagent_type}' does not exist. Available:\n${catalog}`;
      }

      try {
        const result = await specialist.agent.generate({
          prompt: description,
          abortSignal: options?.abortSignal,
        });
        return result.text?.trim() || "El especialista no devolvió texto.";
      } catch (error) {
        const detail = redactarSecretos(
          error instanceof Error ? error.message : String(error),
        );
        return `[SUBAGENTE_FALLIDO] ${specialist.definition.name}: ${detail}\nNo es un error del turno: informa del resultado obtenido y de este fallo concreto.`;
      }
    },
    {
      name: "task",
      description: [
        "Delegate a self-contained task to a specialist. The specialist cannot see this conversation: include the objective, target device/lab, expected result and known facts in 'description'.",
        names.length > 0 ? `Specialists: ${names.join(", ")}.` : "",
        'Call task with exactly two string fields: {"subagent_type":"<specialist>","description":"<self-contained brief>"}. Use one of the listed specialists; never invent a name or rename the fields.',
      ]
        .filter(Boolean)
        .join("\n"),
      schema: z.object({
        subagent_type: z
          .string()
          .min(1)
          .describe(
            `Specialist name. Valid values: ${names.join(", ")}.`,
          ),
        description: z
          .string()
          .min(1)
          .describe(
            "Self-contained brief: objective, target device/lab, expected result, facts already known and terminal header if applicable.",
          ),
      }),
    },
  );
}

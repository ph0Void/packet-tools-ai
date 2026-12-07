import { ciscoClient } from "@/client/PacketTracerClient";
import { Logger } from "@/utils/Logger";

export type FuenteSalida = "commandEnded" | "buffer" | "sincrono";

export interface FilaComando {
  command: string;
  status: string;
  output: string;

  corte?: string;
}

export interface ResumenComandos {
  total: number;
  ok: number;
  errors: number;
}

const DIAGNOSTICOS = [
  "warning",
  "despertar",
  "modo",
  "preambulo",
  "arranque_pendiente",
  "corte",
  "salida_recortada",
  "consola_ocupada",
] as const;

export interface OpcionesCiclo {

  mode?: string;

  maxComandosPorLote?: number;

  esperaBloqueoMs?: number;

  budgetMs?: number;

  pollMs?: number;

  timeoutMs?: number;

  pollTimeoutMs?: number;

  fallbackTimeoutMs?: number;

  lineasConsola?: number;

  reintentable?: boolean;

  nombreTool?: string;
}

export interface ResultadoCiclo {

  results: FilaComando[];

  fuente: FuenteSalida;

  pendienteMs: number;

  intentos: number;

  timedOut: boolean;
  deviceName: string;

  deviceType: string | number | null;
  resumen: ResumenComandos;

  fallo?: string;

  respaldo?: string;

  reintentado: boolean;

  motivoReintento?: string;

  comandoConsumido?: boolean;

  bloqueoResuelto?: string;

  bloqueoAgotado?: boolean;

  lotes?: number;

  modo?: ModoConsola;

  promptPendiente?: string;

  diagnostico: Record<string, unknown>;
}

export interface ModoConsola {

  objetivo: string;

  antes: string;

  despues: string;

  confirmado: boolean;

  comprobado: boolean;

  intentos: number;

  avisos: string[];
}

export type EstadoConsola =
  | "user"
  | "enable"
  | "config"
  | "password"
  | "interactivo"
  | "desconocido";

export const POLL_MS_POR_DEFECTO = 250;

export const POLL_MS_TECHO = 1_000;

export const RONDAS_POR_PULSO = 8;

export const ESPERAR_MS_TECHO = 500;

export const ESPERAR_SIN_EVENTO_MS = 300;

export const BUDGET_MS_POR_DEFECTO = 25_000;

export const ESTADO_REINTENTAR = "reintentar";

export const MAX_LANZAMIENTOS = 2;

export const MAX_COMANDOS_POR_LOTE = 8;

export const ESPERA_BLOQUEO_CONSOLA_MS = 90_000;

export const ESPERA_ENTRE_LOTES_TECHO_MS = 2_000;

export const LINEAS_CONSOLA_ESTADO = 12;

export const MAX_INTENTOS_MODO = 2;

const PAUSA_TRANSICION_MODO_MS = 400;

export function presupuestoPorIntento(
  budgetMs: number,
  intentosPosibles: number = 1,
): number {
  const total = positivo(budgetMs, BUDGET_MS_POR_DEFECTO);
  const intentos = Math.max(1, Math.floor(Number(intentosPosibles) || 1));
  return Math.max(1, Math.floor(total / intentos));
}

export interface BloqueoConsola {

  consumido: boolean;

  resuelto?: string;

  agotado: boolean;
}

export function bloqueoDe(payload: any): BloqueoConsola {
  return {
    consumido:
      payload?.estado === ESTADO_REINTENTAR || payload?.comandoConsumido === true,
    resuelto: textoDe(payload?.bloqueoResuelto),
    agotado: payload?.bloqueoAgotado === true,
  };
}

export const LINEAS_CONSOLA_RESPALDO = 80;

const SIN_SOPORTE = /no compatible|no soportad|unknown tool|herramienta (no|desconocid)/i;

export function desenvolver(valor: any): any {
  let v = valor;
  while (
    v &&
    typeof v === "object" &&
    typeof v.code === "string" &&
    "result" in v
  ) {
    v = v.result;
  }
  return v;
}

function comoArray(valor: any): any[] {
  if (Array.isArray(valor)) return valor;
  if (valor && typeof valor === "object" && typeof valor.length === "number") {
    const out: any[] = [];
    for (let i = 0; i < valor.length; i++) if (i in valor) out.push(valor[i]);
    return out;
  }
  return [];
}

function filaDe(bruta: any): FilaComando {
  const fila: FilaComando = {
    command: String(bruta?.command ?? ""),
    status: String(bruta?.status ?? "unknown"),
    output: typeof bruta?.output === "string" ? bruta.output : "",
  };

  if (bruta?.corte !== undefined && bruta?.corte !== null) {
    fila.corte = String(bruta.corte);
  }
  return fila;
}

export function filasDe(payload: any): FilaComando[] {
  return comoArray(payload?.results).map(filaDe);
}

export function resumenDe(filas: FilaComando[]): ResumenComandos {
  let ok = 0;
  for (const fila of filas) if (fila.status === "ok") ok += 1;
  return { total: filas.length, ok, errors: filas.length - ok };
}

function resumenDePayload(payload: any, filas: FilaComando[]): ResumenComandos {
  const bruto = payload?.summary;
  if (bruto && typeof bruto === "object" && typeof bruto.total === "number") {
    return {
      total: bruto.total,
      ok: typeof bruto.ok === "number" ? bruto.ok : 0,
      errors: typeof bruto.errors === "number" ? bruto.errors : 0,
    };
  }
  return resumenDe(filas);
}

function diagnosticosDe(...payloads: any[]): Record<string, unknown> {
  const salida: Record<string, unknown> = {};
  for (const payload of payloads) {
    if (!payload || typeof payload !== "object") continue;
    for (const clave of DIAGNOSTICOS) {
      if (salida[clave] === undefined && payload[clave] !== undefined) {
        salida[clave] = payload[clave];
      }
    }
  }
  return salida;
}

function positivo(valor: unknown, porDefecto: number): number {
  return typeof valor === "number" && Number.isFinite(valor) && valor > 0
    ? Math.floor(valor)
    : porDefecto;
}

function textoDe(valor: unknown): string | undefined {
  if (typeof valor === "string" && valor.trim().length > 0) return valor;
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  return undefined;
}

function tipoDeDispositivo(bruto: any): string | number | null {
  const valor = bruto?.deviceType ?? bruto?.result?.deviceType;
  if (typeof valor === "number" && Number.isFinite(valor)) return valor;
  if (typeof valor === "string" && valor.trim().length > 0) return valor;
  return null;
}

function numeroDe(valor: unknown): number | undefined {
  return typeof valor === "number" && Number.isFinite(valor) ? valor : undefined;
}

export function intervaloDe(intento: number, pollMs = POLL_MS_POR_DEFECTO): number {
  const base = positivo(pollMs, POLL_MS_POR_DEFECTO);
  const pulso = Math.floor(Math.max(0, intento - 1) / RONDAS_POR_PULSO);
  const factor = Math.pow(2, pulso);
  return Math.min(base * factor, POLL_MS_TECHO);
}

function esperar(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mensajeDe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? "error desconocido");
}

interface TurnoConsola {

  tarea: () => Promise<unknown>;

  resolver: (valor: unknown) => void;

  rechazar: (error: unknown) => void;
  temporizador?: ReturnType<typeof setTimeout>;
}

interface ColaConsola {

  activo: boolean;
  cola: TurnoConsola[];
}

const colasConsola = new Map<string, ColaConsola>();

export class ConsolaOcupadaError extends Error {
  constructor(
    public readonly deviceName: string,
    public readonly esperaMs: number,
  ) {
    super(
      `La consola de '${deviceName}' sigue ocupada por otra operación del motor ` +
        `tras esperar ${Math.round(esperaMs / 100) / 10}s: no se cruza un comando ` +
        `nuevo con el lote en curso (sus salidas se mezclarían). Espera a que ` +
        `Packet Tracer termine y vuelve a intentarlo, o lee la consola con ` +
        `readDeviceConsole antes de repetir nada.`,
    );
    this.name = "ConsolaOcupadaError";
  }
}

function claveDeConsola(deviceName: string): string {
  const limpio = String(deviceName ?? "")
    .trim()
    .toLowerCase();
  return limpio.length > 0 ? limpio : "__sin_nombre__";
}

export function conBloqueoConsola<T>(
  deviceName: string,
  tarea: () => Promise<T>,
  esperaMs: number = ESPERA_BLOQUEO_CONSOLA_MS,
): Promise<T> {
  const clave = claveDeConsola(deviceName);
  let estado = colasConsola.get(clave);
  if (!estado) {
    estado = { activo: false, cola: [] };
    colasConsola.set(clave, estado);
  }

  return new Promise<T>((resolver, rechazar) => {
    const turno: TurnoConsola = {
      tarea: tarea as () => Promise<unknown>,
      resolver: resolver as (valor: unknown) => void,
      rechazar,
    };

    if (!estado.activo) {
      estado.activo = true;
      ejecutarTurnoConsola(clave, estado, turno);
      return;
    }

    const limite = positivo(esperaMs, ESPERA_BLOQUEO_CONSOLA_MS);
    turno.temporizador = setTimeout(() => {
      const indice = estado.cola.indexOf(turno);
      if (indice === -1) return;
      estado.cola.splice(indice, 1);
      rechazar(new ConsolaOcupadaError(deviceName, limite));
    }, limite);
    estado.cola.push(turno);
  });
}

function ejecutarTurnoConsola(
  clave: string,
  cola: ColaConsola,
  turno: TurnoConsola,
): void {
  Promise.resolve()
    .then(() => turno.tarea())
    .then(
      (valor) => {
        turno.resolver(valor);
        liberarTurnoConsola(clave, cola);
      },
      (error) => {
        turno.rechazar(error);
        liberarTurnoConsola(clave, cola);
      },
    );
}

function liberarTurnoConsola(clave: string, cola: ColaConsola): void {
  const siguiente = cola.cola.shift();
  if (siguiente) {
    if (siguiente.temporizador) clearTimeout(siguiente.temporizador);
    ejecutarTurnoConsola(clave, cola, siguiente);
    return;
  }
  cola.activo = false;
  colasConsola.delete(clave);
}

const RE_PROMPT_IOS = /^[A-Za-z0-9_.\-/()[\]]{1,64}[>#]$/;

function esPromptInteractivo(linea: string): boolean {
  if (/\[confirm\]\s*$/i.test(linea)) return true;
  if (/\[(?:yes\/no|y\/n)\]\s*:?\s*$/i.test(linea)) return true;
  if (/\(y\/n\)\s*\??\s*$/i.test(linea)) return true;
  if (/^(?:are you sure|do you want|proceed|continue|overwrite)\b.*\?\s*$/i.test(linea)) {
    return true;
  }
  return /\?\s*$/.test(linea) && /\[[^\]]*\]/.test(linea);
}

function ultimaLineaDe(texto: string): string {
  const lineas = String(texto ?? "")
    .split(/\r?\n/)
    .map((linea) => linea.trim())
    .filter((linea) => linea.length > 0);
  return lineas.length > 0 ? lineas[lineas.length - 1] : "";
}

export function promptInteractivoEn(texto: string): string | null {
  const ultima = ultimaLineaDe(texto);
  if (!ultima) return null;
  if (RE_PROMPT_IOS.test(ultima)) return null;
  return esPromptInteractivo(ultima) ? ultima : null;
}

export function estadoDePrompt(texto: string): EstadoConsola {
  const ultima = ultimaLineaDe(texto);
  if (!ultima) return "desconocido";
  if (/password:\s*$/i.test(ultima)) return "password";
  if (!RE_PROMPT_IOS.test(ultima)) {
    return esPromptInteractivo(ultima) ? "interactivo" : "desconocido";
  }
  if (/\(config[^)]*\)#/.test(ultima)) return "config";
  if (/#$/.test(ultima)) return "enable";
  return "user";
}

async function leerEstadoConsola(
  deviceName: string,
  opciones: OpcionesCiclo,
): Promise<EstadoConsola | null> {
  try {
    const bruto = desenvolver(
      await ciscoClient.callTool(
        "readDeviceConsole",
        { deviceName, lines: opciones.lineasConsola ?? LINEAS_CONSOLA_ESTADO },
        opciones.pollTimeoutMs
          ? { timeoutMs: opciones.pollTimeoutMs }
          : undefined,
      ),
    );
    if (!bruto || bruto.success === false) return null;
    if (typeof bruto.output !== "string" || bruto.output.trim().length === 0) {
      return null;
    }
    return estadoDePrompt(bruto.output);
  } catch (error) {
    Logger.warning({
      message:
        `[Consola] No se pudo leer el prompt de '${deviceName}' para confirmar el ` +
        `modo: ${mensajeDe(error)}. Se sigue sin transición explícita.`,
      data: { deviceName },
    });
    return null;
  }
}

function objetivoDeModo(mode: string | undefined): "enable" | "config" | null {
  if (mode === "global") return "config";
  if (mode === "enable") return "enable";
  return null;
}

function cumpleModo(estado: EstadoConsola, objetivo: "enable" | "config"): boolean {
  return estado === objetivo;
}

async function transitarModoConsola(
  deviceName: string,
  estado: EstadoConsola | null,
  objetivo: "enable" | "config",
  opciones: OpcionesCiclo,
): Promise<void> {
  const comandos: string[] = [];
  if (objetivo === "enable" && estado === "config") {
    comandos.push("end");
  } else {
    if (estado !== "enable" && estado !== "config") comandos.push("enable");
    if (objetivo === "config") comandos.push("configure terminal");
  }

  try {
    await ciscoClient.callTool(
      "runDeviceCommands",
      { deviceName, commands: comandos, options: { mode: "" } },
      opciones.fallbackTimeoutMs
        ? { timeoutMs: opciones.fallbackTimeoutMs }
        : undefined,
    );
  } catch (error) {
    Logger.warning({
      message:
        `[Consola] La transición de modo en '${deviceName}' (${comandos.join(" ; ")}) ` +
        `falló: ${mensajeDe(error)}. Se comprueba el prompt de todos modos.`,
      data: { deviceName, comandos },
    });
  }
}

export async function asegurarModoConsola(
  deviceName: string,
  mode: string | undefined,
  opciones: OpcionesCiclo = {},
): Promise<ModoConsola | undefined> {
  const objetivo = objetivoDeModo(mode);
  if (!objetivo) return undefined;

  const base: ModoConsola = {
    objetivo,
    antes: "",
    despues: "",
    confirmado: false,
    comprobado: false,
    intentos: 0,
    avisos: [],
  };

  let estado = await leerEstadoConsola(deviceName, opciones);
  if (estado === null) {
    return { ...base, avisos: ["prompt_no_legible"] };
  }
  base.antes = estado;
  base.despues = estado;
  base.comprobado = true;

  if (cumpleModo(estado, objetivo)) return { ...base, confirmado: true };
  if (estado === "interactivo") {
    return { ...base, avisos: ["prompt_pendiente"] };
  }
  if (estado === "password") {
    return { ...base, avisos: ["enable_con_password"] };
  }
  if (estado === "desconocido") {
    return { ...base, comprobado: false, avisos: ["prompt_no_reconocido"] };
  }

  while (base.intentos < MAX_INTENTOS_MODO) {
    base.intentos += 1;
    await transitarModoConsola(deviceName, estado, objetivo, opciones);
    await esperar(PAUSA_TRANSICION_MODO_MS);
    estado = await leerEstadoConsola(deviceName, opciones);
    if (estado === null) {
      base.avisos.push("prompt_no_legible");
      return { ...base, confirmado: false };
    }
    base.despues = estado;
    if (cumpleModo(estado, objetivo)) return { ...base, confirmado: true };
    if (estado === "interactivo") {
      base.avisos.push("prompt_pendiente");
      return { ...base, confirmado: false };
    }
    if (estado === "password") {
      base.avisos.push("enable_con_password");
      return { ...base, confirmado: false };
    }
  }

  base.avisos.push("modo_no_confirmado");
  return { ...base, confirmado: false };
}

async function responderPromptConsola(
  deviceName: string,
  opciones: OpcionesCiclo,
): Promise<boolean> {
  try {
    await ciscoClient.callTool(
      "runDeviceCommands",
      { deviceName, commands: [], options: {} },
      opciones.fallbackTimeoutMs
        ? { timeoutMs: opciones.fallbackTimeoutMs }
        : undefined,
    );
  } catch (error) {
    Logger.warning({
      message:
        `[Consola] No se pudo responder al prompt pendiente de '${deviceName}': ` +
        `${mensajeDe(error)}. Se comprueba la consola antes de seguir.`,
      data: { deviceName },
    });
  }
  const estado = await leerEstadoConsola(deviceName, opciones);
  return estado !== null && estado !== "interactivo" && estado !== "password";
}

const RE_INICIO_BLOQUE =
  /^(?:interface|line|router|vlan|ip\s+access-list|class-map|policy-map|route-map|key\s+chain|ip\s+dhcp\s+pool|crypto\s+pki|controller|object-group|ip\s+sla|zone\s+security|zone-pair)\b/i;

const RE_CIERRE_BLOQUE = /^(?:exit|end)\s*$/i;

function bloquesDeConfiguracion(lineas: string[]): string[][] {
  const bloques: string[][] = [];
  let bloque: string[] | null = null;

  for (const linea of lineas) {
    if (RE_INICIO_BLOQUE.test(linea)) {
      if (bloque) bloques.push(bloque);
      bloque = [linea];
      continue;
    }
    if (!bloque) {
      bloques.push([linea]);
      continue;
    }
    bloque.push(linea);
    if (RE_CIERRE_BLOQUE.test(linea)) {
      bloques.push(bloque);
      bloque = null;
    }
  }
  if (bloque) bloques.push(bloque);
  return bloques;
}

function partirBloque(bloque: string[], max: number): string[][] {
  const cabeza = bloque[0];
  const resto = bloque.slice(1);
  const tam = Math.max(1, max - 1);
  const partes: string[][] = [];
  for (let i = 0; i < resto.length; i += tam) {
    partes.push([cabeza, ...resto.slice(i, i + tam)]);
  }
  return partes.length > 0 ? partes : [bloque];
}

export function trocearComandos(
  commands: string[],
  maxComandos: number,
  configuracion = false,
): string[][] {
  const lineas = (Array.isArray(commands) ? commands : []).map((comando) =>
    String(comando ?? ""),
  );
  const max = Math.max(1, positivo(maxComandos, MAX_COMANDOS_POR_LOTE));
  if (lineas.length <= max) return [lineas];

  if (!configuracion) {
    const trozos: string[][] = [];
    for (let i = 0; i < lineas.length; i += max) {
      trozos.push(lineas.slice(i, i + max));
    }
    return trozos;
  }

  const salida: string[][] = [];
  let lote: string[] = [];
  const cerrar = () => {
    if (lote.length > 0) {
      salida.push(lote);
      lote = [];
    }
  };

  for (const bloque of bloquesDeConfiguracion(lineas)) {
    if (bloque.length > max) {
      cerrar();
      salida.push(...partirBloque(bloque, max));
      continue;
    }
    if (lote.length > 0 && lote.length + bloque.length > max) cerrar();
    lote.push(...bloque);
  }
  cerrar();
  return salida;
}

export function esperaAdaptativaEntreLotes(
  duracionLoteMs: number,
  comandosLote: number,
  pollMs = POLL_MS_POR_DEFECTO,
): number {
  const base = positivo(pollMs, POLL_MS_POR_DEFECTO);
  const porComando =
    comandosLote > 0 ? Math.max(0, duracionLoteMs) / comandosLote : base;
  const espera = Math.round(base + porComando / 2);
  return Math.min(Math.max(base, espera), ESPERA_ENTRE_LOTES_TECHO_MS);
}

interface RondaSondeo {

  done: boolean;

  cerrado: boolean;

  sinSoporte: boolean;
  payload: any;
}

async function sondear(
  pendienteId: string,
  deviceName: string,
  esperarMs: number,
  opciones: OpcionesCiclo,
): Promise<RondaSondeo> {
  try {
    const bruto = desenvolver(
      await ciscoClient.callTool(
        "pollCommandResult",
        {
          pendienteId,

          deviceName,
          options: { esperarMs },
        },
        opciones.pollTimeoutMs
          ? { timeoutMs: opciones.pollTimeoutMs }
          : undefined,
      ),
    );

    if (!bruto || typeof bruto !== "object") {
      return { done: false, cerrado: false, sinSoporte: false, payload: bruto };
    }
    if (bruto.success === false || bruto.error) {
      return {
        done: false,
        cerrado: true,
        sinSoporte: SIN_SOPORTE.test(String(bruto.error ?? "")),
        payload: bruto,
      };
    }
    return {
      done: bruto.done === true,
      cerrado: false,
      sinSoporte: false,
      payload: bruto,
    };
  } catch (error) {
    Logger.warning({
      message:
        `[Consola] pollCommandResult('${pendienteId}') falló en '${deviceName}': ` +
        `${mensajeDe(error)}. El comando puede seguir ejecutándose en Packet ` +
        `Tracer; se sigue sondeando hasta agotar el presupuesto.`,
      data: { deviceName, pendienteId, esperarMs },
    });
    return { done: false, cerrado: false, sinSoporte: false, payload: null };
  }
}

function vacio(deviceName: string): ResultadoCiclo {
  return {
    results: [],
    fuente: "sincrono",
    pendienteMs: 0,
    intentos: 0,
    timedOut: false,
    deviceName,
    deviceType: null,
    resumen: { total: 0, ok: 0, errors: 0 },
    reintentado: false,
    diagnostico: {},
  };
}

interface EstadoReintento {
  reintentado: boolean;
  motivoReintento?: string;
  comandoConsumido?: boolean;
  bloqueoResuelto?: string;
  bloqueoAgotado?: boolean;
}

function estadoReintentoDe(estado: EstadoReintento): Partial<ResultadoCiclo> {
  const salida: Partial<ResultadoCiclo> = { reintentado: estado.reintentado };
  if (estado.motivoReintento) salida.motivoReintento = estado.motivoReintento;
  if (estado.comandoConsumido) salida.comandoConsumido = true;
  if (estado.bloqueoResuelto) salida.bloqueoResuelto = estado.bloqueoResuelto;
  if (estado.bloqueoAgotado) salida.bloqueoAgotado = true;
  return salida;
}

function resultadoDeSalida(
  deviceName: string,
  payload: any,
  intentos: number,
  pendienteMs: number,
  deviceType: string | number | null,
  respaldo: string | undefined,
  estado: EstadoReintento,
): ResultadoCiclo {
  const filas = filasDe(payload);
  const bloqueo = bloqueoDe(payload);
  return {
    ...vacio(deviceName),
    results: filas,
    fuente: payload?.fuente === "commandEnded" ? "commandEnded" : "buffer",
    pendienteMs: numeroDe(payload?.pendienteMs) ?? pendienteMs,
    intentos,
    resumen: resumenDe(filas),
    deviceType,
    respaldo,

    diagnostico: diagnosticosDe(payload),
    ...estadoReintentoDe({
      ...estado,
      comandoConsumido: estado.comandoConsumido || bloqueo.consumido,
      bloqueoResuelto: estado.bloqueoResuelto ?? bloqueo.resuelto,
    }),
  };
}

async function respaldoSincrono(
  deviceName: string,
  commands: string[],
  options: Record<string, unknown>,
  opciones: OpcionesCiclo,
  motivo: string,
): Promise<ResultadoCiclo> {
  const bruto = desenvolver(
    await ciscoClient.callTool(
      "runDeviceCommands",
      { deviceName, commands, options },
      opciones.fallbackTimeoutMs
        ? { timeoutMs: opciones.fallbackTimeoutMs }
        : undefined,
    ),
  );

  const filas = filasDe(bruto);
  const salida: ResultadoCiclo = {
    ...vacio(deviceName),
    results: filas,
    fuente: "sincrono",
    resumen: resumenDePayload(bruto, filas),
    deviceType: tipoDeDispositivo(bruto),
    respaldo: motivo,
    diagnostico: diagnosticosDe(bruto),
  };

  if (bruto?.success === false || bruto?.error) {
    salida.fallo = String(bruto?.error ?? "runDeviceCommands falló en Packet Tracer.");
  }
  return salida;
}

async function respaldoConsola(
  deviceName: string,
  commands: string[],
  opciones: OpcionesCiclo,
  motivo: string,
  acumulado: Partial<ResultadoCiclo> = {},
): Promise<ResultadoCiclo> {
  const lineas = opciones.lineasConsola ?? LINEAS_CONSOLA_RESPALDO;
  const bruto = desenvolver(
    await ciscoClient.callTool(
      "readDeviceConsole",
      { deviceName, lines: lineas },
      opciones.pollTimeoutMs ? { timeoutMs: opciones.pollTimeoutMs } : undefined,
    ),
  );

  const texto = typeof bruto?.output === "string" ? bruto.output.trim() : "";
  const filas: FilaComando[] = texto
    ? [
        {
          command: commands.length ? commands.join(" ; ") : "(consola)",
          status: "unknown",
          output: texto,
        },
      ]
    : [];

  return {
    ...vacio(deviceName),
    ...acumulado,
    results: filas,
    fuente: "buffer",
    resumen: resumenDe(filas),
    respaldo: motivo,
    diagnostico: diagnosticosDe(bruto),
    fallo:
      filas.length === 0
        ? String(
            bruto?.error ??
              `Packet Tracer no devolvió salida para '${deviceName}' con el ciclo de evento (${motivo}).`,
          )
        : undefined,
  };
}

async function ejecutarLoteConEvento(
  deviceName: string,
  commands: string[],
  opciones: OpcionesCiclo = {},
): Promise<ResultadoCiclo> {
  const pollMs = positivo(opciones.pollMs, POLL_MS_POR_DEFECTO);
  const budgetMs = positivo(opciones.budgetMs, BUDGET_MS_POR_DEFECTO);
  const options: Record<string, unknown> = opciones.mode ? { mode: opciones.mode } : {};

  const intentosPosibles =
    opciones.reintentable === true ? MAX_LANZAMIENTOS : 1;
  const presupuestoMs = presupuestoPorIntento(budgetMs, intentosPosibles);

  let intentosTotales = 0;

  const estado: EstadoReintento = { reintentado: false };
  let lanzamiento = 0;

  while (true) {
    const esReintento = lanzamiento > 0;
    lanzamiento += 1;

    const t0 = Date.now();

    const lanzado = desenvolver(
      await ciscoClient.callTool(
        "runCommandAsync",
        { deviceName, commands, options },
        opciones.timeoutMs ? { timeoutMs: opciones.timeoutMs } : undefined,
      ),
    );

    const pendienteId = textoDe(lanzado?.pendienteId);
    if (lanzado?.success === false || !pendienteId) {
      const motivo =
        lanzado?.success === false
          ? `runCommandAsync falló: ${String(lanzado?.error ?? "error sin detalle")}`
          : "la extensión no devolvió pendienteId (extensión antigua)";
      Logger.warning({
        message: `[Consola] Sin ciclo de evento para '${deviceName}' (${motivo}); se usa runDeviceCommands.`,
        data: { deviceName, commands: commands.length, esReintento },
      });
      if (!esReintento) {
        return respaldoSincrono(deviceName, commands, options, opciones, motivo);
      }

      return respaldoConsola(deviceName, commands, opciones, `reintento sin ciclo: ${motivo}`, {
        ...estadoReintentoDe(estado),
        intentos: intentosTotales,
      });
    }

    const pendiente = (): number =>
      Math.max(0, Date.now() - (numeroDe(lanzado?.t0) ?? t0));

    if (lanzado.eventoRegistrado === false) {
      const ronda = await sondear(
        pendienteId,
        deviceName,
        ESPERAR_SIN_EVENTO_MS,
        opciones,
      );
      intentosTotales += 1;
      if (ronda.done) {
        return resultadoDeSalida(
          deviceName,
          ronda.payload,
          intentosTotales,
          pendiente(),
          tipoDeDispositivo(lanzado),
          "eventoRegistrado=false",
          estado,
        );
      }
      Logger.warning({
        message:
          `[Consola] '${deviceName}' no registró el evento commandEnded; se vuelve ` +
          `a runDeviceCommands.`,
        data: { deviceName, pendienteId, esReintento },
      });
      if (!esReintento) {
        return respaldoSincrono(
          deviceName,
          commands,
          options,
          opciones,
          "eventoRegistrado=false",
        );
      }
      return respaldoConsola(deviceName, commands, opciones, "reintento sin evento commandEnded", {
        ...estadoReintentoDe(estado),
        intentos: intentosTotales,
      });
    }

    const limite = Date.now() + presupuestoMs;
    let intentos = 0;

    let reintentar = false;

    while (true) {
      const restante = limite - Date.now();
      if (restante <= 0) break;

      const intervalo = Math.min(intervaloDe(intentos + 1, pollMs), restante);
      const ronda = await sondear(
        pendienteId,
        deviceName,
        Math.min(intervalo, ESPERAR_MS_TECHO),
        opciones,
      );
      intentos += 1;
      intentosTotales += 1;

      if (ronda.done) {

        return resultadoDeSalida(
          deviceName,
          ronda.payload,
          intentosTotales,
          pendiente(),
          tipoDeDispositivo(lanzado),
          undefined,
          estado,
        );
      }

      if (ronda.sinSoporte) {
        if (esReintento) {
          return respaldoConsola(deviceName, commands, opciones, `reintento: pollCommandResult no disponible`, {
            ...estadoReintentoDe(estado),
            intentos: intentosTotales,
          });
        }
        return respaldoSincrono(
          deviceName,
          commands,
          options,
          opciones,
          `pollCommandResult no disponible: ${String(ronda.payload?.error ?? "")}`,
        );
      }

      if (ronda.cerrado) {
        const motivo = `pendiente cerrado: ${String(ronda.payload?.error ?? "desconocido")}`;
        Logger.warning({
          message: `[Consola] Pendiente '${pendienteId}' cerrado (${motivo}); se relee la consola de '${deviceName}'.`,
          data: { deviceName, pendienteId, esReintento },
        });
        return respaldoConsola(deviceName, commands, opciones, motivo, {
          ...estadoReintentoDe(estado),
          pendienteMs: pendiente(),
          intentos: intentosTotales,
        });
      }

      const bloqueo = bloqueoDe(ronda.payload);

      if (bloqueo.consumido) {
        Logger.warning({
          message:
            `[Consola] '${deviceName}': un prompt pendiente (${bloqueo.resuelto ?? "motivo desconocido"}) ` +
            `se ha comido el comando tecleado; NO llegó a ejecutarse.`,
          data: {
            deviceName,
            pendienteId,
            bloqueoResuelto: bloqueo.resuelto ?? null,
            intentos,
            esReintento,
          },
        });

        if (esReintento) {
          return comandoConsumidoSinRepetir(
            deviceName,
            commands,
            opciones,
            bloqueo,
            {
              ...estado,
              motivoReintento:
                `${estado.motivoReintento ?? "el prompt pendiente consumió el comando"}; ` +
                `el reintento volvió a ser consumido y no se insiste`,
            },
            intentosTotales,
          );
        }
        if (opciones.reintentable !== true) {
          return comandoConsumidoSinRepetir(
            deviceName,
            commands,
            opciones,
            bloqueo,
            {
              ...estado,
              reintentado: false,
              motivoReintento:
                `el prompt pendiente (${bloqueo.resuelto ?? "motivo desconocido"}) consumió el ` +
                `comando tecleado y NO se ha repetido porque ` +
                `${opciones.nombreTool ? `la tool '${opciones.nombreTool}'` : "la tool"} no admite reintento`,
            },
            intentosTotales,
          );
        }

        await limpiarPendiente(pendienteId, deviceName, opciones);
        estado.reintentado = true;

        estado.comandoConsumido = true;
        estado.bloqueoResuelto = estado.bloqueoResuelto ?? bloqueo.resuelto;
        estado.motivoReintento =
          `el prompt pendiente (${bloqueo.resuelto ?? "motivo desconocido"}) consumió el comando tecleado; ` +
          `se relanza el lote una vez`;
        reintentar = true;
        break;
      }

      if (bloqueo.agotado) {
        Logger.warning({
          message:
            `[Consola] '${deviceName}': el resolutor de la extensión agotó sus acciones ` +
            `y el prompt pendiente no se deja pagar; el comando no se espera más.`,
          data: { deviceName, pendienteId, intentos, esReintento },
        });
        const releida = await respaldoConsola(
          deviceName,
          commands,
          opciones,
          "bloqueoAgotado",
          {
            ...estadoReintentoDe({
              ...estado,
              comandoConsumido: true,
              bloqueoAgotado: true,
            }),
            pendienteMs: pendiente(),
            intentos: intentosTotales,
          },
        );
        return releida.results.length > 0
          ? releida
          : {
              ...releida,
              fallo:
                `La consola de '${deviceName}' tiene un prompt pendiente que Packet ` +
                `Tracer no deja pagar y el comando NO llegó a ejecutarse.`,
            };
      }

      if (Date.now() >= limite) break;
      await esperar(intervalo);
    }

    if (reintentar) continue;

    Logger.warning({
      message:
        `[Consola] '${deviceName}': el comando no terminó en ${presupuestoMs} ms ` +
        `por intento (${intentosTotales} sondeo(s)${esReintento ? ", ya reintentado" : ""}). ` +
        `Puede seguir ejecutándose en Packet Tracer.`,
      data: {
        deviceName,
        pendienteId,
        intentos: intentosTotales,
        budgetMs: presupuestoMs,
        presupuestoTotal: budgetMs,
        esReintento,
      },
    });
    const acumulado: Partial<ResultadoCiclo> = {
      ...estadoReintentoDe(estado),
      fuente: "commandEnded",
      pendienteMs: pendiente(),
      intentos: intentosTotales,
      timedOut: true,
    };

    const releida = await respaldoConsola(
      deviceName,
      commands,
      opciones,
      "presupuesto agotado",
      acumulado,
    );
    if (releida.results.length > 0) {
      return { ...releida, fallo: undefined };
    }
    return {
      ...vacio(deviceName),
      ...acumulado,
      results: [],
      resumen: { total: 0, ok: 0, errors: 0 },
      respaldo: "presupuesto agotado",
      fallo:
        `El comando no terminó dentro del presupuesto de ${presupuestoMs} ms ` +
        `por intento y la consola de '${deviceName}' estaba vacía. En Packet ` +
        `Tracer puede seguir ejecutándose: NO lo repitas, espera y vuelve a leer ` +
        `la consola del equipo.`,
    };
  }
}

function falloDeModo(deviceName: string, modo: ModoConsola): ResultadoCiclo {
  const destino = modo.objetivo === "config" ? "el modo de configuración" : "el modo privilegiado";
  const detalle = modo.avisos.includes("enable_con_password")
    ? `'enable' pide contraseña y esta tool no la conoce: configúralo a mano en Packet Tracer o quita esa contraseña.`
    : modo.avisos.includes("prompt_pendiente")
      ? `hay un prompt interactivo pendiente en la consola: atiéndelo (Enter) y vuelve a intentarlo.`
      : `revisa la consola del equipo (readDeviceConsole) antes de volver a intentarlo.`;

  return {
    ...vacio(deviceName),
    lotes: 0,
    modo,
    diagnostico: { modo },
    fallo:
      `La consola de '${deviceName}' no quedó en ${destino} ` +
      `(antes: ${modo.antes || "desconocido"}; después: ${modo.despues || "desconocido"}; ` +
      `avisos: ${modo.avisos.join(", ") || "ninguno"}) y NO se envió ningún comando ` +
      `para no dejarlo a medias en modo usuario. ${detalle}`,
  };
}

function promptDeUltimaFila(resultado: ResultadoCiclo): string | undefined {
  const ultima = resultado.results[resultado.results.length - 1];
  return ultima ? (promptInteractivoEn(ultima.output) ?? undefined) : undefined;
}

function avisosDeModoExtension(valor: unknown): string[] {
  if (!valor || typeof valor !== "object") return [];
  const avisos = (valor as { avisos?: unknown }).avisos;
  return Array.isArray(avisos) ? avisos.map((aviso) => String(aviso)) : [];
}

function unirAvisos(propios: string[], nuevos: string[]): string[] {
  const salida = [...propios];
  for (const aviso of nuevos) {
    if (!salida.includes(aviso)) salida.push(aviso);
  }
  return salida;
}

function agregarLotes(
  deviceName: string,
  parciales: ResultadoCiclo[],
  lotes: number,
  modo: ModoConsola | undefined,
): ResultadoCiclo {
  const resultados: FilaComando[] = [];
  const diagnostico: Record<string, unknown> = {};
  let total = 0;
  let ok = 0;
  let pendienteMs = 0;
  let intentos = 0;
  let timedOut = false;
  let reintentado = false;
  let comandoConsumido = false;
  let bloqueoAgotado = false;
  let fuente: FuenteSalida = parciales[0]?.fuente ?? "sincrono";
  let deviceType: string | number | null = parciales[0]?.deviceType ?? null;
  let respaldo: string | undefined;
  let fallo: string | undefined;
  let motivoReintento: string | undefined;
  let bloqueoResuelto: string | undefined;
  let promptPendiente: string | undefined;

  for (const parcial of parciales) {
    resultados.push(...parcial.results);
    total += parcial.resumen.total;
    ok += parcial.resumen.ok;
    pendienteMs += parcial.pendienteMs;
    intentos += parcial.intentos;
    timedOut = timedOut || parcial.timedOut;
    reintentado = reintentado || parcial.reintentado;
    comandoConsumido = comandoConsumido || parcial.comandoConsumido === true;
    bloqueoAgotado = bloqueoAgotado || parcial.bloqueoAgotado === true;
    fuente = parcial.fuente;
    if (deviceType === null) deviceType = parcial.deviceType;
    respaldo = respaldo ?? parcial.respaldo;
    fallo = fallo ?? parcial.fallo;
    motivoReintento = motivoReintento ?? parcial.motivoReintento;
    bloqueoResuelto = bloqueoResuelto ?? parcial.bloqueoResuelto;
    promptPendiente = promptPendiente ?? parcial.promptPendiente;
    for (const clave of Object.keys(parcial.diagnostico)) {
      if (diagnostico[clave] === undefined) {
        diagnostico[clave] = parcial.diagnostico[clave];
      }
    }
  }

  if (modo) diagnostico.modo = modo;

  const salida: ResultadoCiclo = {
    results: resultados,
    fuente,
    pendienteMs,
    intentos,
    timedOut,
    deviceName,
    deviceType,
    resumen: { total, ok, errors: Math.max(0, total - ok) },
    reintentado,
    lotes,
    diagnostico,
  };
  if (fallo) salida.fallo = fallo;
  if (respaldo) salida.respaldo = respaldo;
  if (motivoReintento) salida.motivoReintento = motivoReintento;
  if (comandoConsumido) salida.comandoConsumido = true;
  if (bloqueoResuelto) salida.bloqueoResuelto = bloqueoResuelto;
  if (bloqueoAgotado) salida.bloqueoAgotado = true;
  if (modo) salida.modo = modo;
  if (promptPendiente) salida.promptPendiente = promptPendiente;
  return salida;
}

export async function ejecutarYEsperar(
  deviceName: string,
  commands: string[],
  opciones: OpcionesCiclo = {},
): Promise<ResultadoCiclo> {
  const objetivo = objetivoDeModo(opciones.mode);
  const maxPorLote = positivo(opciones.maxComandosPorLote, MAX_COMANDOS_POR_LOTE);
  const trozos = trocearComandos(commands, maxPorLote, objetivo === "config");
  const lotes = trozos.filter((trozo) =>
    trozo.some((comando) => String(comando ?? "").trim().length > 0),
  );

  if (lotes.length === 0) return { ...vacio(deviceName), lotes: 0 };

  const esperaBloqueoMs = positivo(
    opciones.esperaBloqueoMs,
    ESPERA_BLOQUEO_CONSOLA_MS,
  );

  return conBloqueoConsola(
    deviceName,
    async () => {
      const modo = opciones.mode
        ? await asegurarModoConsola(deviceName, opciones.mode, opciones)
        : undefined;

      if (modo && modo.comprobado && !modo.confirmado) {
        return falloDeModo(deviceName, modo);
      }

      const parciales: ResultadoCiclo[] = [];
      const pollMs = positivo(opciones.pollMs, POLL_MS_POR_DEFECTO);
      let modoActual = modo;

      for (let indice = 0; indice < lotes.length; indice += 1) {
        const inicio = Date.now();
        const parcial = await ejecutarLoteConEvento(deviceName, lotes[indice], opciones);

        const avisosExtension = avisosDeModoExtension(parcial.diagnostico.modo);
        if (modoActual && avisosExtension.length > 0) {
          modoActual = {
            ...modoActual,
            avisos: unirAvisos(modoActual.avisos, avisosExtension),
          };
        }

        parciales.push(
          modoActual
            ? {
                ...parcial,
                modo: modoActual,
                diagnostico: { ...parcial.diagnostico, modo: modoActual },
              }
            : parcial,
        );

        if (indice === lotes.length - 1) break;

        const pendiente = parcial.promptPendiente ?? promptDeUltimaFila(parcial);
        if (pendiente) {
          const resuelto = await responderPromptConsola(deviceName, opciones);
          if (!resuelto) {
            const agregado = agregarLotes(deviceName, parciales, lotes.length, modoActual);
            agregado.promptPendiente = pendiente;
            agregado.fallo =
              `La consola de '${deviceName}' quedó esperando una respuesta ` +
              `('${pendiente}') y no se pudo contestar con Enter: el siguiente trozo ` +
              `del lote se habría comido el prompt, así que NO se envió. ` +
              `Ya se aplicaron ${agregado.resumen.total} comando(s) (lote ${indice + 1} ` +
              `de ${lotes.length}). Atiende el prompt en Packet Tracer y vuelve a ` +
              `lanzar SÓLO los comandos que falten.`;
            return agregado;
          }
          Logger.info({
            message: `[Consola] '${deviceName}': prompt interactivo '${pendiente}' respondido con Enter entre trozos.`,
            data: { deviceName, lote: indice + 1, lotes: lotes.length },
          });
        }

        if (parcial.timedOut || parcial.fallo) {
          const agregado = agregarLotes(deviceName, parciales, lotes.length, modoActual);
          agregado.fallo =
            agregado.fallo ??
            `El lote se troceó en ${lotes.length} partes y la parte ${indice + 1} no ` +
              `terminó bien: NO se envían las ${lotes.length - indice - 1} restantes ` +
              `para no cruzarlas con una consola ocupada. Revisa la consola del equipo.`;
          return agregado;
        }

        await esperar(
          esperaAdaptativaEntreLotes(Date.now() - inicio, lotes[indice].length, pollMs),
        );
      }

      const agregado = agregarLotes(deviceName, parciales, lotes.length, modoActual);
      const ultimo = parciales[parciales.length - 1];
      const pendienteFinal = ultimo ? promptDeUltimaFila(ultimo) : undefined;
      if (pendienteFinal) agregado.promptPendiente = pendienteFinal;
      return agregado;
    },
    esperaBloqueoMs,
  );
}

async function comandoConsumidoSinRepetir(
  deviceName: string,
  commands: string[],
  opciones: OpcionesCiclo,
  bloqueo: BloqueoConsola,
  estado: EstadoReintento,
  intentos: number,
): Promise<ResultadoCiclo> {
  const tool = opciones.nombreTool ? `'${opciones.nombreTool}'` : "la tool";
  Logger.warning({
    message:
      `[Consola] '${deviceName}': el comando se consumió como respuesta a un prompt ` +
      `pendiente y NO se reintenta más. ${estado.motivoReintento ?? ""}`,
    data: { deviceName, intentos, bloqueoResuelto: bloqueo.resuelto ?? null },
  });

  const releida = await respaldoConsola(
    deviceName,
    commands,
    opciones,
    "comando consumido por un prompt pendiente",
    {
      ...estadoReintentoDe({
        ...estado,
        comandoConsumido: true,
        bloqueoResuelto: bloqueo.resuelto,
      }),
      intentos,
    },
  );

  return {
    ...releida,
    fallo:
      releida.results.length > 0
        ? releida.fallo
        : `El comando se consumió como respuesta a un prompt pendiente de ` +
          `'${deviceName}' (${bloqueo.resuelto ?? "motivo desconocido"}) y NO se ha ` +
          `repetido: no llegó a ejecutarse. Revisa la consola del equipo antes de ` +
          `volver a lanzarlo desde ${tool}.`,
  };
}

export async function limpiarPendiente(
  pendienteId: string,
  deviceName?: string,
  opciones: OpcionesCiclo = {},
): Promise<boolean> {
  try {
    const bruto = desenvolver(
      await ciscoClient.callTool(
        "pollCommandResult",
        {
          pendienteId,
          ...(deviceName ? { deviceName } : {}),
          options: { esperarMs: 0 },
        },
        opciones.pollTimeoutMs
          ? { timeoutMs: opciones.pollTimeoutMs }
          : undefined,
      ),
    );
    return bruto?.success === true;
  } catch (error) {
    Logger.warning({
      message: `[Consola] No se pudo limpiar el pendiente '${pendienteId}': ${mensajeDe(error)}`,
      data: { deviceName, pendienteId },
    });
    return false;
  }
}

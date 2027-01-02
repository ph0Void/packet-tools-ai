import { create } from "zustand";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import {
  deployLab,
  destroyLab,
  getCapabilities,
  getLab,
  getLogs,
  labLifecycle,
  listLabs,
  nodeAction as nodeActionRequest,
  nodeExec,
  saveLab,
  saveNodeConfig,
  getStatus,
  syncInventory,
  updatePositions,
  type Capabilities,
  type LabLifecycleAction,
  type LabLogLine,
  type LabOperation,
  type LabRuntimeStatus,
  type LabSummary,
  type NodeLifecycleAction,
  type ParsedTopology,
  type TopologyIssue,
} from "@/service/client/ContainerlabService";
import {
  aplicarPosicionesAYaml,
  buildNodesAndEdges,
  estadoLab,
  parseTopology,
  parsearConRespaldo,
  topologyVacia,
  type CanvasEdge,
  type CanvasNode,
} from "@/component/containerlab/topology";
import {
  agregarEnlace,
  agregarNodo,
  eliminarEnlace,
  eliminarNodo,
  EdicionError,
  type AgregarEnlaceInput,
  type AgregarNodoInput,
  type ResultadoEdicion,
} from "@/component/containerlab/edicion";
import {
  estadoDesdeDatos,
  finalizarEnvioPosiciones,
  fusionarLogs,
  iniciarEnvioPosiciones,
  normalizarLabDetail,
  normalizarLineaLog,
  normalizarResumenLab,
  normalizarRuntimeStatus,
  operacionTerminada,
  respuestaVigente,
} from "@/component/containerlab/contract";

export interface TerminalEvento {
  seq: number;
  tipo: "ready" | "data" | "exit" | "error" | "disconnected";
  data?: string;
  mensaje?: string;
  codigo?: number | null;
  at: number;
}

export interface TerminalSession {
  sessionId: string;
  lab: string;
  node: string;
  command?: string;
  estado: "opening" | "ready" | "exited" | "error" | "disconnected";
  error?: string;
  createdAt: number;
  eventos: TerminalEvento[];
}

const ACTIVE_KEY = "pt-containerlab-active";
const MAX_EVENTOS_TERMINAL = 400;

let temporizadorParseo: ReturnType<typeof setTimeout> | null = null;
let temporizadorPosiciones: ReturnType<typeof setTimeout> | null = null;
let posicionesPendientes: Record<string, { x: number; y: number }> = {};
let posicionesEnVuelo: Record<string, { x: number; y: number }> = {};
let labPosiciones: string | null = null;
let mensajePosiciones = "";
let generacionLab = 0;
let contadorEventos = 0;

function limpiarTemporizadores(): void {
  if (temporizadorParseo) clearTimeout(temporizadorParseo);
  if (temporizadorPosiciones) clearTimeout(temporizadorPosiciones);
  temporizadorParseo = null;
  temporizadorPosiciones = null;
  posicionesPendientes = {};
  posicionesEnVuelo = {};
  labPosiciones = null;
  mensajePosiciones = "";
}

function leerLabActiva(): string | null {
  try {
    return window.sessionStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

function guardarLabActiva(nombre: string): void {
  try {
    window.sessionStorage.setItem(ACTIVE_KEY, nombre);
  } catch {
    // almacenamiento de sesión no disponible
  }
}

function mensajeError(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "No se pudo completar la operación.";
}

function resultadoError(error: unknown): ResultadoEdicion {
  return error instanceof EdicionError
    ? { ok: false, code: error.code, message: error.message }
    : { ok: false, message: mensajeError(error) };
}

interface Vista {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

function vistaDesde(
  topologia: ParsedTopology,
  runtime: LabRuntimeStatus | null,
  estado: string | null,
): Vista {
  const vista = buildNodesAndEdges(topologia, runtime, estado);
  const posiciones = { ...posicionesEnVuelo, ...posicionesPendientes };
  if (Object.keys(posiciones).length === 0) return vista;
  return {
    ...vista,
    nodes: vista.nodes.map((nodo) =>
      posiciones[nodo.id]
        ? { ...nodo, position: { ...posiciones[nodo.id] } }
        : nodo,
    ),
  };
}

interface ContainerlabState {
  capabilities: Capabilities | null;
  capabilitiesLoading: boolean;
  labs: LabSummary[];
  labsLoading: boolean;
  activeLab: string | null;
  yaml: string;
  savedYaml: string;
  lastValidTopology: ParsedTopology;
  issues: TopologyIssue[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  selectedNodeId: string | null;
  selectedLinkId: string | null;
  runtime: LabRuntimeStatus | null;
  socketStatus: string | null;
  operation: LabOperation | null;
  logs: LabLogLine[];
  isDirty: boolean;
  needsRedeploy: boolean;
  busy: string | null;
  error: string | null;
  terminalSessions: TerminalSession[];

  loadInitial: (preferido?: string) => Promise<void>;
  refreshLabs: () => Promise<void>;
  refreshCapabilities: () => Promise<void>;
  openLab: (nombre: string) => Promise<void>;
  closeLab: () => Promise<void>;
  setYaml: (valor: string) => void;
  addNode: (entrada: AgregarNodoInput, mensajeOk?: string) => ResultadoEdicion;
  addLink: (entrada: AgregarEnlaceInput, mensajeOk?: string) => ResultadoEdicion;
  removeNode: (nombre: string, mensajeOk?: string) => ResultadoEdicion;
  removeLink: (indice: number, mensajeOk?: string) => ResultadoEdicion;
  save: (mensajeOk?: string) => Promise<void>;
  deploy: (opciones?: { reconfigure?: boolean; wait?: boolean }, mensajeOk?: string) => Promise<void>;
  destroy: (
    opciones?: { cleanup?: boolean; deleteFile?: boolean; wait?: boolean },
    mensajeOk?: string,
  ) => Promise<void>;
  lifecycle: (accion: LabLifecycleAction, mensajeOk?: string) => Promise<void>;
  nodeAction: (nodo: string, accion: NodeLifecycleAction, mensajeOk?: string) => Promise<void>;
  saveConfig: (nodo: string, mensajeOk?: string) => Promise<void>;
  nodeExecCommand: (nodo: string, command: string) => Promise<string>;
  updateNodePosition: (nodo: string, x: number, y: number, mensajeOk?: string) => void;
  flushPositions: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  loadLogs: (tail?: number) => Promise<void>;
  applySocketStatus: (lab: string, status: unknown) => void;
  applySocketLog: (lab: string, line: unknown) => void;
  applyOperation: (lab: string, operation: unknown) => void;
  clearLogs: () => void;
  setSelectedNodeId: (id: string | null) => void;
  setSelectedLinkId: (id: string | null) => void;
  syncInventory: (mensajeOk?: string) => Promise<void>;
  addTerminalSession: (sesion: Omit<TerminalSession, "eventos">) => void;
  terminalReady: (sessionId: string) => void;
  appendTerminalEvent: (sessionId: string, evento: Omit<TerminalEvento, "seq" | "at">) => void;
  terminalEnd: (
    sessionId: string,
    tipo: "exit" | "error",
    mensaje?: string,
    codigo?: number | null,
  ) => void;
  markTerminalsDisconnected: () => void;
  clearTerminalSessions: () => void;
  removeTerminalSession: (sessionId: string) => void;
}

export const useContainerlabStore = create<ContainerlabState>()((set, get) => ({
  capabilities: null,
  capabilitiesLoading: false,
  labs: [],
  labsLoading: false,
  activeLab: null,
  yaml: "",
  savedYaml: "",
  lastValidTopology: topologyVacia(),
  issues: [],
  nodes: [],
  edges: [],
  selectedNodeId: null,
  selectedLinkId: null,
  runtime: null,
  socketStatus: null,
  operation: null,
  logs: [],
  isDirty: false,
  needsRedeploy: false,
  busy: null,
  error: null,
  terminalSessions: [],

  loadInitial: async (preferido) => {
    set({ capabilitiesLoading: true, labsLoading: true, error: null });
    const [capacidades, laboratorios] = await Promise.allSettled([
      getCapabilities(),
      listLabs(),
    ]);
    const labs = (laboratorios.status === "fulfilled" ? laboratorios.value : []).map(
      normalizarResumenLab,
    );
    set({
      capabilities: capacidades.status === "fulfilled" ? capacidades.value : null,
      capabilitiesLoading: false,
      labs,
      labsLoading: false,
      error: laboratorios.status === "rejected" ? mensajeError(laboratorios.reason) : null,
    });
    if (laboratorios.status === "rejected") {
      notifyError(mensajeError(laboratorios.reason));
      return;
    }
    if (capacidades.status === "rejected") {
      notifyError(mensajeError(capacidades.reason));
    }
    const solicitado = preferido?.trim() || leerLabActiva();
    const nombre = labs.find((l) => l.name === solicitado)?.name ?? labs[0]?.name;
    if (nombre) await get().openLab(nombre);
  },

  refreshLabs: async () => {
    try {
      const lista = await listLabs();
      set({ labs: lista.map(normalizarResumenLab) });
    } catch (error) {
      notifyError(mensajeError(error));
    }
  },

  refreshCapabilities: async () => {
    set({ capabilitiesLoading: true });
    try {
      set({ capabilities: await getCapabilities() });
    } catch (error) {
      notifyError(mensajeError(error));
    } finally {
      set({ capabilitiesLoading: false });
    }
  },

  openLab: async (nombre) => {
    const generacion = ++generacionLab;
    if (labPosiciones && labPosiciones !== nombre) await get().flushPositions();
    if (generacion !== generacionLab) return;
    limpiarTemporizadores();
    set({ busy: "loading", error: null, selectedNodeId: null, selectedLinkId: null });
    try {
      const detalle = normalizarLabDetail(await getLab(nombre));
      if (generacion !== generacionLab) return;
      const topologia = detalle.topology ?? parseTopology(detalle.yaml ?? "");
      const runtime = detalle.status ?? null;
      const estado = estadoLab(detalle.lab as LabSummary, runtime);
      const vista = vistaDesde(topologia, runtime, estado);
      guardarLabActiva(nombre);
      set({
        activeLab: nombre,
        yaml: detalle.yaml ?? "",
        savedYaml: detalle.yaml ?? "",
        lastValidTopology: topologia,
        issues: topologia.issues ?? [],
        runtime,
        socketStatus: estado,
        operation: detalle.operation ?? null,
        logs: fusionarLogs([], Array.isArray(detalle.logs) ? detalle.logs : []),
        needsRedeploy: detalle.lab.needsRedeploy ?? false,
        isDirty: false,
        ...vista,
        busy: null,
      });
      await get().refreshLabs();
    } catch (error) {
      if (generacion !== generacionLab) return;
      set({ busy: null, error: mensajeError(error) });
      notifyError(mensajeError(error));
    }
  },

  closeLab: async () => {
    generacionLab += 1;
    if (labPosiciones) await get().flushPositions();
    limpiarTemporizadores();
    set({
      activeLab: null,
      yaml: "",
      savedYaml: "",
      lastValidTopology: topologyVacia(),
      issues: [],
      nodes: [],
      edges: [],
      selectedNodeId: null,
      selectedLinkId: null,
      runtime: null,
      socketStatus: null,
      operation: null,
      logs: [],
      isDirty: false,
      needsRedeploy: false,
      terminalSessions: [],
    });
    try {
      window.sessionStorage.removeItem(ACTIVE_KEY);
    } catch {
      // almacenamiento de sesión no disponible
    }
  },

  setYaml: (valor) => {
    set({ yaml: valor, isDirty: valor !== get().savedYaml });
    if (temporizadorParseo) clearTimeout(temporizadorParseo);
    temporizadorParseo = setTimeout(() => {
      temporizadorParseo = null;
      const actual = get();
      const analizado = parsearConRespaldo(valor, actual.lastValidTopology);
      if (!analizado.valido) {
        set({ issues: analizado.issues });
        return;
      }
      set({
        lastValidTopology: analizado.topology,
        issues: analizado.issues,
        ...vistaDesde(
          analizado.topology,
          actual.runtime,
          estadoLab(
            actual.labs.find((l) => l.name === actual.activeLab),
            actual.runtime,
          ),
        ),
      });
    }, 250);
  },

  addNode: (entrada, mensajeOk = "Nodo añadido al esquema.") => {
    if (!get().activeLab || get().busy !== null) {
      return {
        ok: false,
        code: "EDICION_BLOQUEADA",
        message: "No se puede editar el esquema ahora.",
      };
    }
    try {
      const { yaml } = agregarNodo(get().yaml, entrada);
      get().setYaml(yaml);
      toast.success(mensajeOk);
      return { ok: true };
    } catch (error) {
      return resultadoError(error);
    }
  },

  addLink: (entrada, mensajeOk = "Enlace añadido al esquema.") => {
    if (!get().activeLab || get().busy !== null) {
      return {
        ok: false,
        code: "EDICION_BLOQUEADA",
        message: "No se puede editar el esquema ahora.",
      };
    }
    try {
      const { yaml } = agregarEnlace(get().yaml, entrada);
      get().setYaml(yaml);
      toast.success(mensajeOk);
      return { ok: true };
    } catch (error) {
      return resultadoError(error);
    }
  },

  removeNode: (nombre, mensajeOk = "Nodo eliminado del esquema.") => {
    if (!get().activeLab || get().busy !== null) {
      return {
        ok: false,
        code: "EDICION_BLOQUEADA",
        message: "No se puede editar el esquema ahora.",
      };
    }
    try {
      get().setYaml(eliminarNodo(get().yaml, nombre));
      set({ selectedNodeId: null });
      toast.success(mensajeOk);
      return { ok: true };
    } catch (error) {
      return resultadoError(error);
    }
  },

  removeLink: (indice, mensajeOk = "Enlace eliminado del esquema.") => {
    if (!get().activeLab || get().busy !== null) {
      return {
        ok: false,
        code: "EDICION_BLOQUEADA",
        message: "No se puede editar el esquema ahora.",
      };
    }
    try {
      get().setYaml(eliminarEnlace(get().yaml, indice));
      set({ selectedLinkId: null });
      toast.success(mensajeOk);
      return { ok: true };
    } catch (error) {
      return resultadoError(error);
    }
  },

  save: async (mensajeOk) => {
    const laboratorio = get().activeLab;
    const enviado = get().yaml;
    if (!laboratorio) return;
    set({ busy: "save" });
    try {
      const resultado = await saveLab(laboratorio, enviado);
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      const guardado = resultado?.yaml ?? enviado;
      const actual = get();
      const sinCambios = actual.yaml === enviado;
      const topologia = sinCambios
        ? (resultado?.topology ?? parseTopology(guardado))
        : parseTopology(actual.yaml);
      set({
        yaml: sinCambios ? guardado : actual.yaml,
        savedYaml: guardado,
        isDirty: actual.yaml !== guardado,
        lastValidTopology: topologia,
        issues: topologia.issues ?? [],
        ...vistaDesde(
          topologia,
          actual.runtime,
          estadoLab(
            actual.labs.find((l) => l.name === laboratorio),
            actual.runtime,
          ),
        ),
        busy: null,
      });
      if (mensajeOk) toast.success(mensajeOk);
      await get().refreshLabs();
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null });
      notifyError(mensajeError(error));
    }
  },

  deploy: async (opciones, mensajeOk) => {
    const laboratorio = get().activeLab;
    if (!laboratorio || get().isDirty || get().issues.some((i) => i.severity === "error")) return;
    set({ busy: "deploy", operation: { action: "deploy", status: "RUNNING" } });
    try {
      const resultado = await deployLab(laboratorio, opciones ?? {});
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ operation: resultado.operation ?? { action: "deploy", status: "SUCCEEDED" } });
      await get().refreshStatus();
      await get().loadLogs();
      await get().refreshLabs();
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null, needsRedeploy: false });
      if (mensajeOk) toast.success(mensajeOk);
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null, operation: null });
      notifyError(mensajeError(error));
    }
  },

  destroy: async (opciones, mensajeOk) => {
    const laboratorio = get().activeLab;
    if (!laboratorio) return;
    set({ busy: "destroy", operation: { action: "destroy", status: "RUNNING" } });
    try {
      const resultado = await destroyLab(laboratorio, opciones ?? {});
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ operation: resultado.operation ?? { action: "destroy", status: "SUCCEEDED" } });
      await get().loadLogs();
      await get().refreshLabs();
      if (!opciones?.deleteFile) {
        await get().refreshStatus();
      } else {
        await get().closeLab();
      }
      if (!respuestaVigente(get().activeLab, laboratorio) && !opciones?.deleteFile) return;
      set({ busy: null, needsRedeploy: false });
      if (mensajeOk) toast.success(mensajeOk);
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null, operation: null });
      notifyError(mensajeError(error));
    }
  },

  lifecycle: async (accion, mensajeOk) => {
    const laboratorio = get().activeLab;
    if (!laboratorio) return;
    set({ busy: accion });
    try {
      await labLifecycle(laboratorio, accion);
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      await get().refreshStatus();
      await get().loadLogs();
      await get().refreshLabs();
      set({ busy: null });
      if (mensajeOk) toast.success(mensajeOk);
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null });
      notifyError(mensajeError(error));
    }
  },

  nodeAction: async (nodo, accion, mensajeOk) => {
    const laboratorio = get().activeLab;
    if (!laboratorio) return;
    set({ busy: `${accion}:${nodo}` });
    try {
      await nodeActionRequest(laboratorio, nodo, accion);
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      await get().refreshStatus();
      set({ busy: null });
      if (mensajeOk) toast.success(mensajeOk);
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null });
      notifyError(mensajeError(error));
    }
  },

  saveConfig: async (nodo, mensajeOk) => {
    const laboratorio = get().activeLab;
    if (!laboratorio) return;
    set({ busy: `save:${nodo}` });
    try {
      await saveNodeConfig(laboratorio, nodo);
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null });
      if (mensajeOk) toast.success(mensajeOk);
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null });
      notifyError(mensajeError(error));
    }
  },

  nodeExecCommand: async (nodo, command) => {
    const laboratorio = get().activeLab;
    if (!laboratorio) throw new Error("No hay ningún laboratorio abierto.");
    const resultado = await nodeExec(laboratorio, nodo, command);
    const salida = resultado?.output ?? resultado?.stdout;
    return typeof salida === "string" ? salida : JSON.stringify(resultado ?? {});
  },

  updateNodePosition: (nodo, x, y, mensajeOk) => {
    const estado = get();
    if (!estado.activeLab) return;
    set({
      nodes: estado.nodes.map((n) =>
        n.id === nodo ? { ...n, position: { x, y } } : n,
      ),
    });
    labPosiciones = estado.activeLab;
    mensajePosiciones = mensajeOk ?? "";
    posicionesPendientes[nodo] = { x: Math.round(x), y: Math.round(y) };
    if (temporizadorPosiciones) clearTimeout(temporizadorPosiciones);
    temporizadorPosiciones = setTimeout(() => {
      temporizadorPosiciones = null;
      void get().flushPositions();
    }, 450);
  },

  flushPositions: async () => {
    if (temporizadorPosiciones) clearTimeout(temporizadorPosiciones);
    temporizadorPosiciones = null;
    const laboratorio = labPosiciones;
    const lote = iniciarEnvioPosiciones(posicionesPendientes, posicionesEnVuelo);
    const enviadas = lote.enviadas;
    const mensaje = mensajePosiciones;
    const enviado = get().yaml;
    labPosiciones = null;
    mensajePosiciones = "";
    posicionesPendientes = lote.pendientes;
    posicionesEnVuelo = lote.enVuelo;
    if (!laboratorio || Object.keys(enviadas).length === 0) return;
    try {
      const resultado = await updatePositions(laboratorio, enviadas, enviado);
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      const actual = get();
      const sinCambios = actual.yaml === enviado;
      const guardado = resultado.yaml ?? enviado;
      const yamlFinal = sinCambios ? guardado : aplicarPosicionesAYaml(actual.yaml, enviadas);
      const topologia = sinCambios
        ? (resultado.topology ?? parseTopology(guardado))
        : parseTopology(yamlFinal);
      const labResumen = actual.labs.find((l) => l.name === laboratorio);
      const estado = estadoDesdeDatos(labResumen, actual.runtime);
      const enMarcha = estado === "RUNNING" || estado === "PARTIAL";
      set({
        yaml: yamlFinal,
        savedYaml: guardado,
        isDirty: yamlFinal !== guardado,
        lastValidTopology: topologia,
        issues: topologia.issues ?? [],
        needsRedeploy: enMarcha || Boolean(actual.needsRedeploy),
        ...vistaDesde(topologia, actual.runtime, estado),
        labs: actual.labs.map((l) =>
          l.name === laboratorio && enMarcha ? { ...l, needsRedeploy: true } : l,
        ),
      });
      if (mensaje) toast.success(mensaje);
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      notifyError(mensajeError(error));
      await get().refreshLabs();
    } finally {
      posicionesEnVuelo = finalizarEnvioPosiciones(posicionesEnVuelo, enviadas);
    }
  },

  refreshStatus: async () => {
    const laboratorio = get().activeLab;
    if (!laboratorio) return;
    try {
      const status = normalizarRuntimeStatus(await getStatus(laboratorio));
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      const actual = get();
      set({
        runtime: status,
        socketStatus: status.state,
        ...vistaDesde(
          actual.lastValidTopology,
          status,
          estadoLab(
            actual.labs.find((l) => l.name === laboratorio),
            status,
          ),
        ),
      });
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      notifyError(mensajeError(error));
    }
  },

  loadLogs: async (tail = 300) => {
    const laboratorio = get().activeLab;
    if (!laboratorio) return;
    try {
      const lineas = await getLogs(laboratorio, tail);
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      const normalizadas = lineas.map(normalizarLineaLog);
      set((estado) => ({ logs: fusionarLogs(estado.logs, normalizadas) }));
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      notifyError(mensajeError(error));
    }
  },

  applySocketStatus: (lab, status) => {
    if (lab !== get().activeLab) return;
    if (typeof status === "string") {
      set((estado) => ({
        socketStatus: status.toUpperCase(),
        labs: estado.labs.map((l) =>
          l.name === lab
            ? { ...l, status: status.toUpperCase() as LabSummary["status"] }
            : l,
        ),
      }));
      return;
    }
    if (status && typeof status === "object") {
      const runtime = normalizarRuntimeStatus(status);
      set((estado) => ({
        runtime,
        socketStatus: runtime.state,
        ...vistaDesde(
          estado.lastValidTopology,
          runtime,
          estadoLab(
            estado.labs.find((l) => l.name === lab),
            runtime,
          ),
        ),
      }));
    }
  },

  applySocketLog: (lab, line) => {
    if (lab !== get().activeLab) return;
    const normalizada = normalizarLineaLog(line);
    set((estado) => ({
      logs: fusionarLogs(estado.logs, normalizada),
    }));
  },

  applyOperation: (lab, operationRaw) => {
    if (lab !== get().activeLab) return;
    const operation: LabOperation | null =
      operationRaw !== null && typeof operationRaw === "object"
        ? (operationRaw as LabOperation)
        : null;
    if (!operation) return;
    const terminada = operacionTerminada(operation);
    set({ operation, ...(terminada ? { busy: null } : {}) });
    if (terminada) {
      void get().refreshStatus();
      void get().loadLogs();
    }
  },

  clearLogs: () => set({ logs: [] }),

  setSelectedNodeId: (id) =>
    set({ selectedNodeId: id, selectedLinkId: null }),

  setSelectedLinkId: (id) =>
    set({ selectedLinkId: id, selectedNodeId: null }),

  syncInventory: async (mensajeOk) => {
    const laboratorio = get().activeLab;
    if (!laboratorio) return;
    set({ busy: "inventory" });
    try {
      await syncInventory(laboratorio);
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null });
      await get().refreshStatus();
      if (mensajeOk) toast.success(mensajeOk);
    } catch (error) {
      if (!respuestaVigente(get().activeLab, laboratorio)) return;
      set({ busy: null });
      notifyError(mensajeError(error));
    }
  },

  addTerminalSession: (sesion) =>
    set((estado) => ({
      terminalSessions: [...estado.terminalSessions, { ...sesion, eventos: [] }],
    })),

  terminalReady: (sessionId) => {
    const seq = ++contadorEventos;
    set((estado) => ({
      terminalSessions: estado.terminalSessions.map((s) =>
        s.sessionId === sessionId
          ? {
              ...s,
              estado: "ready" as const,
              eventos: [
                ...s.eventos.slice(-(MAX_EVENTOS_TERMINAL - 1)),
                { seq, tipo: "ready" as const, at: Date.now() },
              ],
            }
          : s,
      ),
    }));
  },

  appendTerminalEvent: (sessionId, evento) => {
    const seq = ++contadorEventos;
    set((estado) => ({
      terminalSessions: estado.terminalSessions.map((s) =>
        s.sessionId === sessionId
          ? {
              ...s,
              eventos: [
                ...s.eventos.slice(-(MAX_EVENTOS_TERMINAL - 1)),
                { ...evento, seq, at: Date.now() },
              ],
            }
          : s,
      ),
    }));
  },

  terminalEnd: (sessionId, tipo, mensaje, codigo) => {
    const seq = ++contadorEventos;
    set((estado) => ({
      terminalSessions: estado.terminalSessions.map((s) =>
        s.sessionId === sessionId
          ? {
              ...s,
              estado: tipo === "error" ? ("error" as const) : ("exited" as const),
              error: mensaje,
              eventos: [
                ...s.eventos,
                { seq, tipo, mensaje, codigo, at: Date.now() },
              ].slice(-MAX_EVENTOS_TERMINAL),
            }
          : s,
      ),
    }));
  },

  markTerminalsDisconnected: () =>
    set((estado) => ({
      terminalSessions: estado.terminalSessions.map((s) =>
        s.estado === "disconnected"
          ? s
          : {
              ...s,
              estado: "disconnected" as const,
              eventos: [
                ...s.eventos,
                {
                  seq: ++contadorEventos,
                  tipo: "disconnected" as const,
                  mensaje: "Conexión perdida",
                  at: Date.now(),
                },
              ].slice(-MAX_EVENTOS_TERMINAL),
            },
      ),
    })),

  clearTerminalSessions: () => set({ terminalSessions: [] }),

  removeTerminalSession: (sessionId) =>
    set((estado) => ({
      terminalSessions: estado.terminalSessions.filter((s) => s.sessionId !== sessionId),
    })),
}));

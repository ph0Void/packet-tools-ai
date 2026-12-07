/**
 * Contratos del módulo Containerlab.
 *
 * La verdad del runtime SIEMPRE sale de `containerlab inspect`: no hay tablas nuevas, ni
 * migraciones, ni un estado paralelo en SQLite. Los laboratorios son archivos `.clab.yml`
 * bajo `LABS_ROOT` (local/WSL) o `CONTAINERLAB_SSH_LABS_ROOT` (SSH).
 */

export type ContainerlabMode = "auto" | "local" | "wsl" | "ssh";

export type ContainerlabErrorCode =
  | "DISABLED"
  | "NOT_AVAILABLE"
  | "INVALID"
  | "INVALID_YAML"
  | "INVALID_TOPOLOGY"
  | "INVALID_NAME"
  | "NOT_FOUND"
  | "CONFLICT"
  | "TIMEOUT"
  | "UNSUPPORTED"
  | "TERMINAL"
  | "EXEC_BLOQUEADO"
  | "RUNNER";

const STATUS_BY_CODE: Record<ContainerlabErrorCode, number> = {
  DISABLED: 503,
  NOT_AVAILABLE: 503,
  INVALID: 400,
  INVALID_YAML: 400,
  INVALID_TOPOLOGY: 400,
  INVALID_NAME: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TIMEOUT: 504,
  UNSUPPORTED: 400,
  TERMINAL: 400,
  EXEC_BLOQUEADO: 403,
  RUNNER: 502,
};

export class ContainerlabError extends Error {
  readonly code: ContainerlabErrorCode;
  readonly statusCode: number;
  readonly detail: string | null;

  constructor(
    code: ContainerlabErrorCode,
    message: string,
    detail: string | null = null,
  ) {
    super(message);
    this.name = "ContainerlabError";
    this.code = code;
    this.statusCode = STATUS_BY_CODE[code];
    this.detail = detail;
  }
}

export function mensajeDeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? "error desconocido");
}

export type TopologyIssueSeverity = "error" | "warning";

export interface TopologyIssue {
  severity: TopologyIssueSeverity;
  message: string;
  line: number | null;
  column: number | null;
}

export interface ClabPosition {
  x: number;
  y: number;
}

export interface ClabNode {
  id: string;
  name: string;
  kind: string | null;
  image: string | null;
  type: string | null;
  group: string | null;
  startupConfig: string | null;
  level: number;
  position: ClabPosition | null;
  labels: Record<string, string>;
  icon: string | null;
  graphGroup: string | null;
}

export interface ClabEndpoint {
  node: string;
  interface: string | null;
  iface: string | null;
  mac: string | null;
  ipv4: string | null;
  ipv6: string | null;
}

export interface ClabLink {
  id: string;
  index: number;
  endpoints: ClabEndpoint[];
  type: string | null;
  mtu: number | null;
  label: string | null;
  hostInterface: string | null;
}

export interface ParsedTopology {
  name: string;
  prefix: string | null;
  groups: string[];
  nodes: ClabNode[];
  links: ClabLink[];
  issues: TopologyIssue[];
}

export type RuntimeNodeState =
  | "running"
  | "stopped"
  | "starting"
  | "paused"
  | "destroying"
  | "unknown";

export type RuntimeNodeHealth = "healthy" | "unhealthy" | "starting" | "unknown";

export interface RuntimeInterface {
  name: string;
  alias: string | null;
  mac: string | null;
  mtu: number | null;
  state: string | null;
  ipv4: string | null;
  ipv6: string | null;
  netem: Record<string, string> | null;
}

export interface RuntimeNode {
  name: string;
  container: string;
  containerName: string;
  containerId: string | null;
  state: RuntimeNodeState;
  health: RuntimeNodeHealth;
  image: string | null;
  kind: string | null;
  ipv4: string | null;
  ipv4Prefix: string | null;
  ipv6: string | null;
  ipv6Prefix: string | null;
  interfaces: RuntimeInterface[];
}

export type LabRuntimeState = "running" | "partial" | "stopped" | "deploying" | "destroying" | "unknown";

export interface LabRuntimeStatus {
  lab: string;
  deployed: boolean;
  state: LabRuntimeState;
  nodes: RuntimeNode[];
  updatedAt: string;
  inspectAt: string;
  error: string | null;
}

export type LabStatus =
  | "UNDEFINED"
  | "DEPLOYING"
  | "RUNNING"
  | "PARTIAL"
  | "STOPPED"
  | "DESTROYING"
  | "ERROR";

export interface LabSummary {
  name: string;
  file: string;
  status: LabStatus;
  kindCounts: Record<string, number>;
  nodeCount: number;
  linkCount: number;
  deployed: boolean;
  runningNodes: number;
  totalNodes: number;
  updatedAt: string | null;
  needsRedeploy: boolean;
  issues: { errors: number; warnings: number };
  error: string | null;
}

export interface LabDetail {
  name: string;
  file: string;
  lab: LabSummary;
  yaml: string;
  topology: ParsedTopology;
  status: LabRuntimeStatus;
  operation: OperationState | null;
  logs: LogLine[];
  needsRedeploy: boolean;
}

export type LogStream = "stdout" | "stderr" | "system";

export interface LogLine {
  id: string;
  ts: string;
  at: string;
  line: string;
  text: string;
  stream: LogStream;
}

export type OperationAction =
  | "deploy"
  | "destroy"
  | "start"
  | "stop"
  | "restart"
  | "node"
  | "save"
  | "inventory";

export type OperationStatus = "pending" | "running" | "succeeded" | "failed";

export interface OperationState {
  lab: string;
  action: OperationAction;
  status: OperationStatus;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  lines: LogLine[];
}

export type NodeAction = "start" | "stop" | "restart" | "pause" | "unpause";

export type LifecycleAction = "start" | "stop" | "restart";

export interface TerminalOpenInput {
  lab: string;
  node: string;
  command?: string;
  cols?: number;
  rows?: number;
}

export interface WslCapabilities {
  distros: string[];
  selected: string | null;
}

export interface DockerCapabilities {
  available: boolean;
  version: string | null;
  error: string | null;
}

export interface ContainerlabBinaryCapabilities {
  available: boolean;
  version: string | null;
  path: string | null;
  error: string | null;
}

export interface LabsRootCapabilities {
  path: string;
  exists: boolean;
  writable: boolean;
  error: string | null;
}

export interface ContainerlabCapabilities {
  enabled: boolean;
  mode: string;
  platform: string;
  wsl: WslCapabilities;
  docker: DockerCapabilities;
  containerlab: ContainerlabBinaryCapabilities;
  labsRoot: LabsRootCapabilities;
  requirements: string[];
}

export interface KindInfo {
  id: string;
  label: string;
  family: string;
  icon: string;
  color: string;
  defaultImage: string;
  consoleCommand: string;
  description: string;
}

export interface TopologyTemplateInfo {
  id: "blank" | "frr-pair" | "linux-pair" | "spine-leaf";
  label: string;
  description: string;
}

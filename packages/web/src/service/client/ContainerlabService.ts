export type LabStatus =
  | "UNDEFINED"
  | "DEPLOYING"
  | "RUNNING"
  | "PARTIAL"
  | "STOPPED"
  | "DESTROYING"
  | "ERROR";

export type NodeLifecycleAction =
  | "start"
  | "stop"
  | "restart"
  | "pause"
  | "unpause";

export type LabLifecycleAction = "start" | "stop" | "restart";

export interface LabOperation {
  id?: string;
  lab?: string;
  action?: string;
  type?: string;
  status?: string;
  state?: string;
  message?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  [key: string]: unknown;
}

export interface LabSummary {
  name: string;
  file: string;
  nodeCount: number;
  linkCount: number;
  status: LabStatus;
  runningNodes: number;
  totalNodes: number;
  needsRedeploy: boolean;
  updatedAt?: string | null;
  kindCounts?: Record<string, number>;
  operation?: LabOperation | null;
  deployed?: boolean;
  [key: string]: unknown;
}

export interface TopologyNode {
  id: string;
  name: string;
  kind: string;
  image?: string | null;
  group?: string | null;
  type?: string | null;
  position: { x: number; y: number } | null;
  labels: Record<string, string>;
  mgmtIpv4?: string | null;
  mgmtIpv6?: string | null;
  startupConfig?: string | null;
}

export interface LinkEndpoint {
  node: string;
  iface: string;
  ipv4?: string | null;
  ipv6?: string | null;
}

export interface TopologyLink {
  id: string;
  index: number;
  type?: string | null;
  endpoints: LinkEndpoint[];
  hostInterface?: string | null;
  label?: string | null;
}

export interface TopologyIssue {
  severity: "error" | "warning";
  message: string;
  line?: number;
  column?: number;
}

export interface ParsedTopology {
  name: string;
  prefix?: string | null;
  nodes: TopologyNode[];
  links: TopologyLink[];
  groups: string[];
  issues: TopologyIssue[];
}

export interface RuntimeInterface {
  name: string;
  interface?: string;
  state: string;
  alias?: string | null;
  mac?: string | null;
  mtu?: number | null;
  netem?: Record<string, unknown> | null;
}

export interface RuntimeNode {
  name: string;
  containerName?: string | null;
  container?: string | null;
  containerId?: string | null;
  image?: string | null;
  kind?: string | null;
  state: string;
  status: string;
  health?: string | null;
  ipv4?: string | null;
  ipv6?: string | null;
  owner?: string | null;
  interfaces: RuntimeInterface[];
}

export interface LabRuntimeStatus {
  lab: string;
  deployed: boolean;
  state: string;
  nodes: RuntimeNode[];
  inspectAt?: string | null;
  inspect_at?: string | null;
  error?: string | null;
}

export interface LabLogLine {
  id: string;
  at: string;
  stream: string;
  text: string;
  ts?: string;
  line?: string;
  level?: string;
}

export interface LabDetail {
  lab: LabSummary;
  yaml: string;
  topology: ParsedTopology;
  status: LabRuntimeStatus | null;
  logs: LabLogLine[];
  operation: LabOperation | null;
  [key: string]: unknown;
}

export interface CapabilityRequirement {
  name: string;
  available: boolean;
  command?: string;
  detail?: string;
}

export interface Capabilities {
  enabled?: boolean;
  available?: boolean;
  mode?: string | null;
  platform?: string | null;
  version?: string | null;
  containerlabVersion?: string | null;
  dockerVersion?: string | null;
  labsRoot?: string | { path?: string | null; exists?: boolean; writable?: boolean; error?: string | null } | null;
  wsl?: { distros?: string[]; selected?: string | null };
  docker?: { available?: boolean; version?: string | null; error?: string | null };
  containerlab?: { available?: boolean; version?: string | null; path?: string | null; error?: string | null };
  requirements?: unknown[];
  message?: string | null;
  [key: string]: unknown;
}

export interface KindInfo {
  name: string;
  label?: string | null;
  [key: string]: unknown;
}

export interface TemplateInfo {
  id: string;
  name: string;
  description?: string | null;
  [key: string]: unknown;
}

export interface ImageInfo {
  name: string;
  [key: string]: unknown;
}

export interface Impairment {
  node: string;
  interface: string;
  alias?: string | null;
  delay?: number | null;
  jitter?: number | null;
  loss?: number | null;
  rate?: number | null;
  corruption?: number | null;
  [key: string]: unknown;
}

export interface PositionsResult {
  yaml: string;
  topology: ParsedTopology;
}

export interface CreateLabResult {
  lab: LabSummary;
  yaml: string;
  topology: ParsedTopology;
}

export interface OperationResult {
  operation: LabOperation;
}

export interface SaveResult {
  yaml?: string;
  topology?: ParsedTopology;
  lab?: LabSummary;
}

export interface Impargs {
  node: string;
  interface: string;
  delay?: number;
  jitter?: number;
  loss?: number;
  rate?: number;
  corruption?: number;
}

interface Envelope<T> {
  success?: boolean;
  message?: string;
  data?: T;
}

const BASE = "/api/containerlab";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let respuesta: Response;
  try {
    respuesta = await fetch(`${BASE}${path}`, {
      credentials: "include",
      cache: "no-store",
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
  } catch {
    throw new Error("No se pudo conectar con el servidor de Containerlab.");
  }

  let cuerpo: Envelope<T> | null = null;
  try {
    cuerpo = (await respuesta.json()) as Envelope<T>;
  } catch {
    cuerpo = null;
  }

  if (!respuesta.ok || cuerpo?.success === false) {
    throw new Error(
      cuerpo?.message || `Error ${respuesta.status} al contactar Containerlab.`,
    );
  }
  if (cuerpo?.data === undefined) {
    throw new Error("El servidor no devolvió datos de Containerlab.");
  }
  return cuerpo.data;
}

function json(body: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(body) };
}

function namePath(lab: string): string {
  return `/labs/${encodeURIComponent(lab)}`;
}

function nodePath(lab: string, node: string): string {
  return `${namePath(lab)}/nodes/${encodeURIComponent(node)}`;
}

export function getCapabilities(): Promise<Capabilities> {
  return request<Capabilities>("/capabilities");
}

export function getKinds(): Promise<KindInfo[]> {
  return request<KindInfo[]>("/kinds");
}

export function getTemplates(): Promise<TemplateInfo[]> {
  return request<TemplateInfo[]>("/templates");
}

export function getImages(): Promise<ImageInfo[]> {
  return request<ImageInfo[]>("/images");
}

export function listLabs(): Promise<LabSummary[]> {
  return request<LabSummary[]>("/labs");
}

export function createLab(input: {
  name?: string;
  yaml: string;
  overwrite?: boolean;
}): Promise<CreateLabResult> {
  return request<CreateLabResult>("/labs", json(input));
}

export function getLab(lab: string): Promise<LabDetail> {
  return request<LabDetail>(namePath(lab));
}

export function saveLab(lab: string, yaml: string): Promise<SaveResult> {
  return request<SaveResult>(namePath(lab), {
    method: "PUT",
    body: JSON.stringify({ yaml }),
  });
}

export function deleteLab(lab: string): Promise<{ name: string }> {
  return request<{ name: string }>(namePath(lab), {
    method: "DELETE",
    body: JSON.stringify({ confirmation: lab }),
  });
}

export function deployLab(
  lab: string,
  opciones: { reconfigure?: boolean; wait?: boolean } = {},
): Promise<OperationResult> {
  return request<OperationResult>(`${namePath(lab)}/deploy`, json(opciones));
}

export function destroyLab(
  lab: string,
  opciones: {
    cleanup?: boolean;
    deleteFile?: boolean;
    wait?: boolean;
  } = {},
): Promise<OperationResult> {
  return request<OperationResult>(
    `${namePath(lab)}/destroy`,
    json({ confirmation: lab, ...opciones }),
  );
}

export function labLifecycle(
  lab: string,
  action: LabLifecycleAction,
): Promise<OperationResult> {
  return request<OperationResult>(`${namePath(lab)}/${action}`, json({}));
}

export function getStatus(lab: string): Promise<LabRuntimeStatus> {
  return request<LabRuntimeStatus>(`${namePath(lab)}/status`);
}

export function getLogs(lab: string, tail = 300): Promise<LabLogLine[]> {
  return request<LabLogLine[]>(`${namePath(lab)}/logs?tail=${tail}`);
}

export function nodeAction(
  lab: string,
  node: string,
  action: NodeLifecycleAction,
): Promise<OperationResult> {
  return request<OperationResult>(`${nodePath(lab, node)}/${action}`, json({}));
}

export interface NodeLogsResult {
  node: string;
  container?: string | null;
  logs: string;
  [key: string]: unknown;
}

export function getNodeLogs(
  lab: string,
  node: string,
  tail = 200,
): Promise<NodeLogsResult> {
  return request<NodeLogsResult>(`${nodePath(lab, node)}/logs?tail=${tail}`);
}

export function nodeExec(
  lab: string,
  node: string,
  command: string,
): Promise<{ output?: string; stdout?: string; [key: string]: unknown }> {
  return request(`${nodePath(lab, node)}/exec`, json({ command }));
}

export function saveNodeConfig(
  lab: string,
  node: string,
): Promise<{ output?: string; [key: string]: unknown }> {
  return request(`${nodePath(lab, node)}/save`, json({}));
}

export function updatePositions(
  lab: string,
  positions: Record<string, { x: number; y: number }>,
  yaml: string,
): Promise<PositionsResult> {
  return request<PositionsResult>(`${namePath(lab)}/positions`, json({ positions, yaml }));
}

export function applyImpairment(
  lab: string,
  args: Impargs,
): Promise<Impairment> {
  return request<Impairment>(`${namePath(lab)}/links/impairment`, json(args));
}

export function getImpairment(lab: string, node: string): Promise<unknown> {
  return request<Impairment[]>(
    `${namePath(lab)}/links/impairment?node=${encodeURIComponent(node)}`,
  );
}

export function deleteImpairment(
  lab: string,
  args: Pick<Impargs, "node" | "interface">,
): Promise<{ removed?: boolean }> {
  return request<{ removed?: boolean }>(`${namePath(lab)}/links/impairment`, {
    method: "DELETE",
    body: JSON.stringify(args),
  });
}

export function setLinkState(
  lab: string,
  endpoints: { node: string; interface: string }[],
  up: boolean,
): Promise<{ up?: boolean }> {
  return request<{ up?: boolean }>(`${namePath(lab)}/links/state`, json({ endpoints, up }));
}

export function syncInventory(lab: string): Promise<{ synced?: number }> {
  return request<{ synced?: number }>(`${namePath(lab)}/inventory/sync`, json({}));
}

export type VirtualLabKind = "EVE_NG" | "PNET_LAB";

export type LabPowerStatus = "STOPPED" | "STARTING" | "RUNNING" | "STOPPING" | "UNKNOWN";

export type LabConsoleProtocol = "TELNET" | "SSH" | "VNC" | "RDP" | "UNKNOWN";

export interface ConsoleTarget {
  protocol: LabConsoleProtocol;
  host: string;
  port: number | null;
}

export interface VirtualNodeInterface {
  name: string;
  networkId: number | null;
}

export interface VirtualNode {
  externalId: string;
  name: string;
  type: string;
  template: string | null;
  image: string | null;
  status: LabPowerStatus;
  statusCode: number | null;
  console: ConsoleTarget | null;
  interfaces: VirtualNodeInterface[];
  metadata: Record<string, unknown>;
}

export interface VirtualLabSummary {
  externalId: string;
  name: string;
  description: string | null;
  provider: VirtualLabKind;
  nodeCount: number | null;
  runningNodes: number | null;
  updatedAt: string | null;
  metadata: Record<string, unknown>;
}

export interface VirtualLabDetail extends VirtualLabSummary {
  nodes: VirtualNode[];
  metadata: Record<string, unknown>;
}

export interface LabCapabilities {
  snapshots: boolean;
  bootConfigs: boolean;
  cloneFromSnapshot: boolean;
  consoles: LabConsoleProtocol[];
}

export interface ProviderHealth {
  ok: boolean;
  provider: VirtualLabKind;
  version: string | null;
  latencyMs: number;
  message: string;
  username: string | null;
  mode: string | null;
}

export interface CreateVirtualLabInput {
  name: string;
  folder?: string | null;
  description?: string | null;
  author?: string | null;
}

export interface VirtualSnapshot {
  externalId: string;
  name: string;
  nodeExternalId: string | null;
  sizeBytes: string | null;
  createdAt: string | null;
  metadata: Record<string, unknown>;
}

export interface CreateVirtualSnapshotInput {
  nodeExternalId: string | null;
  name: string;
}

export interface VirtualBootConfig {
  externalId: string;
  name: string;
  isDefault: boolean;
  metadata: Record<string, unknown>;
}

export interface VirtualLabClient {
  readonly kind: VirtualLabKind;

  login(): Promise<void>;
  health(): Promise<ProviderHealth>;
  capabilities(path?: string): Promise<LabCapabilities>;
  listLabs(): Promise<VirtualLabSummary[]>;
  getLab(path: string): Promise<VirtualLabDetail>;
  listNodes(path: string): Promise<VirtualNode[]>;
  startNode(path: string, nodeId: string): Promise<void>;
  stopNode(path: string, nodeId: string): Promise<void>;
  restartNode(path: string, nodeId: string): Promise<void>;
  wipeNode(path: string, nodeId: string): Promise<void>;
  getNodeConfig(path: string, nodeId: string): Promise<string>;
  pushNodeConfig(path: string, nodeId: string, config: string): Promise<void>;
  exportNodeConfig(path: string, nodeId: string): Promise<void>;
  createLab(input: CreateVirtualLabInput): Promise<VirtualLabSummary>;
  deleteLab(path: string): Promise<void>;
  console(path: string, nodeId: string): Promise<ConsoleTarget>;

  listSnapshots(path: string, nodeId?: string | null): Promise<VirtualSnapshot[]>;
  createSnapshot(path: string, input: CreateVirtualSnapshotInput): Promise<VirtualSnapshot>;
  restoreSnapshot(path: string, snapshotId: string, nodeId?: string | null): Promise<void>;
  deleteSnapshot(path: string, snapshotId: string, nodeId?: string | null): Promise<void>;

  listBootConfigs(path: string): Promise<VirtualBootConfig[]>;
  selectBootConfig(path: string, configId: string): Promise<void>;
}

export function estadoDeNodo(status: unknown): LabPowerStatus {
  if (typeof status === "string") {
    const texto = status.trim().toLowerCase();
    if (["running", "running_", "started", "up", "on"].includes(texto)) return "RUNNING";
    if (["starting", "building", "booting", "pending"].includes(texto)) return "STARTING";
    if (["stopping", "shutting_down"].includes(texto)) return "STOPPING";
    if (["stopped", "down", "off", "shutdown"].includes(texto)) return "STOPPED";
  }
  const codigo = Number(status);
  if (!Number.isFinite(codigo)) return "UNKNOWN";
  if (codigo === 0) return "STOPPED";
  if (codigo === 1) return "STARTING";
  if (codigo === 2) return "RUNNING";
  if (codigo === 3) return "STOPPING";
  return "UNKNOWN";
}

export function nombreDesdeArchivo(archivo: unknown): string {
  const valor = String(archivo ?? "").trim();
  if (!valor) return "laboratorio";
  return valor.replace(/\.unl$/i, "");
}

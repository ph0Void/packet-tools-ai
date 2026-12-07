import { ClassicLabApi, capacidadesClassicas } from "./ClassicLabApi";
import { LabError } from "./errors";
import type {
  ConsoleTarget,
  CreateVirtualLabInput,
  CreateVirtualSnapshotInput,
  LabCapabilities,
  ProviderHealth,
  VirtualBootConfig,
  VirtualLabClient,
  VirtualLabDetail,
  VirtualLabSummary,
  VirtualNode,
  VirtualSnapshot,
} from "./types";

export interface EveNgClientOptions {
  baseUrl: string;
  username: string | null;
  password: string | null;
  tlsVerify: boolean;
  timeoutMs: number;
}

export class EveNgClient implements VirtualLabClient {
  readonly kind = "EVE_NG" as const;
  private readonly api: ClassicLabApi;

  constructor(options: EveNgClientOptions) {
    this.api = new ClassicLabApi({
      provider: "EVE_NG",
      baseUrl: options.baseUrl,
      username: options.username,
      password: options.password,
      tlsVerify: options.tlsVerify,
      timeoutMs: options.timeoutMs,
    });
  }

  get baseUrl(): string {
    return this.api.baseUrl;
  }

  async login(): Promise<void> {
    await this.api.login();
  }

  async health(): Promise<ProviderHealth> {
    try {
      const datos = await this.api.health();
      return {
        ok: true,
        provider: this.kind,
        version: datos.version,
        latencyMs: datos.latencyMs,
        message: datos.message,
        username: datos.username,
        mode: "eve-ng",
      };
    } catch (error) {
      return {
        ok: false,
        provider: this.kind,
        version: null,
        latencyMs: 0,
        message: error instanceof Error ? error.message : String(error),
        username: this.api.username,
        mode: "eve-ng",
      };
    }
  }

  async capabilities(path?: string): Promise<LabCapabilities> {
    const base = capacidadesClassicas();
    if (!path) {
      return { ...base, bootConfigs: false };
    }
    try {
      const configs = await this.api.listBootConfigs(path);
      return { ...base, bootConfigs: configs.length > 0 };
    } catch {
      return { ...base, bootConfigs: false };
    }
  }

  listLabs(): Promise<VirtualLabSummary[]> {
    return this.api.listLabs();
  }

  getLab(path: string): Promise<VirtualLabDetail> {
    return this.api.getLab(path);
  }

  listNodes(path: string): Promise<VirtualNode[]> {
    return this.api.listNodes(path);
  }

  async startNode(path: string, nodeId: string): Promise<void> {
    await this.api.nodeAction(path, nodeId, "start");
  }

  async stopNode(path: string, nodeId: string): Promise<void> {
    await this.api.nodeAction(path, nodeId, "stop");
  }

  async restartNode(path: string, nodeId: string): Promise<void> {
    await this.stopNode(path, nodeId);
    await this.startNode(path, nodeId);
  }

  async wipeNode(path: string, nodeId: string): Promise<void> {
    await this.api.nodeAction(path, nodeId, "wipe");
  }

  getNodeConfig(path: string, nodeId: string): Promise<string> {
    return this.api.getNodeConfig(path, nodeId);
  }

  pushNodeConfig(path: string, nodeId: string, config: string): Promise<void> {
    return this.api.pushNodeConfig(path, nodeId, config);
  }

  async exportNodeConfig(path: string, nodeId: string): Promise<void> {
    await this.api.nodeAction(path, nodeId, "export");
  }

  createLab(input: CreateVirtualLabInput): Promise<VirtualLabSummary> {
    return this.api.createLab(input);
  }

  deleteLab(path: string): Promise<void> {
    return this.api.deleteLab(path);
  }

  console(path: string, nodeId: string): Promise<ConsoleTarget> {
    return this.api.getConsole(path, nodeId);
  }

  async listSnapshots(): Promise<VirtualSnapshot[]> {
    return [];
  }

  async createSnapshot(): Promise<VirtualSnapshot> {
    throw new LabError(
      "UNSUPPORTED",
      "EVE-NG no ofrece snapshots de nodos individuales a través de su API REST. Usa el snapshot del laboratorio o la consola del servidor.",
    );
  }

  async restoreSnapshot(): Promise<void> {
    throw new LabError(
      "UNSUPPORTED",
      "EVE-NG no permite restaurar snapshots de nodos individuales desde la API REST.",
    );
  }

  async deleteSnapshot(): Promise<void> {
    throw new LabError(
      "UNSUPPORTED",
      "EVE-NG no permite borrar snapshots de nodos individuales desde la API REST.",
    );
  }

  listBootConfigs(path: string): Promise<VirtualBootConfig[]> {
    return this.api.listBootConfigs(path);
  }

  selectBootConfig(path: string, configId: string): Promise<void> {
    return this.api.selectBootConfig(path, configId);
  }
}

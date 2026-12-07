import type { ConnectionRecord } from "@/connections/ConnectionStore";


export type ContainerlabMode = "local" | "wsl" | "ssh";


export interface ContainerlabConfig {
  enabled: boolean;
  bin: string;
  dockerBin: string;
  mode: ContainerlabMode;
  wslDistro: string;
  labsDir: string;
  connection: ConnectionRecord | null;
  timeoutMs: number;
  deployTimeoutMs: number;
}


export interface TopologyIssue {
  message: string;
  line: number | null;
  column: number | null;
}


export interface ClabNode {
  name: string;
  kind: string | null;
  image: string | null;
  type: string | null;
  startupConfig: string | null;
  group: string | null;
  labels: Record<string, string>;
  position: { x: number; y: number } | null;
  level: number | null;
}


export interface ClabLink {
  endpoints: [string, string];
  type: string | null;
  labels: Record<string, string>;
  line: number | null;
  column: number | null;
}


export interface ParsedTopology {
  name: string | null;
  prefix: string | null;
  nodes: ClabNode[];
  links: ClabLink[];
  errors: TopologyIssue[];
  warnings: TopologyIssue[];
}


export interface LabSummary {
  name: string;
  file: string;
  path: string;
  nodes: number;
  links: number;
  valid: boolean;
}


export interface RuntimeStatus {
  available: boolean;
  enabled: boolean;
  mode: ContainerlabMode;
  platform: string;
  wslDistro: string | null;
  wslAvailable: boolean;
  containerlabVersion: string | null;
  dockerVersion: string | null;
  labsDir: string;
  connection: string | null;
  requirements: string[];
}


export interface CommandResult {
  command: string;
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
}


export interface ClabRuntimeNode {
  name: string;
  containerName: string;
  lab: string;
  kind: string | null;
  image: string | null;
  state: string;
  health: "healthy" | "unhealthy" | "none";
  ipv4: string | null;
}


export interface NetemOptions {
  delay?: string;
  jitter?: string;
  loss?: number;
  corruption?: number;
  rate?: number;
}

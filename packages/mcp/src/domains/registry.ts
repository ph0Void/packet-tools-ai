import {
  toolRegistry,
  moduleDomainName,
  normalizeDomainKey,
} from "@/core/ToolRegistry";
import type { DomainModule } from "@/core/ToolRegistry";
import { envConfig } from "@/config/EnvConfig";

import { packetTracerModule } from "@/domains/packetTracer";
import { gns3Module } from "@/domains/gns3";
import { labsModule } from "@/domains/labs";
import { containerlabModule } from "@/domains/containerlab";
import { serialModule } from "@/domains/serial";
import { telnetModule } from "@/domains/telnet";
import { sshModule } from "@/domains/ssh";
import { planModule } from "@/domains/plan";
import { reportModule } from "@/domains/report";
import { skillsModule } from "@/domains/skills";
import { connectionsModule } from "@/domains/connections";


const MODULES: DomainModule[] = [
  packetTracerModule,
  gns3Module,
  labsModule,
  containerlabModule,
  serialModule,
  telnetModule,
  sshModule,
  planModule,
  reportModule,
  skillsModule,
  connectionsModule,
];

let alreadyRegistered = false;


function selectModules(raw: string): DomainModule[] {
  const requested = raw
    .split(/[,\s]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (requested.length === 0) return MODULES;

  const validNames = MODULES.map((module) => moduleDomainName(module)).sort();
  const selected: DomainModule[] = [];
  const unknown: string[] = [];

  const compact = (value: string): string =>
    normalizeDomainKey(value).replace(/_/g, "");

  for (const name of requested) {
    const key = compact(name);
    const match = MODULES.find(
      (module) =>
        key.length > 0 &&
        (key === compact(module.id) || key === compact(module.prefix)),
    );
    if (!match) {
      unknown.push(name);
      continue;
    }
    if (!selected.includes(match)) selected.push(match);
  }

  if (unknown.length > 0) {
    throw new Error(
      `Unknown MCP_DOMAINS value(s): ${unknown.join(", ")}. Valid domains: ${validNames.join(", ")}.`,
    );
  }

  return MODULES.filter((module) => selected.includes(module));
}


export function registerDomains(): void {
  if (alreadyRegistered) return;
  const modules = selectModules(envConfig.MCP_DOMAINS);
  for (const module of modules) {
    toolRegistry.register(module);
  }
  alreadyRegistered = true;
}

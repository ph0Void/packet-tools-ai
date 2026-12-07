import { toolRegistry } from "@/core/ToolRegistry";
import type { DomainModule } from "@/core/ToolRegistry";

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


export function registerDomains(): void {
  if (alreadyRegistered) return;
  for (const module of MODULES) {
    toolRegistry.register(module);
  }
  alreadyRegistered = true;
}

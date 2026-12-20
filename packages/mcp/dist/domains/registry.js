"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerDomains = registerDomains;
const ToolRegistry_1 = require("../core/ToolRegistry.js");
const EnvConfig_1 = require("../config/EnvConfig.js");
const packetTracer_1 = require("./packetTracer/index.js");
const gns3_1 = require("./gns3/index.js");
const labs_1 = require("./labs/index.js");
const containerlab_1 = require("./containerlab/index.js");
const serial_1 = require("./serial/index.js");
const telnet_1 = require("./telnet/index.js");
const ssh_1 = require("./ssh/index.js");
const plan_1 = require("./plan/index.js");
const report_1 = require("./report/index.js");
const skills_1 = require("./skills/index.js");
const connections_1 = require("./connections/index.js");
const MODULES = [
    packetTracer_1.packetTracerModule,
    gns3_1.gns3Module,
    labs_1.labsModule,
    containerlab_1.containerlabModule,
    serial_1.serialModule,
    telnet_1.telnetModule,
    ssh_1.sshModule,
    plan_1.planModule,
    report_1.reportModule,
    skills_1.skillsModule,
    connections_1.connectionsModule,
];
let alreadyRegistered = false;
function selectModules(raw) {
    const requested = raw
        .split(/[,\s]+/)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
    if (requested.length === 0)
        return MODULES;
    const validNames = MODULES.map((module) => (0, ToolRegistry_1.moduleDomainName)(module)).sort();
    const selected = [];
    const unknown = [];
    const compact = (value) => (0, ToolRegistry_1.normalizeDomainKey)(value).replace(/_/g, "");
    for (const name of requested) {
        const key = compact(name);
        const match = MODULES.find((module) => key.length > 0 &&
            (key === compact(module.id) || key === compact(module.prefix)));
        if (!match) {
            unknown.push(name);
            continue;
        }
        if (!selected.includes(match))
            selected.push(match);
    }
    if (unknown.length > 0) {
        throw new Error(`Unknown MCP_DOMAINS value(s): ${unknown.join(", ")}. Valid domains: ${validNames.join(", ")}.`);
    }
    return MODULES.filter((module) => selected.includes(module));
}
function registerDomains() {
    if (alreadyRegistered)
        return;
    const modules = selectModules(EnvConfig_1.envConfig.MCP_DOMAINS);
    for (const module of modules) {
        ToolRegistry_1.toolRegistry.register(module);
    }
    alreadyRegistered = true;
}
//# sourceMappingURL=registry.js.map
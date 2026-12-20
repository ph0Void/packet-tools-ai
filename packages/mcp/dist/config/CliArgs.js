"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
function readFlagValue(args, index, flag) {
    const arg = args[index];
    if (arg === flag) {
        const next = args[index + 1];
        return next !== undefined && !next.startsWith("--") ? next : undefined;
    }
    if (arg.startsWith(`${flag}=`)) {
        return arg.slice(flag.length + 1);
    }
    return undefined;
}
function mapCompactFlag(value) {
    const normalized = value.trim().toLowerCase();
    if (normalized === "" || normalized === "true" || normalized === "compact" || normalized === "1") {
        return "compact";
    }
    if (normalized === "false" || normalized === "full" || normalized === "native" || normalized === "0") {
        return "full";
    }
    return value.trim();
}
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
    const transport = readFlagValue(args, index, "--transport");
    if (transport !== undefined) {
        process.env.MCP_TRANSPORT = transport;
        continue;
    }
    const httpPort = readFlagValue(args, index, "--http-port");
    if (httpPort !== undefined) {
        process.env.MCP_HTTP_PORT = httpPort;
        continue;
    }
    const compact = readFlagValue(args, index, "--compact");
    if (compact !== undefined) {
        process.env.MCP_MODE = mapCompactFlag(compact);
        continue;
    }
    if (args[index] === "--compact") {
        process.env.MCP_MODE = "compact";
        continue;
    }
    const domains = readFlagValue(args, index, "--domains");
    if (domains !== undefined) {
        process.env.MCP_DOMAINS = domains;
    }
}
//# sourceMappingURL=CliArgs.js.map
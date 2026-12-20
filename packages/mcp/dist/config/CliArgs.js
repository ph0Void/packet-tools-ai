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
function mapModeFlag(value, flagMode) {
    const normalized = value.trim().toLowerCase();
    const opposite = flagMode === "compact" ? "full" : "compact";
    if (normalized === "" || normalized === "true" || normalized === "1") {
        return flagMode;
    }
    if (normalized === "false" || normalized === "0") {
        return opposite;
    }
    if (normalized === "compact")
        return "compact";
    if (normalized === "full" || normalized === "native")
        return "full";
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
        process.env.MCP_MODE = mapModeFlag(compact, "compact");
        continue;
    }
    if (args[index] === "--compact") {
        process.env.MCP_MODE = "compact";
        continue;
    }
    const full = readFlagValue(args, index, "--full");
    if (full !== undefined) {
        process.env.MCP_MODE = mapModeFlag(full, "full");
        continue;
    }
    if (args[index] === "--full") {
        process.env.MCP_MODE = "full";
        continue;
    }
    const domains = readFlagValue(args, index, "--domains");
    if (domains !== undefined) {
        process.env.MCP_DOMAINS = domains;
    }
}
//# sourceMappingURL=CliArgs.js.map
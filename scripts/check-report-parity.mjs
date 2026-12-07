import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const FILES = [
  "charts.ts",
  "docx.ts",
  "images.ts",
  "index.ts",
  "limits.ts",
  "pdf.ts",
  "render.ts",
  "sanitize.ts",
  "spec.ts",
];

const SERVER_DIR = path.join("packages", "server", "src", "report");
const MCP_DIR = path.join("packages", "mcp", "src", "report");

function hash(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

const diverged = [];
for (const name of FILES) {
  const serverFile = path.join(SERVER_DIR, name);
  const mcpFile = path.join(MCP_DIR, name);
  if (!fs.existsSync(serverFile) || !fs.existsSync(mcpFile)) {
    diverged.push(`${name}: falta en ${!fs.existsSync(serverFile) ? SERVER_DIR : MCP_DIR}`);
    continue;
  }
  if (hash(serverFile) !== hash(mcpFile)) diverged.push(`${name}: server y MCP no coinciden`);
}

if (diverged.length > 0) {
  console.error("Las copias del motor de informes divergen:");
  for (const item of diverged) console.error(`  - ${item}`);
  console.error("Actualiza ambas copias: packages/server/src/report y packages/mcp/src/report.");
  process.exit(1);
}

console.log(`Copias del motor de informes en sync (${FILES.length} archivos).`);

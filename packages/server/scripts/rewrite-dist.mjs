import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");

const SPECIFIER_PATTERN = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])([^"'\n]+)\2/g;
const COMPLETE_EXTENSION = /\.(js|mjs|cjs|json)$/;
// `module: node20` conserva `import()` en el emit CJS y bytenode solo ejecuta CJS
// ("A dynamic import callback was not specified"). `require(esm)` cubre Node >= 22.12.
const DYNAMIC_IMPORT = /\bawait\s+import\s*\(/g;
const NATIVE_IMPORT = /\bimport\s*\(/;

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(fullPath);
    else if (entry.isFile() && entry.name.endsWith(".js")) yield fullPath;
  }
}

function resolveSpecifier(fromFile, specifier) {
  const isAlias = specifier.startsWith("@/");
  const isRelative = specifier.startsWith("./") || specifier.startsWith("../");
  if (!isAlias && !isRelative) return null;

  const base = isAlias
    ? path.join(distDir, specifier.slice(2))
    : path.resolve(path.dirname(fromFile), specifier);
  const target = [`${base}.js`, path.join(base, "index.js")].find((candidate) => fs.existsSync(candidate));
  if (!target) return null;

  const relativePath = path.relative(path.dirname(fromFile), target).split(path.sep).join("/");
  return relativePath.startsWith(".") ? relativePath : `./${relativePath}`;
}

let rewritten = 0;
let scanned = 0;
let dynamicRewritten = 0;
const unresolved = [];
const nativeImports = [];

for (const file of walk(distDir)) {
  scanned++;
  const source = fs.readFileSync(file, "utf8");
  const relativeFile = path.relative(distDir, file);
  let output = source.replace(SPECIFIER_PATTERN, (match, prefix, quote, specifier) => {
    if (COMPLETE_EXTENSION.test(specifier)) return match;
    const resolved = resolveSpecifier(file, specifier);
    if (!resolved) {
      if (specifier.startsWith("@/") || specifier.startsWith("./") || specifier.startsWith("../")) {
        unresolved.push(`${relativeFile} -> ${specifier}`);
      }
      return match;
    }
    rewritten++;
    return `${prefix}${quote}${resolved}${quote}`;
  });

  const dynamic = output.match(DYNAMIC_IMPORT);
  if (dynamic) {
    dynamicRewritten += dynamic.length;
    output = output.replace(DYNAMIC_IMPORT, "await require(");
  }
  if (NATIVE_IMPORT.test(output)) nativeImports.push(relativeFile);

  if (output !== source) fs.writeFileSync(file, output);
}

if (unresolved.length > 0) {
  console.error("[rewrite-dist] Specifiers sin resolver (¿archivo inexistente?):");
  for (const item of unresolved) console.error(`  - ${item}`);
  process.exit(1);
}

if (nativeImports.length > 0) {
  console.error(
    "[rewrite-dist] import() dinámico nativo en dist/: bytenode no puede ejecutarlo. " +
      "Usa `await require(...)` en el código fuente:",
  );
  for (const item of nativeImports) console.error(`  - ${item}`);
  process.exit(1);
}

console.log(
  `[rewrite-dist] ${rewritten} specifiers reescritos y ${dynamicRewritten} import() dinámicos convertidos a require() en ${scanned} archivos de dist/.`,
);

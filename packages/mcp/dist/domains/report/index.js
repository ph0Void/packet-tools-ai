"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.reportModule = void 0;
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const zod_1 = require("zod");
const report_1 = require("../../report/index.js");
const ToolRegistry_1 = require("../../core/ToolRegistry.js");
const EnvConfig_1 = require("../../config/EnvConfig.js");
const Logger_1 = require("../../utils/Logger.js");
const errors_1 = require("../../core/errors.js");
const MAX_REPORT_BYTES = 50 * 1024 * 1024;
const MAX_NAME_ATTEMPTS = 100;
const WINDOWS_DRIVE = /^[a-zA-Z]:/;
const UNC_PREFIX = /^[\\/]{2}/;
const EXTENSIONS = { pdf: ".pdf", docx: ".docx" };
function titleSlug(title) {
    const clean = title
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64);
    return clean || "informe";
}
function reportsRoot() {
    return node_path_1.default.resolve(EnvConfig_1.envConfig.MCP_REPORTS_DIR);
}
function withFormatExtension(name, extension) {
    const trimmed = name.endsWith(".") ? name.slice(0, -1) : name;
    const current = node_path_1.default.extname(trimmed);
    const base = current === "" ? trimmed : trimmed.slice(0, trimmed.length - current.length);
    return base === "" ? extension : `${base}${extension}`;
}
function normalizeForCompare(value) {
    return process.platform === "win32" ? value.toLowerCase() : value;
}
function isInsideRoot(root, candidate) {
    const normalizedRoot = normalizeForCompare(root);
    const normalizedCandidate = normalizeForCompare(candidate);
    const prefix = normalizedRoot.endsWith(node_path_1.default.sep) ? normalizedRoot : `${normalizedRoot}${node_path_1.default.sep}`;
    return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(prefix);
}
function relativeReportPath(requested, extension) {
    const raw = requested.trim();
    if (raw === "") {
        throw (0, errors_1.validationError)("La ruta del informe está vacía.", "Indica un nombre de archivo relativo, por ejemplo 'informe-red.pdf', o omite 'outputPath'.");
    }
    if (node_path_1.default.isAbsolute(raw) || WINDOWS_DRIVE.test(raw) || UNC_PREFIX.test(raw)) {
        throw (0, errors_1.validationError)(`La ruta '${requested}' es absoluta y no se permite.`, `Usa una ruta relativa dentro de '${EnvConfig_1.envConfig.MCP_REPORTS_DIR}' (por ejemplo 'informes/red.pdf').`);
    }
    if (raw.split(/[\\/]+/).includes("..")) {
        throw (0, errors_1.validationError)(`La ruta '${requested}' intenta salir de la carpeta de informes.`, "Los informes solo se escriben dentro de la carpeta de informes del MCP: quita el '..' de la ruta.");
    }
    const normalized = raw.split(/[\\/]+/).filter((part) => part !== "" && part !== ".").join(node_path_1.default.sep);
    const withExtension = withFormatExtension(normalized, extension);
    const target = node_path_1.default.resolve(reportsRoot(), withExtension);
    const root = reportsRoot();
    if (!isInsideRoot(root, target)) {
        throw (0, errors_1.validationError)(`La ruta '${requested}' queda fuera de la carpeta de informes.`, `Solo se escriben informes dentro de '${EnvConfig_1.envConfig.MCP_REPORTS_DIR}'.`);
    }
    return withExtension;
}
async function ensureReportsRoot() {
    const root = reportsRoot();
    await promises_1.default.mkdir(root, { recursive: true });
    return promises_1.default.realpath(root);
}
async function writeReportFile(relativePath, data) {
    const rootRealPath = await ensureReportsRoot();
    const target = node_path_1.default.resolve(rootRealPath, relativePath);
    const parent = node_path_1.default.dirname(target);
    await promises_1.default.mkdir(parent, { recursive: true });
    const parentRealPath = await promises_1.default.realpath(parent);
    if (!isInsideRoot(rootRealPath, parentRealPath)) {
        throw (0, errors_1.validationError)(`La carpeta de destino de '${relativePath}' apunta fuera de la carpeta de informes.`, `Escribe el informe dentro de '${EnvConfig_1.envConfig.MCP_REPORTS_DIR}' sin enlaces simbólicos ni rutas de red.`);
    }
    const extension = node_path_1.default.extname(target);
    const base = target.slice(0, target.length - extension.length);
    for (let attempt = 0; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
        const candidate = attempt === 0 ? target : `${base}-${attempt}${extension}`;
        const handle = await promises_1.default.open(candidate, "wx").catch((error) => {
            if (error.code === "EEXIST")
                return null;
            throw error;
        });
        if (handle === null)
            continue;
        try {
            await handle.writeFile(data);
        }
        finally {
            await handle.close();
        }
        return candidate;
    }
    throw new errors_1.McpToolError("OPERATION_FAILED", `Ya existen ${MAX_NAME_ATTEMPTS + 1} informes con el nombre '${node_path_1.default.basename(target)}'.`, {
        suggestion: "Indica otro nombre en 'outputPath' (por ejemplo con la fecha) para no sobrescribir ni acumular copias.",
    });
}
function toReportError(error) {
    if (error instanceof errors_1.McpToolError)
        return error;
    if (error instanceof report_1.ReportLimitError) {
        return new errors_1.McpToolError("VALIDATION", `El informe excede un límite del motor de informes (${error.code}: ${error.details.actual} > ${error.details.limit}).`, {
            suggestion: "Acorta el texto, reduce las filas de las tablas o divide el contenido en varios informes y vuelve a llamar a la herramienta.",
            detail: { code: error.code, limit: error.details.limit, actual: error.details.actual },
        });
    }
    if (error instanceof report_1.ReportValidationError) {
        return new errors_1.McpToolError("VALIDATION", `El contenido no forma un informe válido: ${error.message}`, {
            suggestion: "Revisa el Markdown: se admiten encabezados (#/##/###), párrafos, listas, tablas con barras y bloques de código.",
        });
    }
    if (error instanceof report_1.ReportRenderError) {
        return new errors_1.McpToolError("OPERATION_FAILED", `No se pudo renderizar el informe (${error.code}): ${error.message}`, {
            suggestion: "Prueba con el otro formato (pdf/docx) o simplifica el contenido del Markdown antes de reintentar.",
        });
    }
    const detail = error instanceof Error ? error.message : String(error);
    Logger_1.Logger.error("[report_create_document] Error generando el informe", { detail });
    return new errors_1.McpToolError("OPERATION_FAILED", `No se pudo generar el informe: ${detail}`, {
        suggestion: "Comprueba que la carpeta de informes existe y tiene permisos de escritura; si el problema persiste, repórtalo con este mensaje.",
    });
}
const tools = [
    (0, ToolRegistry_1.defineTool)({
        name: "report_create_document",
        description: "Genera un informe real (PDF o DOCX) a partir de Markdown y lo entrega al cliente. Escribe el documento completo en UNA sola llamada: " +
            "encabezados, párrafos, listas, tablas con barras y bloques de código se convierten en bloques del informe. " +
            "Con 'returnMode=auto' (por defecto) devuelve el archivo incrustado en base64 si es pequeño y lo escribe en disco si es grande; " +
            "usa 'path' para forzar la escritura en disco o 'base64' para no escribir nada. " +
            "Los modos 'auto' y 'base64' devuelven un recurso binario (no texto): no intentes leerlo como JSON.",
        inputSchema: {
            title: zod_1.z.string().min(1).max(160).describe("Título del informe; también da nombre al archivo"),
            format: zod_1.z
                .enum(["pdf", "docx"])
                .default("pdf")
                .describe("Formato de salida: pdf (por defecto) o docx"),
            markdown: zod_1.z
                .string()
                .min(1)
                .max(200_000)
                .describe("Cuerpo completo del informe en Markdown"),
            returnMode: zod_1.z
                .enum(["auto", "base64", "path"])
                .default("auto")
                .describe("auto: base64 si el archivo es pequeño y ruta si es grande; base64: solo el contenido incrustado; path: solo el archivo en disco"),
            outputPath: zod_1.z
                .string()
                .max(200)
                .optional()
                .describe("Ruta relativa dentro de la carpeta de informes (por ejemplo 'informes/red.pdf'); si se omite se usa el título"),
            subtitle: zod_1.z.string().max(500).optional().describe("Subtítulo opcional de la portada"),
            author: zod_1.z.string().max(500).optional().describe("Autor opcional"),
            organization: zod_1.z.string().max(500).optional().describe("Organización opcional"),
        },
        handler: async ({ title, format, markdown, returnMode, outputPath, subtitle, author, organization, }) => {
            if (typeof markdown !== "string" || markdown.trim() === "") {
                throw (0, errors_1.validationError)("El Markdown del informe está vacío.", "Escribe el contenido del documento (títulos, párrafos, listas o tablas) y vuelve a llamar a la herramienta.");
            }
            if (format !== "pdf" && format !== "docx") {
                throw (0, errors_1.validationError)(`El formato '${String(format)}' no está soportado.`, "Usa 'pdf' o 'docx' en el parámetro 'format'.");
            }
            const mode = returnMode === "base64" || returnMode === "path" ? returnMode : "auto";
            const extension = EXTENSIONS[format];
            const relativePath = relativeReportPath(outputPath ?? `${titleSlug(title)}${extension}`, extension);
            const blocks = (0, report_1.markdownToBlocks)(markdown);
            if (blocks.length === 0) {
                throw (0, errors_1.validationError)("El Markdown no produjo contenido utilizable.", "Escribe títulos, párrafos, listas, tablas o bloques de código antes de crear el informe.");
            }
            const spec = {
                specVersion: "1",
                meta: {
                    title,
                    ...(subtitle ? { subtitle } : {}),
                    ...(author ? { author } : {}),
                    ...(organization ? { organization } : {}),
                },
                blocks,
            };
            let rendered;
            try {
                rendered = await (0, report_1.renderReport)(spec, { format });
            }
            catch (error) {
                throw toReportError(error);
            }
            if (rendered.buffer.length > MAX_REPORT_BYTES) {
                throw new errors_1.McpToolError("OPERATION_FAILED", `El informe generado ocupa ${rendered.buffer.length} bytes y el máximo es de ${MAX_REPORT_BYTES} bytes.`, {
                    suggestion: "Reduce el contenido (menos tablas, menos texto o menos elementos de lista) o divide el documento en varios informes.",
                });
            }
            const inline = mode === "base64" || (mode === "auto" && rendered.buffer.length <= EnvConfig_1.envConfig.MCP_REPORT_INLINE_MAX_BYTES);
            const mimeType = rendered.mimeType || report_1.REPORT_MIME_TYPES[format];
            if (inline) {
                const binary = {
                    __mcpBinary: true,
                    data: rendered.buffer,
                    mimeType,
                    filename: node_path_1.default.basename(relativePath),
                    uri: `urn:packet-tools:report:${rendered.sha256}`,
                };
                return binary;
            }
            const target = await writeReportFile(relativePath, rendered.buffer);
            Logger_1.Logger.info(`Informe creado: ${target} (${rendered.buffer.length} bytes).`);
            return {
                success: true,
                mode: "path",
                filePath: target,
                format,
                mimeType,
                sizeBytes: rendered.buffer.length,
                title,
            };
        },
    }),
];
exports.reportModule = {
    id: "report",
    prefix: "report_",
    description: "Informes PDF y DOCX a partir de Markdown: genera el documento completo en una llamada y lo entrega incrustado o guardado en disco.",
    tools,
};
//# sourceMappingURL=index.js.map
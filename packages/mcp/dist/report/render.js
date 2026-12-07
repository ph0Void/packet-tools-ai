"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REPORT_MIME_TYPES = exports.ReportRenderError = void 0;
exports.registerRenderer = registerRenderer;
exports.listRenderers = listRenderers;
exports.getRenderer = getRenderer;
exports.serializeReportSpec = serializeReportSpec;
exports.renderReport = renderReport;
const node_crypto_1 = require("node:crypto");
const images_1 = require("./images.js");
const limits_1 = require("./limits.js");
const spec_1 = require("./spec.js");
class ReportRenderError extends Error {
    code;
    details;
    constructor(code, message, details = {}) {
        super(message);
        this.name = "ReportRenderError";
        this.code = code;
        this.details = details;
    }
}
exports.ReportRenderError = ReportRenderError;
exports.REPORT_MIME_TYPES = {
    pdf: "application/pdf",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const renderers = new Map();
function registerRenderer(renderer) {
    renderers.set(renderer.format, renderer);
}
function listRenderers() {
    return Array.from(renderers.keys());
}
function getRenderer(format) {
    const renderer = renderers.get(format);
    if (renderer)
        return renderer;
    if (format === "pdf" || format === "docx") {
        throw new ReportRenderError("FORMAT_NOT_IMPLEMENTED", `The ${format} renderer is not registered`, { format });
    }
    throw new ReportRenderError("UNSUPPORTED_FORMAT", `Unsupported report format "${String(format)}"`, { format });
}
function serializeReportSpec(spec) {
    return Buffer.byteLength(JSON.stringify(spec), "utf8");
}
function isReportError(error) {
    return (error instanceof ReportRenderError ||
        error instanceof limits_1.ReportLimitError ||
        error instanceof spec_1.ReportValidationError ||
        error instanceof images_1.ReportImageError);
}
async function renderReport(spec, options) {
    if (!options || typeof options !== "object" || typeof options.format !== "string") {
        throw new ReportRenderError("UNSUPPORTED_FORMAT", "A report format is required");
    }
    const parsed = (0, spec_1.parseReportSpec)(spec);
    (0, limits_1.assertReportLimits)(parsed, { serializedBytes: serializeReportSpec(parsed) });
    const renderer = getRenderer(options.format);
    let rendered;
    try {
        rendered = await renderer.render(parsed, {
            format: options.format,
            readLocalImage: options.readLocalImage,
        });
    }
    catch (error) {
        if (isReportError(error))
            throw error;
        const wrapped = new ReportRenderError("RENDER_FAILED", `The ${options.format} renderer failed`, {
            format: options.format,
            cause: error instanceof Error ? error.message : String(error),
        });
        wrapped.cause = error;
        throw wrapped;
    }
    return {
        buffer: rendered.buffer,
        mimeType: rendered.mimeType,
        sizeBytes: rendered.buffer.length,
        sha256: (0, node_crypto_1.createHash)("sha256").update(rendered.buffer).digest("hex"),
    };
}
//# sourceMappingURL=render.js.map
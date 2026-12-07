"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ReportLimitError = exports.MAX_TEXT_CHARS = exports.MAX_LIST_ITEMS_TOTAL = exports.MAX_IMAGE_BYTES = exports.MAX_IMAGES = exports.MAX_TABLE_ROWS_TOTAL = exports.MAX_BLOCKS = exports.MAX_SPEC_BYTES = void 0;
exports.assertReportLimits = assertReportLimits;
exports.MAX_SPEC_BYTES = 1_048_576;
exports.MAX_BLOCKS = 500;
exports.MAX_TABLE_ROWS_TOTAL = 5000;
exports.MAX_IMAGES = 20;
exports.MAX_IMAGE_BYTES = 5_242_880;
exports.MAX_LIST_ITEMS_TOTAL = 2000;
exports.MAX_TEXT_CHARS = 20_000;
class ReportLimitError extends Error {
    code;
    details;
    constructor(details) {
        super(`Report exceeds ${details.code} limit: ${details.actual} > ${details.limit}`);
        this.name = "ReportLimitError";
        this.code = details.code;
        this.details = details;
    }
}
exports.ReportLimitError = ReportLimitError;
function blockTextChars(block) {
    switch (block.type) {
        case "heading":
        case "paragraph":
        case "quote":
            return block.text.length;
        case "list":
            return block.items.reduce((total, item) => total + item.length, 0);
        case "table":
            return block.rows.reduce((total, row) => total + row.reduce((cells, cell) => cells + cell.length, 0), block.caption?.length ?? 0);
        case "chart":
            return block.chart.kind === "pie"
                ? (block.chart.title?.length ?? 0) +
                    block.chart.slices.reduce((total, slice) => total + slice.label.length, 0)
                : (block.chart.title?.length ?? 0) +
                    block.chart.labels.reduce((total, label) => total + label.length, 0) +
                    block.chart.series.reduce((total, series) => total + series.name.length + series.values.length * 8, 0);
        case "image":
            return block.alt?.length ?? 0;
        case "code":
            return block.code.length + (block.note?.length ?? 0);
        default:
            return 0;
    }
}
function assertReportLimits(spec, options) {
    if (options.serializedBytes > exports.MAX_SPEC_BYTES) {
        throw new ReportLimitError({ code: "SPEC_BYTES", limit: exports.MAX_SPEC_BYTES, actual: options.serializedBytes });
    }
    if (spec.blocks.length > exports.MAX_BLOCKS) {
        throw new ReportLimitError({ code: "BLOCKS", limit: exports.MAX_BLOCKS, actual: spec.blocks.length });
    }
    let tableRows = 0;
    let images = 0;
    let listItems = 0;
    spec.blocks.forEach((block, index) => {
        const chars = blockTextChars(block);
        if (chars > exports.MAX_TEXT_CHARS) {
            throw new ReportLimitError({
                code: "TEXT_CHARS",
                limit: exports.MAX_TEXT_CHARS,
                actual: chars,
                blockIndex: index,
            });
        }
        if (block.type === "table")
            tableRows += block.rows.length;
        if (block.type === "image")
            images += 1;
        if (block.type === "list")
            listItems += block.items.length;
    });
    if (tableRows > exports.MAX_TABLE_ROWS_TOTAL) {
        throw new ReportLimitError({ code: "TABLE_ROWS", limit: exports.MAX_TABLE_ROWS_TOTAL, actual: tableRows });
    }
    if (images > exports.MAX_IMAGES) {
        throw new ReportLimitError({ code: "IMAGES", limit: exports.MAX_IMAGES, actual: images });
    }
    if (listItems > exports.MAX_LIST_ITEMS_TOTAL) {
        throw new ReportLimitError({ code: "LIST_ITEMS", limit: exports.MAX_LIST_ITEMS_TOTAL, actual: listItems });
    }
}
//# sourceMappingURL=limits.js.map
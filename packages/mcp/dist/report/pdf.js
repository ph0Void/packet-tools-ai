"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPdfRenderer = createPdfRenderer;
const pdfkit_1 = __importDefault(require("pdfkit"));
const charts_1 = require("./charts.js");
const images_1 = require("./images.js");
const render_1 = require("./render.js");
const PAGE_MARGIN = 50;
const MERMAID_NOTE = "Diagrama Mermaid: se conserva como código; la vista web lo renderiza.";
const HEADING_SIZES = { 1: 18, 2: 14, 3: 12 };
const BODY_SIZE = 10.5;
const TABLE_SIZE = 8.5;
const TABLE_PADDING = 4;
const CODE_SIZE = 8.5;
const COLOR_TEXT = "#111827";
const COLOR_MUTED = "#6b7280";
const COLOR_RULE = "#cbd5e1";
function layoutOf(doc) {
    const margins = doc.page.margins;
    return {
        left: margins.left,
        width: doc.page.width - margins.left - margins.right,
        bottom: doc.page.height - margins.bottom,
    };
}
function ensureSpace(doc, needed) {
    const layout = layoutOf(doc);
    if (doc.y + needed > layout.bottom)
        doc.addPage();
}
function clampLine(value, max) {
    return value.length > max ? `${value.slice(0, max - 1)}\u2026` : value;
}
function drawCover(doc, spec) {
    const layout = layoutOf(doc);
    let y = 200;
    doc.font("Helvetica-Bold").fontSize(28).fillColor("#0f172a").text(spec.meta.title, layout.left, y, { width: layout.width });
    y = doc.y + 10;
    doc.moveTo(layout.left, y).lineTo(layout.left + 96, y).lineWidth(3).strokeColor("#2563eb").stroke();
    y += 24;
    if (spec.meta.subtitle) {
        doc.font("Helvetica").fontSize(14).fillColor("#374151").text(spec.meta.subtitle, layout.left, y, { width: layout.width });
        y = doc.y + 14;
    }
    const lines = [spec.meta.author, spec.meta.organization, spec.meta.date].filter((value) => typeof value === "string" && value.length > 0);
    if (lines.length > 0) {
        doc.font("Helvetica").fontSize(11).fillColor(COLOR_MUTED);
        for (const line of lines) {
            doc.text(line, layout.left, y, { width: layout.width });
            y = doc.y + 4;
        }
    }
    doc.fillColor(COLOR_TEXT);
}
function drawPageFurniture(doc, spec, pageNumber, totalPages) {
    const layout = layoutOf(doc);
    const halfWidth = layout.width / 2;
    const topY = 26;
    const bottomY = doc.page.height - 34;
    doc.save();
    if (spec.header?.left) {
        doc.font("Helvetica").fontSize(8).fillColor(COLOR_MUTED).text(clampLine(spec.header.left, 70), layout.left, topY, {
            width: halfWidth,
            height: 12,
            lineGap: 0,
        });
    }
    if (spec.header?.right) {
        doc.font("Helvetica").fontSize(8).fillColor(COLOR_MUTED).text(clampLine(spec.header.right, 60), layout.left + halfWidth, topY, {
            width: halfWidth,
            height: 12,
            align: "right",
            lineGap: 0,
        });
    }
    doc.moveTo(layout.left, topY + 14).lineTo(layout.left + layout.width, topY + 14).lineWidth(0.5).strokeColor(COLOR_RULE).stroke();
    const labelWidth = layout.width * 0.72;
    if (spec.footer) {
        doc.font("Helvetica").fontSize(8).fillColor(COLOR_MUTED).text(clampLine(spec.footer, 80), layout.left, bottomY, {
            width: labelWidth,
            height: 12,
            lineGap: 0,
        });
    }
    doc
        .font("Helvetica")
        .fontSize(8)
        .fillColor(COLOR_MUTED)
        .text(`Página ${pageNumber} de ${totalPages}`, layout.left + labelWidth, bottomY, {
        width: layout.width - labelWidth,
        height: 12,
        align: "right",
        lineGap: 0,
    });
    doc.restore();
    doc.fillColor(COLOR_TEXT);
}
function drawHeading(doc, block) {
    const layout = layoutOf(doc);
    const size = HEADING_SIZES[block.level];
    doc.font("Helvetica-Bold").fontSize(size).fillColor("#0f172a");
    doc.y += block.level === 1 ? 8 : 5;
    ensureSpace(doc, size * 2);
    doc.text(block.text, layout.left, doc.y, { width: layout.width, lineGap: 1 });
    doc.y += 8;
    doc.fillColor(COLOR_TEXT);
}
function drawParagraph(doc, block) {
    const layout = layoutOf(doc);
    doc.font("Helvetica").fontSize(BODY_SIZE).fillColor(COLOR_TEXT);
    doc.text(block.text, layout.left, doc.y, {
        width: layout.width,
        align: block.align ?? "left",
        lineGap: 2,
    });
    doc.y += 7;
}
function drawList(doc, block) {
    const layout = layoutOf(doc);
    const indent = 18;
    const textWidth = layout.width - indent;
    block.items.forEach((item, index) => {
        const marker = block.ordered ? `${index + 1}.` : "\u2022";
        const text = item.length > 0 ? item : " ";
        doc.font("Helvetica").fontSize(BODY_SIZE).fillColor(COLOR_TEXT);
        const height = doc.heightOfString(text, { width: textWidth, lineGap: 1 });
        ensureSpace(doc, Math.min(height, 120));
        const y = doc.y;
        doc.text(marker, layout.left, y, { width: indent - 4, height: 14, lineGap: 1 });
        doc.text(text, layout.left + indent, y, { width: textWidth, lineGap: 1 });
        doc.y = Math.max(doc.y, y + height) + 2;
    });
    doc.y += 6;
}
function computeColumnWidths(block, totalWidth) {
    const count = block.columns.length;
    if (block.widths && block.widths.length === count) {
        const sum = block.widths.reduce((total, value) => total + value, 0) || 1;
        return block.widths.map((value) => (value / sum) * totalWidth);
    }
    const sampleStep = Math.max(1, Math.ceil(block.rows.length / 40));
    const weights = block.columns.map((column, index) => {
        let longest = Math.max(column.length, 4);
        for (let row = 0; row < block.rows.length; row += sampleStep) {
            longest = Math.max(longest, (block.rows[row][index] ?? "").length);
        }
        return Math.sqrt(longest);
    });
    const sum = weights.reduce((total, value) => total + value, 0) || 1;
    const raw = weights.map((value) => (value / sum) * totalWidth);
    const minWidth = totalWidth / (count * 4);
    const clamped = raw.map((value) => Math.max(value, minWidth));
    const scale = totalWidth / clamped.reduce((total, value) => total + value, 0);
    return clamped.map((value) => value * scale);
}
function measureRow(doc, cells, widths, font, size) {
    doc.font(font).fontSize(size);
    let height = 0;
    cells.forEach((cell, index) => {
        const available = Math.max(widths[index] - TABLE_PADDING * 2, 12);
        const cellHeight = doc.heightOfString(cell.length > 0 ? cell : " ", { width: available, lineGap: 1 });
        height = Math.max(height, cellHeight);
    });
    return height + TABLE_PADDING * 2;
}
function drawTable(doc, block) {
    const layout = layoutOf(doc);
    const widths = computeColumnWidths(block, layout.width);
    const bottom = () => doc.page.height - doc.page.margins.bottom;
    const drawGrid = (y, height) => {
        doc.save().lineWidth(0.5).strokeColor(COLOR_RULE);
        doc.rect(layout.left, y, layout.width, height).stroke();
        let x = layout.left;
        widths.slice(0, -1).forEach((columnWidth) => {
            x += columnWidth;
            doc.moveTo(x, y).lineTo(x, y + height).stroke();
        });
        doc.restore();
    };
    const drawHeader = () => {
        let height = measureRow(doc, block.columns, widths, "Helvetica-Bold", TABLE_SIZE);
        if (doc.y + height > bottom())
            doc.addPage();
        const y = doc.y;
        doc.save().rect(layout.left, y, layout.width, height).fill("#e8eef7").restore();
        doc.font("Helvetica-Bold").fontSize(TABLE_SIZE).fillColor("#0f172a");
        let x = layout.left;
        block.columns.forEach((column, index) => {
            doc.text(column, x + TABLE_PADDING, y + TABLE_PADDING, {
                width: Math.max(widths[index] - TABLE_PADDING * 2, 12),
                height: Math.max(height - TABLE_PADDING * 2, 8),
                lineGap: 1,
            });
            x += widths[index];
        });
        drawGrid(y, height);
        doc.fillColor(COLOR_TEXT);
        doc.y = y + height;
    };
    if (block.caption) {
        doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#374151");
        ensureSpace(doc, 20);
        doc.text(block.caption, layout.left, doc.y, { width: layout.width });
        doc.y += 4;
        doc.fillColor(COLOR_TEXT);
    }
    drawHeader();
    block.rows.forEach((row, rowIndex) => {
        const height = measureRow(doc, row, widths, "Helvetica", TABLE_SIZE);
        if (doc.y + height > bottom()) {
            doc.addPage();
            drawHeader();
        }
        const y = doc.y;
        if (rowIndex % 2 === 1) {
            doc.save().rect(layout.left, y, layout.width, height).fill("#f8fafc").restore();
        }
        doc.font("Helvetica").fontSize(TABLE_SIZE).fillColor(COLOR_TEXT);
        let x = layout.left;
        row.forEach((cell, index) => {
            doc.text(cell.length > 0 ? cell : " ", x + TABLE_PADDING, y + TABLE_PADDING, {
                width: Math.max(widths[index] - TABLE_PADDING * 2, 12),
                height: Math.max(height - TABLE_PADDING * 2, 8),
                lineGap: 1,
            });
            x += widths[index];
        });
        drawGrid(y, height);
        doc.y = y + height;
    });
    doc.y += 8;
}
function fitImage(block, natural, maxWidth, maxHeight) {
    let width = block.width ?? (natural ? natural.width * 0.75 : maxWidth);
    let height = block.height ?? (natural ? (width * natural.height) / natural.width : width * 0.6);
    if (block.height && !block.width && natural) {
        height = block.height;
        width = (height * natural.width) / natural.height;
    }
    if (width <= 0 || height <= 0) {
        width = maxWidth;
        height = maxWidth * 0.6;
    }
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    return { width: width * scale, height: height * scale };
}
async function drawImage(doc, block, context) {
    const resolved = await (0, images_1.resolveImageSource)(block.src, { readLocalImage: context.readLocalImage });
    const layout = layoutOf(doc);
    const size = fitImage(block, (0, images_1.imageDimensions)(resolved.bytes), layout.width, 420);
    ensureSpace(doc, size.height + 12);
    doc.image(resolved.bytes, layout.left, doc.y, { width: size.width, height: size.height });
    doc.y += size.height + 10;
}
async function drawChart(doc, block) {
    const png = await (0, charts_1.renderChartPng)(block.chart);
    const layout = layoutOf(doc);
    const ratio = 480 / 900;
    let width = layout.width;
    let height = width * ratio;
    if (height > 360) {
        height = 360;
        width = height / ratio;
    }
    ensureSpace(doc, height + (block.caption ? 28 : 12));
    doc.image(png, layout.left + (layout.width - width) / 2, doc.y, { width, height });
    doc.y += height + 6;
    if (block.caption) {
        doc.font("Helvetica-Oblique").fontSize(8.5).fillColor(COLOR_MUTED);
        doc.text(block.caption, layout.left, doc.y, { width: layout.width, align: "center" });
        doc.y += 4;
        doc.fillColor(COLOR_TEXT);
    }
}
function drawCode(doc, block) {
    const layout = layoutOf(doc);
    const inner = layout.width - 16;
    const text = block.code.length > 0 ? block.code : " ";
    doc.font("Courier").fontSize(CODE_SIZE);
    const measured = doc.heightOfString(text, { width: inner, lineGap: 2 }) + 12;
    const pageRoom = doc.page.height - doc.page.margins.top - doc.page.margins.bottom;
    const height = Math.min(measured, pageRoom);
    ensureSpace(doc, height);
    const y = doc.y;
    doc.save().rect(layout.left, y, layout.width, height).fill("#f3f4f6").restore();
    doc
        .font("Courier")
        .fontSize(CODE_SIZE)
        .fillColor(COLOR_TEXT)
        .text(text, layout.left + 8, y + 6, { width: inner, height: Math.max(height - 12, 8), lineGap: 2 });
    doc.y = y + height + 5;
    const note = block.language === "mermaid" ? MERMAID_NOTE : block.note;
    if (note) {
        doc.font("Helvetica-Oblique").fontSize(8).fillColor(COLOR_MUTED);
        doc.text(note, layout.left, doc.y, { width: layout.width });
        doc.y += 3;
    }
    doc.y += 4;
    doc.fillColor(COLOR_TEXT);
}
function drawQuote(doc, block) {
    const layout = layoutOf(doc);
    const inner = layout.width - 16;
    doc.font("Helvetica-Oblique").fontSize(BODY_SIZE);
    const height = doc.heightOfString(block.text, { width: inner, lineGap: 2 });
    ensureSpace(doc, Math.min(height, 200));
    const y = doc.y;
    doc.save().rect(layout.left, y, 2.5, Math.max(height, 10)).fill("#9ca3af").restore();
    doc.fillColor("#374151").text(block.text, layout.left + 12, y, { width: inner, lineGap: 2 });
    doc.y = Math.max(doc.y, y + height) + 8;
    doc.fillColor(COLOR_TEXT);
}
async function drawBlock(doc, block, context) {
    switch (block.type) {
        case "heading":
            drawHeading(doc, block);
            break;
        case "paragraph":
            drawParagraph(doc, block);
            break;
        case "list":
            drawList(doc, block);
            break;
        case "table":
            drawTable(doc, block);
            break;
        case "chart":
            await drawChart(doc, block);
            break;
        case "image":
            await drawImage(doc, block, context);
            break;
        case "code":
            drawCode(doc, block);
            break;
        case "quote":
            drawQuote(doc, block);
            break;
        case "pageBreak":
            doc.addPage();
            break;
        case "spacer":
            doc.y += block.size ?? 12;
            break;
        default:
            break;
    }
}
async function renderPdf(spec, context) {
    const doc = new pdfkit_1.default({
        size: "A4",
        margins: { top: PAGE_MARGIN, bottom: PAGE_MARGIN, left: PAGE_MARGIN, right: PAGE_MARGIN },
        bufferPages: true,
        info: {
            Title: spec.meta.title,
            Author: spec.meta.author ?? spec.meta.organization ?? "",
            Subject: spec.meta.subtitle ?? "",
            Keywords: (spec.meta.keywords ?? []).join(", "),
            Creator: "Packet Tools",
        },
    });
    const chunks = [];
    const finished = new Promise((resolve, reject) => {
        doc.on("data", (chunk) => chunks.push(chunk));
        doc.on("end", () => resolve(Buffer.concat(chunks)));
        doc.on("error", reject);
    });
    try {
        drawCover(doc, spec);
        doc.addPage();
        for (const block of spec.blocks) {
            await drawBlock(doc, block, context);
        }
        const range = doc.bufferedPageRange();
        const totalPages = range.count;
        for (let index = range.start; index < range.start + range.count; index += 1) {
            doc.switchToPage(index);
            drawPageFurniture(doc, spec, index - range.start + 1, totalPages);
        }
    }
    catch (error) {
        doc.end();
        await finished.catch(() => undefined);
        throw error;
    }
    doc.end();
    return { buffer: await finished, mimeType: render_1.REPORT_MIME_TYPES.pdf };
}
function createPdfRenderer() {
    return {
        format: "pdf",
        mimeType: render_1.REPORT_MIME_TYPES.pdf,
        render: renderPdf,
    };
}
//# sourceMappingURL=pdf.js.map
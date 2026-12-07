"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createDocxRenderer = createDocxRenderer;
const docx_1 = require("docx");
const charts_1 = require("./charts.js");
const images_1 = require("./images.js");
const render_1 = require("./render.js");
const CONTENT_TWIPS = 9026;
const BODY_SIZE = 21;
const TABLE_SIZE = 17;
const CODE_SIZE = 17;
const SMALL_SIZE = 16;
const ORDERED_LIST_REFERENCE = "packet-tools-ordered-list";
const MERMAID_NOTE = "Diagrama Mermaid: se conserva como código; la vista web lo renderiza.";
const COLOR_TEXT = "111827";
const COLOR_MUTED = "6B7280";
function alignmentOf(align) {
    switch (align) {
        case "center":
            return docx_1.AlignmentType.CENTER;
        case "right":
            return docx_1.AlignmentType.RIGHT;
        case "justify":
            return docx_1.AlignmentType.JUSTIFIED;
        default:
            return docx_1.AlignmentType.LEFT;
    }
}
function headings() {
    return {
        1: docx_1.HeadingLevel.HEADING_1,
        2: docx_1.HeadingLevel.HEADING_2,
        3: docx_1.HeadingLevel.HEADING_3,
    };
}
function metaLine(spec) {
    return [spec.meta.author, spec.meta.organization, spec.meta.date].filter(Boolean).join(" \u00b7 ");
}
function pushCover(spec, children) {
    children.push(new docx_1.Paragraph({ text: spec.meta.title, heading: docx_1.HeadingLevel.TITLE }));
    if (spec.meta.subtitle) {
        children.push(new docx_1.Paragraph({
            children: [new docx_1.TextRun({ text: spec.meta.subtitle, size: 26, color: "4B5563" })],
            spacing: { after: 120 },
        }));
    }
    const meta = metaLine(spec);
    if (meta.length > 0) {
        children.push(new docx_1.Paragraph({
            children: [new docx_1.TextRun({ text: meta, size: 20, color: COLOR_MUTED })],
            spacing: { after: 240 },
        }));
    }
    else {
        children.push(new docx_1.Paragraph({ spacing: { after: 240 } }));
    }
}
function pushHeading(block, children) {
    children.push(new docx_1.Paragraph({
        text: block.text,
        heading: headings()[block.level],
        spacing: { before: 240, after: 120 },
    }));
}
function pushParagraph(block, children) {
    children.push(new docx_1.Paragraph({
        children: [new docx_1.TextRun({ text: block.text, size: BODY_SIZE })],
        alignment: alignmentOf(block.align),
        spacing: { after: 120 },
    }));
}
function pushList(block, children) {
    block.items.forEach((item) => {
        const text = item.length > 0 ? item : " ";
        children.push(block.ordered
            ? new docx_1.Paragraph({
                text,
                numbering: { reference: ORDERED_LIST_REFERENCE, level: 0 },
                spacing: { after: 40 },
            })
            : new docx_1.Paragraph({ text, bullet: { level: 0 }, spacing: { after: 40 } }));
    });
}
function tableColumnWidths(block) {
    const count = block.columns.length;
    if (block.widths && block.widths.length === count) {
        const sum = block.widths.reduce((total, value) => total + value, 0) || 1;
        return block.widths.map((value) => Math.round((value / sum) * CONTENT_TWIPS));
    }
    const equal = Math.floor(CONTENT_TWIPS / count);
    return Array.from({ length: count }, () => equal);
}
function buildCell(text, width, options = {}) {
    return new docx_1.TableCell({
        width: { size: width, type: docx_1.WidthType.DXA },
        shading: options.shading ? { type: docx_1.ShadingType.CLEAR, color: "auto", fill: options.shading } : undefined,
        margins: { top: 40, bottom: 40, left: 80, right: 80 },
        children: [
            new docx_1.Paragraph({
                children: [
                    new docx_1.TextRun({ text: text.length > 0 ? text : " ", size: TABLE_SIZE, bold: options.bold ?? false }),
                ],
                spacing: { before: 0, after: 0 },
            }),
        ],
    });
}
function pushTable(block, children) {
    const widths = tableColumnWidths(block);
    if (block.caption) {
        children.push(new docx_1.Paragraph({
            children: [new docx_1.TextRun({ text: block.caption, size: 19, bold: true, color: "374151" })],
            spacing: { before: 120, after: 60 },
        }));
    }
    const rows = [
        new docx_1.TableRow({
            tableHeader: true,
            children: block.columns.map((column, index) => buildCell(column, widths[index], { bold: true, shading: "E8EEF7" })),
        }),
    ];
    block.rows.forEach((row, rowIndex) => {
        const shading = rowIndex % 2 === 1 ? "F8FAFC" : undefined;
        rows.push(new docx_1.TableRow({
            children: row.map((cell, index) => buildCell(cell, widths[index], { shading })),
        }));
    });
    children.push(new docx_1.Table({
        rows,
        width: { size: CONTENT_TWIPS, type: docx_1.WidthType.DXA },
        columnWidths: widths,
    }));
    children.push(new docx_1.Paragraph({ spacing: { after: 120 } }));
}
const DOCX_MAX_IMAGE_PX = 225_457;
function imageSize(block, natural) {
    const maxWidth = 560;
    const maxHeight = 720;
    let width = block.width ?? (natural ? natural.width : maxWidth);
    let height = block.height ?? (natural ? (width * natural.height) / natural.width : width * 0.6);
    if (block.height && !block.width && natural) {
        height = block.height;
        width = (height * natural.width) / natural.height;
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        width = maxWidth;
        height = maxWidth * 0.6;
    }
    const scale = Math.min(1, maxWidth / width, maxHeight / height, DOCX_MAX_IMAGE_PX / width, DOCX_MAX_IMAGE_PX / height);
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}
async function pushImage(block, children, context) {
    const resolved = await (0, images_1.resolveImageSource)(block.src, { readLocalImage: context.readLocalImage });
    const size = imageSize(block, (0, images_1.imageDimensions)(resolved.bytes));
    children.push(new docx_1.Paragraph({
        alignment: docx_1.AlignmentType.CENTER,
        spacing: { before: 120, after: 120 },
        children: [
            new docx_1.ImageRun({
                type: resolved.mimeType === "image/png" ? "png" : "jpg",
                data: resolved.bytes,
                transformation: size,
                altText: {
                    name: block.alt ?? "Imagen",
                    description: block.alt ?? "Imagen del informe",
                    title: block.alt ?? "Imagen",
                },
            }),
        ],
    }));
}
async function pushChart(block, children) {
    const png = await (0, charts_1.renderChartPng)(block.chart);
    const width = 560;
    const height = Math.round((width * 480) / 900);
    children.push(new docx_1.Paragraph({
        alignment: docx_1.AlignmentType.CENTER,
        spacing: { before: 120, after: 60 },
        children: [
            new docx_1.ImageRun({
                type: "png",
                data: png,
                transformation: { width, height },
                altText: {
                    name: "Gráfico",
                    description: block.chart.title ?? "Gráfico del informe",
                    title: block.chart.title ?? "Gráfico",
                },
            }),
        ],
    }));
    if (block.caption) {
        children.push(new docx_1.Paragraph({
            alignment: docx_1.AlignmentType.CENTER,
            children: [new docx_1.TextRun({ text: block.caption, size: SMALL_SIZE, italics: true, color: COLOR_MUTED })],
            spacing: { after: 120 },
        }));
    }
}
function pushCode(block, children) {
    const lines = block.code.length > 0 ? block.code.split("\n") : [" "];
    children.push(new docx_1.Paragraph({
        shading: { type: docx_1.ShadingType.CLEAR, color: "auto", fill: "F3F4F6" },
        spacing: { before: 120, after: 60 },
        children: lines.map((line, index) => new docx_1.TextRun({
            text: line.length > 0 ? line : " ",
            font: "Courier New",
            size: CODE_SIZE,
            break: index === 0 ? 0 : 1,
        })),
    }));
    const note = block.language === "mermaid" ? MERMAID_NOTE : block.note;
    if (note) {
        children.push(new docx_1.Paragraph({
            children: [new docx_1.TextRun({ text: note, size: SMALL_SIZE, italics: true, color: COLOR_MUTED })],
            spacing: { after: 120 },
        }));
    }
}
function pushQuote(block, children) {
    children.push(new docx_1.Paragraph({
        children: [new docx_1.TextRun({ text: block.text, size: BODY_SIZE, italics: true, color: "374151" })],
        indent: { left: 360 },
        border: { left: { style: docx_1.BorderStyle.SINGLE, size: 12, color: "9CA3AF", space: 8 } },
        spacing: { before: 120, after: 120 },
    }));
}
async function pushBlock(block, children, context) {
    switch (block.type) {
        case "heading":
            pushHeading(block, children);
            break;
        case "paragraph":
            pushParagraph(block, children);
            break;
        case "list":
            pushList(block, children);
            break;
        case "table":
            pushTable(block, children);
            break;
        case "chart":
            await pushChart(block, children);
            break;
        case "image":
            await pushImage(block, children, context);
            break;
        case "code":
            pushCode(block, children);
            break;
        case "quote":
            pushQuote(block, children);
            break;
        case "pageBreak":
            children.push(new docx_1.Paragraph({ children: [new docx_1.PageBreak()] }));
            break;
        case "spacer":
            children.push(new docx_1.Paragraph({ spacing: { after: Math.round((block.size ?? 12) * 20) } }));
            break;
        default:
            break;
    }
}
function buildHeader(spec) {
    return new docx_1.Header({
        children: [
            new docx_1.Paragraph({
                tabStops: [{ type: docx_1.TabStopType.RIGHT, position: CONTENT_TWIPS }],
                border: { bottom: { style: docx_1.BorderStyle.SINGLE, size: 4, color: "CBD5E1", space: 4 } },
                children: [
                    new docx_1.TextRun({ text: spec.header?.left ?? "", size: SMALL_SIZE, color: COLOR_MUTED }),
                    new docx_1.TextRun({ children: [new docx_1.Tab(), spec.header?.right ?? ""], size: SMALL_SIZE, color: COLOR_MUTED }),
                ],
            }),
        ],
    });
}
function buildFooter(spec) {
    return new docx_1.Footer({
        children: [
            new docx_1.Paragraph({
                tabStops: [{ type: docx_1.TabStopType.RIGHT, position: CONTENT_TWIPS }],
                children: [
                    new docx_1.TextRun({ text: spec.footer ?? "", size: SMALL_SIZE, color: COLOR_MUTED }),
                    new docx_1.TextRun({
                        children: [new docx_1.Tab(), "Página ", docx_1.PageNumber.CURRENT, " de ", docx_1.PageNumber.TOTAL_PAGES],
                        size: SMALL_SIZE,
                        color: COLOR_MUTED,
                    }),
                ],
            }),
        ],
    });
}
async function renderDocx(spec, context) {
    const children = [];
    pushCover(spec, children);
    for (const block of spec.blocks) {
        await pushBlock(block, children, context);
    }
    const document = new docx_1.Document({
        title: spec.meta.title,
        subject: spec.meta.subtitle,
        creator: spec.meta.author ?? spec.meta.organization ?? "Packet Tools",
        description: spec.meta.subtitle,
        keywords: (spec.meta.keywords ?? []).join(", "),
        numbering: {
            config: [
                {
                    reference: ORDERED_LIST_REFERENCE,
                    levels: [
                        {
                            level: 0,
                            format: docx_1.LevelFormat.DECIMAL,
                            text: "%1.",
                            alignment: docx_1.AlignmentType.START,
                        },
                    ],
                },
            ],
        },
        sections: [
            {
                properties: {},
                headers: { default: buildHeader(spec) },
                footers: { default: buildFooter(spec) },
                children,
            },
        ],
    });
    return { buffer: await docx_1.Packer.toBuffer(document), mimeType: render_1.REPORT_MIME_TYPES.docx };
}
function createDocxRenderer() {
    return {
        format: "docx",
        mimeType: render_1.REPORT_MIME_TYPES.docx,
        render: renderDocx,
    };
}
//# sourceMappingURL=docx.js.map
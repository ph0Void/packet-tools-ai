import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Tab,
  Table,
  TableCell,
  TableRow,
  TabStopType,
  TextRun,
  WidthType,
} from "docx";
import { renderChartPng } from "./charts";
import { imageDimensions, resolveImageSource } from "./images";
import { REPORT_MIME_TYPES, type RenderedReport, type ReportRenderer, type ReportRenderContext } from "./render";
import type {
  CodeBlock,
  ImageBlock,
  ListBlock,
  ParagraphBlock,
  QuoteBlock,
  ReportBlock,
  ReportSpec,
  TableBlock,
} from "./spec";

const CONTENT_TWIPS = 9026;
const BODY_SIZE = 21;
const TABLE_SIZE = 17;
const CODE_SIZE = 17;
const SMALL_SIZE = 16;
const ORDERED_LIST_REFERENCE = "packet-tools-ordered-list";

const MERMAID_NOTE = "Diagrama Mermaid: se conserva como código; la vista web lo renderiza.";

const COLOR_TEXT = "111827";
const COLOR_MUTED = "6B7280";

type Child = Paragraph | Table;

function alignmentOf(align?: ParagraphBlock["align"]): (typeof AlignmentType)[keyof typeof AlignmentType] {
  switch (align) {
    case "center":
      return AlignmentType.CENTER;
    case "right":
      return AlignmentType.RIGHT;
    case "justify":
      return AlignmentType.JUSTIFIED;
    default:
      return AlignmentType.LEFT;
  }
}

function headings(): Record<1 | 2 | 3, (typeof HeadingLevel)[keyof typeof HeadingLevel]> {
  return {
    1: HeadingLevel.HEADING_1,
    2: HeadingLevel.HEADING_2,
    3: HeadingLevel.HEADING_3,
  };
}

function metaLine(spec: ReportSpec): string {
  return [spec.meta.author, spec.meta.organization, spec.meta.date].filter(Boolean).join(" \u00b7 ");
}

function pushCover(spec: ReportSpec, children: Child[]): void {
  children.push(new Paragraph({ text: spec.meta.title, heading: HeadingLevel.TITLE }));

  if (spec.meta.subtitle) {
    children.push(
      new Paragraph({
        children: [new TextRun({ text: spec.meta.subtitle, size: 26, color: "4B5563" })],
        spacing: { after: 120 },
      }),
    );
  }

  const meta = metaLine(spec);
  if (meta.length > 0) {
    children.push(
      new Paragraph({
        children: [new TextRun({ text: meta, size: 20, color: COLOR_MUTED })],
        spacing: { after: 240 },
      }),
    );
  } else {
    children.push(new Paragraph({ spacing: { after: 240 } }));
  }
}

function pushHeading(block: { level: 1 | 2 | 3; text: string }, children: Child[]): void {
  children.push(
    new Paragraph({
      text: block.text,
      heading: headings()[block.level],
      spacing: { before: 240, after: 120 },
    }),
  );
}

function pushParagraph(block: ParagraphBlock, children: Child[]): void {
  children.push(
    new Paragraph({
      children: [new TextRun({ text: block.text, size: BODY_SIZE })],
      alignment: alignmentOf(block.align),
      spacing: { after: 120 },
    }),
  );
}

function pushList(block: ListBlock, children: Child[]): void {
  block.items.forEach((item) => {
    const text = item.length > 0 ? item : " ";

    children.push(
      block.ordered
        ? new Paragraph({
            text,
            numbering: { reference: ORDERED_LIST_REFERENCE, level: 0 },
            spacing: { after: 40 },
          })
        : new Paragraph({ text, bullet: { level: 0 }, spacing: { after: 40 } }),
    );
  });
}

function tableColumnWidths(block: TableBlock): number[] {
  const count = block.columns.length;

  if (block.widths && block.widths.length === count) {
    const sum = block.widths.reduce((total, value) => total + value, 0) || 1;
    return block.widths.map((value) => Math.round((value / sum) * CONTENT_TWIPS));
  }

  const equal = Math.floor(CONTENT_TWIPS / count);
  return Array.from({ length: count }, () => equal);
}

function buildCell(text: string, width: number, options: { bold?: boolean; shading?: string } = {}): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    shading: options.shading ? { type: ShadingType.CLEAR, color: "auto", fill: options.shading } : undefined,
    margins: { top: 40, bottom: 40, left: 80, right: 80 },
    children: [
      new Paragraph({
        children: [
          new TextRun({ text: text.length > 0 ? text : " ", size: TABLE_SIZE, bold: options.bold ?? false }),
        ],
        spacing: { before: 0, after: 0 },
      }),
    ],
  });
}

function pushTable(block: TableBlock, children: Child[]): void {
  const widths = tableColumnWidths(block);

  if (block.caption) {
    children.push(
      new Paragraph({
        children: [new TextRun({ text: block.caption, size: 19, bold: true, color: "374151" })],
        spacing: { before: 120, after: 60 },
      }),
    );
  }

  const rows: TableRow[] = [
    new TableRow({
      tableHeader: true,
      children: block.columns.map((column, index) => buildCell(column, widths[index], { bold: true, shading: "E8EEF7" })),
    }),
  ];

  block.rows.forEach((row, rowIndex) => {
    const shading = rowIndex % 2 === 1 ? "F8FAFC" : undefined;
    rows.push(
      new TableRow({
        children: row.map((cell, index) => buildCell(cell, widths[index], { shading })),
      }),
    );
  });

  children.push(
    new Table({
      rows,
      width: { size: CONTENT_TWIPS, type: WidthType.DXA },
      columnWidths: widths,
    }),
  );
  children.push(new Paragraph({ spacing: { after: 120 } }));
}

const DOCX_MAX_IMAGE_PX = 225_457;

function imageSize(
  block: ImageBlock,
  natural: { width: number; height: number } | null,
): { width: number; height: number } {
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

  const scale = Math.min(
    1,
    maxWidth / width,
    maxHeight / height,
    DOCX_MAX_IMAGE_PX / width,
    DOCX_MAX_IMAGE_PX / height,
  );

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

async function pushImage(block: ImageBlock, children: Child[], context: ReportRenderContext): Promise<void> {
  const resolved = await resolveImageSource(block.src, { readLocalImage: context.readLocalImage });
  const size = imageSize(block, imageDimensions(resolved.bytes));

  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 120 },
      children: [
        new ImageRun({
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
    }),
  );
}

async function pushChart(block: Extract<ReportBlock, { type: "chart" }>, children: Child[]): Promise<void> {
  const png = await renderChartPng(block.chart);
  const width = 560;
  const height = Math.round((width * 480) / 900);

  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 60 },
      children: [
        new ImageRun({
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
    }),
  );

  if (block.caption) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: block.caption, size: SMALL_SIZE, italics: true, color: COLOR_MUTED })],
        spacing: { after: 120 },
      }),
    );
  }
}

function pushCode(block: CodeBlock, children: Child[]): void {
  const lines = block.code.length > 0 ? block.code.split("\n") : [" "];

  children.push(
    new Paragraph({
      shading: { type: ShadingType.CLEAR, color: "auto", fill: "F3F4F6" },
      spacing: { before: 120, after: 60 },
      children: lines.map(
        (line, index) =>
          new TextRun({
            text: line.length > 0 ? line : " ",
            font: "Courier New",
            size: CODE_SIZE,
            break: index === 0 ? 0 : 1,
          }),
      ),
    }),
  );

  const note = block.language === "mermaid" ? MERMAID_NOTE : block.note;
  if (note) {
    children.push(
      new Paragraph({
        children: [new TextRun({ text: note, size: SMALL_SIZE, italics: true, color: COLOR_MUTED })],
        spacing: { after: 120 },
      }),
    );
  }
}

function pushQuote(block: QuoteBlock, children: Child[]): void {
  children.push(
    new Paragraph({
      children: [new TextRun({ text: block.text, size: BODY_SIZE, italics: true, color: "374151" })],
      indent: { left: 360 },
      border: { left: { style: BorderStyle.SINGLE, size: 12, color: "9CA3AF", space: 8 } },
      spacing: { before: 120, after: 120 },
    }),
  );
}

async function pushBlock(block: ReportBlock, children: Child[], context: ReportRenderContext): Promise<void> {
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
      children.push(new Paragraph({ children: [new PageBreak()] }));
      break;
    case "spacer":
      children.push(new Paragraph({ spacing: { after: Math.round((block.size ?? 12) * 20) } }));
      break;
    default:
      break;
  }
}

function buildHeader(spec: ReportSpec): Header {
  return new Header({
    children: [
      new Paragraph({
        tabStops: [{ type: TabStopType.RIGHT, position: CONTENT_TWIPS }],
        border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1", space: 4 } },
        children: [
          new TextRun({ text: spec.header?.left ?? "", size: SMALL_SIZE, color: COLOR_MUTED }),
          new TextRun({ children: [new Tab(), spec.header?.right ?? ""], size: SMALL_SIZE, color: COLOR_MUTED }),
        ],
      }),
    ],
  });
}

function buildFooter(spec: ReportSpec): Footer {
  return new Footer({
    children: [
      new Paragraph({
        tabStops: [{ type: TabStopType.RIGHT, position: CONTENT_TWIPS }],
        children: [
          new TextRun({ text: spec.footer ?? "", size: SMALL_SIZE, color: COLOR_MUTED }),
          new TextRun({
            children: [new Tab(), "Página ", PageNumber.CURRENT, " de ", PageNumber.TOTAL_PAGES],
            size: SMALL_SIZE,
            color: COLOR_MUTED,
          }),
        ],
      }),
    ],
  });
}

async function renderDocx(spec: ReportSpec, context: ReportRenderContext): Promise<RenderedReport> {
  const children: Child[] = [];
  pushCover(spec, children);

  for (const block of spec.blocks) {
    await pushBlock(block, children, context);
  }

  const document = new Document({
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
              format: LevelFormat.DECIMAL,
              text: "%1.",
              alignment: AlignmentType.START,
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

  return { buffer: await Packer.toBuffer(document), mimeType: REPORT_MIME_TYPES.docx };
}

export function createDocxRenderer(): ReportRenderer {
  return {
    format: "docx",
    mimeType: REPORT_MIME_TYPES.docx,
    render: renderDocx,
  };
}

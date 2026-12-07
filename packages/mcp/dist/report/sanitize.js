"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeText = sanitizeText;
exports.markdownToBlocks = markdownToBlocks;
const limits_1 = require("./limits.js");
const SCRIPT_OR_STYLE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const HTML_TAG = /<[^>]*>/g;
const HTML_ENTITY = /&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});/g;
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F]/g;
const REPEATED_SPACES = /[ ]{2,}/g;
const REPEATED_NEWLINES = /\n{3,}/g;
const BLOCK_START = /^\s*(?:```|#{1,3}\s+|\||>|[-*+]\s+|\d+\.\s+)/;
const HORIZONTAL_RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE_OPEN = /^\s*```\s*([A-Za-z0-9_+-]*)\s*$/;
const FENCE_CLOSE = /^\s*```\s*$/;
const HEADING = /^(#{1,3})\s+(.+)$/;
const LIST_ITEM = /^\s*([-*+]|\d+\.)\s+(.*)$/;
const BLOCKQUOTE = /^\s*>\s?(.*)$/;
const TABLE_SEPARATOR_CELL = /^:?-{1,}:?$/;
function sanitizeText(input) {
    if (typeof input !== "string" || input.length === 0)
        return "";
    const cleaned = input
        .replace(SCRIPT_OR_STYLE, "")
        .replace(HTML_COMMENT, "")
        .replace(HTML_TAG, "")
        .replace(HTML_ENTITY, "")
        .replace(CONTROL_CHARS, "")
        .replace(REPEATED_SPACES, " ")
        .replace(REPEATED_NEWLINES, "\n\n")
        .trim();
    return cleaned.length > limits_1.MAX_TEXT_CHARS ? cleaned.slice(0, limits_1.MAX_TEXT_CHARS) : cleaned;
}
function splitTableRow(line) {
    const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    return trimmed.split("|").map((cell) => cell.trim());
}
function isTableSeparator(line) {
    if (line === undefined || !line.trim().startsWith("|"))
        return false;
    const cells = splitTableRow(line);
    return cells.length > 0 && cells.every((cell) => TABLE_SEPARATOR_CELL.test(cell));
}
function normalizeCells(cells, width) {
    const sanitized = cells.slice(0, width).map((cell) => sanitizeText(cell));
    while (sanitized.length < width)
        sanitized.push("");
    return sanitized;
}
function markdownToBlocks(markdown) {
    const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
    const blocks = [];
    let index = 0;
    while (index < lines.length) {
        const line = lines[index];
        if (line.trim() === "" || HORIZONTAL_RULE.test(line)) {
            index += 1;
            continue;
        }
        if (FENCE_OPEN.test(line)) {
            const language = FENCE_OPEN.exec(line)?.[1]?.toLowerCase() || undefined;
            const body = [];
            index += 1;
            while (index < lines.length && !FENCE_CLOSE.test(lines[index])) {
                body.push(lines[index]);
                index += 1;
            }
            if (index < lines.length)
                index += 1;
            const code = sanitizeText(body.join("\n"));
            if (code !== "") {
                blocks.push(language === "mermaid"
                    ? { type: "code", language: "mermaid", code, note: "Mermaid diagram source" }
                    : language
                        ? { type: "code", language, code }
                        : { type: "code", code });
            }
            continue;
        }
        const heading = HEADING.exec(line);
        if (heading) {
            const text = sanitizeText(heading[2]);
            if (text !== "") {
                blocks.push({ type: "heading", level: heading[1].length, text });
            }
            index += 1;
            continue;
        }
        if (line.trim().startsWith("|") && isTableSeparator(lines[index + 1])) {
            const columns = splitTableRow(line)
                .map((cell) => sanitizeText(cell))
                .slice(0, 12);
            if (columns.length > 0) {
                const rows = [];
                index += 2;
                while (index < lines.length && lines[index].trim().startsWith("|")) {
                    rows.push(normalizeCells(splitTableRow(lines[index]), columns.length));
                    index += 1;
                }
                blocks.push({ type: "table", columns, rows });
                continue;
            }
        }
        if (BLOCKQUOTE.test(line)) {
            const parts = [];
            while (index < lines.length) {
                const quoted = BLOCKQUOTE.exec(lines[index]);
                if (!quoted)
                    break;
                parts.push(quoted[1]);
                index += 1;
            }
            const text = sanitizeText(parts.join(" "));
            if (text !== "")
                blocks.push({ type: "quote", text });
            continue;
        }
        const listItem = LIST_ITEM.exec(line);
        if (listItem) {
            const ordered = /^\d+\.$/.test(listItem[1]);
            const items = [];
            while (index < lines.length) {
                const current = LIST_ITEM.exec(lines[index]);
                if (!current)
                    break;
                const item = sanitizeText(current[2]);
                if (item !== "")
                    items.push(item);
                index += 1;
            }
            if (items.length > 0) {
                blocks.push({ type: "list", ordered, items: items.slice(0, 200) });
            }
            continue;
        }
        const parts = [lines[index]];
        index += 1;
        while (index < lines.length && lines[index].trim() !== "" && !BLOCK_START.test(lines[index])) {
            parts.push(lines[index]);
            index += 1;
        }
        const text = sanitizeText(parts.join(" "));
        if (text !== "")
            blocks.push({ type: "paragraph", text });
    }
    return blocks;
}
//# sourceMappingURL=sanitize.js.map
import { describe, expect, it } from "vitest";
import { markdownToBlocks, sanitizeText } from "@/report";

describe("sanitizeText", () => {
  it("removes script blocks with their content", () => {
    expect(sanitizeText("<script>alert(1)</script>")).toBe("");
    expect(sanitizeText("Antes <script>alert(1)</script> despues")).toBe("Antes despues");
  });

  it("removes style blocks", () => {
    expect(sanitizeText("<style>body{color:red}</style>Texto")).toBe("Texto");
  });

  it("unwraps inline tags", () => {
    expect(sanitizeText("<b>x</b>")).toBe("x");
    expect(sanitizeText("<p>Hola <strong>mundo</strong></p>")).toBe("Hola mundo");
  });

  it("removes event handlers and dangerous entities", () => {
    expect(sanitizeText("<img src=x onerror=\"alert(1)\">Hola")).toBe("Hola");
    expect(sanitizeText("a &lt;script&gt; b")).toBe("a script b");
  });

  it("strips control characters but keeps newlines and tabs", () => {
    expect(sanitizeText("a\u0000b\u0007c")).toBe("abc");
    expect(sanitizeText("linea1\nlinea2\tfin")).toBe("linea1\nlinea2\tfin");
  });

  it("collapses repeated spaces and truncates long input", () => {
    expect(sanitizeText("a     b")).toBe("a b");
    expect(sanitizeText("x".repeat(20_001))).toHaveLength(20_000);
  });
});

describe("markdownToBlocks", () => {
  it("parses headings, paragraphs and lists", () => {
    const blocks = markdownToBlocks(["# Titulo", "", "Un parrafo.", "", "- uno", "- dos", "", "1. primero"].join("\n"));

    expect(blocks[0]).toEqual({ type: "heading", level: 1, text: "Titulo" });
    expect(blocks[1]).toEqual({ type: "paragraph", text: "Un parrafo." });
    expect(blocks[2]).toEqual({ type: "list", ordered: false, items: ["uno", "dos"] });
    expect(blocks[3]).toEqual({ type: "list", ordered: true, items: ["primero"] });
  });

  it("parses tables with pipe separators", () => {
    const blocks = markdownToBlocks(
      ["| Equipo | Estado |", "| --- | --- |", "| R1 | up |", "| R2 | down |"].join("\n"),
    );

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      type: "table",
      columns: ["Equipo", "Estado"],
      rows: [
        ["R1", "up"],
        ["R2", "down"],
      ],
    });
  });

  it("pads and trims table rows to the header width", () => {
    const blocks = markdownToBlocks(["| A | B |", "| --- | --- |", "| solo |"].join("\n"));
    expect(blocks[0]).toMatchObject({ type: "table", rows: [["solo", ""]] });
  });

  it("parses quotes and fenced code", () => {
    const blocks = markdownToBlocks(["> cita citada", "", "```bash", "show run", "```"].join("\n"));

    expect(blocks[0]).toEqual({ type: "quote", text: "cita citada" });
    expect(blocks[1]).toEqual({ type: "code", language: "bash", code: "show run" });
  });

  it("keeps mermaid fences as code with language mermaid", () => {
    const blocks = markdownToBlocks(["```mermaid", "graph TD;", "```"].join("\n"));

    expect(blocks[0]).toMatchObject({ type: "code", language: "mermaid" });
    expect(blocks[0].type === "code" && blocks[0].note).toBeTruthy();
  });

  it("never emits executable HTML", () => {
    const blocks = markdownToBlocks('<script>alert("x")</script>\n<img src=x onerror="alert(1)">Texto limpio');
    const serialized = JSON.stringify(blocks);

    expect(serialized).not.toContain("<script");
    expect(serialized).not.toContain("onerror");
    expect(blocks.some((block) => block.type === "paragraph" && block.text === "Texto limpio")).toBe(true);
  });

  it("returns an empty list for empty input", () => {
    expect(markdownToBlocks("\n\n \n")).toEqual([]);
  });
});

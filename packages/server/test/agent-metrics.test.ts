import { describe, expect, it } from "vitest";
import { estimarTokens, estimarTokensMensajes } from "@/agent/deep/metrics";

describe("estimarTokensMensajes con adjuntos", () => {
  it("una imagen binaria cuenta como adjunto y no serializa cada byte", () => {
    const mensaje = {
      role: "user",
      content: [
        { type: "text", text: "describe la imagen" },
        { type: "file", mediaType: "image/png", data: Buffer.alloc(316_150, 1) },
      ],
    };

    const estimado = estimarTokensMensajes([mensaje]);
    expect(estimado).toBeGreaterThanOrEqual(1500);
    expect(estimado).toBeLessThan(5000);
    expect(estimado).not.toBeGreaterThan(282_000);
  });

  it("un documento binario cuenta 4000 tokens y el texto extra se suma", () => {
    const soloDocumento = estimarTokensMensajes([
      {
        content: [
          { type: "file", mediaType: "application/pdf", data: Buffer.alloc(2_000, 1) },
        ],
      },
    ]);
    expect(soloDocumento).toBe(4000);

    const conTexto = estimarTokensMensajes([
      {
        content: [
          { type: "text", text: "resumen del pdf" },
          { type: "file", mediaType: "application/pdf", data: Buffer.alloc(2_000, 1) },
        ],
      },
    ]);
    expect(conTexto).toBeGreaterThan(4000);
    expect(conTexto).toBe(4000 + estimarTokens("resumen del pdf"));
  });

  it("un data string se estima por longitud", () => {
    const data = "x".repeat(400);
    expect(
      estimarTokensMensajes([
        {
          content: [{ type: "file", mediaType: "application/pdf", data }],
        },
      ]),
    ).toBe(estimarTokens(data));
  });

  it("el texto plano se mantiene igual que estimarTokens", () => {
    const estimado = estimarTokensMensajes([{ content: "hola mundo" }]);
    expect(estimado).toBe(estimarTokens("hola mundo"));
    expect(estimado).toBe(Math.ceil("hola mundo".length / 4));
  });
});

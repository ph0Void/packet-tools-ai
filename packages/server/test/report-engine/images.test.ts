import { describe, expect, it } from "vitest";
import { MAX_IMAGE_BYTES, ReportImageError, imageDimensions, resolveImageSource } from "@/report";
import { makePng } from "./helpers";

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PNG_1X1_BYTES = Buffer.from(PNG_1X1_BASE64, "base64");

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ReportImageError);
    return (error as ReportImageError).code;
  }
  throw new Error("Expected resolveImageSource to reject");
}

describe("resolveImageSource", () => {
  it("accepts a valid base64 png data uri", async () => {
    const image = await resolveImageSource(`data:image/png;base64,${PNG_1X1_BASE64}`);

    expect(image.mimeType).toBe("image/png");
    expect(image.bytes.equals(PNG_1X1_BYTES)).toBe(true);
  });

  it("accepts a data uri with line breaks", async () => {
    const chunks = PNG_1X1_BASE64.match(/.{1,32}/g) ?? [];
    const image = await resolveImageSource(`data:image/png;base64,${chunks.join("\n")}`);

    expect(image.bytes.equals(PNG_1X1_BYTES)).toBe(true);
  });

  it("rejects remote urls", async () => {
    expect(await codeOf(resolveImageSource("https://example.com/foto.png"))).toBe("UNSUPPORTED_SCHEME");
    expect(await codeOf(resolveImageSource("http://example.com/foto.png"))).toBe("UNSUPPORTED_SCHEME");
    expect(await codeOf(resolveImageSource("file:///tmp/foto.png"))).toBe("UNSUPPORTED_SCHEME");
  });

  it("rejects path traversal and windows drives", async () => {
    expect(await codeOf(resolveImageSource("images/../../secret.png"))).toBe("INVALID_SOURCE");
    expect(await codeOf(resolveImageSource("C:\\temp\\foto.png"))).toBe("UNSUPPORTED_SCHEME");
    expect(await codeOf(resolveImageSource("/etc/passwd.png"))).toBe("INVALID_SOURCE");
  });

  it("rejects invalid base64 payloads", async () => {
    expect(await codeOf(resolveImageSource("data:image/png;base64,not*a*base64"))).toBe("INVALID_BASE64");
    expect(await codeOf(resolveImageSource("data:image/png;base64,"))).toBe("INVALID_BASE64");
  });

  it("rejects unsupported data uri formats", async () => {
    expect(await codeOf(resolveImageSource("data:image/svg+xml;base64,PHN2Zy8+"))).toBe("UNSUPPORTED_MIME");
    expect(await codeOf(resolveImageSource(`data:image/gif;base64,${PNG_1X1_BASE64}`))).toBe("UNSUPPORTED_MIME");
    expect(await codeOf(resolveImageSource(`data:image/webp;base64,${PNG_1X1_BASE64}`))).toBe("UNSUPPORTED_MIME");
  });

  it("rejects a data uri whose declared mime does not match its content", async () => {
    expect(await codeOf(resolveImageSource(`data:image/jpeg;base64,${PNG_1X1_BASE64}`))).toBe("UNSUPPORTED_MIME");
  });

  it("rejects gif and webp bytes from a reader", async () => {
    const gif = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(32)]);
    const webp = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4), Buffer.from("WEBP", "latin1"), Buffer.alloc(16)]);

    expect(await codeOf(resolveImageSource("images/a.gif", { readLocalImage: () => gif }))).toBe("UNSUPPORTED_MIME");
    expect(await codeOf(resolveImageSource("images/a.webp", { readLocalImage: () => webp }))).toBe("UNSUPPORTED_MIME");
  });

  it("rejects images over the byte limit", async () => {
    const code = await codeOf(
      resolveImageSource("images/grande.png", {
        readLocalImage: () => Buffer.alloc(MAX_IMAGE_BYTES + 1),
      }),
    );

    expect(code).toBe("TOO_LARGE");
  });

  it("rejects relative paths without a reader", async () => {
    expect(await codeOf(resolveImageSource("images/foto.png"))).toBe("NO_READER");
  });

  it("reads relative paths through the callback", async () => {
    const seen: string[] = [];
    const image = await resolveImageSource("images\\topologia.png", {
      readLocalImage: (relativePath) => {
        seen.push(relativePath);
        return PNG_1X1_BYTES;
      },
    });

    expect(seen).toEqual(["images/topologia.png"]);
    expect(image.mimeType).toBe("image/png");
    expect(image.bytes.length).toBe(PNG_1X1_BYTES.length);
  });

  it("propagates reader failures as READ_FAILED", async () => {
    const code = await codeOf(
      resolveImageSource("images/foto.png", {
        readLocalImage: () => {
          throw new Error("ENOENT");
        },
      }),
    );

    expect(code).toBe("READ_FAILED");
  });
});

describe("imageDimensions", () => {
  it("reads the size of a resvg generated png", () => {
    const png = makePng(320, 180);

    expect(imageDimensions(png)).toEqual({ width: 320, height: 180 });
  });

  it("reads the size of the minimal fixture png", () => {
    expect(imageDimensions(PNG_1X1_BYTES)).toEqual({ width: 1, height: 1 });
  });

  it("reads the size of a jpeg header", () => {
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x32, 0x00, 0x64, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11,
      0x01, 0x03, 0x11, 0x01,
    ]);

    expect(imageDimensions(jpeg)).toEqual({ width: 100, height: 50 });
  });

  it("returns null for unknown content", () => {
    expect(imageDimensions(Buffer.alloc(0))).toBeNull();
    expect(imageDimensions(Buffer.from("no soy una imagen", "utf8"))).toBeNull();
  });
});

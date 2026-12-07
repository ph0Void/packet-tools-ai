import { MAX_IMAGE_BYTES } from "./limits";

export type ImageMimeType = "image/png" | "image/jpeg";

export type ReportImageCode =
  | "INVALID_SOURCE"
  | "UNSUPPORTED_SCHEME"
  | "UNSUPPORTED_MIME"
  | "INVALID_BASE64"
  | "TOO_LARGE"
  | "NO_READER"
  | "READ_FAILED";

export class ReportImageError extends Error {
  readonly code: ReportImageCode;
  readonly details: Record<string, unknown>;

  constructor(code: ReportImageCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ReportImageError";
    this.code = code;
    this.details = details;
  }
}

export interface ResolveImageOptions {
  readLocalImage?: (relativePath: string) => Promise<Buffer> | Buffer;
  maxBytes?: number;
}

export interface ResolvedImage {
  bytes: Buffer;
  mimeType: ImageMimeType;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

const DATA_URI = /^data:(image\/(?:png|jpeg));base64,([\s\S]*)$/i;
const BASE64_BODY = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const URL_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

function isPng(bytes: Buffer): boolean {
  return bytes.length >= 8 && PNG_SIGNATURE.every((value, index) => bytes[index] === value);
}

function isJpeg(bytes: Buffer): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function unsupportedFormatError(bytes: Buffer, source: string): ReportImageError {
  const header = bytes.subarray(0, 12).toString("latin1");

  if (header.startsWith("GIF8")) {
    return new ReportImageError("UNSUPPORTED_MIME", "GIF images must be converted to PNG or JPEG before rendering", {
      source,
      detected: "image/gif",
    });
  }
  if (header.startsWith("RIFF") && bytes.subarray(8, 12).toString("latin1") === "WEBP") {
    return new ReportImageError("UNSUPPORTED_MIME", "WebP images must be converted to PNG or JPEG before rendering", {
      source,
      detected: "image/webp",
    });
  }

  return new ReportImageError("UNSUPPORTED_MIME", "Only PNG and JPEG images are supported", { source });
}

function detectMimeType(bytes: Buffer): ImageMimeType | undefined {
  if (isPng(bytes)) return "image/png";
  if (isJpeg(bytes)) return "image/jpeg";
  return undefined;
}

function jpegDimensions(bytes: Buffer): ImageDimensions | null {
  let offset = 2;

  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }

    const length = bytes.readUInt16BE(offset + 2);
    const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

    if (isStartOfFrame) {
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      return width > 0 && height > 0 ? { width, height } : null;
    }

    if (length < 2) return null;
    offset += 2 + length;
  }

  return null;
}

export function imageDimensions(bytes: Buffer): ImageDimensions | null {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) return null;

  if (isPng(bytes)) {
    if (bytes.length < 24) return null;
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (isJpeg(bytes)) return jpegDimensions(bytes);

  return null;
}

function decodeDataUri(source: string, maxBytes: number): ResolvedImage {
  const match = DATA_URI.exec(source);
  if (!match) {
    throw new ReportImageError(
      "UNSUPPORTED_MIME",
      "Only base64 data URIs of type image/png or image/jpeg are supported",
    );
  }

  const mimeType = match[1].toLowerCase() as ImageMimeType;
  const payload = match[2].replace(/\s+/g, "");

  if (payload === "" || !BASE64_BODY.test(payload)) {
    throw new ReportImageError("INVALID_BASE64", "The data URI payload is not valid base64", { mimeType });
  }

  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  const estimatedBytes = (payload.length / 4) * 3 - padding;
  if (estimatedBytes > maxBytes) {
    throw new ReportImageError("TOO_LARGE", `Image exceeds the ${maxBytes} byte limit`, {
      sizeBytes: estimatedBytes,
      limit: maxBytes,
    });
  }

  const bytes = Buffer.from(payload, "base64");
  if (bytes.length === 0) {
    throw new ReportImageError("INVALID_BASE64", "The data URI payload is empty");
  }
  if (bytes.length > maxBytes) {
    throw new ReportImageError("TOO_LARGE", `Image exceeds the ${maxBytes} byte limit`, {
      sizeBytes: bytes.length,
      limit: maxBytes,
    });
  }

  const detected = detectMimeType(bytes);
  if (!detected) throw unsupportedFormatError(bytes, "data-uri");
  if (detected !== mimeType) {
    throw new ReportImageError("UNSUPPORTED_MIME", "The data URI mime type does not match its content", {
      declared: mimeType,
      detected,
    });
  }

  return { bytes, mimeType };
}

function validateRelativePath(source: string): string {
  const normalized = source.replace(/\\/g, "/");

  if (normalized.startsWith("//")) {
    throw new ReportImageError("INVALID_SOURCE", "UNC image paths are not allowed");
  }
  if (normalized.startsWith("/")) {
    throw new ReportImageError("INVALID_SOURCE", "Absolute image paths are not allowed");
  }
  if (normalized.split("/").includes("..")) {
    throw new ReportImageError("INVALID_SOURCE", "Path traversal is not allowed in image paths");
  }
  if (normalized.trim() === "." || normalized.trim() === "") {
    throw new ReportImageError("INVALID_SOURCE", "Image path is empty");
  }

  return normalized.replace(/^\.\//, "");
}

export async function resolveImageSource(src: string, options: ResolveImageOptions = {}): Promise<ResolvedImage> {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const source = typeof src === "string" ? src.trim() : "";

  if (source === "") {
    throw new ReportImageError("INVALID_SOURCE", "Image source is empty");
  }

  if (/^data:/i.test(source)) {
    return decodeDataUri(source, maxBytes);
  }

  if (URL_SCHEME.test(source)) {
    throw new ReportImageError("UNSUPPORTED_SCHEME", "Remote and absolute image sources are not allowed", {
      source: source.slice(0, 80),
    });
  }

  const relativePath = validateRelativePath(source);

  if (!options.readLocalImage) {
    throw new ReportImageError("NO_READER", "Reading local images requires a readLocalImage reader", {
      path: relativePath,
    });
  }

  let bytes: Buffer;
  try {
    bytes = await options.readLocalImage(relativePath);
  } catch (error) {
    throw new ReportImageError("READ_FAILED", `Could not read image "${relativePath}"`, {
      path: relativePath,
      cause: error instanceof Error ? error.message : String(error),
    });
  }

  if (!Buffer.isBuffer(bytes)) {
    throw new ReportImageError("READ_FAILED", `The reader returned no bytes for "${relativePath}"`, {
      path: relativePath,
    });
  }
  if (bytes.length > maxBytes) {
    throw new ReportImageError("TOO_LARGE", `Image exceeds the ${maxBytes} byte limit`, {
      path: relativePath,
      sizeBytes: bytes.length,
      limit: maxBytes,
    });
  }

  const mimeType = detectMimeType(bytes);
  if (!mimeType) throw unsupportedFormatError(bytes, relativePath);

  return { bytes, mimeType };
}

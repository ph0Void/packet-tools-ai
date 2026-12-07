import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import { envConfig } from "@/config/EnvConfig";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import type { Role, ReportFormat } from "@/prisma/generated/enums";
import type { Report } from "@/prisma/generated/client";
import {
  calcularSha256,
  nombreSeguro,
  resolverRutaDeAdjunto,
} from "@/api/router/adjuntos";

/**
 * Única capa de escritura sobre `Report`. El contenido NO vive en la base: se escribe en
 * `REPORTS_DIR` con ruta derivada del `sha256` (mismo criterio que los adjuntos D6) y la
 * fila sólo guarda metadatos.
 */

export const MIME_POR_FORMATO: Record<ReportFormat, string> = {
  PDF: "application/pdf",
  DOCX: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export const EXTENSION_POR_FORMATO: Record<ReportFormat, string> = {
  PDF: "pdf",
  DOCX: "docx",
};

export class ReportNoEncontradoError extends Error {
  constructor(id: string) {
    super(`No existe el informe '${id}'`);
    this.name = "ReportNoEncontradoError";
  }
}

export class ReportSinPermisoError extends Error {
  constructor(id: string) {
    super(`No tienes permiso sobre el informe '${id}'`);
    this.name = "ReportSinPermisoError";
  }
}

export class ReportDemasiadoGrandeError extends Error {
  constructor(
    readonly sizeBytes: number,
    readonly limite: number,
  ) {
    super(
      `El informe ocupa ${sizeBytes} bytes y el máximo permitido es de ${limite} bytes`,
    );
    this.name = "ReportDemasiadoGrandeError";
  }
}

export class ReportFormatoInvalidoError extends Error {
  constructor(readonly formato: string) {
    super(`El formato '${formato}' no está admitido (sólo PDF y DOCX)`);
    this.name = "ReportFormatoInvalidoError";
  }
}

export interface AccesoInforme {
  userId: string;
  role: Role;
}

export interface CrearInformeEntrada {
  userId: string;
  chatId?: string | null;
  title: string;
  format: ReportFormat | string;
  buffer: Buffer;
  expiresAt?: Date | null;
}

/** Resolución dinámica (no constante de módulo) para que los tests puedan aislar el directorio. */
export function directorioInformes(): string {
  return path.resolve(process.cwd(), envConfig.REPORTS_DIR);
}

export function esFormatoValido(formato: string): formato is ReportFormat {
  return Object.prototype.hasOwnProperty.call(MIME_POR_FORMATO, formato);
}

function whereDeAcceso({ userId, role }: AccesoInforme) {
  return role === "ADMIN" ? {} : { userId };
}

export function puedeAcceder(
  informe: Pick<Report, "userId">,
  { userId, role }: AccesoInforme,
): boolean {
  if (role === "ADMIN") return true;
  return informe.userId !== null && informe.userId === userId;
}

export async function crearInforme(entrada: CrearInformeEntrada): Promise<Report> {
  const formato = String(entrada.format).toUpperCase();
  if (!esFormatoValido(formato)) throw new ReportFormatoInvalidoError(formato);

  const bytes = Buffer.isBuffer(entrada.buffer)
    ? entrada.buffer
    : Buffer.from(entrada.buffer ?? "");
  const limite = envConfig.REPORT_MAX_BYTES;
  if (bytes.length > limite) {
    throw new ReportDemasiadoGrandeError(bytes.length, limite);
  }

  const sha256 = calcularSha256(bytes);
  const storagePath = `${sha256.slice(0, 2)}/${sha256}.${EXTENSION_POR_FORMATO[formato]}`;
  const baseDir = directorioInformes();
  const destino = resolverRutaDeAdjunto(baseDir, storagePath);
  if (!destino) throw new Error("Ruta de informe no válida");

  await escribirAtomico(destino, bytes);

  try {
    return await prismaClient.report.create({
      data: {
        userId: entrada.userId,
        chatId: entrada.chatId ?? null,
        title: entrada.title,
        format: formato,
        mimeType: MIME_POR_FORMATO[formato],
        storagePath,
        sha256,
        sizeBytes: bytes.length,
        status: "READY",
        expiresAt: entrada.expiresAt ?? null,
      },
    });
  } catch (error) {
    await fs.rm(destino, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function listarInformes(acceso: AccesoInforme): Promise<Report[]> {
  return prismaClient.report.findMany({
    where: whereDeAcceso(acceso),
    orderBy: { createdAt: "desc" },
  });
}

export async function obtenerInforme(id: string): Promise<Report | null> {
  return prismaClient.report.findUnique({ where: { id } });
}

export async function leerContenido(informe: Report): Promise<Buffer> {
  const destino = resolverRutaDeAdjunto(directorioInformes(), informe.storagePath);
  if (!destino) throw new ReportNoEncontradoError(informe.id);
  try {
    return await fs.readFile(destino);
  } catch {
    throw new ReportNoEncontradoError(informe.id);
  }
}

export async function eliminarInforme(
  acceso: AccesoInforme & { id: string },
): Promise<Report> {
  const informe = await obtenerInforme(acceso.id);
  if (!informe) throw new ReportNoEncontradoError(acceso.id);
  if (!puedeAcceder(informe, acceso)) throw new ReportSinPermisoError(acceso.id);

  await borrarArchivo(informe.storagePath);
  return prismaClient.report.delete({ where: { id: informe.id } });
}

export async function limpiarExpirados(): Promise<{ eliminados: number; bytes: number }> {
  const expirados = await prismaClient.report.findMany({
    where: { expiresAt: { lt: new Date() } },
  });
  if (expirados.length === 0) return { eliminados: 0, bytes: 0 };

  for (const informe of expirados) await borrarArchivo(informe.storagePath);

  const { count } = await prismaClient.report.deleteMany({
    where: { id: { in: expirados.map((informe) => informe.id) } },
  });
  const bytes = expirados.reduce((total, informe) => total + informe.sizeBytes, 0);
  return { eliminados: count, bytes };
}

export function nombreDeDescarga(
  informe: Pick<Report, "title" | "format">,
): string {
  const extension = EXTENSION_POR_FORMATO[informe.format] ?? "pdf";
  const base = nombreSeguro(informe.title).replace(/\.{2,}/g, ".");
  if (base.toLowerCase().endsWith(`.${extension}`)) return base;
  return `${base}.${extension}`;
}

async function escribirAtomico(destino: string, bytes: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(destino), { recursive: true });
  const temporal = `${destino}.tmp-${randomUUID()}`;
  try {
    await fs.writeFile(temporal, bytes, { flag: "wx" });
    await fs.rename(temporal, destino);
  } catch (error) {
    await fs.rm(temporal, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function borrarArchivo(storagePath: string): Promise<void> {
  const destino = resolverRutaDeAdjunto(directorioInformes(), storagePath);
  if (!destino) return;
  await fs.rm(destino, { force: true }).catch(() => undefined);
}

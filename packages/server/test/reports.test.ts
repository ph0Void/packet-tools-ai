import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Agent } from "superagent";
import type { Request } from "express";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { envConfig } from "@/config/EnvConfig";
import { calcularSha256, resolverRutaDeAdjunto } from "@/api/router/adjuntos";
import {
  acumularReporte,
  insertarSegmentoReporte,
  type SegmentoReporte,
} from "@/api/router/continuation";
import {
  crearInforme,
  directorioInformes,
  eliminarInforme,
  limpiarExpirados,
  nombreDeDescarga,
  ReportDemasiadoGrandeError,
  ReportFormatoInvalidoError,
} from "@/service/ReportService";
import {
  createTestUser,
  ensureTestAdmin,
  sessionFor,
} from "./helpers";

type Agente = Agent & ((test: string) => Request);

const PDF = Buffer.from("%PDF-1.4\n%%EOF");

let dirOriginal = "";
let dirTemporal = "";
let admin: { username: string; password: string };
let adminId = "";
let staffId = "";
let userId = "";
let staffAgent: Agente;
let userAgent: Agente;
let adminAgent: Agente;

const idsCreados: string[] = [];

function bufferUnico(etiqueta: string): Buffer {
  return Buffer.from(`%PDF-1.4\n% ${etiqueta}\n%%EOF`);
}

async function crear(userIdDueno: string, etiqueta: string, extra: Partial<{
  expiresAt: Date | null;
  title: string;
  buffer: Buffer;
}> = {}) {
  const informe = await crearInforme({
    userId: userIdDueno,
    title: extra.title ?? `Informe ${etiqueta}`,
    format: "PDF",
    buffer: extra.buffer ?? bufferUnico(etiqueta),
    expiresAt: extra.expiresAt ?? null,
  });
  idsCreados.push(informe.id);
  return informe;
}

async function idPorUsuario(username: string): Promise<string> {
  const fila = await prismaClient.user.findUnique({
    where: { username },
    select: { id: true },
  });
  if (!fila) throw new Error(`No existe el usuario ${username}`);
  return fila.id;
}

beforeAll(async () => {
  admin = await ensureTestAdmin();
  dirOriginal = envConfig.REPORTS_DIR;
  dirTemporal = await fs.mkdtemp(path.join(os.tmpdir(), "packet-reports-"));
  envConfig.REPORTS_DIR = dirTemporal;

  adminId = await idPorUsuario(admin.username);
  const staff = await createTestUser("STAFF");
  const user = await createTestUser("USER");
  staffId = await idPorUsuario(staff.username);
  userId = await idPorUsuario(user.username);

  adminAgent = await sessionFor(admin.username, admin.password);
  staffAgent = await sessionFor(staff.username, staff.password);
  userAgent = await sessionFor(user.username, user.password);
});

afterAll(async () => {
  await prismaClient.report.deleteMany({ where: { id: { in: idsCreados } } });
  envConfig.REPORTS_DIR = dirOriginal;
  await fs.rm(dirTemporal, { recursive: true, force: true });
});

describe("GET /api/reports: aislamiento por usuario", () => {
  it("STAFF sólo ve sus informes y ADMIN los ve todos", async () => {
    const propioStaff = await crear(staffId, "staff-propio");
    const ajenoUser = await crear(userId, "user-propio");
    const ajenoAdmin = await crear(adminId, "admin-propio");

    const staff = await staffAgent.get("/api/reports");
    expect(staff.status).toBe(200);
    expect(staff.body.success).toBe(true);
    expect(staff.body.message).toBe("Informes obtenidos");
    const idsStaff = (staff.body.data as Array<{ id: string }>).map((i) => i.id);
    expect(idsStaff).toContain(propioStaff.id);
    expect(idsStaff).not.toContain(ajenoUser.id);
    expect(idsStaff).not.toContain(ajenoAdmin.id);

    const adminRes = await adminAgent.get("/api/reports");
    expect(adminRes.status).toBe(200);
    const idsAdmin = (adminRes.body.data as Array<{ id: string }>).map((i) => i.id);
    expect(idsAdmin).toContain(propioStaff.id);
    expect(idsAdmin).toContain(ajenoUser.id);
    expect(idsAdmin).toContain(ajenoAdmin.id);
  });

  it("USER no ve los informes de otros y sus filas no exponen storagePath ni sha256", async () => {
    const propio = await crear(userId, "user-listado");
    const ajeno = await crear(staffId, "staff-listado");

    const res = await userAgent.get("/api/reports");
    expect(res.status).toBe(200);
    const filas = res.body.data as Array<Record<string, unknown>>;
    const ids = filas.map((f) => f.id as string);
    expect(ids).toContain(propio.id);
    expect(ids).not.toContain(ajeno.id);
    for (const fila of filas) {
      expect(fila).not.toHaveProperty("storagePath");
      expect(fila).not.toHaveProperty("sha256");
      expect(fila.downloadUrl).toBe(`/api/reports/${fila.id}/download`);
    }
  });
});

describe("GET /api/reports/:id: metadatos", () => {
  it("devuelve el DTO del propio informe", async () => {
    const informe = await crear(staffId, "dto-propio");
    const res = await staffAgent.get(`/api/reports/${informe.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: informe.id,
      title: informe.title,
      format: "PDF",
      mimeType: "application/pdf",
      status: "READY",
      downloadUrl: `/api/reports/${informe.id}/download`,
    });
    expect(res.body.data).not.toHaveProperty("storagePath");
    expect(res.body.data).not.toHaveProperty("sha256");
  });

  it("el informe ajeno y el inexistente responden 404", async () => {
    const ajeno = await crear(userId, "dto-ajeno");
    expect((await staffAgent.get(`/api/reports/${ajeno.id}`)).status).toBe(404);
    expect((await staffAgent.get("/api/reports/no-existe")).status).toBe(404);
  });
});

describe("GET /api/reports/:id/download", () => {
  it("descarga el propio con cabeceras de adjunto y sin caché pública", async () => {
    const bytes = bufferUnico("descarga-propia");
    const informe = await crear(staffId, "descarga-propia", {
      title: "Informe de red",
      buffer: bytes,
    });

    const res = await staffAgent.get(`/api/reports/${informe.id}/download`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/pdf");
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.headers["content-disposition"]).toContain('filename="Informe_de_red.pdf"');
    expect(res.headers["content-disposition"]).toContain("filename*=UTF-8''");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toContain("private");
    expect(res.headers["content-length"]).toBe(String(bytes.length));

    const cuerpo = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.text ?? "");
    expect(cuerpo.length).toBe(bytes.length);
    expect(cuerpo.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("el informe ajeno responde 404, no 403", async () => {
    const ajeno = await crear(userId, "descarga-ajena");
    const res = await staffAgent.get(`/api/reports/${ajeno.id}/download`);
    expect(res.status).toBe(404);
  });

  it("si el archivo falta en disco responde 410", async () => {
    const informe = await crear(staffId, "sin-archivo");
    const destino = resolverRutaDeAdjunto(directorioInformes(), informe.storagePath);
    expect(destino).not.toBeNull();
    await fs.rm(destino!, { force: true });

    const res = await staffAgent.get(`/api/reports/${informe.id}/download`);
    expect(res.status).toBe(410);
    expect(res.body.success).toBe(false);
  });
});

describe("DELETE /api/reports/:id", () => {
  it("el dueño borra el suyo y desaparece", async () => {
    const informe = await crear(staffId, "borrar-propio");
    const res = await staffAgent.delete(`/api/reports/${informe.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      message: "Informe eliminado",
      data: null,
    });
    expect(await prismaClient.report.findUnique({ where: { id: informe.id } })).toBeNull();
    expect((await staffAgent.get(`/api/reports/${informe.id}`)).status).toBe(404);
  });

  it("el ajeno responde 404 y no borra nada", async () => {
    const ajeno = await crear(userId, "borrar-ajeno");
    const res = await staffAgent.delete(`/api/reports/${ajeno.id}`);
    expect(res.status).toBe(404);
    expect(await prismaClient.report.findUnique({ where: { id: ajeno.id } })).not.toBeNull();
  });

  it("ADMIN puede borrar el informe de otro usuario", async () => {
    const ajeno = await crear(userId, "borrar-admin");
    expect((await adminAgent.delete(`/api/reports/${ajeno.id}`)).status).toBe(200);
    expect(await prismaClient.report.findUnique({ where: { id: ajeno.id } })).toBeNull();
  });
});

describe("ReportService: validaciones", () => {
  it("un informe que excede REPORT_MAX_BYTES no crea fila ni archivo", async () => {
    const limiteOriginal = envConfig.REPORT_MAX_BYTES;
    envConfig.REPORT_MAX_BYTES = 16;
    const grande = Buffer.from("%PDF-1.4\n" + "x".repeat(64) + "\n%%EOF");
    try {
      const antes = await prismaClient.report.count({
        where: { userId: staffId },
      });

      await expect(
        crearInforme({
          userId: staffId,
          title: "Demasiado grande",
          format: "PDF",
          buffer: grande,
        }),
      ).rejects.toBeInstanceOf(ReportDemasiadoGrandeError);

      const despues = await prismaClient.report.count({
        where: { userId: staffId },
      });
      expect(despues).toBe(antes);

      const sha = calcularSha256(grande);
      const ruta = path.join(dirTemporal, sha.slice(0, 2), `${sha}.pdf`);
      await expect(fs.access(ruta)).rejects.toBeTruthy();
    } finally {
      envConfig.REPORT_MAX_BYTES = limiteOriginal;
    }
  });

  it("un formato desconocido lanza ReportFormatoInvalidoError", async () => {
    await expect(
      crearInforme({
        userId: staffId,
        title: "Formato raro",
        format: "XLSX",
        buffer: PDF,
      }),
    ).rejects.toBeInstanceOf(ReportFormatoInvalidoError);
  });
});

describe("ReportService: limpieza y nombres", () => {
  it("limpiarExpirados borra fila y archivo caducados y respeta los vigentes", async () => {
    const caducado = await crear(staffId, "caducado", {
      expiresAt: new Date(Date.now() - 60_000),
    });
    const vigente = await crear(staffId, "vigente", {
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const archivoCaducado = resolverRutaDeAdjunto(directorioInformes(), caducado.storagePath)!;

    const resultado = await limpiarExpirados();
    expect(resultado.eliminados).toBeGreaterThanOrEqual(1);
    expect(resultado.bytes).toBeGreaterThanOrEqual(caducado.sizeBytes);

    expect(await prismaClient.report.findUnique({ where: { id: caducado.id } })).toBeNull();
    await expect(fs.access(archivoCaducado)).rejects.toBeTruthy();

    expect(await prismaClient.report.findUnique({ where: { id: vigente.id } })).not.toBeNull();
    await expect(
      fs.access(resolverRutaDeAdjunto(directorioInformes(), vigente.storagePath)!),
    ).resolves.toBeUndefined();
  });

  it("nombreDeDescarga sanea '/' '\\' y '..' y añade la extensión", () => {
    expect(nombreDeDescarga({ title: "../../etc/passwd", format: "PDF" })).toBe("passwd.pdf");
    expect(nombreDeDescarga({ title: "..\\..\\windows\\system32", format: "PDF" })).toBe(
      "system32.pdf",
    );
    expect(nombreDeDescarga({ title: "..", format: "DOCX" })).toBe("adjunto.docx");
    expect(nombreDeDescarga({ title: "informe..final", format: "DOCX" })).toBe(
      "informe.final.docx",
    );
    expect(nombreDeDescarga({ title: "Informe.pdf", format: "PDF" })).toBe("Informe.pdf");

    for (const titulo of ["a/b", "a\\b", "a..b", "..", "/", "\\"]) {
      const nombre = nombreDeDescarga({ title: titulo, format: "PDF" });
      expect(nombre).not.toContain("/");
      expect(nombre).not.toContain("\\");
      expect(nombre).not.toContain("..");
      expect(nombre.endsWith(".pdf")).toBe(true);
    }
  });
});

describe("eliminarInforme: servicio", () => {
  it("el dueño elimina y el archivo se borra del disco", async () => {
    const informe = await crear(userId, "servicio-borrar");
    const ruta = resolverRutaDeAdjunto(directorioInformes(), informe.storagePath)!;
    await eliminarInforme({ id: informe.id, userId, role: "USER" });
    expect(await prismaClient.report.findUnique({ where: { id: informe.id } })).toBeNull();
    await expect(fs.access(ruta)).rejects.toBeTruthy();
  });
});

describe("segmento de informe: normalización y aislamiento", () => {
  it("normaliza el segmento y lo añade", () => {
    const segmentos: Array<{ kind: string }> = [];
    const reporte: SegmentoReporte = {
      kind: "report",
      reportId: " rep-1 ",
      title: "x".repeat(300),
      format: "PDF",
      sizeBytes: 4096,
    };

    insertarSegmentoReporte(segmentos, reporte);
    expect(segmentos).toHaveLength(1);
    const guardado = segmentos[0] as SegmentoReporte;
    expect(guardado.reportId).toBe("rep-1");
    expect(guardado.title).toHaveLength(120);
    expect(guardado.format).toBe("PDF");
    expect(guardado.sizeBytes).toBe(4096);
  });

  it("dos informes distintos del mismo turno persisten como dos segmentos en orden de llegada", () => {
    const segmentos: Array<{ kind: string }> = [];

    insertarSegmentoReporte(segmentos, {
      kind: "report",
      reportId: "rep-a",
      title: "Primero",
      format: "PDF",
      sizeBytes: 12,
    });
    insertarSegmentoReporte(segmentos, {
      kind: "report",
      reportId: "rep-b",
      title: "Segundo",
      format: "DOCX",
      sizeBytes: 34,
    });

    expect(segmentos).toHaveLength(2);
    const informes = segmentos as SegmentoReporte[];
    expect(informes.map((segmento) => segmento.reportId)).toEqual(["rep-a", "rep-b"]);
    expect(informes[0].title).toBe("Primero");
    expect(informes[1].format).toBe("DOCX");
    expect(informes[1].sizeBytes).toBe(34);
  });

  it("el mismo reportId dos veces no duplica y actualiza sus datos", () => {
    const segmentos: Array<{ kind: string }> = [];
    const reporte: SegmentoReporte = {
      kind: "report",
      reportId: "rep-1",
      title: "Original",
      format: "PDF",
      sizeBytes: 10,
    };

    insertarSegmentoReporte(segmentos, reporte);
    insertarSegmentoReporte(segmentos, {
      ...reporte,
      reportId: "  rep-1  ",
      title: "Actualizado",
      format: "DOCX",
      sizeBytes: 99,
    });

    expect(segmentos).toHaveLength(1);
    const guardado = segmentos[0] as SegmentoReporte;
    expect(guardado.reportId).toBe("rep-1");
    expect(guardado.title).toBe("Actualizado");
    expect(guardado.format).toBe("DOCX");
    expect(guardado.sizeBytes).toBe(99);
  });

  it("con 6 informes conserva los 5 últimos y respeta los demás segmentos", () => {
    const segmentos: Array<{ kind: string; text?: string }> = [
      { kind: "text", text: "Resumen del turno" },
      { kind: "plan" },
    ];

    for (let posicion = 1; posicion <= 6; posicion += 1) {
      insertarSegmentoReporte(segmentos, {
        kind: "report",
        reportId: `rep-${posicion}`,
        title: `Informe ${posicion}`,
        format: "PDF",
        sizeBytes: posicion,
      });
    }

    const kinds = segmentos.map((segmento) => segmento.kind);
    expect(kinds.filter((kind) => kind === "report")).toHaveLength(5);
    expect(segmentos[0]).toMatchObject({ kind: "text", text: "Resumen del turno" });
    expect(segmentos[1].kind).toBe("plan");
    const informes = segmentos.filter(
      (segmento): segmento is SegmentoReporte => segmento.kind === "report",
    );
    expect(informes.map((segmento) => segmento.reportId)).toEqual([
      "rep-2",
      "rep-3",
      "rep-4",
      "rep-5",
      "rep-6",
    ]);
  });

  it("descarta reportIds vacíos y sanea format/tamaño", () => {
    const segmentos: Array<{ kind: string }> = [];
    insertarSegmentoReporte(segmentos, {
      kind: "report",
      reportId: "   ",
      title: "sin id",
      format: "PDF",
      sizeBytes: 1,
    });
    expect(segmentos).toHaveLength(0);

    insertarSegmentoReporte(segmentos, {
      kind: "report",
      reportId: "rep-3",
      title: "raro",
      format: "TXT" as unknown as SegmentoReporte["format"],
      sizeBytes: -12,
    });
    const guardado = segmentos[0] as SegmentoReporte;
    expect(guardado.format).toBe("PDF");
    expect(guardado.sizeBytes).toBe(0);
  });

  it("tener el segmento NO da acceso al informe de otro usuario", async () => {
    const ajeno = await crear(staffId, "segmento-ajeno");

    const segmentos: Array<{ kind: string }> = [];
    insertarSegmentoReporte(segmentos, {
      kind: "report",
      reportId: ajeno.id,
      title: ajeno.title,
      format: "PDF",
      sizeBytes: ajeno.sizeBytes,
    });

    expect((await userAgent.get(`/api/reports/${ajeno.id}`)).status).toBe(404);
    expect((await userAgent.get(`/api/reports/${ajeno.id}/download`)).status).toBe(404);
  });
});

describe("acumularReporte: varios report_ready en un mismo turno", () => {
  const informe = (
    reportId: string,
    extra: Partial<SegmentoReporte> = {},
  ): SegmentoReporte => ({
    kind: "report",
    reportId,
    title: `Informe ${reportId}`,
    format: "PDF",
    sizeBytes: 100,
    ...extra,
  });

  it("añade cada reportId nuevo al final, en orden de llegada", () => {
    let lista = acumularReporte([], informe("rep-a"));
    lista = acumularReporte(lista, informe("rep-b"));
    lista = acumularReporte(lista, informe("rep-c"));

    expect(lista.map((reporte) => reporte.reportId)).toEqual(["rep-a", "rep-b", "rep-c"]);
  });

  it("el mismo reportId dos veces actualiza sus datos sin duplicar ni moverse de posición", () => {
    let lista = acumularReporte([], informe("rep-a"));
    lista = acumularReporte(lista, informe("rep-b"));
    lista = acumularReporte(
      lista,
      informe(" rep-a ", { title: "Actualizado", format: "DOCX", sizeBytes: 999 }),
    );

    expect(lista.map((reporte) => reporte.reportId)).toEqual(["rep-a", "rep-b"]);
    expect(lista[0]).toMatchObject({
      reportId: "rep-a",
      title: "Actualizado",
      format: "DOCX",
      sizeBytes: 999,
    });
  });

  it("descarta reportIds vacíos", () => {
    expect(acumularReporte([], informe("   "))).toHaveLength(0);
  });

  it("con 7 informes conserva los 5 últimos y descarta los más antiguos", () => {
    let lista: SegmentoReporte[] = [];
    for (let posicion = 1; posicion <= 7; posicion += 1) {
      lista = acumularReporte(lista, informe(`rep-${posicion}`));
    }

    expect(lista.map((reporte) => reporte.reportId)).toEqual([
      "rep-3",
      "rep-4",
      "rep-5",
      "rep-6",
      "rep-7",
    ]);
  });

  it("no muta la lista de entrada", () => {
    const original = [informe("rep-a")];
    const siguiente = acumularReporte(original, informe("rep-b"));

    expect(original).toHaveLength(1);
    expect(siguiente).toHaveLength(2);
  });

  it("persistir la acumulación produce un segmento por informe", () => {
    let lista: SegmentoReporte[] = [];
    for (const reportId of ["rep-a", "rep-b", "rep-c"]) {
      lista = acumularReporte(lista, informe(reportId));
    }

    const segmentos: Array<{ kind: string }> = [];
    for (const reporte of lista) insertarSegmentoReporte(segmentos, reporte);

    expect(segmentos.map((segmento) => segmento.kind)).toEqual([
      "report",
      "report",
      "report",
    ]);
  });
});


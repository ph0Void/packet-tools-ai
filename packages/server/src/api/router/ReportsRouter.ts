import { Router, type Request, type Response } from "express";
import { authMiddleware } from "@/middleware/auth.middleware";
import type { Report } from "@/prisma/generated/client";
import {
  eliminarInforme,
  leerContenido,
  listarInformes,
  nombreDeDescarga,
  obtenerInforme,
  puedeAcceder,
  ReportNoEncontradoError,
  ReportSinPermisoError,
} from "@/service/ReportService";

const router = Router();

router.use(authMiddleware);

/**
 * Metadatos del informe. Ni `storagePath` ni `sha256` salen al cliente: la descarga pasa
 * siempre por `/api/reports/:id/download`, que valida propiedad.
 */
function aDto(informe: Report) {
  return {
    id: informe.id,
    title: informe.title,
    format: informe.format,
    mimeType: informe.mimeType,
    sizeBytes: informe.sizeBytes,
    status: informe.status,
    chatId: informe.chatId,
    createdAt: informe.createdAt,
    expiresAt: informe.expiresAt,
    downloadUrl: `/api/reports/${informe.id}/download`,
  };
}

function accesoDe(req: Request) {
  return { userId: req.user!.id, role: req.user!.role };
}

function noEncontrado(res: Response) {
  return res.status(404).json({
    success: false,
    message: "Informe no encontrado",
    data: null,
  });
}

router.get("/", async (req, res, next) => {
  try {
    const informes = await listarInformes(accesoDe(req));
    res.json({
      success: true,
      message: "Informes obtenidos",
      data: informes.map(aDto),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:id/download", async (req, res, next) => {
  try {
    const informe = await obtenerInforme(String(req.params.id));
    if (!informe || !puedeAcceder(informe, accesoDe(req))) return noEncontrado(res);

    let bytes: Buffer;
    try {
      bytes = await leerContenido(informe);
    } catch (error) {
      if (error instanceof ReportNoEncontradoError) {
        return res.status(410).json({
          success: false,
          message: "El archivo de este informe ya no está disponible",
          data: null,
        });
      }
      throw error;
    }

    const nombre = nombreDeDescarga(informe);
    const ascii = nombre.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
    res.setHeader("Content-Type", informe.mimeType);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(nombre)}`,
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=0, must-revalidate");
    res.setHeader("Content-Length", String(bytes.length));
    res.send(bytes);
  } catch (error) {
    next(error);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const informe = await obtenerInforme(String(req.params.id));
    if (!informe || !puedeAcceder(informe, accesoDe(req))) return noEncontrado(res);
    res.json({ success: true, message: "Informe obtenido", data: aDto(informe) });
  } catch (error) {
    next(error);
  }
});

router.delete("/:id", async (req, res, next) => {
  try {
    await eliminarInforme({
      id: String(req.params.id),
      ...accesoDe(req),
    });
    res.json({ success: true, message: "Informe eliminado", data: null });
  } catch (error) {
    if (error instanceof ReportNoEncontradoError) return noEncontrado(res);
    // Sin permiso se responde igual que inexistente: los ids son enumerables.
    if (error instanceof ReportSinPermisoError) return noEncontrado(res);
    next(error);
  }
});

export default router;

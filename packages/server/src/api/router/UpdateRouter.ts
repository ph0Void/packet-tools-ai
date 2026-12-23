import { Router } from "express";
import { Logger } from "@/utils/Logger";
import {
  canSendLauncherUpdate,
  clearLastUpdateError,
  fallbackUpdateStatus,
  getUpdateStatus,
  isValidUpdateToken,
  isUpdateRequested,
  requestLauncherUpdate,
} from "@/service/UpdateService";

const router = Router();

const UPDATE_ACTION_HEADER = "x-packet-tools-action";
const UPDATE_ACTION_VALUE = "update";
const UPDATE_TOKEN_HEADER = "x-packet-tools-update-token";
const LAUNCHER_SEND_DELAY_MS = 250;

function scheduleLauncherUpdate(version: string): void {
  const delayMs = process.env.NODE_ENV === "test" ? 0 : LAUNCHER_SEND_DELAY_MS;
  setTimeout(() => {
    try {
      const sent = requestLauncherUpdate(version);
      if (!sent) {
        Logger.error({
          message: "[UPDATE] El lanzador no pudo recibir la solicitud de actualización.",
        });
      }
    } catch (error) {
      Logger.error({
        message: "[UPDATE] Error enviando la solicitud de actualización al lanzador.",
        data: error instanceof Error ? error.message : String(error),
      });
    }
  }, delayMs);
}

router.get("/status", async (req, res) => {
  try {
    const refresh = req.query.refresh === "1" || req.query.force === "1";
    const data = await getUpdateStatus({ force: refresh });
    res.json({ success: true, message: "Estado de actualizaciones", data });
  } catch (error) {
    Logger.error({
      message: "[UPDATE] Error obteniendo el estado de actualizaciones.",
      data: error instanceof Error ? error.message : String(error),
    });
    res.json({ success: true, message: "Estado de actualizaciones", data: fallbackUpdateStatus() });
  }
});

router.post("/apply", async (req, res) => {
  const action = req.headers[UPDATE_ACTION_HEADER];
  if (typeof action !== "string" || action.trim().toLowerCase() !== UPDATE_ACTION_VALUE) {
    res.status(400).json({ success: false, message: "Solicitud de actualización inválida" });
    return;
  }
  if (!isValidUpdateToken(req.headers[UPDATE_TOKEN_HEADER])) {
    res.status(403).json({ success: false, message: "Solicitud de actualización no autorizada" });
    return;
  }
  try {
    const status = await getUpdateStatus({ force: true });
    if (!status.updateAvailable || !status.latestVersion) {
      res.status(409).json({ success: false, message: "No hay una actualización disponible" });
      return;
    }
    if (!canSendLauncherUpdate()) {
      res
        .status(409)
        .json({ success: false, message: "La actualización automática no está disponible en este entorno" });
      return;
    }
    const latestVersion = status.latestVersion;
    clearLastUpdateError();
    if (isUpdateRequested()) {
      res.status(202).json({ success: true, message: "Actualización iniciada", data: { latestVersion } });
      return;
    }
    res.once("finish", () => scheduleLauncherUpdate(latestVersion));
    res.status(202).json({ success: true, message: "Actualización iniciada", data: { latestVersion } });
  } catch (error) {
    Logger.error({
      message: "[UPDATE] Error iniciando la actualización.",
      data: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({ success: false, message: "No se pudo iniciar la actualización" });
  }
});

export default router;

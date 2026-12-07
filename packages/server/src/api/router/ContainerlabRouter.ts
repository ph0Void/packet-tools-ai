import { Router } from "express";
import { z } from "zod";
import { authMiddleware } from "@/middleware/auth.middleware";
import { requireRoles } from "@/middleware/role.middleware";
import { Role } from "@/prisma/generated/enums";
import {
  containerlabService,
  type ContainerlabActor,
} from "@/labs/containerlab/ContainerlabService";
import { ContainerlabError } from "@/labs/containerlab/types";

const router = Router();

const positionSchema = z.record(
  z.string(),
  z.object({ x: z.number(), y: z.number() }),
);

const saveSchema = z.object({
  name: z.string().optional(),
  yaml: z.string().min(1).max(1024 * 1024),
  overwrite: z.boolean().optional(),
});

const updateSchema = z.object({
  yaml: z.string().min(1).max(1024 * 1024),
});

const confirmationSchema = z.object({
  confirmation: z.string().min(1),
});

const deploySchema = z.object({
  reconfigure: z.boolean().optional(),
  wait: z.boolean().optional(),
});

const destroySchema = z.object({
  confirmation: z.string().min(1),
  cleanup: z.boolean().optional(),
  deleteFile: z.boolean().optional(),
  wait: z.boolean().optional(),
});

const execSchema = z.object({
  command: z.string().min(1).max(4_000),
});

const positionsSchema = z.object({
  positions: positionSchema,
  yaml: z.string().min(1).max(1024 * 1024).optional(),
});

const impairmentSchema = z.object({
  node: z.string().min(1),
  interface: z.string().min(1),
  delay: z.union([z.string(), z.number()]).optional(),
  jitter: z.union([z.string(), z.number()]).optional(),
  loss: z.union([z.string(), z.number()]).optional(),
  rate: z.union([z.string(), z.number()]).optional(),
  corruption: z.union([z.string(), z.number()]).optional(),
});

const impairmentResetSchema = z.object({
  node: z.string().min(1),
  interface: z.string().min(1),
});

const linkStateSchema = z.object({
  endpoints: z
    .array(z.object({ node: z.string().min(1), interface: z.string().min(1) }))
    .min(1)
    .max(64),
  up: z.boolean(),
});

function actorDe(req: { user?: { id: string; role: unknown } }): ContainerlabActor {
  return { id: req.user!.id, role: String(req.user!.role) };
}

function respuesta(res: import("express").Response, message: string, data: unknown) {
  return res.json({ success: true, message, data });
}

function errorDe(
  res: import("express").Response,
  error: unknown,
  next: import("express").NextFunction,
) {
  if (error instanceof ContainerlabError) {
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
      data: error.detail ? { code: error.code, detail: error.detail } : { code: error.code },
    });
  }
  return next(error);
}

function esperar(body: { wait?: boolean }, query: Record<string, unknown>): boolean {
  return body.wait === true || query.wait === "1" || query.wait === "true";
}

function tailDe(query: Record<string, unknown>, porDefecto: number): number {
  const valor = Number(query.tail);
  if (!Number.isFinite(valor)) return porDefecto;
  return Math.max(1, Math.min(5_000, Math.floor(valor)));
}

router.use(authMiddleware);

router.get("/capabilities", async (req, res, next) => {
  try {
    const data = await containerlabService.capabilities();
    return respuesta(res, "Capacidades de Containerlab obtenidas.", data);
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.get("/kinds", (_req, res, next) => {
  try {
    return respuesta(res, "Catálogo de kinds obtenido.", containerlabService.kinds());
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.get("/templates", (_req, res, next) => {
  try {
    return respuesta(res, "Plantillas de topología obtenidas.", containerlabService.templates());
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.get("/images", async (req, res, next) => {
  try {
    const data = await containerlabService.images(actorDe(req));
    return respuesta(res, "Imágenes Docker obtenidas.", data);
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.get("/labs", async (req, res, next) => {
  try {
    const data = await containerlabService.listLabs(actorDe(req));
    return respuesta(res, "Laboratorios Containerlab obtenidos.", data);
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.post("/labs", requireRoles(Role.STAFF, Role.ADMIN), async (req, res, next) => {
  try {
    const body = saveSchema.parse(req.body ?? {});
    const data = await containerlabService.saveLab(actorDe(req), body);
    return res.status(201).json({
      success: true,
      message: "Laboratorio guardado.",
      data: { lab: data.lab, yaml: data.yaml, topology: data.topology },
    });
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.get("/labs/:name/status", async (req, res, next) => {
  try {
    const data = await containerlabService.inspect(actorDe(req), String(req.params.name));
    return respuesta(res, "Estado del laboratorio obtenido.", data);
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.get("/labs/:name/logs", async (req, res, next) => {
  try {
    const data = await containerlabService.logs(
      actorDe(req),
      String(req.params.name),
      tailDe(req.query, 300),
    );
    return respuesta(res, "Logs del laboratorio obtenidos.", data);
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.get("/labs/:name/nodes/:node/logs", async (req, res, next) => {
  try {
    const data = await containerlabService.nodeLogs(
      actorDe(req),
      String(req.params.name),
      String(req.params.node),
      tailDe(req.query, 200),
    );
    return respuesta(res, "Logs del nodo obtenidos.", data);
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.post(
  "/labs/:name/nodes/:node/exec",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const body = execSchema.parse(req.body ?? {});
      const data = await containerlabService.exec(
        actorDe(req),
        String(req.params.name),
        String(req.params.node),
        body.command,
      );
      return respuesta(res, "Comando ejecutado en el nodo.", data);
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

router.post(
  "/labs/:name/nodes/:node/save",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const data = await containerlabService.saveConfig(
        actorDe(req),
        String(req.params.name),
        String(req.params.node),
      );
      return respuesta(res, "Configuración guardada.", data);
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

const nodeActions = ["start", "stop", "restart", "pause", "unpause"] as const;

for (const accion of nodeActions) {
  router.post(
    `/labs/:name/nodes/:node/${accion}`,
    requireRoles(Role.STAFF, Role.ADMIN),
    async (req, res, next) => {
      try {
        const data = await containerlabService.nodeAction(
          actorDe(req),
          String(req.params.name),
          String(req.params.node),
          accion,
        );
        return respuesta(res, `Acción '${accion}' aplicada al nodo.`, data);
      } catch (error) {
        return errorDe(res, error, next);
      }
    },
  );
}

router.post(
  "/labs/:name/deploy",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const body = deploySchema.parse(req.body ?? {});
      const actor = actorDe(req);
      const esperarResultado = esperar(body, req.query);
      const operation = esperarResultado
        ? await containerlabService.deployAndWait(actor, String(req.params.name), {
            reconfigure: body.reconfigure,
          })
        : await containerlabService.deploy(actor, String(req.params.name), {
            reconfigure: body.reconfigure,
          });
      return res.status(202).json({
        success: true,
        message: esperarResultado
          ? "Despliegue terminado."
          : "Despliegue iniciado; sigue el progreso por Socket.IO o /status.",
        data: { operation },
      });
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

router.post(
  "/labs/:name/destroy",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const body = destroySchema.parse(req.body ?? {});
      const actor = actorDe(req);
      const nombre = String(req.params.name);
      if (body.confirmation !== nombre) {
        throw new ContainerlabError(
          "INVALID",
          `Confirmación incorrecta: para destruir '${nombre}' repite el nombre exacto en 'confirmation'.`,
        );
      }
      const esperarResultado = esperar(body, req.query);
      const options = {
        confirmation: body.confirmation,
        cleanup: body.cleanup,
        deleteFile: body.deleteFile,
      };
      const operation = esperarResultado
        ? await containerlabService.destroyAndWait(actor, nombre, options)
        : await containerlabService.destroy(actor, nombre, options);
      return res.status(202).json({
        success: true,
        message: esperarResultado
          ? "Destrucción terminada."
          : "Destrucción iniciada; sigue el progreso por Socket.IO o /status.",
        data: { operation },
      });
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

const labActions = ["start", "stop", "restart"] as const;

for (const accion of labActions) {
  router.post(
    `/labs/:name/${accion}`,
    requireRoles(Role.STAFF, Role.ADMIN),
    async (req, res, next) => {
      try {
        const data = await containerlabService.lifecycle(
          actorDe(req),
          String(req.params.name),
          accion,
        );
        return respuesta(res, `Acción '${accion}' aplicada al laboratorio.`, data);
      } catch (error) {
        return errorDe(res, error, next);
      }
    },
  );
}

router.post(
  "/labs/:name/positions",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const body = positionsSchema.parse(req.body ?? {});
      const data = await containerlabService.updatePositions(
        actorDe(req),
        String(req.params.name),
        body.positions,
        body.yaml,
      );
      return respuesta(res, "Posiciones aplicadas al laboratorio.", data);
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

router.post(
  "/labs/:name/links/impairment",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const body = impairmentSchema.parse(req.body ?? {});
      const data = await containerlabService.setImpairment(
        actorDe(req),
        String(req.params.name),
        body,
      );
      return respuesta(res, "Emulación de red aplicada.", data);
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

router.get("/labs/:name/links/impairment", async (req, res, next) => {
  try {
    const node = req.query.node ? String(req.query.node) : null;
    const data = await containerlabService.showImpairments(
      actorDe(req),
      String(req.params.name),
      node,
    );
    return respuesta(res, "Emulación de red obtenida.", data);
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.delete(
  "/labs/:name/links/impairment",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const body = impairmentResetSchema.parse(req.body ?? {});
      const data = await containerlabService.resetImpairment(
        actorDe(req),
        String(req.params.name),
        body,
      );
      return respuesta(res, "Emulación de red restablecida.", data);
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

router.post(
  "/labs/:name/links/state",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const body = linkStateSchema.parse(req.body ?? {});
      const data = await containerlabService.setLinkState(
        actorDe(req),
        String(req.params.name),
        body.endpoints,
        body.up,
      );
      return respuesta(res, "Estado de enlace aplicado.", data);
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

router.post(
  "/labs/:name/inventory/sync",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const data = await containerlabService.syncInventory(
        actorDe(req),
        String(req.params.name),
      );
      return respuesta(res, "Inventario sincronizado.", data);
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

router.get("/labs/:name", async (req, res, next) => {
  try {
    const data = await containerlabService.getLab(actorDe(req), String(req.params.name));
    return respuesta(res, "Laboratorio obtenido.", data);
  } catch (error) {
    return errorDe(res, error, next);
  }
});

router.put(
  "/labs/:name",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const body = updateSchema.parse(req.body ?? {});
      const data = await containerlabService.saveLab(actorDe(req), {
        name: String(req.params.name),
        yaml: body.yaml,
        overwrite: true,
      });
      return respuesta(res, "Laboratorio actualizado.", {
        lab: data.lab,
        yaml: data.yaml,
        topology: data.topology,
      });
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

router.delete(
  "/labs/:name",
  requireRoles(Role.STAFF, Role.ADMIN),
  async (req, res, next) => {
    try {
      const body = confirmationSchema.parse(req.body ?? {});
      const nombre = String(req.params.name);
      if (body.confirmation !== nombre) {
        throw new ContainerlabError(
          "INVALID",
          `Confirmación incorrecta: para borrar '${nombre}' repite el nombre exacto en 'confirmation'.`,
        );
      }
      await containerlabService.deleteLabFile(actorDe(req), nombre);
      return respuesta(res, "Archivo del laboratorio eliminado.", null);
    } catch (error) {
      return errorDe(res, error, next);
    }
  },
);

export default router;

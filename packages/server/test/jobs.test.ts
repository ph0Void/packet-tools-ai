import { afterAll, describe, expect, it } from "vitest";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { cronExecutorService } from "@/service/CronExecutorService";
import { adminBearer, createTestUser, publicApi, removeTestUser } from "./helpers";

const createdUsers: string[] = [];
const createdJobIds: string[] = [];
const createdDeviceIds: string[] = [];

/** Equipo de prueba real: apunta a 127.0.0.1:1, así que conectar SIEMPRE falla rápido. */
async function crearEquipo(
  etiqueta: string,
  typeDevice: "CISCO" | "MIKROTIK" | "GNS3" = "CISCO",
  protocol: "SSH" | "TELNET" | "SIMULATION" = protocolDe(typeDevice),
) {
  const equipo = await prismaClient.deviceProviders.create({
    data: {
      name: `vitest_job_${etiqueta}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      typeDevice,
      protocol,
      host: "127.0.0.1",
      port: 1,
    },
  });
  createdDeviceIds.push(equipo.id);
  return equipo;
}

function protocolDe(typeDevice: "CISCO" | "MIKROTIK" | "GNS3") {
  return typeDevice === "GNS3" ? ("SIMULATION" as const) : ("SSH" as const);
}

afterAll(async () => {
  const bearer = await adminBearer();
  for (const id of createdJobIds) await publicApi().delete(`/api/jobs/${id}`).set("Authorization", bearer).catch(() => undefined);
  if (createdDeviceIds.length > 0) {
    await prismaClient.deviceProviders.deleteMany({ where: { id: { in: createdDeviceIds } } });
  }
  for (const username of createdUsers) await removeTestUser(username);
});

describe("Tareas programadas /api/jobs", () => {
  it("USER lista trabajos pero no puede crearlos", async () => {
    const viewer = await createTestUser("USER");
    createdUsers.push(viewer.username);
    const viewerLogin = await publicApi().post("/api/auth/login").send(viewer);
    const viewerCookie = (viewerLogin.headers["set-cookie"]?.[0] ?? "").split(";")[0];

    const list = await publicApi().get("/api/jobs").set("Cookie", viewerCookie);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.data)).toBe(true);

    const forbidden = await publicApi().post("/api/jobs").set("Cookie", viewerCookie)
      .send({ name: "hack", schedule: "0 2 * * *", type: "INTELLIGENCE" });
    expect(forbidden.status).toBe(403);
  });

  it("ADMIN crea un job tipo INTELLIGENCE (mapea a INTELLIGENT), lo actualiza y lo elimina", async () => {
    const bearer = await adminBearer();
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `Auditoría nocturna ${Date.now()}`,
        type: "INTELLIGENCE",
        schedule: "0 2 * * *",
        config: { deviceId: 1, command: "show running-config" },
        enabled: true,
      });
    expect(created.status).toBe(201);
    expect(created.body.data.actionType).toBe("INTELLIGENT");
    expect(created.body.data.cronExpression).toBe("0 2 * * *");
    expect(created.body.data.isActive).toBe(true);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);


    expect(created.body.data.payload ?? "").toContain("show running-config");

    const updated = await publicApi().put(`/api/jobs/${jobId}`).set("Authorization", bearer)
      .send({ name: "Auditoría renombrada", enabled: false });
    expect(updated.status).toBe(200);
    expect(updated.body.data.name).toBe("Auditoría renombrada");
    expect(updated.body.data.isActive).toBe(false);

    const detail = await publicApi().get(`/api/jobs/${jobId}`).set("Authorization", await adminBearer());
    expect(detail.status).toBe(200);
    expect(detail.body.data.id).toBe(jobId);
  });

  it("rechaza creación sin nombre (400)", async () => {
    const bearer = await adminBearer();
    const invalid = await publicApi().post("/api/jobs").set("Authorization", bearer).send({ schedule: "* * * * *" });
    expect(invalid.status).toBe(400);
  });

  it("ADMIN crea un job de ejecución única con scheduledAt futuro", async () => {
    const bearer = await adminBearer();
    const scheduledAt = new Date(Date.now() + 3600_000).toISOString();
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Tarea única ${Date.now()}`, actionType: "INTELLIGENT", scheduledAt });
    expect(created.status).toBe(201);
    createdJobIds.push(created.body.data.id);

    expect(created.body.data.scheduledAt).not.toBeNull();
    expect(created.body.data.cronExpression).toBeNull();
    expect(new Date(created.body.data.nextRun).toISOString()).toBe(scheduledAt);
    expect(created.body.data.isActive).toBe(true);
    expect(created.body.data.status).toBe("PENDING");
  });

  it("rechaza un scheduledAt en el pasado (400)", async () => {
    const bearer = await adminBearer();
    const past = new Date(Date.now() - 3600_000).toISOString();
    const invalid = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Tarea vencida ${Date.now()}`, scheduledAt: past });
    expect(invalid.status).toBe(400);
    expect(JSON.stringify(invalid.body)).toContain("La fecha de ejecución debe ser futura.");
  });

  it("rechaza un scheduledAt nulo explícito (400)", async () => {
    const bearer = await adminBearer();
    const invalid = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Tarea nula ${Date.now()}`, scheduledAt: null });
    expect(invalid.status).toBe(400);
  });

  it("rechaza una tarea STANDARD sin equipos (400): una topología no elige dispositivo", async () => {
    const bearer = await adminBearer();
    const invalid = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Sin equipos ${Date.now()}`, schedule: "0 2 * * *", actionType: "STANDARD" });
    expect(invalid.status).toBe(400);
    expect(invalid.body.success).toBe(false);
    expect(invalid.body.message).toContain("al menos un equipo");
  });

  it("una tarea única vencida se cierra tras ejecutarse (STANDARD sobre un equipo inalcanzable)", async () => {
    const bearer = await adminBearer();
    const equipo = await crearEquipo("unica");
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `Cierre única ${Date.now()}`,
        actionType: "STANDARD",
        devices: [equipo.id],
        payload: "show version",
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);


    await prismaClient.cronJob.update({
      where: { id: jobId },
      data: { scheduledAt: new Date(Date.now() - 60_000), nextRun: new Date(Date.now() - 60_000) },
    });

    const result = await cronExecutorService.executeJob(jobId);

    expect(result.ejecutado).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.equipos).toHaveLength(1);
    expect(result.equipos![0].deviceId).toBe(equipo.id);
    expect(result.estado).toBe("FAILED");

    const detail = await publicApi().get(`/api/jobs/${jobId}`).set("Authorization", bearer);
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe("FAILED");

    expect(detail.body.data.isActive).toBe(false);
    expect(detail.body.data.nextRun).toBeNull();
  });

  it("Ejecutar Ahora sobre una tarea única STANDARD la ejecuta, reporta equipos y la deja cerrada", async () => {
    const bearer = await adminBearer();
    const equipo = await crearEquipo("manual");
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `Manual única ${Date.now()}`,
        actionType: "STANDARD",
        devices: [equipo.id],
        payload: "show version",
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);

    const run = await publicApi().post(`/api/jobs/${jobId}/run`).set("Authorization", bearer);
    expect(run.status).toBe(200);
    expect(run.body.message).toBe("Trabajo ejecutado");

    expect(run.body.data.jobId).toBe(jobId);
    expect(run.body.data.ejecutado).toBe(true);
    expect(run.body.data.ok).toBe(false);
    expect(typeof run.body.data.duracionMs).toBe("number");

    // Contrato nuevo: resultado por equipo y estado parcial/no.
    expect(Array.isArray(run.body.data.equipos)).toBe(true);
    expect(run.body.data.equipos).toHaveLength(1);
    expect(run.body.data.equipos[0]).toMatchObject({
      deviceId: equipo.id,
      name: equipo.name,
      ok: false,
    });
    expect(typeof run.body.data.equipos[0].duracionMs).toBe("number");
    expect(run.body.data.status).toBe("FAILED");

    const detail = await publicApi().get(`/api/jobs/${jobId}`).set("Authorization", bearer);
    expect(detail.status).toBe(200);
    expect(detail.body.data.isActive).toBe(false);
    expect(detail.body.data.nextRun).toBeNull();
  });

  it("un INTELLIGENT sin prompt falla con un mensaje accionable y sin romper el planificador", async () => {
    const bearer = await adminBearer();
    const created = await publicApi()
      .post("/api/jobs")
      .set("Authorization", bearer)
      .send({ name: `Inteligente sin prompt ${Date.now()}`, type: "INTELLIGENCE", schedule: "0 2 * * *" });
    expect(created.status).toBe(201);
    expect(created.body.data.actionType).toBe("INTELLIGENT");
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);

    const result = await cronExecutorService.executeJob(jobId);

    expect(result.ejecutado).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("requiere un prompt");

    const detail = await publicApi().get(`/api/jobs/${jobId}`).set("Authorization", bearer);
    expect(detail.status).toBe(200);
    // Recurrente: un fallo NO la desactiva, se rearma → vuelve a PENDING.
    expect(detail.body.data.lastRun).not.toBeNull();
    expect(["PENDING", "FAILED"]).toContain(detail.body.data.status);
    expect(detail.body.data.isActive).toBe(true);
  });

  // Ejecuta un turno real con el modelo activo de la BD y puede superar el timeout global de 20 s.
  it("un INTELLIGENT que revienta en el modelo queda FAILED, no muere el proceso", async () => {
    const bearer = await adminBearer();
    const created = await publicApi()
      .post("/api/jobs")
      .set("Authorization", bearer)
      .send({
        name: `Inteligente con prompt ${Date.now()}`,
        actionType: "INTELLIGENT",
        prompt: "Comprueba el estado del router.",
        schedule: "0 2 * * *",
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);

    const result = await cronExecutorService.executeJob(jobId);

    // Con o sin proveedor activo, el ejecutor NUNCA lanza: devuelve el resultado.
    expect(typeof result.ok).toBe("boolean");
    expect(result.ejecutado).toBe(true);
    if (!result.ok) {
      expect(typeof result.error).toBe("string");
      expect(result.error!.length).toBeGreaterThan(0);
    }

    const detail = await publicApi().get(`/api/jobs/${jobId}`).set("Authorization", bearer);
    expect(detail.status).toBe(200);
    // Recurrente: tras ejecutarse se rearma, así que vuelve a PENDING (nunca se autodesactiva).
    expect(detail.body.data.lastRun).not.toBeNull();
    expect(["PENDING", "SUCCESS", "FAILED"]).toContain(detail.body.data.status);
    expect(detail.body.data.isActive).toBe(true);
  }, 90_000);

  it("PUT con solo scheduledAt actualiza nextRun y mantiene el resto", async () => {
    const bearer = await adminBearer();
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Reprogramable ${Date.now()}`, actionType: "INTELLIGENT", schedule: "0 2 * * *", config: { deviceId: 1 } });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);

    const scheduledAt = new Date(Date.now() + 7200_000).toISOString();
    const updated = await publicApi().put(`/api/jobs/${jobId}`).set("Authorization", bearer).send({ scheduledAt });
    expect(updated.status).toBe(200);
    expect(updated.body.data.scheduledAt).not.toBeNull();
    expect(updated.body.data.cronExpression).toBeNull();
    expect(new Date(updated.body.data.nextRun).toISOString()).toBe(scheduledAt);
    expect(updated.body.data.status).toBe("PENDING");
  });

  it("PUT parcial enabled=false sobre un job legacy conserva su cron", async () => {
    const bearer = await adminBearer();
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Legacy ${Date.now()}`, actionType: "INTELLIGENT", schedule: "0 2 * * *" });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);

    const updated = await publicApi().put(`/api/jobs/${jobId}`).set("Authorization", bearer).send({ enabled: false });
    expect(updated.status).toBe(200);
    expect(updated.body.data.cronExpression).toBe("0 2 * * *");
    expect(updated.body.data.isActive).toBe(false);
  });

  it("ejecutar job manualmente: ADMIN lo ejecuta (y rearma), USER no puede y job inexistente da 404", async () => {
    const bearer = await adminBearer();
    const equipo = await crearEquipo("recurrente");
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `Job manual ${Date.now()}`,
        actionType: "STANDARD",
        devices: [equipo.id],
        payload: "show version",
        schedule: "0 3 * * *",
        enabled: false,
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);

    const run = await publicApi().post(`/api/jobs/${jobId}/run`).set("Authorization", bearer);
    expect(run.status).toBe(200);
    expect(run.body.message).toBe("Trabajo ejecutado");

    expect(run.body.data.jobId).toBe(jobId);
    expect(run.body.data.ejecutado).toBe(true);
    expect(typeof run.body.data.ok).toBe("boolean");
    expect(typeof run.body.data.duracionMs).toBe("number");
    expect(run.body.data.equipos).toHaveLength(1);

    // Recurrente: se rearma con el resultado de la última ejecución (aquí falla: no hay
    // nada escuchando en 127.0.0.1:1), pero sigue activa y con nextRun futuro.
    expect(run.body.data.status).toBe("FAILED");
    expect(run.body.data.isActive).toBe(true);

    const detail = await publicApi().get(`/api/jobs/${jobId}`).set("Authorization", bearer);
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe("FAILED");
    expect(detail.body.data.isActive).toBe(true);

    const missing = await publicApi().post("/api/jobs/no-existe/run").set("Authorization", bearer);
    expect(missing.status).toBe(404);
    expect(missing.body.message).toBe("Trabajo no encontrado");

    const viewer = await createTestUser("USER");
    createdUsers.push(viewer.username);
    const viewerLogin = await publicApi().post("/api/auth/login").send(viewer);
    const viewerCookie = (viewerLogin.headers["set-cookie"]?.[0] ?? "").split(";")[0];

    const forbidden = await publicApi().post(`/api/jobs/${jobId}/run`).set("Cookie", viewerCookie);
    expect(forbidden.status).toBe(403);
  });

  it("USER solo ve sus propias automatizaciones (ADMIN y STAFF ven todas)", async () => {
    const bearer = await adminBearer();
    const ofAdmin = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Aislamiento admin ${Date.now()}`, actionType: "INTELLIGENT", schedule: "0 2 * * *" });
    expect(ofAdmin.status).toBe(201);
    const adminJobId = ofAdmin.body.data.id;
    createdJobIds.push(adminJobId);

    const viewer = await createTestUser("USER");
    createdUsers.push(viewer.username);
    const viewerLogin = await publicApi().post("/api/auth/login").send(viewer);
    const viewerCookie = (viewerLogin.headers["set-cookie"]?.[0] ?? "").split(";")[0];
    const viewerRow = await prismaClient.user.findUnique({
      where: { username: viewer.username },
      select: { id: true },
    });


    const ofViewer = await prismaClient.cronJob.create({
      data: { name: `Aislamiento user ${Date.now()}`, cronExpression: "0 4 * * *", userId: viewerRow!.id },
    });
    createdJobIds.push(ofViewer.id);

    const list = await publicApi().get("/api/jobs").set("Cookie", viewerCookie);
    expect(list.status).toBe(200);
    const ids = (list.body.data ?? []).map((job: { id: string }) => job.id);
    expect(ids).toContain(ofViewer.id);
    expect(ids).not.toContain(adminJobId);


    const detail = await publicApi().get(`/api/jobs/${adminJobId}`).set("Cookie", viewerCookie);
    expect(detail.status).toBe(404);

    const listAdmin = await publicApi().get("/api/jobs").set("Authorization", bearer);
    expect((listAdmin.body.data ?? []).map((job: { id: string }) => job.id)).toContain(adminJobId);
  });

  it("GET /api/jobs/scheduler muestra qué automatizaciones quedan armadas", async () => {
    const bearer = await adminBearer();
    const scheduledAt = new Date(Date.now() + 5400_000).toISOString();
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Armada ${Date.now()}`, actionType: "INTELLIGENT", scheduledAt });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);

    const status = await publicApi().get("/api/jobs/scheduler").set("Authorization", bearer);
    expect(status.status).toBe(200);
    const row = (status.body.data ?? []).find((item: { id: string }) => item.id === jobId);

    expect(row).toBeTruthy();
    expect(row.nombre).toContain("Armada");
    expect(row.activa).toBe(true);
    expect(row.enEjecucion).toBe(false);
    expect(row.proximaEjecucion).toBe(scheduledAt);


    const viewer = await createTestUser("USER");
    createdUsers.push(viewer.username);
    const viewerLogin = await publicApi().post("/api/auth/login").send(viewer);
    const viewerCookie = (viewerLogin.headers["set-cookie"]?.[0] ?? "").split(";")[0];
    const forbidden = await publicApi().get("/api/jobs/scheduler").set("Cookie", viewerCookie);
    expect(forbidden.status).toBe(403);
  });

  it("STANDARD con varios equipos de la misma marca: 201, devices y deviceProviderId", async () => {
    const bearer = await adminBearer();
    const uno = await crearEquipo("mismaA");
    const dos = await crearEquipo("mismaB");
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `Misma marca ${Date.now()}`,
        actionType: "STANDARD",
        devices: [uno.id, dos.id],
        payload: "show version",
        schedule: "0 4 * * *",
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);

    expect(created.body.data.devices).toEqual([
      { id: uno.id, name: uno.name, typeDevice: "CISCO", protocol: "SSH" },
      { id: dos.id, name: dos.name, typeDevice: "CISCO", protocol: "SSH" },
    ]);
    expect(created.body.data.deviceProviderId).toBe(uno.id);

    const detail = await publicApi().get(`/api/jobs/${jobId}`).set("Authorization", bearer);
    expect(detail.body.data.devices).toHaveLength(2);
    expect(detail.body.data.deviceProviderId).toBe(uno.id);
  });

  it("STANDARD con marcas mixtas responde 400 (misma marca = typeDevice exacto)", async () => {
    const bearer = await adminBearer();
    const cisco = await crearEquipo("mixtaCisco");
    const mikrotik = await crearEquipo("mixtaMikrotik", "MIKROTIK", "TELNET");
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `Mixta ${Date.now()}`,
        actionType: "STANDARD",
        devices: [cisco.id, mikrotik.id],
        payload: "show version",
        schedule: "0 4 * * *",
      });
    expect(created.status).toBe(400);
    expect(created.body.success).toBe(false);
    expect(created.body.message).toContain("misma marca");
  });

  it("STANDARD con un equipo GNS3 responde 400 (no ejecuta comandos)", async () => {
    const bearer = await adminBearer();
    const gns3 = await crearEquipo("gns3", "GNS3", "SIMULATION");
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `GNS3 ${Date.now()}`,
        actionType: "STANDARD",
        devices: [gns3.id],
        payload: "show version",
        schedule: "0 4 * * *",
      });
    expect(created.status).toBe(400);
    expect(created.body.message).toContain("no está soportada");
  });

  it("INTELLIGENT admite marcas mixtas y se puede vaciar con devices: []", async () => {
    const bearer = await adminBearer();
    const cisco = await crearEquipo("intelCisco");
    const mikrotik = await crearEquipo("intelMikrotik", "MIKROTIK", "TELNET");
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `Inteligente mixto ${Date.now()}`,
        actionType: "INTELLIGENT",
        prompt: "Revisa el estado de los equipos.",
        devices: [cisco.id, mikrotik.id],
        schedule: "0 4 * * *",
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);
    expect(created.body.data.devices).toHaveLength(2);

    const vaciada = await publicApi().put(`/api/jobs/${jobId}`).set("Authorization", bearer)
      .send({ devices: [] });
    expect(vaciada.status).toBe(200);
    expect(vaciada.body.data.devices).toEqual([]);
    expect(vaciada.body.data.deviceProviderId).toBeNull();
  });

  it("el alias deviceProviderId equivale a devices: [id]", async () => {
    const bearer = await adminBearer();
    const equipo = await crearEquipo("alias");
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `Alias ${Date.now()}`,
        actionType: "STANDARD",
        deviceProviderId: equipo.id,
        payload: "show version",
        schedule: "0 4 * * *",
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);
    expect(created.body.data.deviceProviderId).toBe(equipo.id);
    expect(created.body.data.devices.map((device: { id: string }) => device.id)).toEqual([equipo.id]);
  });

  it("rechaza equipos duplicados, más de 20 y un id inexistente (400)", async () => {
    const bearer = await adminBearer();
    const equipo = await crearEquipo("limites");

    const duplicado = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Duplicado ${Date.now()}`, actionType: "STANDARD", devices: [equipo.id, equipo.id], schedule: "0 4 * * *" });
    expect(duplicado.status).toBe(400);
    expect(duplicado.body.message).toContain("duplicados");

    const muchos = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Muchos ${Date.now()}`, actionType: "INTELLIGENT", devices: Array.from({ length: 21 }, (_, indice) => `equipo-${indice}`), schedule: "0 4 * * *" });
    expect(muchos.status).toBe(400);
    expect(muchos.body.message).toContain("máximo 20");

    const inexistente = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({ name: `Inexistente ${Date.now()}`, actionType: "STANDARD", devices: ["no-existe"], schedule: "0 4 * * *" });
    expect(inexistente.status).toBe(400);
    expect(inexistente.body.message).toContain("no existe");
  });

  it("un fallo de un equipo no detiene a los demás: ambos se intentan y el estado es FAILED", async () => {
    const bearer = await adminBearer();
    const uno = await crearEquipo("falloA");
    const dos = await crearEquipo("falloB");
    const created = await publicApi().post("/api/jobs").set("Authorization", bearer)
      .send({
        name: `Fallo múltiple ${Date.now()}`,
        actionType: "STANDARD",
        devices: [uno.id, dos.id],
        payload: "show version",
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.id;
    createdJobIds.push(jobId);

    const run = await publicApi().post(`/api/jobs/${jobId}/run`).set("Authorization", bearer);
    expect(run.status).toBe(200);
    expect(run.body.data.equipos).toHaveLength(2);
    expect(run.body.data.equipos.map((equipo: { deviceId: string }) => equipo.deviceId)).toEqual([uno.id, dos.id]);
    expect(run.body.data.equipos.every((equipo: { ok: boolean }) => equipo.ok === false)).toBe(true);
    expect(run.body.data.status).toBe("FAILED");
  });
});

import { afterAll, describe, expect, it, vi } from "vitest";
import { containerlabService } from "@/labs/containerlab/ContainerlabService";
import type { ContainerlabCapabilities } from "@/labs/containerlab/types";
import { adminBearer, publicApi } from "./helpers";

const creados: string[] = [];

afterAll(async () => {
  const bearer = await adminBearer();
  for (const id of creados) {
    await publicApi()
      .delete(`/api/devices/${id}`)
      .set("Authorization", bearer)
      .catch(() => undefined);
  }
  vi.restoreAllMocks();
});

const CAPACIDADES: ContainerlabCapabilities = {
  enabled: true,
  mode: "wsl",
  platform: "win32",
  wsl: { distros: ["docker-desktop", "Containerlab"], selected: "Containerlab" },
  docker: { available: true, version: "27.0.0", error: null },
  containerlab: { available: true, version: "0.57.0", path: "containerlab", error: null },
  labsRoot: { path: "/labs", exists: true, writable: true, error: null },
  requirements: [],
};

describe("Conexiones /api/devices con typeDevice CONTAINERLAB", () => {
  it("acepta el tipo sin host y lo normaliza a SIMULATION", async () => {
    const bearer = await adminBearer();
    const created = await publicApi()
      .post("/api/devices")
      .set("Authorization", bearer)
      .send({
        name: `CLAB_TEST_${Date.now()}`,
        typeDevice: "CONTAINERLAB",
        protocol: "SSH",
        host: "wsl:Containerlab",
      });

    expect(created.status).toBe(201);
    expect(created.body.data.typeDevice).toBe("CONTAINERLAB");
    expect(created.body.data.protocol).toBe("SIMULATION");
    creados.push(created.body.data.id);
  });

  it("sin host guarda NULL (auto) en vez del default http://localhost:7531", async () => {
    const bearer = await adminBearer();
    const created = await publicApi()
      .post("/api/devices")
      .set("Authorization", bearer)
      .send({ name: `CLAB_TEST_${Date.now()}`, typeDevice: "CONTAINERLAB" });

    expect(created.status).toBe(201);
    expect(created.body.data.protocol).toBe("SIMULATION");
    expect(created.body.data.host).toBeNull();
    creados.push(created.body.data.id);
  });

  it("POST /api/devices/test usa la distro guardada y actualiza el estado", async () => {
    const bearer = await adminBearer();
    const created = await publicApi()
      .post("/api/devices")
      .set("Authorization", bearer)
      .send({
        name: `CLAB_TEST_${Date.now()}`,
        typeDevice: "CONTAINERLAB",
        host: "wsl:Containerlab",
      });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    creados.push(id);

    const spy = vi
      .spyOn(containerlabService, "capabilitiesFor")
      .mockResolvedValue(CAPACIDADES);

    const tested = await publicApi()
      .post("/api/devices/test")
      .set("Authorization", bearer)
      .send({ providerId: id, typeDevice: "CONTAINERLAB" });

    expect(tested.status, JSON.stringify(tested.body)).toBe(200);
    expect(tested.body.success).toBe(true);
    expect(tested.body.data).toMatchObject({
      typeDevice: "CONTAINERLAB",
      protocol: "SIMULATION",
      status: "ONLINE",
      version: "0.57.0",
      mode: "wsl",
      wsl: { selected: "Containerlab" },
    });
    expect(spy).toHaveBeenCalledWith(true, { mode: "wsl", wslDistro: "Containerlab" });

    const reloaded = await publicApi()
      .get(`/api/devices/${id}`)
      .set("Authorization", bearer);
    expect(reloaded.body.data.status).toBe("ONLINE");
  });
});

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
    expect(spy).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ mode: "wsl", wslDistro: "Containerlab" }),
    );

    const reloaded = await publicApi()
      .get(`/api/devices/${id}`)
      .set("Authorization", bearer);
    expect(reloaded.body.data.status).toBe("ONLINE");
  });

  it("/test acepta un override completo del perfil (modo, distro, binarios, raíz)", async () => {
    const bearer = await adminBearer();
    const created = await publicApi()
      .post("/api/devices")
      .set("Authorization", bearer)
      .send({ name: `CLAB_TEST_${Date.now()}`, typeDevice: "CONTAINERLAB" });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    creados.push(id);

    const spy = vi
      .spyOn(containerlabService, "capabilitiesFor")
      .mockResolvedValue(CAPACIDADES);

    const tested = await publicApi()
      .post("/api/devices/test")
      .set("Authorization", bearer)
      .send({
        providerId: id,
        typeDevice: "CONTAINERLAB",
        containerlabMode: "local",
        containerlabBin: "/opt/clab",
        dockerBin: "/opt/docker",
        labsRoot: "/srv/labs",
      });

    expect(tested.status, JSON.stringify(tested.body)).toBe(200);
    expect(spy).toHaveBeenCalledWith(
      true,
      expect.objectContaining({
        mode: "local",
        containerlabBin: "/opt/clab",
        dockerBin: "/opt/docker",
        labsRoot: "/srv/labs",
      }),
    );
  });

  it("guarda el perfil Containerlab y mantiene un solo predeterminado", async () => {
    const bearer = await adminBearer();
    const primero = await publicApi()
      .post("/api/devices")
      .set("Authorization", bearer)
      .send({
        name: `CLAB_TEST_${Date.now()}_a`,
        typeDevice: "CONTAINERLAB",
        containerlabMode: "wsl",
        wslDistro: "Containerlab",
        containerlabBin: "/usr/bin/containerlab",
        dockerBin: "/usr/bin/docker",
        labsRoot: "~/labs",
        isDefault: true,
      });
    expect(primero.status).toBe(201);
    expect(primero.body.data).toMatchObject({
      typeDevice: "CONTAINERLAB",
      protocol: "SIMULATION",
      containerlabMode: "wsl",
      wslDistro: "Containerlab",
      containerlabBin: "/usr/bin/containerlab",
      dockerBin: "/usr/bin/docker",
      labsRoot: "~/labs",
      isDefault: true,
    });
    creados.push(primero.body.data.id);

    const segundo = await publicApi()
      .post("/api/devices")
      .set("Authorization", bearer)
      .send({
        name: `CLAB_TEST_${Date.now()}_b`,
        typeDevice: "CONTAINERLAB",
        containerlabMode: "ssh",
        host: "10.0.0.9",
        isDefault: true,
      });
    expect(segundo.status).toBe(201);
    creados.push(segundo.body.data.id);

    const previo = await publicApi()
      .get(`/api/devices/${primero.body.data.id}`)
      .set("Authorization", bearer);
    expect(previo.body.data.isDefault).toBe(false);
  });

  it("/test rechaza el modo SSH sin host", async () => {
    const bearer = await adminBearer();
    const tested = await publicApi()
      .post("/api/devices/test")
      .set("Authorization", bearer)
      .send({ typeDevice: "CONTAINERLAB", containerlabMode: "ssh", host: "" });

    expect(tested.status).toBe(400);
    expect(tested.body.success).toBe(false);
    expect(tested.body.message).toContain("host");
  });

  it("POST con un modo inválido devuelve 400", async () => {
    const bearer = await adminBearer();
    const creado = await publicApi()
      .post("/api/devices")
      .set("Authorization", bearer)
      .send({
        name: `CLAB_TEST_${Date.now()}_bad`,
        typeDevice: "CONTAINERLAB",
        containerlabMode: "kvm",
      });

    expect(creado.status).toBe(400);
    expect(creado.body.success).toBe(false);
  });
});

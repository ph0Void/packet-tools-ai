import path from "node:path";
import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { envConfig } from "@/config/EnvConfig";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { ContainerlabClient } from "@/labs/containerlab/ContainerlabClient";
import { validarComandoTerminal } from "@/labs/containerlab/runner";
import { ContainerlabService, parsearImpairments } from "@/labs/containerlab/ContainerlabService";
import { parseContainerlabTopology } from "@/labs/containerlab/topology";
import type {
  ContainerlabRunner,
  FileStat,
  InteractiveHandle,
  InteractiveOptions,
  RunOptions,
  RunResult,
  RunStreamOptions,
} from "@/labs/containerlab/runner";

class FakeRunner implements ContainerlabRunner {
  readonly kind = "local" as const;

  readonly files = new Map<string, string>();

  readonly inspectAll: Record<string, unknown[]> = {};

  streamGate: Promise<void> | null = null;

  private readonly mtimes = new Map<string, number>();

  async run(_bin: string, args: string[], _options?: RunOptions): Promise<RunResult> {
    if (args[0] === "inspect") {
      if (args.includes("--all")) {
        return {
          stdout: JSON.stringify(this.inspectAll),
          stderr: "",
          code: 0,
          timedOut: false,
        };
      }
      if (args.includes("--name")) {
        const nombre = args[args.indexOf("--name") + 1] ?? "";
        return {
          stdout: JSON.stringify({ [nombre]: this.inspectAll[nombre] ?? [] }),
          stderr: "",
          code: 0,
          timedOut: false,
        };
      }
      if (args.includes("interfaces")) {
        return {
          stdout: JSON.stringify({ interfaces: [] }),
          stderr: "",
          code: 0,
          timedOut: false,
        };
      }
    }
    return { stdout: "", stderr: "", code: 0, timedOut: false };
  }

  async runStream(
    _bin: string,
    args: string[],
    _options: RunStreamOptions,
  ): Promise<RunResult> {
    if (args[0] === "deploy" && this.streamGate) await this.streamGate;
    return { stdout: "", stderr: "", code: 0, timedOut: false };
  }

  spawnInteractive(
    _bin: string,
    _args: string[],
    _options: InteractiveOptions,
  ): InteractiveHandle {
    throw new Error("no usado en este test");
  }

  async readFile(filePath: string): Promise<string> {
    const contenido = this.files.get(filePath);
    if (contenido === undefined) {
      const error = new Error("ENOENT") as NodeJS.ErrnoException;
      error.code = "ENOENT";
      throw error;
    }
    return contenido;
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    this.files.set(filePath, content);
    this.mtimes.set(filePath, Date.now());
  }

  async listDir(dir: string): Promise<string[]> {
    return [...this.files.keys()]
      .filter((ruta) => ruta.startsWith(`${dir}/`))
      .map((ruta) => ruta.slice(dir.length + 1));
  }

  async ensureDir(): Promise<void> {}

  async renameFile(from: string, to: string): Promise<void> {
    const contenido = this.files.get(from);
    if (contenido === undefined) throw new Error("ENOENT");
    this.files.set(to, contenido);
    this.files.delete(from);
    this.mtimes.set(to, this.mtimes.get(from) ?? Date.now());
    this.mtimes.delete(from);
  }

  async removeFile(filePath: string): Promise<void> {
    this.files.delete(filePath);
  }

  async statFile(filePath: string): Promise<FileStat | null> {
    const contenido = this.files.get(filePath);
    if (contenido !== undefined) {
      return { size: contenido.length, mtimeMs: this.mtimes.get(filePath) ?? 1 };
    }
    const base = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
    const prefijo = `${base}/`;
    const tieneHijos = [...this.files.keys()].some((ruta) =>
      ruta.replace(/\\/g, "/").startsWith(prefijo),
    );
    return tieneHijos ? { size: 0, mtimeMs: 1 } : null;
  }

  async realPath(filePath: string): Promise<string | null> {
    return (await this.statFile(filePath)) !== null ? path.resolve(filePath) : null;
  }

  async expandPath(filePath: string): Promise<string> {
    return path.resolve(filePath);
  }
}

function rootLocal(): string {
  return path.resolve(process.cwd(), envConfig.LABS_ROOT);
}

const ACTOR = { id: "test-user", role: "STAFF" };

// El deploy en segundo plano no debe tocar SQLite en estos tests unitarios; la sincronización
// de inventario se prueba explícitamente con spies.
Object.assign(envConfig, { CONTAINERLAB_SYNC_INVENTORY: false });

const EDITOR_YAML = `# cambios sin guardar del editor
name: lab
topology:
  nodes:
    b:
      kind: linux
      image: alpine:latest
`;

describe("ContainerlabService.updatePositions", () => {
  it("aplica posiciones al YAML del editor y lo persiste (no al archivo viejo)", async () => {
    const runner = new FakeRunner();
    const servicio = new ContainerlabService(async () => runner);
    (servicio as unknown as { auditar: () => Promise<void> }).auditar = async () => undefined;

    const file = `${rootLocal()}/lab.clab.yml`;
    runner.files.set(
      file,
      `# contenido viejo\nname: lab\ntopology:\n  nodes:\n    a:\n      kind: linux\n`,
    );

    const resultado = await servicio.updatePositions(ACTOR, "lab", { b: { x: 10, y: 20 } }, EDITOR_YAML);

    expect(resultado.yaml).toContain("# cambios sin guardar del editor");
    expect(resultado.yaml).not.toContain("# contenido viejo");
    const topology = parseContainerlabTopology(resultado.yaml);
    expect(topology.nodes).toHaveLength(1);
    expect(topology.nodes[0].name).toBe("b");
    expect(topology.nodes[0].position).toEqual({ x: 10, y: 20 });
    expect(runner.files.get(file)).toBe(resultado.yaml);
  });

  it("sin yaml aplica sobre el archivo actual", async () => {
    const runner = new FakeRunner();
    const servicio = new ContainerlabService(async () => runner);
    (servicio as unknown as { auditar: () => Promise<void> }).auditar = async () => undefined;

    const file = `${rootLocal()}/lab.clab.yml`;
    runner.files.set(file, EDITOR_YAML);

    const resultado = await servicio.updatePositions(ACTOR, "lab", { b: { x: 1, y: 2 } });

    expect(resultado.yaml).toContain("# cambios sin guardar del editor");
    expect(parseContainerlabTopology(resultado.yaml).nodes[0].position).toEqual({ x: 1, y: 2 });
  });

  it("mantiene el nombre del endpoint y fuerza el nombre del archivo en el YAML", async () => {
    const runner = new FakeRunner();
    const servicio = new ContainerlabService(async () => runner);
    (servicio as unknown as { auditar: () => Promise<void> }).auditar = async () => undefined;

    const file = `${rootLocal()}/lab.clab.yml`;
    runner.files.set(file, EDITOR_YAML);

    const resultado = await servicio.updatePositions(
      ACTOR,
      "lab",
      { b: { x: 3, y: 4 } },
      EDITOR_YAML.replace("name: lab", "name: otro"),
    );
    expect(parseContainerlabTopology(resultado.yaml).name).toBe("lab");
  });
});

const DOS_NODOS = `name: lab
topology:
  nodes:
    a:
      kind: linux
    b:
      kind: arista_ceos
`;

describe("ContainerlabService resumen y estado runtime", () => {
  it("GET /labs y GET /labs/:name comparten el mismo LabSummary y derivan PARTIAL", async () => {
    const runner = new FakeRunner();
    const servicio = new ContainerlabService(async () => runner);
    (servicio as unknown as { auditar: () => Promise<void> }).auditar = async () => undefined;

    runner.files.set(`${rootLocal()}/lab.clab.yml`, DOS_NODOS);
    runner.inspectAll.lab = [
      { container_name: "clab-lab-a", state: "running", status: "Up (healthy)" },
      { container_name: "clab-lab-b", state: "exited", status: "Exited (0)" },
    ];

    const lista = await servicio.listLabs(ACTOR);
    const detalle = await servicio.getLab(ACTOR, "lab");

    expect(lista).toHaveLength(1);
    expect(lista[0].status).toBe("PARTIAL");
    expect(lista[0].kindCounts).toEqual({ linux: 1, arista_ceos: 1 });
    expect(lista[0].runningNodes).toBe(1);
    expect(lista[0].totalNodes).toBe(2);
    expect(lista[0].needsRedeploy).toBe(false);
    expect(detalle.lab).toEqual(lista[0]);
    expect(detalle.status.state).toBe("partial");
    expect(detalle.status.inspectAt).toBe(detalle.status.updatedAt);
  });

  it("deriva RUNNING con todos los nodos arriba y STOPPED sin ninguno", async () => {
    const runner = new FakeRunner();
    const servicio = new ContainerlabService(async () => runner);
    (servicio as unknown as { auditar: () => Promise<void> }).auditar = async () => undefined;
    runner.files.set(`${rootLocal()}/lab.clab.yml`, DOS_NODOS);

    runner.inspectAll.lab = [
      { container_name: "clab-lab-a", state: "running" },
      { container_name: "clab-lab-b", state: "running" },
    ];
    expect((await servicio.listLabs(ACTOR))[0].status).toBe("RUNNING");

    runner.inspectAll.lab = [
      { container_name: "clab-lab-a", state: "exited" },
      { container_name: "clab-lab-b", state: "exited" },
    ];
    expect((await servicio.listLabs(ACTOR))[0].status).toBe("STOPPED");
  });
});

describe("parsearImpairments", () => {
  it("extrae delay/jitter/loss/rate/corruption de inspect interfaces", () => {
    const datos = parsearImpairments(
      [
        {
          name: "eth1",
          alias: "to-r2",
          mac: null,
          mtu: null,
          state: "UP",
          ipv4: null,
          ipv6: null,
          netem: {
            delay: "100ms",
            jitter: "10ms",
            loss: "5%",
            rate: "10mbit",
            corruption: "1%",
          },
        },
      ],
      "",
    );
    expect(datos).toEqual([
      {
        interface: "eth1",
        alias: "to-r2",
        delay: "100ms",
        jitter: "10ms",
        loss: 5,
        rate: 10,
        corruption: 1,
      },
    ]);
  });

  it("cae a la tabla textual y devuelve [] si no la entiende", () => {
    const tabla = parsearImpairments(
      [],
      "| clab-lab-s1 | eth1 | 100ms | 10ms | 5% | 1% | 10mbit |",
    );
    expect(tabla[0]).toMatchObject({ interface: "eth1", delay: "100ms", loss: 5, rate: 10 });
    expect(parsearImpairments([], "sin datos")).toEqual([]);
  });
});

describe("ContainerlabService robustez de archivos y locks", () => {
  function servicioCon(runner: FakeRunner): ContainerlabService {
    const servicio = new ContainerlabService(async () => runner);
    (servicio as unknown as { auditar: () => Promise<void> }).auditar = async () => undefined;
    return servicio;
  }

  it("un nombre de archivo inválido no rompe GET /labs (se resume con error)", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    const root = rootLocal();
    const largo = "a".repeat(80);
    runner.files.set(`${root}/lab.v1.clab.yml`, DOS_NODOS);
    runner.files.set(`${root}/${largo}.clab.yml`, DOS_NODOS);

    const lista = await servicio.listLabs(ACTOR);
    expect(lista).toHaveLength(2);
    for (const item of lista) {
      expect(item.status).toBe("ERROR");
      expect(item.error).toBeTruthy();
    }
  });

  it("dos deploys concurrentes: el segundo se rechaza con CONFLICT", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, DOS_NODOS);

    let liberar: () => void = () => undefined;
    runner.streamGate = new Promise<void>((resolve) => {
      liberar = resolve;
    });

    const primero = await servicio.deploy(ACTOR, "lab", {});
    await expect(servicio.deploy(ACTOR, "lab", {})).rejects.toMatchObject({
      code: "CONFLICT",
    });

    liberar();
    const terminada = await servicio.waitOperation("lab", 5_000);
    expect(primero.action).toBe("deploy");
    expect(terminada.status).toBe("succeeded");
  });

  it("DELETE de un laboratorio desplegado devuelve CONFLICT y no borra el archivo", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    const file = `${rootLocal()}/lab.clab.yml`;
    runner.files.set(file, DOS_NODOS);
    runner.inspectAll.lab = [{ container_name: "clab-lab-a", state: "running" }];

    await expect(servicio.deleteLabFile(ACTOR, "lab")).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(runner.files.has(file)).toBe(true);
  });

  it("needsRedeploy sobrevive a un reinicio leyendo .deployed-hashes.json", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    const root = rootLocal();
    const yaml = DOS_NODOS;
    runner.files.set(`${root}/lab.clab.yml`, yaml);
    runner.inspectAll.lab = [
      { container_name: "clab-lab-a", state: "running" },
      { container_name: "clab-lab-b", state: "running" },
    ];
    const hashActual = crypto.createHash("sha256").update(yaml, "utf8").digest("hex");
    runner.files.set(
      path.join(root, ".deployed-hashes.json"),
      JSON.stringify({ lab: `hash-anterior-${hashActual}` }),
    );

    const lista = await servicio.listLabs(ACTOR);
    expect(lista[0].deployed).toBe(true);
    expect(lista[0].needsRedeploy).toBe(true);
  });

  it("syncInventory solo busca/actualiza filas temporales SSH y deja OFFLINE", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, DOS_NODOS);
    runner.inspectAll.lab = [
      {
        container_name: "clab-lab-a",
        state: "running",
        kind: "linux",
        ipv4_address: "172.20.20.5/24",
      },
    ];

    const findFirst = vi
      .spyOn(prismaClient.deviceProviders, "findFirst")
      .mockResolvedValue(null as never);
    const update = vi.spyOn(prismaClient.deviceProviders, "update");
    const create = vi.spyOn(prismaClient.deviceProviders, "create").mockResolvedValue({
      id: "temp-1",
      name: "CLAB · lab · a",
    } as never);
    const findMany = vi
      .spyOn(prismaClient.deviceProviders, "findMany")
      .mockResolvedValue([] as never);
    const deleteMany = vi
      .spyOn(prismaClient.deviceProviders, "deleteMany")
      .mockResolvedValue({ count: 0 } as never);

    try {
      const sincronizados = await servicio.syncInventory(ACTOR, "lab");
      expect(sincronizados).toHaveLength(1);
      expect(findFirst).toHaveBeenCalledWith({
        where: { name: "CLAB · lab · a", isTemporary: true, protocol: "SSH" },
      });
      expect(update).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: "CLAB · lab · a",
          typeDevice: "GENERIC",
          protocol: "SSH",
          status: "OFFLINE",
          isTemporary: true,
        }),
      });
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ isTemporary: true }) }),
      );
      expect(deleteMany).not.toHaveBeenCalled();
    } finally {
      findFirst.mockRestore();
      update.mockRestore();
      create.mockRestore();
      findMany.mockRestore();
      deleteMany.mockRestore();
    }
  });

  it("rechaza interfaces inválidas antes de invocar al CLI", async () => {
    const runner = new FakeRunner();
    const client = new ContainerlabClient(runner);
    await expect(
      client.netemSet("clab-lab-a", { interface: "-bad" }),
    ).rejects.toMatchObject({ code: "INVALID" });
    await expect(client.netemReset("clab-lab-a", "bad iface")).rejects.toMatchObject({
      code: "INVALID",
    });
    await expect(client.linkSet("clab-lab-a", "x;rm", true)).rejects.toMatchObject({
      code: "INVALID",
    });
  });

  it("bloquea comandos peligrosos en exec y solo permite terminales de la allowlist", async () => {
    const client = new ContainerlabClient(new FakeRunner());
    await expect(client.exec("clab-lab-a", "rm -rf /")).rejects.toMatchObject({
      code: "EXEC_BLOQUEADO",
    });
    await expect(client.exec("clab-lab-a", "docker ps")).rejects.toMatchObject({
      code: "EXEC_BLOQUEADO",
    });
    await expect(client.exec("clab-lab-a", "ip addr show")).resolves.toBe("");

    expect(validarComandoTerminal("bash")).toBe("bash");
    expect(validarComandoTerminal("sr_cli")).toBe("sr_cli");
    try {
      validarComandoTerminal("powershell");
      throw new Error("debería haber rechazado el comando");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("TERMINAL");
    }
  });
});

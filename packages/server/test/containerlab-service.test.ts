import path from "node:path";
import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { envConfig } from "@/config/EnvConfig";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { ContainerlabClient } from "@/labs/containerlab/ContainerlabClient";
import { resolveRunner, rutaLabsEfectiva, validarComandoTerminal } from "@/labs/containerlab/runner";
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

  bin = envConfig.CONTAINERLAB_BIN;

  dockerBin = envConfig.CONTAINERLAB_DOCKER_BIN;

  labsRoot: string | null = null;

  readonly files = new Map<string, string>();

  readonly inspectAll: Record<string, unknown[]> = {};

  readonly runs: Array<{ bin: string; args: string[]; options?: RunOptions }> = [];

  readonly streamRuns: Array<{ bin: string; args: string[] }> = [];

  streamGate: Promise<void> | null = null;

  saveGate: Promise<void> | null = null;

  saveStarted = false;

  saveFails = false;

  deployResults: Array<{ code?: number; timedOut?: boolean; stderr?: string }> = [];

  private readonly mtimes = new Map<string, number>();

  async run(bin: string, args: string[], options?: RunOptions): Promise<RunResult> {
    this.runs.push({ bin, args, options });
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
    bin: string,
    args: string[],
    _options: RunStreamOptions,
  ): Promise<RunResult> {
    this.streamRuns.push({ bin, args });
    if (args[0] === "save") {
      this.saveStarted = true;
      if (this.saveFails) throw new Error("save-fail");
      if (this.saveGate) await this.saveGate;
    }
    if (args[0] === "deploy" && this.streamGate) await this.streamGate;
    if (args[0] === "deploy" && this.deployResults.length > 0) {
      const resultado = this.deployResults.shift() ?? {};
      return {
        stdout: "",
        stderr: resultado.stderr ?? "",
        code: resultado.code ?? 0,
        timedOut: resultado.timedOut ?? false,
      };
    }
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

// Formato que Containerlab 0.83 rechaza ("cannot unmarshal !!map into string").
const ENDPOINTS_MAPA = `name: lab
topology:
  nodes:
    r1:
      kind: frr
    r2:
      kind: frr
  links:
    - endpoints:
        - node: r1
          iface: eth1
          ipv4: 10.0.0.1/30
        - node: r2
          iface: eth1
          ipv4: 10.0.0.2/30
`;

// Borrador sin nodos: se puede guardar para editarlo después, pero no desplegar.
const SIN_NODOS = `name: lab
topology:
  nodes: {}
  links: []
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

  it("deploy se detiene antes del CLI si la topología tiene errores y libera el lock", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, ENDPOINTS_MAPA);

    await expect(servicio.deploy(ACTOR, "lab", {})).rejects.toMatchObject({
      code: "INVALID_TOPOLOGY",
    });
    expect(runner.streamRuns).toHaveLength(0);
    // El lock quedó libre: un segundo intento vuelve a validar (no responde CONFLICT).
    await expect(servicio.deploy(ACTOR, "lab", {})).rejects.toMatchObject({
      code: "INVALID_TOPOLOGY",
    });
  });

  it("deploy rechaza un borrador sin nodos y libera el lock", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, SIN_NODOS);

    await expect(servicio.deploy(ACTOR, "lab", {})).rejects.toMatchObject({
      code: "INVALID_TOPOLOGY",
      message: expect.stringContaining("no tiene nodos"),
    });
    expect(runner.streamRuns).toHaveLength(0);
    // El lock quedó libre: un segundo intento vuelve a validar (no responde CONFLICT).
    await expect(servicio.deploy(ACTOR, "lab", {})).rejects.toMatchObject({
      code: "INVALID_TOPOLOGY",
    });
  });

  it("saveLab guarda un borrador sin nodos como topología vacía", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);

    const resultado = await servicio.saveLab(ACTOR, { name: "lab", yaml: SIN_NODOS });

    expect(resultado.topology.nodes).toHaveLength(0);
    expect(resultado.lab.totalNodes).toBe(0);
    expect(resultado.lab.error).toBeNull();
    expect(runner.files.get(`${rootLocal()}/lab.clab.yml`)).toBe(SIN_NODOS);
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

  it("el inventario temporal usa admin/admin para cisco_iol y mikrotik_chr", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(
      `${rootLocal()}/lab.clab.yml`,
      `name: lab
topology:
  nodes:
    r1:
      kind: cisco_iol
    r2:
      kind: mikrotik_chr
`,
    );
    runner.inspectAll.lab = [
      {
        container_name: "clab-lab-r1",
        state: "running",
        kind: "cisco_iol",
        ipv4_address: "172.20.20.11/24",
      },
      {
        container_name: "clab-lab-r2",
        state: "running",
        kind: "mikrotik_chr",
        ipv4_address: "172.20.20.12/24",
      },
    ];

    const findFirst = vi
      .spyOn(prismaClient.deviceProviders, "findFirst")
      .mockResolvedValue(null as never);
    const create = vi
      .spyOn(prismaClient.deviceProviders, "create")
      .mockResolvedValueOnce({ id: "temp-1", name: "CLAB · lab · r1" } as never)
      .mockResolvedValueOnce({ id: "temp-2", name: "CLAB · lab · r2" } as never);
    const findMany = vi
      .spyOn(prismaClient.deviceProviders, "findMany")
      .mockResolvedValue([] as never);

    try {
      const sincronizados = await servicio.syncInventory(ACTOR, "lab");
      expect(sincronizados.map((item) => item.name)).toEqual(["CLAB · lab · r1", "CLAB · lab · r2"]);
      const datos = create.mock.calls.map(
        ([args]) => args.data as { username: string; password: string | null; host: string },
      );
      expect(datos).toEqual([
        expect.objectContaining({ username: "admin", password: "admin", host: "172.20.20.11" }),
        expect.objectContaining({ username: "admin", password: "admin", host: "172.20.20.12" }),
      ]);
      // Solo se reutilizan filas temporales: nunca una conexión real del usuario.
      expect(findFirst).toHaveBeenCalledWith({
        where: { name: "CLAB · lab · r1", isTemporary: true, protocol: "SSH" },
      });
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { name: { startsWith: "CLAB · lab · " }, isTemporary: true },
        }),
      );
    } finally {
      findFirst.mockRestore();
      create.mockRestore();
      findMany.mockRestore();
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const LAB_PLAIN = `name: lab
topology:
  nodes:
    a:
      kind: linux
      image: alpine:latest
`;

function servicioCon(runner: FakeRunner): ContainerlabService {
  const servicio = new ContainerlabService(async () => runner);
  (servicio as unknown as { auditar: () => Promise<void> }).auditar = async () => undefined;
  return servicio;
}

function conContenedor(estado: "running" | "exited" | "starting" = "running"): unknown[] {
  return [{ container_name: "clab-lab-a", state: estado, status: estado === "running" ? "Up (healthy)" : estado }];
}

describe("ContainerlabClient.execArgv (sin shell)", () => {
  it("valida contenedor, argv y byte nulo", async () => {
    const client = new ContainerlabClient(new FakeRunner());
    await expect(client.execArgv("bad name", ["sh", "-lc", "x"])).rejects.toMatchObject({
      code: "INVALID",
    });
    await expect(client.execArgv("clab-lab-a", [])).rejects.toMatchObject({ code: "INVALID" });
    await expect(client.execArgv("clab-lab-a", ["echo", "a\u0000b"])).rejects.toMatchObject({
      code: "INVALID",
    });
  });

  it("pasa -i y stdin sin envolver en shell", async () => {
    const runner = new FakeRunner();
    const client = new ContainerlabClient(runner);
    await client.execArgv("clab-lab-a", ["vtysh", "-c", "show running-config"], { stdin: "x" });
    const ultima = runner.runs[runner.runs.length - 1];
    expect(ultima.bin).toBe(envConfig.CONTAINERLAB_DOCKER_BIN);
    expect(ultima.args).toEqual([
      "exec",
      "-i",
      "clab-lab-a",
      "vtysh",
      "-c",
      "show running-config",
    ]);
    expect(ultima.options?.stdin).toBe("x");

    await client.execArgv("clab-lab-a", ["vtysh", "-c", "show running-config"]);
    const sinStdin = runner.runs[runner.runs.length - 1];
    expect(sinStdin.args[1]).toBe("clab-lab-a");
    expect(sinStdin.options?.stdin).toBeUndefined();
  });
});

describe("ContainerlabService.execNodeArgv: nodo desplegado y en ejecuci�n", () => {
  it("distingue no desplegado, parado y running", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);

    await expect(
      servicio.execNodeArgv(ACTOR, "lab", "a", ["vtysh", "-c", "show running-config"]),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    runner.inspectAll.lab = conContenedor("exited");
    await expect(
      servicio.execNodeArgv(ACTOR, "lab", "a", ["vtysh", "-c", "show running-config"]),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    runner.inspectAll.lab = conContenedor("running");
    const resultado = await servicio.execNodeArgv(ACTOR, "lab", "a", [
      "vtysh",
      "-c",
      "show running-config",
    ]);
    expect(resultado.container).toBe("clab-lab-a");
    expect(runner.runs.some((llamada) => llamada.args[0] === "exec")).toBe(true);
  });
});

describe("ContainerlabService.applyNodeConfig", () => {
  it("dryRun pasa por el lock del laboratorio", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");

    let liberar: () => void = () => undefined;
    runner.streamGate = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    await servicio.deploy(ACTOR, "lab", {});
    await expect(
      servicio.applyNodeConfig(ACTOR, "lab", "a", {
        commands: ["ip link set eth1 up"],
        mode: "shell",
        dryRun: true,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    liberar();
    await servicio.waitOperation("lab", 5_000);
  });

  it("aplica la blocklist antes de ejecutar", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");

    await expect(
      servicio.applyNodeConfig(ACTOR, "lab", "a", {
        commands: ["rm -rf /"],
        mode: "shell",
      }),
    ).rejects.toMatchObject({ code: "EXEC_BLOQUEADO" });
    expect(runner.runs.some((llamada) => llamada.args[0] === "exec")).toBe(false);
  });

  it("verifica con el plan de lectura y respeta save=false", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");

    const resultado = await servicio.applyNodeConfig(ACTOR, "lab", "a", {
      commands: ["ip link set eth1 up"],
      mode: "shell",
      verify: ["ip route"],
      save: false,
    });
    expect(resultado.dryRun).toBe(false);
    if (resultado.dryRun) throw new Error("deb�a ejecutar");
    expect(resultado.saved).toBe(false);
    expect(resultado.verify).toHaveLength(1);
    expect(resultado.verify[0].command).toContain("ip route");
    expect(runner.runs.filter((llamada) => llamada.args[0] === "exec")).toHaveLength(2);
    expect(runner.streamRuns.some((llamada) => llamada.args[0] === "save")).toBe(false);
  });

  it("guarda dentro del lock: un segundo apply recibe CONFLICT mientras corre el save", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");

    let liberar: () => void = () => undefined;
    runner.saveGate = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    runner.saveStarted = false;
    const primera = servicio.applyNodeConfig(ACTOR, "lab", "a", {
      commands: ["ip link set eth1 up"],
      mode: "shell",
      save: true,
    });
    for (let intento = 0; intento < 500 && !runner.saveStarted; intento += 1) await delay(2);

    await expect(
      servicio.applyNodeConfig(ACTOR, "lab", "a", {
        commands: ["ip link set eth1 up"],
        mode: "shell",
        dryRun: true,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    liberar();
    const resultado = await primera;
    expect(resultado.dryRun).toBe(false);
    if (resultado.dryRun) throw new Error("deb�a ejecutar");
    expect(resultado.saved).toBe(true);
    expect(resultado.saveError).toBeNull();
    expect(runner.streamRuns.some((llamada) => llamada.args[0] === "save")).toBe(true);
  });

  it("si el save falla conserva el resultado de la aplicaci�n", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");
    runner.saveFails = true;

    const resultado = await servicio.applyNodeConfig(ACTOR, "lab", "a", {
      commands: ["ip link set eth1 up"],
      mode: "shell",
    });
    if (resultado.dryRun) throw new Error("deb�a ejecutar");
    expect(resultado.results).toHaveLength(1);
    expect(resultado.saved).toBe(false);
    expect(resultado.saveError).toContain("save-fail");
  });
});

describe("ContainerlabService.setStartupConfig: confinamiento por laboratorio", () => {
  const YAML_CON_COMENTARIO = `# cabecera del laboratorio
name: lab
topology:
  nodes:
    a:
      kind: frr
      image: frrouting/frr:latest
`;

  it("por defecto escribe configs/<lab>/<node>.cfg y actualiza el YAML", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    const root = rootLocal();
    runner.files.set(`${root}/lab.clab.yml`, YAML_CON_COMENTARIO);

    const resultado = await servicio.setStartupConfig(ACTOR, "lab", "a", "hostname a\n");
    expect(resultado.configPath).toBe("configs/lab/a.cfg");
    expect(runner.files.get(`${path.join(root, "configs", "lab", "a.cfg")}`)).toBe("hostname a\n");
    const yaml = runner.files.get(`${root}/lab.clab.yml`) ?? "";
    expect(yaml).toContain("# cabecera del laboratorio");
    expect(yaml).toContain("startup-config: configs/lab/a.cfg");
    expect([...runner.files.keys()].some((ruta) => ruta.endsWith(".tmp"))).toBe(false);
  });

  it("acepta una ruta expl�cita dentro de configs/<lab>/ y la conserva", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    const root = rootLocal();
    runner.files.set(`${root}/lab.clab.yml`, YAML_CON_COMENTARIO);

    const resultado = await servicio.setStartupConfig(
      ACTOR,
      "lab",
      "a",
      "hostname a\n",
      "configs/lab/leaf-a.cfg",
    );
    expect(resultado.configPath).toBe("configs/lab/leaf-a.cfg");
    expect(runner.files.has(`${path.join(root, "configs", "lab", "leaf-a.cfg")}`)).toBe(true);
  });

  it("rechaza rutas de otro lab, extensiones de YAML y dotfiles", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, YAML_CON_COMENTARIO);

    for (const ruta of [
      "otro-lab.clab.yml",
      "configs/otro/leaf1.cfg",
      "configs/lab/config.clab.yml",
      "configs/lab/config.yml",
      "configs/lab/config.yaml",
      "configs/lab/data.json",
      "configs/lab/.deployed-hashes.json",
    ]) {
      await expect(
        servicio.setStartupConfig(ACTOR, "lab", "a", "x\n", ruta),
        ruta,
      ).rejects.toMatchObject({ code: "INVALID" });
    }
  });

  it("dos laboratorios con el mismo nodo generan rutas distintas", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    const root = rootLocal();
    const yaml = (nombre: string) =>
      `name: ${nombre}\ntopology:\n  nodes:\n    leaf1:\n      kind: frr\n      image: frrouting/frr:latest\n`;
    runner.files.set(`${root}/lab1.clab.yml`, yaml("lab1"));
    runner.files.set(`${root}/lab2.clab.yml`, yaml("lab2"));

    const uno = await servicio.setStartupConfig(ACTOR, "lab1", "leaf1", "a\n");
    const dos = await servicio.setStartupConfig(ACTOR, "lab2", "leaf1", "b\n");
    expect(uno.configPath).toBe("configs/lab1/leaf1.cfg");
    expect(dos.configPath).toBe("configs/lab2/leaf1.cfg");
    expect(uno.configPath).not.toBe(dos.configPath);
  });

  it("no sigue un symlink de la carpeta de configs fuera de la ra�z", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, YAML_CON_COMENTARIO);
    const original = runner.realPath.bind(runner);
    runner.realPath = async (ruta: string) =>
      ruta.replace(/\\/g, "/").includes("/configs/")
        ? path.resolve("C:/fuera/de/la/raiz/escape.cfg")
        : original(ruta);

    await expect(
      servicio.setStartupConfig(ACTOR, "lab", "a", "x\n", "configs/lab/a.cfg"),
    ).rejects.toMatchObject({ code: "INVALID_NAME" });
  });

  it("rechaza configs/<lab> como symlink hacia otro laboratorio dentro de la raíz", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    const root = rootLocal();
    runner.files.set(`${root}/lab.clab.yml`, YAML_CON_COMENTARIO);
    // El destino del symlink ya tiene contenido, así `realPath(configs)` resuelve.
    runner.files.set(path.join(root, "configs", "lab2", "keep.cfg"), "x");

    const carpetaLab = path.resolve(root, "configs", "lab");
    const carpetaLab2 = path.resolve(root, "configs", "lab2");
    const original = runner.realPath.bind(runner);
    runner.realPath = async (ruta: string) => {
      if (path.resolve(ruta) === carpetaLab) return carpetaLab2;
      return original(ruta);
    };

    await expect(
      servicio.setStartupConfig(ACTOR, "lab", "a", "x\n", "configs/lab/a.cfg"),
    ).rejects.toMatchObject({ code: "INVALID_NAME" });
    expect(runner.files.has(path.join(root, "configs", "lab", "a.cfg"))).toBe(false);
    expect(runner.files.has(path.join(root, "configs", "lab2", "a.cfg"))).toBe(false);
  });
});

describe("ContainerlabService.waitReady", () => {
  it("sin despliegue o sin nodos devuelve ready:false al instante", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = [];

    const inicio = Date.now();
    const resultado = await servicio.waitReady(ACTOR, "lab", 60);
    expect(resultado.ready).toBe(false);
    expect(resultado.status.nodes).toEqual([]);
    expect(Date.now() - inicio).toBeLessThan(1_000);
  });

  it("respeta el timeout con nodos que no arrancan", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("starting");

    const inicio = Date.now();
    const resultado = await servicio.waitReady(ACTOR, "lab", 5);
    expect(resultado.ready).toBe(false);
    expect(Date.now() - inicio).toBeGreaterThanOrEqual(4_000);
  }, 20_000);
});

describe("ContainerlabService.nodeInterfaces", () => {
  it("distingue nodo inexistente en el YAML y nodo no desplegado", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);

    await expect(servicio.nodeInterfaces(ACTOR, "lab", "zzz")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(servicio.nodeInterfaces(ACTOR, "lab", "a")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("procesa todos los nodos en tandas y los devuelve completos", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    const nodos = Array.from({ length: 9 }, (_, indice) => indice + 1);
    const yaml = `name: lab\ntopology:\n  nodes:\n${nodos
      .map((numero) => `    a${numero}:\n      kind: linux\n`)
      .join("")}`;
    runner.files.set(`${rootLocal()}/lab.clab.yml`, yaml);
    runner.inspectAll.lab = nodos.map((numero) => ({
      container_name: `clab-lab-a${numero}`,
      state: "running",
    }));

    const resultado = await servicio.nodeInterfaces(ACTOR, "lab");
    expect(resultado).toHaveLength(9);
    expect(resultado.map((entrada) => entrada.node)).toEqual(
      nodos.map((numero) => `a${numero}`),
    );
  });
});

describe("resolveRunner con el perfil de la conexión", () => {
  it("modo local usa bin, dockerBin y labsRoot del perfil", async () => {
    const runner = await resolveRunner({
      id: "perfil-local",
      mode: "local",
      containerlabBin: "/opt/clab",
      dockerBin: "/opt/docker",
      labsRoot: "labs/custom",
    });

    expect(runner.kind).toBe("local");
    expect(runner.bin).toBe("/opt/clab");
    expect(runner.dockerBin).toBe("/opt/docker");
    expect(runner.labsRoot).toBe("labs/custom");
    expect(rutaLabsEfectiva(runner.kind, runner.labsRoot)).toBe(
      path.resolve(process.cwd(), "labs/custom"),
    );
    expect(rutaLabsEfectiva(runner.kind)).toBe(rootLocal());
  });

  it("modo ssh usa el host del perfil y respeta la raíz remota tal cual", async () => {
    const runner = await resolveRunner({
      id: "perfil-ssh",
      mode: "ssh",
      sshHost: "10.0.0.9",
      sshPort: 2222,
      sshUser: "lab",
      sshPassword: "x",
      labsRoot: "~/labs-remotos",
    });

    expect(runner.kind).toBe("ssh");
    expect(rutaLabsEfectiva(runner.kind, runner.labsRoot)).toBe("~/labs-remotos");
  });

  it("ssh sin host falla con un mensaje claro al conectar", async () => {
    const runner = await resolveRunner({ id: "perfil-ssh-vacio", mode: "ssh" });
    await expect(runner.expandPath("~/labs")).rejects.toThrow(/host/i);
  });

  it("el servicio usa el labsRoot del runner inyectado", async () => {
    const runner = new FakeRunner();
    runner.labsRoot = "labs/custom";
    const servicio = new ContainerlabService(async () => runner);
    (servicio as unknown as { auditar: () => Promise<void> }).auditar = async () => undefined;
    runner.files.set(`${path.resolve(process.cwd(), "labs/custom")}/lab.clab.yml`, DOS_NODOS);

    const lista = await servicio.listLabs(ACTOR);
    expect(lista).toHaveLength(1);
    expect(lista[0].name).toBe("lab");
  });

  it("ContainerlabClient usa los binarios del runner", async () => {
    const runner = new FakeRunner();
    runner.bin = "/opt/clab";
    runner.dockerBin = "/opt/docker";
    const client = new ContainerlabClient(runner);
    await client.execArgv("clab-lab-a", ["echo", "ok"]);
    const ultima = runner.runs[runner.runs.length - 1];
    expect(ultima.bin).toBe("/opt/docker");
  });
});

describe("ContainerlabService.pingNode y pullImage", () => {
  it("rechaza destinos e im�genes inv�lidas antes de ejecutar", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");

    await expect(
      servicio.pingNode(ACTOR, "lab", "a", "8.8.8.8; rm -rf /"),
    ).rejects.toMatchObject({ code: "INVALID" });
    await expect(servicio.pullImage(ACTOR, "../evil:latest")).rejects.toMatchObject({
      code: "INVALID",
    });
    expect(runner.runs.some((llamada) => llamada.args[0] === "pull")).toBe(false);
  });

  it("descarga con un timeout acotado al step", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    const resultado = await servicio.pullImage(ACTOR, "ghcr.io/nokia/srlinux:latest");
    expect(resultado.image).toBe("ghcr.io/nokia/srlinux:latest");
    const pull = runner.runs.find((llamada) => llamada.args[0] === "pull");
    expect(pull?.options?.timeoutMs).toBe(300_000);
  });
});

describe("ContainerlabService deploy con contenedores obsoletos", () => {
  function deploys(runner: FakeRunner): string[][] {
    return runner.streamRuns
      .filter((llamada) => llamada.args[0] === "deploy")
      .map((llamada) => llamada.args);
  }

  it("activa --reconfigure automáticamente si inspect devuelve un nodo detenido", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("exited");

    await servicio.deploy(ACTOR, "lab", {});
    const terminada = await servicio.waitOperation("lab", 5_000);

    expect(terminada.status).toBe("succeeded");
    const llamadas = deploys(runner);
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0]).toContain("--reconfigure");
    expect(terminada.lines.some((linea) => /--reconfigure/.test(linea.line))).toBe(true);
  });

  it("reintenta una sola vez con --reconfigure ante el error de contenedor obsoleto", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");
    runner.deployResults = [
      {
        code: 1,
        stderr:
          'container "clab-lab-a" exited; container output: ... Desired endpoint a:eth1 cannot be reconciled: node "a": cannot exec a command, container network namespace is not available (status=Stopped)',
      },
    ];

    await servicio.deploy(ACTOR, "lab", {});
    const terminada = await servicio.waitOperation("lab", 5_000);

    expect(terminada.status).toBe("succeeded");
    const llamadas = deploys(runner);
    expect(llamadas).toHaveLength(2);
    expect(llamadas[0]).not.toContain("--reconfigure");
    expect(llamadas[1]).toContain("--reconfigure");
  });

  it("no activa --reconfigure ante estados transitorios", async () => {
    for (const estado of ["starting", "paused", "unknown", "destroying"]) {
      const runner = new FakeRunner();
      const servicio = servicioCon(runner);
      runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
      runner.inspectAll.lab = [{ container_name: "clab-lab-a", state: estado }];

      await servicio.deploy(ACTOR, "lab", {});
      const terminada = await servicio.waitOperation("lab", 5_000);

      expect(terminada.status, estado).toBe("succeeded");
      const llamadas = deploys(runner);
      expect(llamadas, estado).toHaveLength(1);
      expect(llamadas[0], estado).not.toContain("--reconfigure");
    }
  });

  it("no dispara --reconfigure por un contenedor detenido de otro laboratorio", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = [{ container_name: "clab-otro-a", state: "exited" }];

    await servicio.deploy(ACTOR, "lab", {});
    const terminada = await servicio.waitOperation("lab", 5_000);

    expect(terminada.status).toBe("succeeded");
    const llamadas = deploys(runner);
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0]).not.toContain("--reconfigure");
  });

  it("registra una línea system si el inspect previo falla y no aborta el despliegue", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    const spy = vi
      .spyOn(ContainerlabClient.prototype, "inspectLab")
      .mockRejectedValueOnce(new Error("inspect roto"));

    try {
      await servicio.deploy(ACTOR, "lab", {});
      const terminada = await servicio.waitOperation("lab", 5_000);

      expect(terminada.status).toBe("succeeded");
      expect(
        terminada.lines.some(
          (linea) =>
            linea.stream === "system" && /No se pudo consultar el estado/.test(linea.line),
        ),
      ).toBe(true);
      expect(deploys(runner)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("no reintenta ante TIMEOUT aunque el stderr parezca contenedor obsoleto", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");
    runner.deployResults = [
      { timedOut: true, stderr: 'container "clab-lab-a" exited' },
    ];

    await servicio.deploy(ACTOR, "lab", {});
    const terminada = await servicio.waitOperation("lab", 5_000);

    expect(terminada.status).toBe("failed");
    const llamadas = deploys(runner);
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0]).not.toContain("--reconfigure");
  });

  it("no reintenta ante errores RUNNER no relacionados (bridge ya existe, OOM)", async () => {
    for (const stderr of [
      'Error response from daemon: network with name clab already exists',
      'failed to start container "clab-lab-a": OOMKilled',
      "process exited with status 1",
    ]) {
      const runner = new FakeRunner();
      const servicio = servicioCon(runner);
      runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
      runner.inspectAll.lab = conContenedor("running");
      runner.deployResults = [{ code: 1, stderr }];

      await servicio.deploy(ACTOR, "lab", {});
      const terminada = await servicio.waitOperation("lab", 5_000);

      expect(terminada.status, stderr).toBe("failed");
      const llamadas = deploys(runner);
      expect(llamadas, stderr).toHaveLength(1);
      expect(llamadas[0], stderr).not.toContain("--reconfigure");
    }
  });

  it("no reintenta si ya se pidió reconfigure", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");
    runner.deployResults = [{ code: 1, stderr: 'container "clab-lab-a" exited' }];

    await servicio.deploy(ACTOR, "lab", { reconfigure: true });
    const terminada = await servicio.waitOperation("lab", 5_000);

    expect(terminada.status).toBe("failed");
    const llamadas = deploys(runner);
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0]).toContain("--reconfigure");
  });

  it("no reintenta ante un error no relacionado", async () => {
    const runner = new FakeRunner();
    const servicio = servicioCon(runner);
    runner.files.set(`${rootLocal()}/lab.clab.yml`, LAB_PLAIN);
    runner.inspectAll.lab = conContenedor("running");
    runner.deployResults = [{ code: 1, stderr: "dial unix /var/run/docker.sock: connect: no such file" }];

    await servicio.deploy(ACTOR, "lab", {});
    const terminada = await servicio.waitOperation("lab", 5_000);

    expect(terminada.status).toBe("failed");
    const llamadas = deploys(runner);
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0]).not.toContain("--reconfigure");
  });
});

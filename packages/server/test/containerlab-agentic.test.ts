import { describe, expect, it, vi } from "vitest";
import { requestContext } from "@/utils/RequestContext";
import { CONTAINERLAB_TOOLS } from "@/agent/labs/ContainerlabTool";
import { buildSummary, extractCommands } from "@/agent/ai/approval";
import { getToolPolicy } from "@/agent/security/ToolPolicy";
import { HERRAMIENTAS_DE_LABS } from "@/agent/security/TurnScope";
import { containerlabService } from "@/labs/containerlab/ContainerlabService";
import {
  construirPlanConfig,
  construirPlanLectura,
  resolverModoCli,
  validarComandosConfig,
} from "@/labs/containerlab/nodeCommands";
import {
  generateClosTopologySpec,
  parseContainerlabTopology,
  setNodeStartupConfig,
} from "@/labs/containerlab/topology";
import { ContainerlabError } from "@/labs/containerlab/types";

vi.mock("@/labs/containerlab/ContainerlabService", () => ({
  containerlabService: {
    saveLab: vi.fn(async () => ({ lab: {}, yaml: "ok", topology: {} })),
    getLab: vi.fn(async () => ({
      name: "clos",
      yaml: "name: clos\ntopology:\n  nodes:\n    leaf1:\n      kind: frr\n",
      topology: {},
    })),
    getNodeConfig: vi.fn(async (_actor: unknown, _name: string, node: string) => ({
      node,
      kind: "frr",
      mode: "vtysh",
      command: "vtysh -c 'show running-config'",
      output: "! running",
    })),
    applyNodeConfig: vi.fn(
      async (
        _actor: unknown,
        _name: string,
        node: string,
        input?: { dryRun?: boolean },
      ) =>
        input?.dryRun
          ? {
              dryRun: true,
              node,
              kind: "frr",
              mode: "vtysh",
              plan: {
                mode: "vtysh",
                args: ["vtysh", "-c", "configure terminal"],
                display: "vtysh -c 'configure terminal'",
              },
            }
          : {
              dryRun: false,
              node,
              kind: "frr",
              mode: "vtysh",
              results: [{ command: "vtysh -c 'configure terminal'", output: "applied" }],
              verify: [{ command: "vtysh -c 'show running-config'", output: "! running" }],
              saved: true,
              saveError: null,
            },
    ),
    setStartupConfig: vi.fn(
      async (
        _actor: unknown,
        _name: string,
        node: string,
        _content: string,
        configPath: string,
      ) => ({
        node,
        configPath,
        yaml: `name: clos\ntopology:\n  nodes:\n    ${node}:\n      kind: frr\n      startup-config: ${configPath}\n`,
        topology: {},
      }),
    ),
    waitReady: vi.fn(async () => ({
      ready: true,
      waitedMs: 15,
      status: {
        lab: "clos",
        deployed: true,
        state: "running",
        nodes: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
        inspectAt: "2026-01-01T00:00:00.000Z",
        error: null,
      },
    })),
    pingNode: vi.fn(
      async (_actor: unknown, _name: string, node: string, target: string, count: number) => ({
        node,
        container: `clab-clos-${node}`,
        target,
        count,
        output: `PING ${target}: 3 packets transmitted, 3 received`,
      }),
    ),
    images: vi.fn(async () => [
      { Repository: "ceos", Tag: "4.32.0F", ID: "sha256:abc" },
    ]),
    pullImage: vi.fn(async (_actor: unknown, image: string) => ({
      image,
      output: `Pulled ${image}`,
    })),
    nodeInterfaces: vi.fn(async (_actor: unknown, _name: string, node?: string | null) => [
      {
        node: node ?? "leaf1",
        container: "clab-clos-leaf1",
        state: "running",
        ipv4: "172.20.20.4",
        ipv6: null,
        interfaces: [
          {
            name: "eth1",
            alias: null,
            mac: "aa:bb:cc:dd:ee:ff",
            mtu: 1500,
            state: "up",
            ipv4: null,
            ipv6: null,
            netem: null,
          },
        ],
      },
    ]),
  },
}));

const contexto = { id: "vitest-agentic", username: "vitest", role: "ADMIN" } as never;

async function invocar(nombre: string, args: Record<string, unknown>) {
  const herramienta = CONTAINERLAB_TOOLS.find((item) => item.name === nombre);
  if (!herramienta) throw new Error(`Tool desconocida: ${nombre}`);
  return requestContext.run(contexto, () => herramienta.invoke(args));
}

function comoJson(valor: unknown): Record<string, unknown> {
  return JSON.parse(String(valor)) as Record<string, unknown>;
}

describe("nodeCommands: modos por kind", () => {
  it("resuelve frr/cEOS/Junos/SRL/Linux y respeta un modo explícito", () => {
    expect(resolverModoCli("frr")).toBe("vtysh");
    expect(resolverModoCli("arista_ceos")).toBe("ceos");
    expect(resolverModoCli("juniper_crpd")).toBe("junos");
    expect(resolverModoCli("juniper_vjunosrouter")).toBe("junos");
    expect(resolverModoCli("nokia_srlinux")).toBe("sr_cli");
    expect(resolverModoCli("nokia_srsim")).toBe("sr_cli");
    expect(resolverModoCli("linux")).toBe("shell");
    expect(resolverModoCli("alpine")).toBe("shell");
    expect(resolverModoCli("host")).toBe("shell");
    expect(resolverModoCli(null)).toBe("shell");
    expect(resolverModoCli("frr", "shell")).toBe("shell");
    expect(resolverModoCli("frr", "auto")).toBe("vtysh");
  });

  it("no cae a shell en silencio con un kind desconocido", () => {
    for (const kind of ["cisco_xrd", "sonic-vs", "fortinet", "cumulus_linux"]) {
      let capturado: unknown = null;
      try {
        resolverModoCli(kind);
      } catch (error) {
        capturado = error;
      }
      expect(capturado, kind).toBeInstanceOf(ContainerlabError);
      expect((capturado as ContainerlabError).code, kind).toBe("INVALID");
      expect((capturado as ContainerlabError).message, kind).toContain("mode");
    }
    expect(resolverModoCli("cisco_xrd", "shell")).toBe("shell");
    expect(resolverModoCli("fortinet", "vtysh")).toBe("vtysh");
  });
});

describe("nodeCommands: planes de configuración", () => {
  const comandos = ["router bgp 65000", "neighbor 1.1.1.1 remote-as 65001"];

  it("vtysh y cEOS meten cada comando en su propio -c", () => {
    const vtysh = construirPlanConfig("frr", comandos);
    expect(vtysh.mode).toBe("vtysh");
    expect(vtysh.args).toEqual([
      "vtysh",
      "-c",
      "configure terminal",
      "-c",
      "router bgp 65000",
      "-c",
      "neighbor 1.1.1.1 remote-as 65001",
    ]);
    expect(vtysh.stdin).toBeUndefined();
    expect(vtysh.display).toContain("vtysh");

    const ceos = construirPlanConfig("arista_ceos", comandos);
    expect(ceos.args.slice(0, 6)).toEqual([
      "Cli",
      "-p",
      "15",
      "-c",
      "configure terminal",
      "-c",
    ]);
  });

  it("Junos compone configure; ...; commit en un único -c", () => {
    const plan = construirPlanConfig("juniper_crpd", comandos);
    expect(plan.args).toEqual([
      "cli",
      "-c",
      "configure; router bgp 65000; neighbor 1.1.1.1 remote-as 65001; commit",
    ]);
  });

  it("SR Linux usa --dumb-terminal y manda los comandos por stdin", () => {
    const plan = construirPlanConfig("nokia_srlinux", comandos);
    expect(plan.args).toEqual([
      "sr_cli",
      "--dumb-terminal",
      "--candidate-mode",
      "--commit-at-end",
    ]);
    expect(plan.stdin).toBe("router bgp 65000\nneighbor 1.1.1.1 remote-as 65001\n");
    expect(plan.display).toContain("--dumb-terminal");
  });

  it("shell ejecuta el lote como un script", () => {
    const plan = construirPlanConfig("linux", ["ip addr add 10.0.0.1/24 dev eth1", "ip link set eth1 up"]);
    expect(plan.args).toEqual([
      "sh",
      "-lc",
      "ip addr add 10.0.0.1/24 dev eth1\nip link set eth1 up",
    ]);
    expect(plan.stdin).toBeUndefined();
  });
});

describe("nodeCommands: planes de lectura", () => {
  it("lee running-config en cada vendor", () => {
    expect(construirPlanLectura("frr").args).toEqual(["vtysh", "-c", "show running-config"]);
    expect(construirPlanLectura("arista_ceos").args).toEqual([
      "Cli",
      "-p",
      "15",
      "-c",
      "show running-config",
    ]);
    expect(construirPlanLectura("juniper_crpd").args).toEqual([
      "cli",
      "-c",
      "show configuration | display set",
    ]);
    const srl = construirPlanLectura("nokia_srlinux");
    expect(srl.args).toEqual(["sr_cli", "--dumb-terminal"]);
    expect(srl.stdin).toBe("info\n");
    expect(construirPlanLectura("linux").args).toEqual(["sh", "-lc", "ip -br addr; ip route"]);
  });
});

describe("nodeCommands: validación de comandos", () => {
  it("exige entre 1 y 40 comandos no vacíos", () => {
    expect(() => validarComandosConfig([], "vtysh")).toThrowError(ContainerlabError);
    expect(() =>
      validarComandosConfig(Array.from({ length: 41 }, (_, i) => `cmd ${i}`), "vtysh"),
    ).toThrowError(/máximo es 40/);
    expect(() => validarComandosConfig([""], "vtysh")).toThrowError(/vacío/);
    expect(() => validarComandosConfig(["   "], "vtysh")).toThrowError(/vacío/);
    expect(() => validarComandosConfig(["x".repeat(501)], "vtysh")).toThrowError(/500/);
  });

  it("bloquea patrones destructivos en shell con EXEC_BLOQUEADO", () => {
    for (const comando of [
      "rm -rf /",
      "mkfs.ext4 /dev/sda",
      "docker ps",
      "containerlab destroy -t x",
      "shutdown -h now",
      "init 0",
      "init 6",
      "ip link set eth1 down",
      "kill -9 1",
    ]) {
      let capturado: unknown = null;
      try {
        validarComandosConfig([comando], "shell");
      } catch (error) {
        capturado = error;
      }
      expect(capturado).toBeInstanceOf(ContainerlabError);
      expect((capturado as ContainerlabError).code, comando).toBe("EXEC_BLOQUEADO");
    }
  });

  it("en modo auto aplica la unión de bloqueos (falla cerrado)", () => {
    for (const comando of ["reload", "shutdown -h now", "ip link set eth1 down"]) {
      let capturado: unknown = null;
      try {
        validarComandosConfig([comando], "auto");
      } catch (error) {
        capturado = error;
      }
      expect((capturado as ContainerlabError)?.code, comando).toBe("EXEC_BLOQUEADO");
    }
    expect(validarComandosConfig(["ip route"], "auto")).toEqual(["ip route"]);
  });

  it("bloquea reload/write erase/format/boot system en CLI", () => {
    for (const comando of ["reload", "write erase", "erase startup-config", "format flash:", "boot system flash:img"]) {
      let capturado: unknown = null;
      try {
        validarComandosConfig([comando], "vtysh");
      } catch (error) {
        capturado = error;
      }
      expect((capturado as ContainerlabError)?.code).toBe("EXEC_BLOQUEADO");
    }
  });

  it("acepta comandos normales y los devuelve recortados", () => {
    expect(validarComandosConfig(["  router bgp 65000  "], "vtysh")).toEqual([
      "router bgp 65000",
    ]);
    expect(validarComandosConfig(["ip route 0.0.0.0/0 via 10.0.0.1"], "shell")).toHaveLength(1);
  });
});

describe("generateClosTopologySpec", () => {
  it("genera capas, grupos, posiciones y enlaces de malla completa", () => {
    const { name, yaml, topology, summary } = generateClosTopologySpec({
      name: "clos-frr",
      superSpines: 2,
      spines: 2,
      leaves: 2,
      hostsPerLeaf: 1,
    });

    expect(name).toBe("clos-frr");
    expect(topology.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    expect(summary).toMatchObject({
      superSpines: 2,
      spines: 2,
      leaves: 2,
      hosts: 2,
      nodes: 8,
      links: 10,
      kind: "frr",
      interfaceStyle: "eth",
    });
    expect(summary.groups).toEqual(["super-spines", "spines", "leaves", "hosts"]);

    expect(topology.groups).toEqual(["hosts", "leaves", "spines", "super-spines"]);
    const porNivel = new Map<number, string[]>();
    for (const nodo of topology.nodes) {
      const lista = porNivel.get(nodo.level) ?? [];
      lista.push(nodo.name);
      porNivel.set(nodo.level, lista);
    }
    expect(porNivel.get(0)).toEqual(["super-spine1", "super-spine2"]);
    expect(porNivel.get(1)).toEqual(["spine1", "spine2"]);
    expect(porNivel.get(2)).toEqual(["leaf1", "leaf2"]);
    expect(porNivel.get(3)).toEqual(["host-1-1", "host-2-1"]);

    const superSpine1 = topology.nodes.find((nodo) => nodo.name === "super-spine1");
    expect(superSpine1?.position).toEqual({ x: -120, y: 0 });
    expect(topology.nodes.find((nodo) => nodo.name === "spine1")?.position).toEqual({
      x: -120,
      y: 200,
    });
    expect(topology.nodes.find((nodo) => nodo.name === "leaf1")?.position).toEqual({
      x: -120,
      y: 400,
    });
    expect(topology.nodes.find((nodo) => nodo.name === "host-1-1")?.position).toEqual({
      x: -120,
      y: 600,
    });

    for (const enlace of topology.links) {
      for (const endpoint of enlace.endpoints) {
        expect(endpoint.interface).toMatch(/^eth\d+$/);
      }
    }
    expect(yaml).toContain("graph-posX");
    expect(parseContainerlabTopology(yaml).nodes).toHaveLength(8);
  });

  it("usa e1-N en fabric Nokia SRL y ethN en linux", () => {
    const srl = generateClosTopologySpec({
      name: "clos-srl",
      superSpines: 1,
      spines: 1,
      leaves: 1,
      kind: "nokia_srlinux",
    });
    expect(srl.summary.interfaceStyle).toBe("srl");
    expect(srl.topology.links).toHaveLength(2);
    for (const enlace of srl.topology.links) {
      for (const endpoint of enlace.endpoints) {
        expect(endpoint.interface).toMatch(/^e1-\d+$/);
      }
    }

    const linux = generateClosTopologySpec({
      name: "clos-linux",
      spines: 1,
      leaves: 1,
      kind: "linux",
      image: "alpine:3.20",
    });
    expect(linux.summary.interfaceStyle).toBe("eth");
    expect(linux.topology.links[0].endpoints.map((endpoint) => endpoint.interface)).toEqual([
      "eth1",
      "eth1",
    ]);
  });

  it("aplica groupPrefix y valida límites", () => {
    const prefijado = generateClosTopologySpec({
      name: "clos-prefijo",
      spines: 1,
      leaves: 1,
      groupPrefix: "dc1",
    });
    expect(prefijado.summary.groups).toEqual(["dc1-spines", "dc1-leaves"]);

    expect(() =>
      generateClosTopologySpec({ name: "x", superSpines: 9, spines: 1, leaves: 1 }),
    ).toThrowError(/superSpines/);
    expect(() =>
      generateClosTopologySpec({ name: "x", spines: 0, leaves: 1 }),
    ).toThrowError(/spines/);
    expect(() =>
      generateClosTopologySpec({ name: "x", spines: 1, leaves: 33 }),
    ).toThrowError(/leaves/);
    expect(() =>
      generateClosTopologySpec({ name: "x", spines: 1, leaves: 1, hostsPerLeaf: 9 }),
    ).toThrowError(/hostsPerLeaf/);
    expect(() =>
      generateClosTopologySpec({ name: "x", spines: 1, leaves: 1, kind: "vendor_inexistente" }),
    ).toThrowError(/no está en el catálogo/);
  });
});

describe("setNodeStartupConfig", () => {
  const BASE = `# cabecera que debe sobrevivir
name: startup
topology:
  nodes:
    leaf1:
      kind: frr
      image: frrouting/frr:latest
        # comentario del nodo
    leaf2:
      kind: frr
      image: frrouting/frr:latest
`;

  it("fija startup-config preservando comentarios", () => {
    const { yaml, topology } = setNodeStartupConfig(BASE, "leaf1", "configs/leaf1.cfg");
    expect(yaml).toContain("# cabecera que debe sobrevivir");
    expect(yaml).toContain("# comentario del nodo");
    const leaf1 = topology.nodes.find((nodo) => nodo.name === "leaf1");
    expect(leaf1?.startupConfig).toBe("configs/leaf1.cfg");
    expect(topology.nodes.find((nodo) => nodo.name === "leaf2")?.startupConfig).toBeNull();
    expect(topology.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("rechaza un nodo inexistente", () => {
    let capturado: unknown = null;
    try {
      setNodeStartupConfig(BASE, "leaf9", "configs/leaf9.cfg");
    } catch (error) {
      capturado = error;
    }
    expect((capturado as ContainerlabError)?.code).toBe("INVALID_TOPOLOGY");
  });

  it("rechaza rutas absolutas y traversal", () => {
    for (const ruta of ["/etc/passwd", "../escape.cfg", "configs/../../escape.cfg", "a//b.cfg", "C:\\\\tmp\\\\x.cfg"]) {
      let capturado: unknown = null;
      try {
        setNodeStartupConfig(BASE, "leaf1", ruta);
      } catch (error) {
        capturado = error;
      }
      expect(capturado, ruta).toBeInstanceOf(ContainerlabError);
      expect((capturado as ContainerlabError).code, ruta).toBe("INVALID");
    }
  });
});

describe("setNodeStartupConfig: prefijo, extensiones y límites", () => {
  const BASE = `name: lab
topology:
  nodes:
    leaf1:
      kind: frr
      image: frrouting/frr:latest
    leaf2:
      kind: frr
      image: frrouting/frr:latest
`;

  it("exige que la ruta viva dentro del prefijo del laboratorio", () => {
    const ok = setNodeStartupConfig(BASE, "leaf1", "configs/lab/leaf1.cfg", {
      prefix: "configs/lab",
    });
    expect(ok.topology.nodes.find((nodo) => nodo.name === "leaf1")?.startupConfig).toBe(
      "configs/lab/leaf1.cfg",
    );

    for (const ruta of ["configs/otro/leaf1.cfg", "oleaf1.cfg", "configs/lableaf1.cfg"]) {
      expect(() =>
        setNodeStartupConfig(BASE, "leaf1", ruta, { prefix: "configs/lab" }),
      ).toThrowError(/configs\/lab/);
    }
  });

  it("rechaza YAML, JSON y dotfiles aunque estén dentro del prefijo", () => {
    for (const ruta of [
      "configs/lab/otro-lab.clab.yml",
      "configs/lab/config.yml",
      "configs/lab/config.yaml",
      "configs/lab/data.json",
      "configs/lab/.deployed-hashes.json",
    ]) {
      let capturado: unknown = null;
      try {
        setNodeStartupConfig(BASE, "leaf1", ruta, { prefix: "configs/lab" });
      } catch (error) {
        capturado = error;
      }
      expect((capturado as ContainerlabError)?.code, ruta).toBe("INVALID");
    }
  });

  it("cada laboratorio apunta a su propia ruta para el mismo nodo", () => {
    const uno = setNodeStartupConfig(BASE, "leaf1", "configs/lab1/leaf1.cfg", {
      prefix: "configs/lab1",
    });
    const dos = setNodeStartupConfig(BASE, "leaf1", "configs/lab2/leaf1.cfg", {
      prefix: "configs/lab2",
    });
    expect(uno.topology.nodes.find((nodo) => nodo.name === "leaf1")?.startupConfig).toBe(
      "configs/lab1/leaf1.cfg",
    );
    expect(dos.topology.nodes.find((nodo) => nodo.name === "leaf1")?.startupConfig).toBe(
      "configs/lab2/leaf1.cfg",
    );
  });

  it("falla si el YAML resultante supera maxNodes", () => {
    let capturado: unknown = null;
    try {
      setNodeStartupConfig(BASE, "leaf1", "configs/lab/leaf1.cfg", { maxNodes: 1 });
    } catch (error) {
      capturado = error;
    }
    expect((capturado as ContainerlabError)?.code).toBe("INVALID_TOPOLOGY");
  });
});

describe("tools agénticas de Containerlab", () => {
  it("clab_generate_clos genera y guarda por defecto", async () => {
    const saveLab = vi.mocked(containerlabService.saveLab);
    saveLab.mockClear();
    const resultado = comoJson(
      await invocar("clab_generate_clos", {
        name: "clos-test",
        superSpines: 2,
        spines: 2,
        leaves: 2,
      }),
    );
    expect(resultado.success).toBe(true);
    expect(resultado.saved).toBe(true);
    expect((resultado.summary as { nodes: number }).nodes).toBe(6);
    expect(String(resultado.yaml)).toContain("super-spine1");
    expect(saveLab).toHaveBeenCalledTimes(1);
    const [, input] = saveLab.mock.calls[0] as unknown as [
      unknown,
      { name: string; yaml: string; overwrite: boolean },
    ];
    expect(input.name).toBe("clos-test");
    expect(input.yaml).toContain("leaf1");
    expect(input.overwrite).toBe(false);
  });

  it("clab_apply_config en dryRun devuelve el plan sin ejecutar", async () => {
    const aplicar = vi.mocked(containerlabService.applyNodeConfig);
    aplicar.mockClear();
    const resultado = comoJson(
      await invocar("clab_apply_config", {
        name: "clos",
        node: "leaf1",
        commands: ["router bgp 65000"],
        dryRun: true,
      }),
    );
    expect(resultado.dryRun).toBe(true);
    expect((resultado.plan as { mode: string }).mode).toBe("vtysh");
    expect(aplicar).toHaveBeenCalledTimes(1);
    expect(aplicar.mock.calls[0][3]).toMatchObject({ dryRun: true });
  });

  it("clab_apply_config ejecuta y devuelve resultados y verificación", async () => {
    const resultado = comoJson(
      await invocar("clab_apply_config", {
        name: "clos",
        node: "leaf1",
        commands: ["router bgp 65000"],
        verify: ["show ip bgp summary"],
      }),
    );
    expect(resultado.dryRun).toBe(false);
    expect(resultado.saved).toBe(true);
    expect((resultado.results as unknown[]).length).toBe(1);
    expect((resultado.verify as unknown[]).length).toBe(1);
  });

  it("clab_wait_ready delega en el servicio con el timeout indicado", async () => {
    const esperar = vi.mocked(containerlabService.waitReady);
    esperar.mockClear();
    const resultado = comoJson(
      await invocar("clab_wait_ready", { name: "clos", timeoutSeconds: 120 }),
    );
    expect(resultado.ready).toBe(true);
    expect(esperar.mock.calls[0][2]).toBe(120);
  });

  it("clab_node_config_get, clab_ping y clab_node_interfaces devuelven salida real", async () => {
    const config = comoJson(await invocar("clab_node_config_get", { name: "clos", node: "leaf1" }));
    expect(config.output).toBe("! running");

    const ping = comoJson(
      await invocar("clab_ping", { name: "clos", node: "leaf1", target: "10.0.0.2" }),
    );
    expect(ping.output).toContain("10.0.0.2");

    const interfaces = comoJson(
      await invocar("clab_node_interfaces", { name: "clos", node: "leaf1" }),
    );
    expect((interfaces.nodes as Array<{ interfaces: unknown[] }>)[0].interfaces).toHaveLength(1);
  });
});

describe("HITL de clab_apply_config", () => {
  it("expone los comandos y declara riesgo dangerous (no auto-aprobable)", () => {
    const policy = getToolPolicy("clab_apply_config");
    expect(policy.commandsField).toBe("commands");
    expect(policy.risk).toBe("dangerous");
    expect(policy.autoApprove).toBeUndefined();

    const args = { name: "clos", node: "leaf1", commands: ["a", "b", "c", "d"] };
    const commands = extractCommands(policy, args);
    expect(commands).toEqual(["a", "b", "c", "d"]);

    const resumen = buildSummary("clab_apply_config", policy, commands, null, args);
    expect(resumen).toContain("clos/leaf1");
    expect(resumen).toContain("4 comando(s)");
    expect(resumen).toContain("a ; b ; c");
    expect(resumen).toContain("(+1)");
  });
});

describe("tools de startup-config e imágenes", () => {
  it("clab_set_startup_config usa configs/<lab>/<node>.cfg por defecto", async () => {
    const escribir = vi.mocked(containerlabService.setStartupConfig);
    escribir.mockClear();
    const resultado = comoJson(
      await invocar("clab_set_startup_config", {
        name: "clos",
        node: "leaf1",
        content: "hostname leaf1\n",
      }),
    );
    expect(resultado.configPath).toBe("configs/clos/leaf1.cfg");
    expect(escribir.mock.calls[0][4]).toBe("configs/clos/leaf1.cfg");
  });

  it("clab_set_startup_config con dryRun previsualiza sin escribir", async () => {
    const escribir = vi.mocked(containerlabService.setStartupConfig);
    const leer = vi.mocked(containerlabService.getLab);
    escribir.mockClear();
    leer.mockClear();
    const resultado = comoJson(
      await invocar("clab_set_startup_config", {
        name: "clos",
        node: "leaf1",
        content: "hostname leaf1\n",
        dryRun: true,
      }),
    );
    expect(resultado.saved).toBe(false);
    expect(resultado.configPath).toBe("configs/clos/leaf1.cfg");
    expect(escribir).not.toHaveBeenCalled();
    expect(leer).toHaveBeenCalledTimes(1);
  });

  it("clab_list_images y clab_pull_image delegan en el servicio", async () => {
    const imagenes = comoJson(await invocar("clab_list_images", {}));
    expect(imagenes.total).toBe(1);

    const descargar = vi.mocked(containerlabService.pullImage);
    descargar.mockClear();
    const pull = comoJson(await invocar("clab_pull_image", { image: "ceos:4.32.0F" }));
    expect(pull.image).toBe("ceos:4.32.0F");
    expect(descargar.mock.calls[0][1]).toBe("ceos:4.32.0F");
  });

  it("clab_generate_clos acepta groupPrefix", async () => {
    const guardar = vi.mocked(containerlabService.saveLab);
    guardar.mockClear();
    const resultado = comoJson(
      await invocar("clab_generate_clos", {
        name: "clos-grupos",
        spines: 1,
        leaves: 1,
        groupPrefix: "dc1",
        save: false,
      }),
    );
    expect((resultado.summary as { groups: string[] }).groups).toEqual([
      "dc1-spines",
      "dc1-leaves",
    ]);
    expect(guardar).not.toHaveBeenCalled();
  });
});

describe("políticas de las nuevas tools", () => {
  it("clasifica lectura, autoApprove y HITL de configuración", () => {
    expect(getToolPolicy("clab_generate_clos")).toMatchObject({
      access: "mutating",
      autoApprove: true,
    });
    for (const nombre of [
      "clab_node_config_get",
      "clab_wait_ready",
      "clab_ping",
      "clab_list_images",
      "clab_node_interfaces",
    ]) {
      expect(getToolPolicy(nombre).access, nombre).toBe("readonly");
    }
    for (const nombre of ["clab_set_startup_config", "clab_pull_image"]) {
      const policy = getToolPolicy(nombre);
      expect(policy.access, nombre).toBe("mutating");
      expect(policy.risk, nombre).toBe("config");
      expect(policy.autoApprove, nombre).toBeUndefined();
    }
    const apply = getToolPolicy("clab_apply_config");
    expect(apply.access).toBe("mutating");
    expect(apply.risk).toBe("dangerous");
    expect(apply.commandsField).toBe("commands");
    expect(apply.autoApprove).toBeUndefined();
  });

  it("las 9 tools quedan bloqueadas en cron dentro del alcance de labs", () => {
    for (const nombre of [
      "clab_generate_clos",
      "clab_node_config_get",
      "clab_apply_config",
      "clab_set_startup_config",
      "clab_wait_ready",
      "clab_ping",
      "clab_list_images",
      "clab_pull_image",
      "clab_node_interfaces",
    ]) {
      expect(HERRAMIENTAS_DE_LABS.has(nombre), nombre).toBe(true);
    }
  });
});

import { describe, expect, it, vi } from "vitest";
import { requestContext } from "@/utils/RequestContext";
import { CONTAINERLAB_TOOLS } from "@/agent/labs/ContainerlabTool";
import { containerlabService } from "@/labs/containerlab/ContainerlabService";
import {
  applyPositionsToYaml,
  buildTopologyFromSpec,
  editTopologyYaml,
  generateTopologyTemplate,
  inspectRowsToStatus,
  kindCatalog,
  labFileName,
  layoutTopology,
  parseContainerlabTopology,
  resolveLabFile,
  validateLabName,
  withLabName,
} from "@/labs/containerlab/topology";
import { ContainerlabError } from "@/labs/containerlab/types";

vi.mock("@/labs/containerlab/ContainerlabService", () => ({
  containerlabService: {
    saveLab: vi.fn(async () => {
      throw new Error("saveLab-mock");
    }),
    getLab: vi.fn(async () => {
      throw new Error("getLab-mock");
    }),
    editLab: vi.fn(async () => {
      throw new Error("editLab-mock");
    }),
  },
}));

const BRIEF_YAML = `name: lab-brief
topology:
  nodes:
    s1:
      kind: nokia_srlinux
      image: ghcr.io/nokia/srlinux:latest
      labels:
        graph-posX: "10"
        graph-posY: 20
    h1:
      kind: linux
      image: alpine:latest
  links:
    - endpoints: ["s1:e1-1", "h1:eth1"]
    - type: macvlan
      endpoint:
        node: s1
        interface: e1-2
        mac: "aa:bb:cc:dd:ee:ff"
      host-interface: eth0
`;

const EXTENDED_YAML = `name: lab-ext
topology:
  nodes:
    r1:
      kind: frr
      image: frrouting/frr:latest
    r2:
      kind: frr
      image: frrouting/frr:latest
  links:
    - endpoints:
        - node: r1
          interface: eth1
          ipv4: 10.0.0.1/24
          ipv6: "2001:db8::1/64"
        - node: r2
          interface: eth1
          ipv4: 10.0.0.2/24
      mtu: 9000
      label: backbone
`;

const HERENCIA_YAML = `name: herencia
topology:
  defaults:
    kind: linux
    image: alpine:latest
    startup-config: defaults.cfg
  kinds:
    frr:
      image: frrouting/frr:latest
  groups:
    leaves:
      kind: frr
      startup-config: leaf.cfg
  nodes:
    a: {}
    b:
      group: leaves
    c:
      group: leaves
      kind: linux
      image: custom:latest
`;

describe("parseContainerlabTopology", () => {
  it("parsea enlaces breves, singulares y host-interface", () => {
    const topology = parseContainerlabTopology(BRIEF_YAML);
    expect(topology.name).toBe("lab-brief");
    expect(topology.nodes).toHaveLength(2);
    expect(topology.links).toHaveLength(2);

    const breve = topology.links[0];
    expect(breve.id).toBe("link-0");
    expect(breve.index).toBe(0);
    expect(breve.endpoints.map((endpoint) => `${endpoint.node}:${endpoint.interface}`)).toEqual([
      "s1:e1-1",
      "h1:eth1",
    ]);
    expect(breve.endpoints[0].iface).toBe("e1-1");

    const macvlan = topology.links[1];
    expect(macvlan.id).toBe("link-1");
    expect(macvlan.index).toBe(1);
    expect(macvlan.type).toBe("macvlan");
    expect(macvlan.hostInterface).toBe("eth0");
    expect(macvlan.endpoints).toHaveLength(2);
    expect(macvlan.endpoints[0].mac).toBe("aa:bb:cc:dd:ee:ff");
    expect(macvlan.endpoints[1]).toMatchObject({ node: "host", interface: "eth0" });
    expect(macvlan.endpoints[1].iface).toBe("eth0");

    expect(topology.prefix).toBe("clab-lab-brief");
    expect(topology.groups).toEqual([]);
    expect(topology.nodes[0].id).toBe(topology.nodes[0].name);
  });

  it("marca error cuando 'endpoints' usa mapas (Containerlab 0.83 solo acepta cadenas)", () => {
    const topology = parseContainerlabTopology(EXTENDED_YAML);
    const link = topology.links[0];
    expect(link.mtu).toBe(9000);
    expect(link.label).toBe("backbone");
    // El enlace se conserva para que la UI pueda mostrarlo, pero el error impide guardar/desplegar.
    expect(link.endpoints[0].ipv4).toBe("10.0.0.1/24");
    expect(link.endpoints[1].ipv4).toBe("10.0.0.2/24");
    const errores = topology.issues.filter((topologyIssue) => topologyIssue.severity === "error");
    expect(errores).toHaveLength(2);
    expect(errores[0].message).toContain('"nodo:interfaz"');
    expect(errores[0].message).toContain("r1");
  });

  it("resuelve herencia node > group > kind > defaults", () => {
    const topology = parseContainerlabTopology(HERENCIA_YAML);
    const [a, b, c] = topology.nodes;

    expect(a).toMatchObject({
      kind: "linux",
      image: "alpine:latest",
      startupConfig: "defaults.cfg",
    });
    expect(b).toMatchObject({
      kind: "frr",
      image: "frrouting/frr:latest",
      startupConfig: "leaf.cfg",
    });
    expect(c).toMatchObject({
      kind: "linux",
      image: "custom:latest",
      startupConfig: "leaf.cfg",
    });
    expect(topology.groups).toEqual(["leaves"]);
    expect(topology.prefix).toBe("clab-herencia");
  });

  it("lee posiciones y nivel desde labels (número o cadena)", () => {
    const topology = parseContainerlabTopology(BRIEF_YAML);
    const s1 = topology.nodes.find((node) => node.name === "s1");
    expect(s1?.position).toEqual({ x: 10, y: 20 });
    expect(s1?.level).toBe(2);
  });

  it("devuelve issues con línea/columna y sin nodos ante YAML inválido", () => {
    const invalido = "name: bad\ntopology:\n  nodes:\n    a:\n      kind: linux\n   malo: []\n";
    const topology = parseContainerlabTopology(invalido);
    expect(topology.nodes).toHaveLength(0);
    const errores = topology.issues.filter((issue) => issue.severity === "error");
    expect(errores.length).toBeGreaterThan(0);
    expect(errores[0].line).toBeGreaterThan(0);
  });

  it("acepta un borrador con 'topology.nodes' vacío y solo avisa, sin error", () => {
    const topology = parseContainerlabTopology(`name: borrador
topology:
  nodes: {}
  links: []
`);
    expect(topology.nodes).toHaveLength(0);
    expect(topology.issues.filter((item) => item.severity === "error")).toEqual([]);
    const avisos = topology.issues.filter((item) => item.severity === "warning");
    expect(avisos.some((aviso) => aviso.message.includes("no tiene nodos"))).toBe(true);

    // Sin el mapa 'topology.nodes' sigue siendo un error, no un borrador.
    const sinMapa = parseContainerlabTopology("name: sin-mapa\ntopology:\n  links: []\n");
    expect(
      sinMapa.issues.some(
        (item) => item.severity === "error" && item.message.includes("topology.nodes"),
      ),
    ).toBe(true);
  });

  it("avisa cuando labels es texto y no inventa posiciones", () => {
    const topology = parseContainerlabTopology(`name: text
topology:
  nodes:
    a:
      kind: linux
      labels: "no soy un mapa"
`);
    expect(topology.nodes[0].position).toBeNull();
    expect(topology.issues.some((issue) => issue.severity === "warning")).toBe(true);
  });

  it("rechaza nombres inválidos y enlaces que no son listas", () => {
    const topology = parseContainerlabTopology(`name: "bad name"
topology:
  nodes:
    ok:
      kind: linux
  links: "no-lista"
`);
    expect(topology.issues.some((issue) => issue.message.includes("nombre del laboratorio"))).toBe(true);
    expect(topology.issues.some((issue) => issue.message.includes("topology.links"))).toBe(true);
  });
});

describe("applyPositionsToYaml / withLabName", () => {
  const CON_COMENTARIO = `# cabecera que debe sobrevivir
name: posiciones
topology:
  nodes:
    a:
      kind: linux
      image: alpine:latest
    b:
      kind: linux
      image: alpine:latest
`;

  it("escribe posiciones preservando comentarios y sin tocar otros nodos", () => {
    const salida = applyPositionsToYaml(CON_COMENTARIO, {
      a: { x: -140, y: 0 },
      inexistente: { x: 1, y: 2 },
    });
    expect(salida).toContain("# cabecera que debe sobrevivir");
    expect(salida).toMatch(/graph-posX: ["']?-140/);
    expect(salida).toMatch(/graph-posY: ["']?0/);

    const topology = parseContainerlabTopology(salida);
    expect(topology.nodes.find((node) => node.name === "a")?.position).toEqual({ x: -140, y: 0 });
    expect(topology.nodes.find((node) => node.name === "b")?.position).toBeNull();
  });

  it("lanza ContainerlabError INVALID_YAML con YAML roto", () => {
    expect(() => applyPositionsToYaml("name: [", {})).toThrowError(ContainerlabError);
    try {
      applyPositionsToYaml("name: [", {});
    } catch (error) {
      expect((error as ContainerlabError).code).toBe("INVALID_YAML");
    }
  });

  it("cambia el nombre conservando el resto del archivo", () => {
    const salida = withLabName(CON_COMENTARIO, "nuevo-nombre");
    expect(salida).toContain("# cabecera que debe sobrevivir");
    expect(parseContainerlabTopology(salida).name).toBe("nuevo-nombre");
  });
});

describe("layoutTopology", () => {
  it("es determinista, centra cada nivel y no solapa nodos del mismo nivel", () => {
    const topology = parseContainerlabTopology(`name: layout
topology:
  nodes:
    spine1:
      kind: arista_ceos
    leaf1:
      kind: nokia_srlinux
    leaf2:
      kind: nokia_srlinux
    host1:
      kind: linux
`);
    const primera = layoutTopology(topology);
    const segunda = layoutTopology(topology);
    expect(segunda).toEqual(primera);

    expect(primera.spine1.y).toBe(190);
    expect(primera.leaf1.y).toBe(380);
    expect(primera.leaf1.y).toBe(primera.leaf2.y);
    expect(Math.abs(primera.leaf1.x - primera.leaf2.x)).toBeGreaterThanOrEqual(280);
    expect(primera.host1.y).toBeGreaterThan(primera.leaf1.y);
  });

  it("respeta posiciones ya declaradas", () => {
    const topology = parseContainerlabTopology(BRIEF_YAML);
    const layout = layoutTopology(topology);
    expect(layout.s1).toBeUndefined();
    expect(layout.h1).toBeDefined();
  });
});

describe("validación de nombres y rutas", () => {
  it("acepta nombres válidos y genera el archivo .clab.yml", () => {
    expect(validateLabName("lab-1_test")).toBe("lab-1_test");
    expect(labFileName("lab1")).toBe("lab1.clab.yml");
    expect(resolveLabFile("/opt/labs", "lab1")).toBe("/opt/labs/lab1.clab.yml");
    expect(resolveLabFile("~/packet-tools/labs", "lab1")).toBe(
      "~/packet-tools/labs/lab1.clab.yml",
    );
  });

  it("rechaza traversal y nombres con separadores", () => {
    expect(() => validateLabName("../evil")).toThrowError(ContainerlabError);
    expect(() => validateLabName("a/b")).toThrowError(ContainerlabError);
    expect(() => resolveLabFile("/opt/labs", "../evil")).toThrowError(ContainerlabError);
    try {
      validateLabName("a/b");
    } catch (error) {
      expect((error as ContainerlabError).code).toBe("INVALID_NAME");
      expect((error as ContainerlabError).statusCode).toBe(400);
    }
  });
});

describe("generateTopologyTemplate", () => {
  it("genera YAML válido para cada plantilla", () => {
    for (const template of ["blank", "frr-pair", "linux-pair", "spine-leaf"] as const) {
      const yaml = generateTopologyTemplate(template, `lab-${template}`);
      const topology = parseContainerlabTopology(yaml);
      expect(topology.issues.filter((issue) => issue.severity === "error")).toEqual([]);
      expect(topology.name).toBe(`lab-${template}`);
      expect(topology.nodes.length).toBeGreaterThan(0);
      expect(yaml).toContain("graph-posX");
    }
  });

  it("spine-leaf tiene 2 spines, 3 hojas y malla completa", () => {
    const topology = parseContainerlabTopology(
      generateTopologyTemplate("spine-leaf", "datacenter"),
    );
    expect(topology.nodes).toHaveLength(5);
    expect(topology.nodes.filter((node) => node.kind === "arista_ceos")).toHaveLength(2);
    expect(topology.nodes.filter((node) => node.kind === "nokia_srlinux")).toHaveLength(3);
    expect(topology.links).toHaveLength(6);
  });
});

describe("inspectRowsToStatus", () => {
  const topology = parseContainerlabTopology(BRIEF_YAML);

  it("acepta mapa {lab:[rows]}, {containers:[rows]}, array y fila suelta", () => {
    const fila = {
      container_name: "clab-lab-brief-s1",
      container_id: "abc123",
      state: "running",
      status: "Up 2 minutes (healthy)",
      image: "ghcr.io/nokia/srlinux:latest",
      kind: "nokia_srlinux",
      ipv4_address: "172.20.20.3/24",
    };
    const formas = [
      { "lab-brief": [fila] },
      { lab: [fila] },
      { containers: [fila] },
      [fila],
      fila,
    ];
    for (const forma of formas) {
      const status = inspectRowsToStatus("lab-brief", forma, topology);
      expect(status.deployed).toBe(true);
      expect(status.nodes).toHaveLength(1);
      expect(status.nodes[0].name).toBe("s1");
      expect(status.nodes[0].state).toBe("running");
      expect(status.nodes[0].health).toBe("healthy");
      expect(status.nodes[0].ipv4).toBe("172.20.20.3");
      expect(status.nodes[0].ipv4Prefix).toBe("24");
      expect(status.nodes[0].containerName).toBe("clab-lab-brief-s1");
      expect(status.nodes[0].containerId).toBe("abc123");
      expect(status.state).toBe("running");
      expect(status.inspectAt).toBe(status.updatedAt);
    }
  });

  it("mapea estados y salud sin romper con filas incompletas", () => {
    const status = inspectRowsToStatus(
      "lab-brief",
      [
        { container_name: "clab-lab-brief-h1", state: "exited", status: "Exited (1)" },
        { container_name: "clab-lab-brief-x", state: "paused" },
        { container_name: "clab-lab-brief-y", state: "restarting" },
        { container_name: "clab-lab-brief-z", state: "removing" },
        { container_name: "otro-contenedor" },
      ],
      topology,
    );
    expect(status.nodes[0].state).toBe("stopped");
    expect(status.nodes[1].state).toBe("paused");
    expect(status.nodes[2].state).toBe("starting");
    expect(status.nodes[3].state).toBe("destroying");
    expect(status.nodes[4].state).toBe("unknown");
    expect(status.nodes[4].name).toBe("otro-contenedor");
    expect(status.state).toBe("stopped");
  });

  it("devuelve deployed=false sin filas", () => {
    expect(inspectRowsToStatus("vacio", {})).toMatchObject({
      deployed: false,
      state: "stopped",
      nodes: [],
    });
    expect(inspectRowsToStatus("vacio", [])).toMatchObject({
      deployed: false,
      state: "stopped",
      nodes: [],
    });
  });
});

describe("kindCatalog", () => {
  it("incluye los kinds requeridos con comando de consola", () => {
    const ids = new Set(kindCatalog().map((kind) => kind.id));
    for (const esperado of [
      "nokia_srlinux",
      "nokia_srsim",
      "arista_ceos",
      "frr",
      "linux",
      "sonic-vs",
      "cumulus_linux",
      "juniper_crpd",
      "juniper_vjunosrouter",
      "cisco_iol",
      "cisco_xrd",
      "vyosnetworks_vyos",
      "mikrotik_chr",
      "generic_vm",
    ]) {
      expect(ids.has(esperado)).toBe(true);
    }
    const srl = kindCatalog().find((kind) => kind.id === "nokia_srlinux");
    expect(srl?.consoleCommand).toBe("sr_cli");
    expect(kindCatalog().find((kind) => kind.id === "arista_ceos")?.consoleCommand).toBe("Cli");
    const chr = kindCatalog().find((kind) => kind.id === "mikrotik_chr");
    expect(chr?.defaultImage).toBe("mikrotik/chr:7.24.5");
    expect(chr?.consoleCommand).toBe("sh");
  });
});

describe("buildTopologyFromSpec", () => {
  it("genera un .clab.yml válido con imágenes por defecto y posiciones de canvas", () => {
    const { name, yaml, topology } = buildTopologyFromSpec({
      name: "dc-spine-leaf",
      nodes: [
        { name: "spine1", kind: "arista_ceos" },
        { name: "spine2", kind: "arista_ceos" },
        { name: "leaf1", kind: "frr" },
        { name: "leaf2", kind: "frr" },
        { name: "leaf3", kind: "frr" },
      ],
      links: [
        { from: "spine1:eth1", to: "leaf1:eth1" },
        { from: "spine2:eth1", to: "leaf2:eth1" },
        { from: "spine1:eth2", to: "leaf2:eth2" },
      ],
    });

    expect(name).toBe("dc-spine-leaf");
    expect(topology.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    expect(topology.nodes).toHaveLength(5);
    expect(topology.links).toHaveLength(3);
    expect(topology.nodes.find((nodo) => nodo.name === "spine1")?.image).toBe("ceos:4.32.0F");
    expect(topology.nodes.find((nodo) => nodo.name === "leaf1")?.image).toBe(
      "frrouting/frr:latest",
    );
    expect(topology.nodes.every((nodo) => nodo.position !== null)).toBe(true);
    expect(yaml).toContain("graph-posX");
    expect(parseContainerlabTopology(yaml).name).toBe("dc-spine-leaf");
  });

  it("respeta position/labels explícitos, enlaces sin interfaz y autoLayout=false", () => {
    const { topology } = buildTopologyFromSpec({
      name: "manual",
      autoLayout: false,
      nodes: [
        {
          name: "r1",
          kind: "frr",
          position: { x: -140, y: 0 },
          labels: { role: "edge" },
        },
        { name: "r2", kind: "linux", image: "alpine:3.20" },
      ],
      links: [{ from: "r1", to: "r2" }],
    });

    const r1 = topology.nodes.find((nodo) => nodo.name === "r1");
    const r2 = topology.nodes.find((nodo) => nodo.name === "r2");
    expect(r1?.position).toEqual({ x: -140, y: 0 });
    expect(r1?.labels.role).toBe("edge");
    expect(r2?.position).toBeNull();
    expect(r2?.image).toBe("alpine:3.20");
    expect(topology.links[0].endpoints.map((endpoint) => endpoint.node)).toEqual(["r1", "r2"]);
    // Sin interfaz declarada se asigna la primera libre: siempre cadenas "nodo:interfaz".
    expect(topology.links[0].endpoints.map((endpoint) => endpoint.interface)).toEqual([
      "eth1",
      "eth1",
    ]);
  });

  it("asigna ethN/e1-N sin repetir las interfaces explícitas y sin emitir mapas", () => {
    const { yaml, topology } = buildTopologyFromSpec({
      name: "auto-iface",
      autoLayout: false,
      nodes: [
        { name: "leaf1", kind: "nokia_srlinux" },
        { name: "r1", kind: "frr" },
        { name: "r2", kind: "frr" },
      ],
      links: [
        { from: "leaf1", to: "r1" },
        { from: "leaf1", to: "r2" },
        { from: "r1:eth1", to: "r2" },
      ],
    });

    const extremos = topology.links.map((link) =>
      link.endpoints.map((endpoint) => `${endpoint.node}:${endpoint.interface}`),
    );
    expect(extremos).toEqual([
      ["leaf1:e1-1", "r1:eth2"],
      ["leaf1:e1-2", "r2:eth1"],
      ["r1:eth1", "r2:eth2"],
    ]);
    expect(yaml).not.toMatch(/^\s*- node:/m);
    expect(topology.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("valida grupos declarados y aplica la imagen por defecto del kind del grupo", () => {
    const { topology } = buildTopologyFromSpec({
      name: "grupos",
      groups: [{ name: "leaves", kind: "frr" }],
      nodes: [{ name: "leaf1", kind: "frr", group: "leaves" }],
    });
    expect(topology.groups).toEqual(["leaves"]);
    expect(topology.nodes[0].group).toBe("leaves");
    expect(topology.nodes[0].image).toBe("frrouting/frr:latest");

    expect(() =>
      buildTopologyFromSpec({
        name: "grupos",
        nodes: [{ name: "leaf1", kind: "frr", group: "desconocido" }],
      }),
    ).toThrowError(/referencia el grupo 'desconocido'/);
  });

  it("rechaza kind desconocido sin image", () => {
    expect(() =>
      buildTopologyFromSpec({
        name: "sin-imagen",
        nodes: [{ name: "x1", kind: "vendor_inexistente" }],
      }),
    ).toThrowError(/no está en el catálogo/);
  });

  it("rechaza nombres de nodo duplicados", () => {
    expect(() =>
      buildTopologyFromSpec({
        name: "duplicado",
        nodes: [
          { name: "r1", kind: "frr" },
          { name: "r1", kind: "linux" },
        ],
      }),
    ).toThrowError(/duplicado/);
  });

  it("rechaza enlaces a nodos inexistentes y extremos iguales", () => {
    expect(() =>
      buildTopologyFromSpec({
        name: "enlace-roto",
        nodes: [{ name: "r1", kind: "frr" }],
        links: [{ from: "r1:eth1", to: "r2:eth1" }],
      }),
    ).toThrowError(/referencia el nodo 'r2'/);

    expect(() =>
      buildTopologyFromSpec({
        name: "enlace-roto",
        nodes: [
          { name: "r1", kind: "frr" },
          { name: "r2", kind: "frr" },
        ],
        links: [{ from: "r1:eth1", to: "r1:eth2" }],
      }),
    ).toThrowError(/consigo mismo/);
  });

  it("rechaza nombre de laboratorio inválido y esquemas sin nodos", () => {
    expect(() =>
      buildTopologyFromSpec({ name: "nombre inválido", nodes: [{ name: "r1", kind: "frr" }] }),
    ).toThrowError(/Nombre de laboratorio no válido/);

    expect(() => buildTopologyFromSpec({ name: "vacio", nodes: [] })).toThrowError(
      /al menos un nodo/,
    );
  });

  it("limita el número de nodos", () => {
    expect(() =>
      buildTopologyFromSpec(
        {
          name: "grande",
          nodes: [
            { name: "r1", kind: "frr" },
            { name: "r2", kind: "frr" },
          ],
        },
        { maxNodes: 1 },
      ),
    ).toThrowError(/máximo permitido es 1/);
  });
});

describe("editTopologyYaml", () => {
  const BASE = `# cabecera que debe sobrevivir
name: editable
topology:
  nodes:
    r1:
      kind: frr
      image: frrouting/frr:latest
      labels:
        graph-posX: "0"
        graph-posY: "0"
    r2:
      kind: frr
      image: frrouting/frr:latest
  links:
    - endpoints: ["r1:eth1", "r2:eth1"]
`;

  it("añade nodos y enlaces preservando comentarios y calculando posición del nodo nuevo", () => {
    const { yaml, topology } = editTopologyYaml(BASE, {
      addNodes: [{ name: "r3", kind: "frr" }],
      addLinks: [{ from: "r2:eth2", to: "r3:eth1" }],
    });

    expect(yaml).toContain("# cabecera que debe sobrevivir");
    expect(topology.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    expect(topology.nodes.map((nodo) => nodo.name)).toEqual(["r1", "r2", "r3"]);
    expect(topology.links).toHaveLength(2);
    expect(topology.nodes.find((nodo) => nodo.name === "r3")?.image).toBe(
      "frrouting/frr:latest",
    );
    expect(topology.nodes.find((nodo) => nodo.name === "r3")?.position).not.toBeNull();
  });

  it("añade enlaces sin interfaz con cadenas y sin repetir las interfaces existentes", () => {
    const { yaml, topology } = editTopologyYaml(BASE, {
      addNodes: [{ name: "r3", kind: "frr" }],
      addLinks: [{ from: "r2", to: "r3" }, { from: "r1:eth2", to: "r3" }],
    });

    const extremos = topology.links.map((link) =>
      link.endpoints.map((endpoint) => `${endpoint.node}:${endpoint.interface}`),
    );
    expect(extremos).toEqual([
      ["r1:eth1", "r2:eth1"],
      ["r2:eth2", "r3:eth1"],
      ["r1:eth2", "r3:eth2"],
    ]);
    expect(yaml).not.toMatch(/^\s*- node:/m);
    expect(topology.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("quitar un nodo elimina todos los enlaces que lo referencian", () => {
    const { topology } = editTopologyYaml(BASE, { removeNodes: ["r1"] });
    expect(topology.nodes.map((nodo) => nodo.name)).toEqual(["r2"]);
    expect(topology.links).toEqual([]);
    expect(topology.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("quita un enlace por endpoints en orden inverso e interfaces exactas", () => {
    const { topology } = editTopologyYaml(BASE, {
      removeLinks: [{ from: "r2:eth1", to: "r1:eth1" }],
    });
    expect(topology.links).toEqual([]);
    expect(topology.nodes).toHaveLength(2);

    expect(() =>
      editTopologyYaml(BASE, { removeLinks: [{ from: "r2:eth1", to: "r1:eth2" }] }),
    ).toThrowError(/No existe un enlace/);
  });

  it("rechaza nodos y enlaces inexistentes y no deja la topología sin nodos", () => {
    expect(() => editTopologyYaml(BASE, { removeNodes: ["r9"] })).toThrowError(
      /No existe el nodo 'r9'/,
    );
    expect(() =>
      editTopologyYaml(BASE, { addLinks: [{ from: "r1:eth3", to: "r9:eth1" }] }),
    ).toThrowError(/referencia el nodo 'r9'/);
    expect(() =>
      editTopologyYaml(BASE, { addNodes: [{ name: "r1", kind: "frr" }] }),
    ).toThrowError(/ya existe/);
    expect(() => editTopologyYaml(BASE, { removeNodes: ["r1", "r2"] })).toThrowError(
      /no puede quedar sin nodos/,
    );
  });

  it("crea la lista de enlaces cuando la topología no la declara", () => {
    const sinEnlaces = `name: sin-enlaces
topology:
  nodes:
    r1:
      kind: frr
      image: frrouting/frr:latest
    r2:
      kind: frr
      image: frrouting/frr:latest
`;
    const { topology } = editTopologyYaml(sinEnlaces, {
      addLinks: [{ from: "r1:eth1", to: "r2:eth1" }],
    });
    expect(topology.links).toHaveLength(1);
    expect(topology.links[0].endpoints.map((endpoint) => endpoint.interface)).toEqual([
      "eth1",
      "eth1",
    ]);
  });

  it("no toca la topología original (el yaml de entrada queda intacto)", () => {
    const copia = String(BASE);
    editTopologyYaml(BASE, { addNodes: [{ name: "r3", kind: "frr" }] });
    expect(BASE).toBe(copia);
  });
});

describe("validación de esquemas (endurecimiento)", () => {
  it("rechaza nombres reservados de nodo y de grupo", () => {
    expect(() =>
      buildTopologyFromSpec({
        name: "proto-nodo",
        nodes: [{ name: "__proto__", kind: "frr" }],
      }),
    ).toThrowError(/reservado/);
    expect(() =>
      buildTopologyFromSpec({
        name: "proto-grupo",
        nodes: [{ name: "r1", kind: "frr" }],
        groups: [{ name: "__proto__", kind: "frr" }],
      }),
    ).toThrowError(/reservado/);
  });

  it("rechaza nombres de nodo con '-' o '_' inicial", () => {
    for (const nombre of ["-r1", "_r1"]) {
      expect(() =>
        buildTopologyFromSpec({ name: "inicial", nodes: [{ name: nombre, kind: "frr" }] }),
      ).toThrowError(/no es válido/);
    }
  });

  it("valida mgmtIpv4 y lo escribe en el nodo", () => {
    const valido = buildTopologyFromSpec({
      name: "mgmt-ok",
      nodes: [{ name: "r1", kind: "frr", mgmtIpv4: "172.20.20.5/24" }],
    });
    expect(valido.yaml).toMatch(/mgmt-ipv4:\s*['"]?172\.20\.20\.5\/24/);
    expect(valido.topology.issues.filter((issue) => issue.severity === "error")).toEqual([]);

    for (const mgmtIpv4 of ["999.1.1.1", "10.0.0.1/40", "10.0.0"]) {
      expect(() =>
        buildTopologyFromSpec({ name: "mgmt-bad", nodes: [{ name: "r1", kind: "frr", mgmtIpv4 }] }),
      ).toThrowError(/mgmtIpv4.*inválido/);
    }
  });

  it("usa la image del grupo cuando el kind no está en el catálogo", () => {
    const { topology } = buildTopologyFromSpec({
      name: "grupo-imagen",
      groups: [{ name: "custom", kind: "vendor_custom", image: "vendor/custom:1" }],
      nodes: [{ name: "r1", kind: "vendor_custom", group: "custom" }],
    });
    expect(topology.nodes[0].image).toBe("vendor/custom:1");
    expect(topology.nodes[0].group).toBe("custom");

    expect(() =>
      buildTopologyFromSpec({
        name: "grupo-sin-imagen",
        groups: [{ name: "custom", kind: "vendor_custom" }],
        nodes: [{ name: "r1", kind: "vendor_custom", group: "custom" }],
      }),
    ).toThrowError(/no está en el catálogo/);
  });

  it("rechaza tipos de enlace inválidos y enlaces hacia host al crear", () => {
    expect(() =>
      buildTopologyFromSpec({
        name: "tipo-malo",
        nodes: [
          { name: "r1", kind: "frr" },
          { name: "r2", kind: "frr" },
        ],
        links: [{ from: "r1:eth1", to: "r2:eth1", type: "Bad Type" }],
      }),
    ).toThrowError(/tipo de enlace/);

    expect(() =>
      buildTopologyFromSpec({
        name: "host-crear",
        nodes: [{ name: "r1", kind: "frr" }],
        links: [{ from: "host:eth0", to: "r1:eth1" }],
      }),
    ).toThrowError(/no crea enlaces hacia el host/);
  });
});

describe("edición: host, enlaces paralelos y conteos", () => {
  const HOST_YAML = `name: host-lab
topology:
  nodes:
    r1:
      kind: frr
      image: frrouting/frr:latest
  links:
    - endpoint:
        node: r1
        interface: eth1
      host-interface: eth0
`;

  const PARALELOS_YAML = `name: paralelos
topology:
  nodes:
    r1:
      kind: frr
      image: frrouting/frr:latest
    r2:
      kind: frr
      image: frrouting/frr:latest
  links:
    - endpoints: ["r1:eth1", "r2:eth1"]
    - endpoints: ["r1:eth2", "r2:eth2"]
`;

  it("elimina un enlace host por su host-interface y avisa si no existe", () => {
    const { topology } = editTopologyYaml(HOST_YAML, {
      removeLinks: [{ from: "host:eth0", to: "r1:eth1" }],
    });
    expect(topology.links).toEqual([]);
    expect(topology.nodes).toHaveLength(1);

    expect(() =>
      editTopologyYaml(HOST_YAML, { removeLinks: [{ from: "host:eth9", to: "r1:eth1" }] }),
    ).toThrowError(/No existe un enlace/);
  });

  it("no borra en silencio enlaces paralelos sin interfaces", () => {
    expect(() =>
      editTopologyYaml(PARALELOS_YAML, { removeLinks: [{ from: "r1", to: "r2" }] }),
    ).toThrowError(/indica las interfaces exactas/);

    const { topology } = editTopologyYaml(PARALELOS_YAML, {
      removeLinks: [{ from: "r1:eth2", to: "r2:eth2" }],
    });
    expect(topology.links).toHaveLength(1);
    expect(topology.links[0].endpoints.map((endpoint) => endpoint.interface)).toEqual([
      "eth1",
      "eth1",
    ]);
  });

  it("respeta maxNodes en edición", () => {
    expect(() =>
      editTopologyYaml(
        PARALELOS_YAML,
        { addNodes: [{ name: "r3", kind: "frr" }] },
        { maxNodes: 2 },
      ),
    ).toThrowError(/máximo permitido es 2/);
  });

  it("rechaza YAML inválido y permite editar un borrador sin nodos", () => {
    expect(() => editTopologyYaml("name: [", {})).toThrowError(/errores de sintaxis/);
    // Sin ediciones no puede quedar sin nodos (sigue siendo el guard de siempre).
    expect(() =>
      editTopologyYaml("name: sin-nodos\ntopology:\n  nodes: {}\n", {}),
    ).toThrowError(/no puede quedar sin nodos/);

    const { topology, changes } = editTopologyYaml(
      "name: sin-nodos\ntopology:\n  nodes: {}\n",
      { addNodes: [{ name: "r1", kind: "frr" }] },
    );
    expect(topology.nodes.map((nodo) => nodo.name)).toEqual(["r1"]);
    expect(changes.nodesAdded).toBe(1);
    expect(topology.issues.filter((item) => item.severity === "error")).toEqual([]);
  });

  it("devuelve conteos reales al mezclar removeNodes y addLinks", () => {
    const { topology, changes } = editTopologyYaml(PARALELOS_YAML, {
      removeNodes: ["r1"],
      addNodes: [{ name: "r3", kind: "frr" }],
      addLinks: [{ from: "r2:eth3", to: "r3:eth1" }],
    });
    expect(changes).toEqual({
      nodesAdded: 1,
      nodesRemoved: 1,
      linksAdded: 1,
      linksRemoved: 2,
    });
    expect(topology.nodes.map((nodo) => nodo.name)).toEqual(["r2", "r3"]);
    expect(topology.links).toHaveLength(1);
  });
});

describe("clab_edit_topology (tool)", () => {
  const contexto = { id: "vitest-lab", username: "vitest", role: "ADMIN" } as never;

  it("exige overwrite para reemplazar un lab guardado con YAML externo", async () => {
    const herramienta = CONTAINERLAB_TOOLS.find((item) => item.name === "clab_edit_topology");
    expect(herramienta).toBeDefined();
    await expect(
      requestContext.run(contexto, () =>
        herramienta!.invoke({
          name: "lab-externo",
          yaml: "name: lab-externo\ntopology:\n  nodes:\n    r1:\n      kind: frr\n",
        }),
      ),
    ).rejects.toThrowError(/overwrite=true/);
  });

  it("con overwrite=true delega en saveLab con el YAML editado", async () => {
    const herramienta = CONTAINERLAB_TOOLS.find((item) => item.name === "clab_edit_topology");
    const saveLab = vi.mocked(containerlabService.saveLab);
    saveLab.mockClear();
    await expect(
      requestContext.run(contexto, () =>
        herramienta!.invoke({
          name: "lab-externo",
          overwrite: true,
          yaml: "name: lab-externo\ntopology:\n  nodes:\n    r1:\n      kind: frr\n",
          addNodes: [{ name: "r2", kind: "frr" }],
        }),
      ),
    ).rejects.toThrowError(/saveLab-mock/);
    expect(saveLab).toHaveBeenCalledTimes(1);
    const [actor, input] = saveLab.mock.calls[0] as [
      { id: string; role: string },
      { name: string; yaml: string; overwrite: boolean },
    ];
    expect(actor).toMatchObject({ id: "vitest-lab", role: "ADMIN" });
    expect(input).toMatchObject({ name: "lab-externo", overwrite: true });
    expect(input.yaml).toContain("r2");
  });
});

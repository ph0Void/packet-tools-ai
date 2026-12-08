import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { toolRegistry } from "../src/core/ToolRegistry";
import { registerDomains } from "../src/domains/registry";
import {
  ContainerlabClient,
  assertAllowedCommand,
  resolveContainerlabConfig,
} from "../src/domains/containerlab/ContainerlabClient";
import {
  applyPositions,
  generateTopology,
  labFileName,
  layoutTopology,
  mapInspect,
  parseTopology,
  resolveLabFile,
  validateCommand,
  validateInterface,
  validateLabName,
  validateNetem,
} from "../src/domains/containerlab/topology";
import {
  LocalRunner,
  SshRunner,
  WslRunner,
  elegirDistroWsl,
  resolveRunner,
} from "../src/domains/containerlab/runner";
import {
  deleteConnection,
  saveConnection,
} from "../src/connections/ConnectionStore";


let failures = 0;


function check(description: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`  OK   ${description}`);
  } else {
    failures++;
    console.log(
      `  FALLO ${description}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`,
    );
  }
}


function rejects(action: () => unknown): boolean {
  try {
    action();
    return false;
  } catch {
    return true;
  }
}


async function rejectsAsync(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return false;
  } catch {
    return true;
  }
}


async function callTool(
  name: string,
  input: Record<string, unknown> = {},
): Promise<unknown> {
  const tool = toolRegistry.getTools().find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`La tool '${name}' no existe.`);
  return tool.handler(input as never);
}


const DEMO_TOPOLOGY = `# topologia de prueba
name: demo-lab
topology:
  defaults:
    kind: linux
  kinds:
    arista_ceos:
      image: ceos:4.32.0F
      type: ceos
    linux:
      image: alpine:latest
  groups:
    leaves:
      kind: arista_ceos
      startup-config: leaf.cfg
  nodes:
    spine1:
      kind: arista_ceos
      labels:
        graph-posX: "10"
        graph-posY: "20"
        graph-level: "1"
    leaf1:
      groups: [leaves]
    host1:
      kind: linux
      image: ubuntu:latest
  links:
    - endpoints:
        - node: spine1
          interface: eth1
        - node: leaf1
          interface: eth1
    - "leaf1:eth2-host1:eth1"
    - type: mgmt-net
      endpoint:
        node: spine1
        interface: eth2
      host-interface: mgmt-demo
`;


async function main(): Promise<void> {
  console.log("\n=== 1. Nombres y rutas de laboratorio ===");
  check("validateLabName acepta un nombre válido", validateLabName("lab-ospf_1") === "lab-ospf_1");
  check("validateLabName rechaza espacios", rejects(() => validateLabName("bad name")));
  check("validateLabName rechaza guion inicial", rejects(() => validateLabName("-lab")));
  check("validateLabName rechaza rutas", rejects(() => validateLabName("../lab")));
  check("labFileName añade .clab.yml", labFileName("lab-ospf") === "lab-ospf.clab.yml");
  check("resolveLabFile compone la ruta", resolveLabFile("C:/labs", "lab-ospf").endsWith("lab-ospf.clab.yml"));
  check("resolveLabFile rechaza traversal", rejects(() => resolveLabFile("C:/labs", "..")));
  check("resolveLabFile rechaza ruta absoluta", rejects(() => resolveLabFile("C:/labs", "C:/tmp/lab")));
  if (process.platform === "win32") {
    check("validateLabName rechaza CON en Windows", rejects(() => validateLabName("CON")));
    check("validateLabName rechaza COM1 en Windows", rejects(() => validateLabName("COM1")));
    check("validateLabName rechaza LPT9 en Windows", rejects(() => validateLabName("LPT9")));
  } else {
    check("validateLabName acepta CON fuera de Windows", validateLabName("CON") === "CON");
  }

  console.log("\n=== 1b. Selección de distro WSL ===");
  check(
    "elegirDistroWsl excluye docker-desktop",
    elegirDistroWsl(["docker-desktop", "Ubuntu"]) === "Ubuntu",
    elegirDistroWsl(["docker-desktop", "Ubuntu"]),
  );
  check(
    "elegirDistroWsl descarta todas las distros del sistema",
    elegirDistroWsl([
      "docker-desktop",
      "docker-desktop-data",
      "rancher-desktop",
      "rancher-desktop-data",
    ]) === null,
  );
  check(
    "elegirDistroWsl respeta la distro preferida",
    elegirDistroWsl(["docker-desktop", "Ubuntu", "Containerlab"], "Containerlab") ===
      "Containerlab",
  );
  check(
    "elegirDistroWsl ignora una preferida del sistema",
    elegirDistroWsl(["docker-desktop", "Ubuntu"], "docker-desktop") === "Ubuntu",
  );
  check("elegirDistroWsl tolera una lista vacía", elegirDistroWsl([]) === null);

  const wslConfig = {
    enabled: true,
    bin: "containerlab",
    dockerBin: "docker",
    mode: "wsl" as const,
    wslDistro: "Containerlab",
    labsDir: "labs",
    connection: null,
    timeoutMs: 5000,
    deployTimeoutMs: 5000,
  };
  const wslRunner = await resolveRunner(wslConfig);
  check(
    "resolveRunner usa la distro preferida sin listar WSL",
    wslRunner instanceof WslRunner && wslRunner.distro === "Containerlab",
    wslRunner instanceof WslRunner ? wslRunner.distro : wslRunner,
  );
  const localRunner = await resolveRunner({
    ...wslConfig,
    mode: "local",
    wslDistro: "",
  });
  check(
    "resolveRunner mantiene el modo local",
    localRunner instanceof LocalRunner && localRunner.mode === "local",
    localRunner.mode,
  );

  console.log("\n=== 2. parseTopology (nodo > grupo > kind > defaults) ===");
  const parsed = parseTopology(DEMO_TOPOLOGY);
  check("el YAML de prueba no tiene errores", parsed.errors.length === 0, parsed.errors);
  check("el nombre se lee", parsed.name === "demo-lab");
  check("se leen los tres nodos", parsed.nodes.length === 3, parsed.nodes.map((n) => n.name));
  check("se leen los tres enlaces", parsed.links.length === 3, parsed.links);
  const spine1 = parsed.nodes.find((node) => node.name === "spine1");
  const leaf1 = parsed.nodes.find((node) => node.name === "leaf1");
  const host1 = parsed.nodes.find((node) => node.name === "host1");
  check("spine1 hereda imagen del kind", spine1?.image === "ceos:4.32.0F", spine1);
  check("spine1 lee su posición", spine1?.position?.x === 10 && spine1?.position?.y === 20);
  check("spine1 lee graph-level", spine1?.level === 1);
  check("leaf1 hereda kind e imagen del grupo", leaf1?.kind === "arista_ceos" && leaf1?.image === "ceos:4.32.0F", leaf1);
  check("leaf1 hereda startup-config del grupo", leaf1?.startupConfig === "leaf.cfg");
  check("leaf1 no tiene posición", leaf1?.position === null);
  check("host1 usa su propia imagen", host1?.image === "ubuntu:latest", host1);
  check(
    "el enlace extendido con objetos {node,interface} se parsea",
    parsed.links[0].endpoints.join(",") === "spine1:eth1,leaf1:eth1",
    parsed.links[0],
  );
  check("el enlace breve se parsea", parsed.links[1].endpoints.join(",") === "leaf1:eth2,host1:eth1");
  check(
    "mgmt-net con endpoint objeto y host-interface se parsea",
    parsed.links[2].endpoints.join(",") === "spine1:eth2,host:mgmt-demo" &&
      parsed.links[2].type === "mgmt-net",
    parsed.links[2],
  );

  const badExtended = parseTopology(`name: demo
topology:
  nodes:
    r1: {kind: linux}
    r2: {kind: linux}
  links:
    - endpoints:
        - node: r1
          interface: "bad iface"
        - node: r2
          interface: eth1
`);
  check(
    "un endpoint extendido con interfaz inválida produce error",
    badExtended.errors.some((error) => error.message.includes("Extremo de enlace inválido")),
    badExtended.errors,
  );

  const singularKind = parseTopology(`name: demo
topology:
  kind:
    linux:
      image: alpine:latest
  nodes:
    n1:
      kind: linux
`);
  check(
    "topology.kind singular ya no se interpreta como kinds",
    singularKind.nodes[0]?.image === null,
    singularKind.nodes[0],
  );

  const anchored = parseTopology(`name: demo
topology:
  kinds:
    srl:
      image: ghcr.io/nokia/srlinux:latest
  nodes:
    a: &base
      kind: srl
    b: *base
`);
  check("los anchors/aliases no producen errores", anchored.errors.length === 0, anchored.errors);
  check(
    "el nodo alias resuelve kind e imagen",
    anchored.nodes.find((node) => node.name === "a")?.image === "ghcr.io/nokia/srlinux:latest" &&
      anchored.nodes.find((node) => node.name === "b")?.kind === "srl" &&
      anchored.nodes.find((node) => node.name === "b")?.image === "ghcr.io/nokia/srlinux:latest",
    anchored.nodes,
  );

  const invalidName = parseTopology("name: bad name\ntopology:\n  nodes:\n    node1:\n      kind: linux\n");
  check("nombre de laboratorio inválido produce error", invalidName.errors.length > 0);
  check("el error incluye línea", invalidName.errors[0]?.line !== null, invalidName.errors[0]);

  const invalidNode = parseTopology('name: demo\ntopology:\n  nodes:\n    "bad node":\n      kind: linux\n');
  check("nombre de nodo inválido produce error", invalidNode.errors.some((error) => error.message.includes("Nombre de nodo")));
  check("el error de nodo incluye línea", invalidNode.errors[0]?.line !== null, invalidNode.errors[0]);

  const emptyNodes = parseTopology("name: demo\ntopology:\n  nodes: {}\n");
  check("una topología sin nodos es un error", emptyNodes.errors.some((error) => error.message.includes("ningún nodo")));

  const syntaxError = parseTopology("name: [demo\n");
  check("un YAML roto no lanza excepción", syntaxError.errors.length > 0, syntaxError.errors);

  console.log("\n=== 3. Layout determinista y aplicación de posiciones ===");
  const layout = layoutTopology(parsed);
  check("solo se posicionan los nodos sin posición", Object.keys(layout).length === 2, layout);
  check("host1 (linux) queda en el nivel 3", layout.host1?.y === 40 + 3 * 190, layout.host1);
  check("leaf1 queda en el nivel 2", layout.leaf1?.y === 40 + 2 * 190, layout.leaf1);
  check("spine1 no se mueve", layout.spine1 === undefined);

  const withPositions = applyPositions(DEMO_TOPOLOGY, layout);
  check("applyPositions conserva el comentario", withPositions.includes("# topologia de prueba"));
  const reparsed = parseTopology(withPositions);
  check("el YAML con posiciones sigue siendo válido", reparsed.errors.length === 0, reparsed.errors);
  check(
    "las posiciones se aplican al nodo",
    reparsed.nodes.find((node) => node.name === "host1")?.position?.y === 610,
    reparsed.nodes.find((node) => node.name === "host1"),
  );
  check("las posiciones no duplican labels", (withPositions.match(/graph-posX/g) ?? []).length === 3);

  console.log("\n=== 4. Generadores de topología ===");
  const templates = ["blank", "frr-pair", "linux-pair", "spine-leaf"] as const;
  for (const template of templates) {
    const yaml = generateTopology(template, `lab-${template}`);
    const result = parseTopology(yaml);
    check(`template '${template}' genera YAML válido`, result.errors.length === 0, result.errors);
    check(`template '${template}' tiene nodos`, result.nodes.length > 0);
    check(
      `template '${template}' posiciona todos los nodos`,
      result.nodes.every((node) => node.position !== null),
    );
  }

  const spineLeaf = parseTopology(generateTopology("spine-leaf", "spine-leaf-lab"));
  check("spine-leaf tiene 5 nodos", spineLeaf.nodes.length === 5);
  check("spine-leaf tiene 6 enlaces", spineLeaf.links.length === 6);
  check(
    "spine-leaf usa cEOS y SR Linux",
    spineLeaf.nodes.filter((node) => node.image === "ceos:4.32.0F").length === 2 &&
      spineLeaf.nodes.filter((node) => node.image === "ghcr.io/nokia/srlinux:latest").length === 3,
  );
  const frrPair = parseTopology(generateTopology("frr-pair", "frr-lab"));
  check("frr-pair usa frrouting/frr", frrPair.nodes.every((node) => node.image === "frrouting/frr:latest"));
  const linuxPair = parseTopology(generateTopology("linux-pair", "linux-lab"));
  check("linux-pair usa alpine", linuxPair.nodes.every((node) => node.image === "alpine:latest"));

  console.log("\n=== 5. mapInspect defensivo ===");
  const runtimeTopology = parseTopology(generateTopology("spine-leaf", "demo-lab"));
  const arrayRows = [
    {
      name: "clab-demo-lab-spine1",
      state: "running",
      status: "Up (healthy)",
      ipv4_address: "172.20.20.2/24",
      kind: "arista_ceos",
      image: "ceos:4.32.0F",
    },
  ];
  const mappedArray = mapInspect("demo-lab", arrayRows, runtimeTopology);
  check("array: deriva el nombre corto", mappedArray[0]?.name === "spine1", mappedArray[0]);
  check("array: mapea running", mappedArray[0]?.state === "running");
  check("array: mapea health", mappedArray[0]?.health === "healthy");
  check("array: conserva IPv4", mappedArray[0]?.ipv4 === "172.20.20.2/24");

  const mappedReal = mapInspect("demo-lab", { "demo-lab": arrayRows }, runtimeTopology);
  check("shape real {labName:[...]} se acepta", mappedReal.length === 1, mappedReal);
  check(
    "shape real deriva nodo, estado e IP",
    mappedReal[0]?.name === "spine1" &&
      mappedReal[0]?.state === "running" &&
      mappedReal[0]?.ipv4 === "172.20.20.2/24",
    mappedReal[0],
  );

  const mappedPrecedence = mapInspect(
    "demo-lab",
    {
      "demo-lab": [{ name: "clab-demo-lab-spine2", state: "running" }],
      containers: [{ name: "clab-demo-lab-leaf1", state: "running" }],
    },
    runtimeTopology,
  );
  check(
    "la clave con el nombre del laboratorio tiene prioridad",
    mappedPrecedence.length === 1 && mappedPrecedence[0]?.name === "spine2",
    mappedPrecedence,
  );

  const mappedFirstArray = mapInspect("otro-lab", { cualquier: arrayRows }, runtimeTopology);
  check(
    "se usa la primera propiedad con valor de lista",
    mappedFirstArray.length === 1 && mappedFirstArray[0]?.name === "spine1",
    mappedFirstArray,
  );

  const mappedSingle = mapInspect(
    "demo-lab",
    { name: "clab-demo-lab-leaf1", state: "running", ipv4_address: "172.20.20.4/24" },
    runtimeTopology,
  );
  check(
    "un único objeto de fila se acepta",
    mappedSingle.length === 1 && mappedSingle[0]?.name === "leaf1",
    mappedSingle,
  );

  const mappedExact = mapInspect("demo-lab", { name: "leaf1", state: "running" }, runtimeTopology);
  check(
    "el nombre del contenedor puede coincidir con el nodo sin prefijo",
    mappedExact[0]?.name === "leaf1",
    mappedExact[0],
  );

  const mappedLab = mapInspect("demo-lab", { lab: arrayRows }, runtimeTopology);
  check("shape {lab:[...]} se acepta", mappedLab.length === 1);
  const mappedContainers = mapInspect("demo-lab", { containers: arrayRows }, runtimeTopology);
  check("shape {containers:[...]} se acepta", mappedContainers.length === 1);
  const mappedObject = mapInspect(
    "demo-lab",
    { "clab-demo-lab-leaf1": { state: "exited", health: "unhealthy" } },
    runtimeTopology,
  );
  check("objeto por nombre de contenedor se acepta", mappedObject[0]?.name === "leaf1", mappedObject[0]);
  check("state exited se mapea a stopped", mappedObject[0]?.state === "stopped");
  check("health unhealthy se conserva", mappedObject[0]?.health === "unhealthy");
  check("entrada vacía devuelve lista vacía", mapInspect("demo-lab", null).length === 0);

  console.log("\n=== 6. Validaciones de comandos e interfaces ===");
  check("validateCommand acepta un comando", validateCommand(" ip addr show ") === "ip addr show");
  check("validateCommand rechaza vacío", rejects(() => validateCommand("   ")));
  check("validateCommand rechaza NUL", rejects(() => validateCommand("ip\0addr")));
  check("validateCommand rechaza >2000", rejects(() => validateCommand("a".repeat(2001))));
  check("validateInterface acepta eth1", validateInterface("eth1") === "eth1");
  check("validateInterface acepta Ethernet1/1", validateInterface("Ethernet1/1") === "Ethernet1/1");
  check("validateInterface rechaza espacios", rejects(() => validateInterface("eth 1")));
  check("BLOCKED_COMMANDS rechaza 'rm -rf /'", rejects(() => assertAllowedCommand("rm -rf /")));
  check(
    "BLOCKED_COMMANDS rechaza 'rm -rf \"/\"'",
    rejects(() => assertAllowedCommand('rm -rf "/"')),
  );
  check(
    "BLOCKED_COMMANDS rechaza 'mkfs.ext4 /dev/sda'",
    rejects(() => assertAllowedCommand("mkfs.ext4 /dev/sda")),
  );
  check(
    "BLOCKED_COMMANDS acepta un comando de diagnóstico",
    !rejects(() => assertAllowedCommand("ip addr show")),
  );

  const netem = validateNetem({ delay: "100ms", jitter: "10ms", loss: 5, corruption: 1, rate: 1_000_000 });
  check("validateNetem normaliza valores", netem.delay === "100ms" && netem.loss === 5);
  check("validateNetem rechaza delay sin unidad", rejects(() => validateNetem({ delay: "100" })));
  check("validateNetem rechaza loss >100", rejects(() => validateNetem({ loss: 101 })));
  check("validateNetem rechaza rate >100000000", rejects(() => validateNetem({ rate: 100_000_001 })));
  check("validateNetem exige al menos un valor", rejects(() => validateNetem({})));

  console.log("\n=== 7. Registro de tools del dominio ===");
  registerDomains();
  const module = toolRegistry.getModules().find((candidate) => candidate.id === "containerlab");
  check("el dominio containerlab está registrado", Boolean(module));
  check("el prefijo es containerlab_", module?.prefix === "containerlab_");
  check("el dominio expone 28 tools", module?.tools.length === 28, { total: module?.tools.length });

  const names = new Set(module?.tools.map((tool) => tool.name) ?? []);
  const expected = [
    "containerlab_capabilities",
    "containerlab_list",
    "containerlab_inspect",
    "containerlab_get_topology",
    "containerlab_save_topology",
    "containerlab_delete_topology",
    "containerlab_validate_topology",
    "containerlab_layout_topology",
    "containerlab_generate_topology",
    "containerlab_deploy",
    "containerlab_destroy",
    "containerlab_start",
    "containerlab_stop",
    "containerlab_restart",
    "containerlab_nodes_list",
    "containerlab_node_start",
    "containerlab_node_stop",
    "containerlab_node_restart",
    "containerlab_node_pause",
    "containerlab_node_unpause",
    "containerlab_node_logs",
    "containerlab_exec",
    "containerlab_save_config",
    "containerlab_interfaces",
    "containerlab_images",
    "containerlab_set_link_impairment",
    "containerlab_show_link_impairments",
    "containerlab_reset_link_impairment",
  ];
  const missing = expected.filter((name) => !names.has(name));
  check("están todas las tools esperadas", missing.length === 0, missing);
  check(
    "todas las tools llevan el prefijo del dominio",
    [...names].every((name) => name.startsWith("containerlab_")),
  );

  console.log("\n=== 7b. Literales de confirmación ===");
  const confirmationCases: Array<[string, Record<string, unknown>, string]> = [
    [
      "containerlab_save_topology",
      {
        lab: "demo",
        content: "name: demo\ntopology:\n  nodes:\n    n1:\n      kind: linux\n",
      },
      "save",
    ],
    ["containerlab_delete_topology", { lab: "demo" }, "delete"],
    ["containerlab_deploy", { lab: "demo" }, "deploy"],
    ["containerlab_destroy", { lab: "demo" }, "destroy"],
    [
      "containerlab_exec",
      { lab: "demo", node: "r1", command: "ip addr show" },
      "exec",
    ],
  ];
  for (const [name, base, literal] of confirmationCases) {
    const tool = toolRegistry.getTools().find((candidate) => candidate.name === name);
    const schema = tool ? z.object(tool.inputSchema) : null;
    check(
      `${name} rechaza un literal distinto`,
      Boolean(schema) && schema.safeParse({ ...base, confirmation: "otro" }).success === false,
    );
    check(
      `${name} acepta '${literal}'`,
      Boolean(schema) && schema.safeParse({ ...base, confirmation: literal }).success === true,
    );
  }

  console.log("\n=== 8. Tools puras invocadas por el registro ===");
  const generated = (await callTool("containerlab_generate_topology", {
    template: "spine-leaf",
    name: "prueba-layout",
  })) as { success: boolean; yaml: string; valid: boolean };
  check("containerlab_generate_topology devuelve YAML válido", generated.success && generated.valid);

  const validated = (await callTool("containerlab_validate_topology", {
    yaml: generated.yaml,
  })) as { valid: boolean; errors: unknown[]; nodes: unknown[] };
  check("containerlab_validate_topology valida el YAML generado", validated.valid && validated.errors.length === 0);
  check("containerlab_validate_topology devuelve nodos", validated.nodes.length === 5);

  const laidOut = (await callTool("containerlab_layout_topology", {
    yaml: "name: sin-posiciones\ntopology:\n  nodes:\n    spine1:\n      kind: arista_ceos\n    leaf1:\n      kind: nokia_srlinux\n",
  })) as { success: boolean; moved: number; yaml: string };
  check("containerlab_layout_topology coloca los nodos sin posición", laidOut.success && laidOut.moved === 2);
  check("containerlab_layout_topology devuelve labels", laidOut.yaml.includes("graph-posX"));

  check(
    "containerlab_generate_topology rechaza un nombre inválido",
    await rejectsAsync(() =>
      callTool("containerlab_generate_topology", { template: "blank", name: "bad name" }),
    ),
  );

  console.log("\n=== 9. Guardado con nombre consistente (sin Docker) ===");
  const tempLabDir = await fs.mkdtemp(path.join(os.tmpdir(), "clab-test-"));
  const client = await ContainerlabClient.create({
    enabled: true,
    bin: "containerlab",
    dockerBin: "docker",
    mode: "local",
    wslDistro: "",
    labsDir: tempLabDir,
    connection: null,
    timeoutMs: 5000,
    deployTimeoutMs: 5000,
  });
  try {
    check(
      "save_topology rechaza un YAML con otro 'name'",
      await rejectsAsync(() =>
        client.saveTopology("pedido", generateTopology("linux-pair", "otro")),
      ),
    );
    check(
      "save_topology rechaza un YAML sin 'name'",
      await rejectsAsync(() =>
        client.saveTopology(
          "pedido",
          "topology:\n  nodes:\n    n1:\n      kind: linux\n",
        ),
      ),
    );

    const saved = await client.saveTopology(
      "pedido",
      generateTopology("linux-pair", "pedido"),
    );
    check("save_topology guarda cuando el nombre coincide", saved.lab === "pedido", saved);
    const listed = await client.list();
    check(
      "list devuelve el laboratorio guardado",
      listed.length === 1 && listed[0].name === "pedido" && listed[0].valid,
      listed,
    );
    const content = await client.getTopology("pedido");
    check("get_topology lee el YAML guardado", content.includes("name: pedido"));
    await client.deleteTopology("pedido");
    check("delete_topology borra el YAML", (await client.list()).length === 0);
  } finally {
    await client.close();
    await fs.rm(tempLabDir, { recursive: true, force: true });
  }

  console.log("\n=== 10. Perfiles Containerlab guardados en la BD ===");
  const suffix = Date.now().toString(36);
  const wslName = `clab-test-wsl-${suffix}`;
  const sshName = `clab-test-ssh-${suffix}`;
  const autoName = `clab-test-auto-${suffix}`;
  const savedIds: string[] = [];

  try {
    const wslProfile = await saveConnection({
      name: wslName,
      protocol: "SIMULATION",
      typeDevice: "CONTAINERLAB",
      containerlabMode: "wsl",
      wslDistro: "Containerlab-Test",
      containerlabBin: "/usr/bin/clab",
      dockerBin: "/usr/bin/docker",
      labsRoot: "/tmp/clab-labs",
      isDefault: false,
    });
    savedIds.push(wslProfile.id);

    check(
      "saveConnection guarda modo y distro WSL",
      wslProfile.containerlabMode === "wsl" && wslProfile.wslDistro === "Containerlab-Test",
      wslProfile,
    );
    check(
      "saveConnection guarda binarios y labsRoot",
      wslProfile.containerlabBin === "/usr/bin/clab" &&
        wslProfile.dockerBin === "/usr/bin/docker" &&
        wslProfile.labsRoot === "/tmp/clab-labs",
      wslProfile,
    );
    check("un perfil WSL no exige host", wslProfile.host === null);
    check(
      "la conexión pública no expone los secretos",
      !("password" in wslProfile) && !("privateKey" in wslProfile),
    );

    const wslConfig = await resolveContainerlabConfig(wslProfile.id);
    check(
      "resolveContainerlabConfig usa la distro del perfil",
      wslConfig.wslDistro === "Containerlab-Test",
      wslConfig.wslDistro,
    );
    check(
      "resolveContainerlabConfig usa los binarios del perfil",
      wslConfig.bin === "/usr/bin/clab" && wslConfig.dockerBin === "/usr/bin/docker",
      [wslConfig.bin, wslConfig.dockerBin],
    );
    check("resolveContainerlabConfig usa labsRoot", wslConfig.labsDir === "/tmp/clab-labs", wslConfig.labsDir);
    check("resolveContainerlabConfig mantiene el modo wsl", wslConfig.mode === "wsl", wslConfig.mode);
    const wslProfileRunner = await resolveRunner(wslConfig);
    check(
      "resolveRunner devuelve el runner WSL con la distro del perfil",
      wslProfileRunner instanceof WslRunner && wslProfileRunner.distro === "Containerlab-Test",
      wslProfileRunner.kind,
    );

    const updatedProfile = await saveConnection({
      id: wslProfile.id,
      name: wslName,
      wslDistro: "Ubuntu-24.04",
    });
    check(
      "actualizar solo wslDistro conserva modo, binarios y labsRoot",
      updatedProfile.wslDistro === "Ubuntu-24.04" &&
        updatedProfile.containerlabMode === "wsl" &&
        updatedProfile.containerlabBin === "/usr/bin/clab" &&
        updatedProfile.labsRoot === "/tmp/clab-labs",
      updatedProfile,
    );

    const sshProfile = await saveConnection({
      name: sshName,
      protocol: "SIMULATION",
      typeDevice: "CONTAINERLAB",
      host: "192.0.2.10",
      port: 2222,
      username: "clab",
      password: "secreto-de-prueba",
      containerlabMode: "ssh",
      labsRoot: "/srv/clab",
      isDefault: false,
    });
    savedIds.push(sshProfile.id);

    const sshConfig = await resolveContainerlabConfig(sshProfile.id);
    check("el host del perfil fuerza el modo SSH", sshConfig.mode === "ssh", sshConfig.mode);
    check(
      "resolveContainerlabConfig conserva el puerto SSH del perfil",
      sshConfig.connection?.port === 2222 && sshConfig.connection?.host === "192.0.2.10",
      sshConfig.connection,
    );
    check(
      "labsRoot del perfil manda sobre defaultTarget",
      sshConfig.labsDir === "/srv/clab",
      sshConfig.labsDir,
    );
    const sshProfileRunner = await resolveRunner(sshConfig);
    check(
      "resolveRunner devuelve el runner SSH sin exigir MCP_CONTAINERLAB_SSH_*",
      sshProfileRunner instanceof SshRunner,
      sshProfileRunner.kind,
    );

    const autoProfile = await saveConnection({
      name: autoName,
      protocol: "SIMULATION",
      typeDevice: "CONTAINERLAB",
      containerlabMode: "auto",
      labsRoot: "C:/clab-labs",
      isDefault: false,
    });
    savedIds.push(autoProfile.id);

    check(
      "el modo auto se guarda sin host",
      autoProfile.containerlabMode === "auto" && autoProfile.host === null,
      autoProfile.containerlabMode,
    );
    const autoConfig = await resolveContainerlabConfig(autoProfile.id);
    check(
      "auto resuelve al modo de la plataforma",
      autoConfig.mode === (process.platform === "win32" ? "wsl" : "local"),
      autoConfig.mode,
    );

    check(
      "mode ssh sin host se rechaza",
      await rejectsAsync(() =>
        saveConnection({
          name: `clab-test-invalid-${suffix}`,
          protocol: "SIMULATION",
          typeDevice: "CONTAINERLAB",
          containerlabMode: "ssh",
          isDefault: false,
        }),
      ),
    );
    check(
      "un modo Containerlab inválido se rechaza",
      await rejectsAsync(() =>
        saveConnection({
          name: `clab-test-invalid-${suffix}`,
          protocol: "SIMULATION",
          typeDevice: "CONTAINERLAB",
          containerlabMode: "cloud",
          isDefault: false,
        }),
      ),
    );
  } finally {
    for (const id of savedIds) {
      await deleteConnection(id).catch(() => undefined);
    }
  }

  console.log(
    failures === 0
      ? "\n✅ Todas las comprobaciones de Containerlab pasaron.\n"
      : `\n❌ ${failures} comprobación(es) fallaron.\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
}


main().catch((error) => {
  console.error("\n❌ La prueba de Containerlab falló con una excepción:", error);
  process.exit(1);
});

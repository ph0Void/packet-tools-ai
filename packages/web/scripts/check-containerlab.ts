import {
  aplicarPosicionesAYaml,
  buildNodesAndEdges,
  estadoLab,
  layoutTopology,
  mergeRuntime,
  nodeLed,
  parseTopology,
  parsearConRespaldo,
  type RuntimeNodeView,
} from "../src/component/containerlab/topology";
import { kindStyle } from "../src/component/containerlab/kindStyles";
import { PLANTILLAS } from "../src/component/containerlab/templates";
import { calcularBandas } from "../src/component/containerlab/bandasTopologia";
import { resaltarYaml } from "../src/component/containerlab/resaltarYaml";
import {
  CANVAS_MIN_WIDTH,
  CONSOLE_COLLAPSED_HEIGHT,
  CONSOLE_DEFAULT_HEIGHT,
  CONSOLE_MIN_HEIGHT,
  EDITOR_DEFAULT_WIDTH,
  EDITOR_MAX_WIDTH,
  EDITOR_MIN_WIDTH,
  LAYOUT_DEFAULTS,
  alternarColapso,
  clampConsoleHeight,
  clampEditorWidth,
  layoutInicial,
  migrarLayout,
  normalizarLayout,
  resetConsoleHeight,
  resetEditorWidth,
} from "../src/component/containerlab/layout";
import { useContainerlabLayoutStore } from "../src/store/containerlabLayoutStore";
import { useContainerlabStore } from "../src/store/containerlabStore";
import {
  MAX_LOGS,
  estadoDesdeDatos,
  finalizarEnvioPosiciones,
  fusionarLogs,
  iniciarEnvioPosiciones,
  normalizarCapabilities,
  normalizarImpairments,
  normalizarLabDetail,
  normalizarLineaLog,
  normalizarResumenLab,
  normalizarRuntimeStatus,
  operacionTerminada,
  respuestaVigente,
} from "../src/component/containerlab/contract";
import type { LabLogLine, LabRuntimeStatus } from "../src/service/client/ContainerlabService";

let failures = 0;
let total = 0;

function check(name: string, condition: boolean, detail?: string): void {
  total += 1;
  if (condition) {
    console.log(`  ok   ${name}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${name}${detail ? ` → ${detail}` : ""}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const BASICO = `name: demo
topology:
  defaults:
    kind: linux
    image: alpine:3
  nodes:
    r1: {}
    r2: {}
  links:
    - endpoints: ["r1:eth1", "r2:eth1"]
`;

section("parseTopology: enlaces breves y extendidos");

const basico = parseTopology(BASICO);
check("nombre del laboratorio", basico.name === "demo", basico.name);
check("dos nodos por defecto", basico.nodes.length === 2);
check("herencia de kind desde defaults", basico.nodes.every((n) => n.kind === "linux"));
check("herencia de imagen desde defaults", basico.nodes.every((n) => n.image === "alpine:3"));
check(
  "enlace breve con dos extremos",
  basico.links.length === 1 &&
    basico.links[0].endpoints[0].node === "r1" &&
    basico.links[0].endpoints[0].iface === "eth1" &&
    basico.links[0].endpoints[1].node === "r2",
  JSON.stringify(basico.links[0]?.endpoints),
);
check("ids de enlace deterministas", basico.links[0].id === "link-1");

const extendido = parseTopology(`name: ext
topology:
  nodes:
    a: {}
    b: {}
  links:
    - endpoints:
        - node: a
          iface: eth2
          ip: 10.0.0.1/30
        - node: b
          iface: eth3
          ipv6: 2001:db8::1/64
`);
check(
  "enlace extendido conserva iface e ipv4/ipv6",
  extendido.links[0]?.endpoints[0]?.iface === "eth2" &&
    extendido.links[0]?.endpoints[0]?.ipv4 === "10.0.0.1/30" &&
    extendido.links[0]?.endpoints[1]?.ipv6 === "2001:db8::1/64",
  JSON.stringify(extendido.links[0]?.endpoints),
);
check(
  "enlace extendido en mapa avisa de error para containerlab 0.83",
  extendido.issues.some(
    (issue) =>
      issue.severity === "error" && /endpoints deben ser cadenas/i.test(issue.message),
  ),
  JSON.stringify(extendido.issues),
);
check(
  "enlace breve sigue sin errores",
  basico.issues.every((issue) => issue.severity !== "error"),
);

const guiones = parseTopology(`name: guiones
topology:
  nodes:
    a: {}
    b: {}
  links:
    - "a:eth1 -- b:eth2"
`);
check(
  "forma breve con -- también se reconoce",
  guiones.links.length === 1 &&
    guiones.links[0].endpoints.length === 2 &&
    guiones.links[0].endpoints[1].iface === "eth2",
  JSON.stringify(guiones.links),
);
check(
  "forma breve con -- no produce errores",
  guiones.issues.every((issue) => issue.severity !== "error"),
  JSON.stringify(guiones.issues),
);

const desconocido = parseTopology(`name: aviso
topology:
  nodes:
    a: {}
  links:
    - endpoints: ["a:eth1", "fantasma:eth1"]
`);
check(
  "nodo inexistente avisa pero no rompe el diagrama",
  desconocido.issues.some((i) => i.severity === "warning") && desconocido.links.length === 1,
);

section("herencia de defaults / kinds / groups");

const herencia = parseTopology(`name: herencia
topology:
  defaults:
    kind: linux
    image: alpine:3
    labels:
      common: "yes"
  kinds:
    frr:
      image: frrouting/frr:v10
      labels:
        family: router
  groups:
    core:
      kind: frr
      image: frrouting/frr:dev
      type: router
      labels:
        group-label: core
  nodes:
    a:
      group: core
      labels:
        graph-posX: "80"
        graph-posY: "160"
    b:
      kind: linux
      image: busybox
`);
check("el group puede fijar el kind", herencia.nodes[0].kind === "frr", herencia.nodes[0].kind);
check("el group gana sobre kinds y defaults en imagen", herencia.nodes[0].image === "frrouting/frr:dev", String(herencia.nodes[0].image));
check("el group aporta type", herencia.nodes[0].type === "router");
check("el nodo gana sobre defaults en imagen", herencia.nodes[1].image === "busybox");
check(
  "labels se fusionan en orden defaults → kinds → groups → nodo",
  herencia.nodes[0].labels.common === "yes" &&
    herencia.nodes[0].labels.family === "router" &&
    herencia.nodes[0].labels["group-label"] === "core" &&
    herencia.nodes[0].labels["graph-posX"] === "80",
  JSON.stringify(herencia.nodes[0].labels),
);
check("grupos declarados se exponen", herencia.groups.includes("core"));

section("posiciones y layout determinista");

check(
  "graph-posX/graph-posY numéricos",
  herencia.nodes[0].position?.x === 80 && herencia.nodes[0].position?.y === 160,
  JSON.stringify(herencia.nodes[0].position),
);
check("nodo sin posiciones queda null", herencia.nodes[1].position === null);
const diseno1 = layoutTopology(herencia);
const diseno2 = layoutTopology(herencia);
check("layout determinista", JSON.stringify(diseno1) === JSON.stringify(diseno2));
check("layout rellena todas las posiciones", diseno1.nodes.every((n) => n.position !== null));
check("layout conserva posiciones explícitas", diseno1.nodes[0].position?.x === 80);

section("parseo con respaldo (YAML inválido)");

const invalido = parsearConRespaldo("topology: [r1: {", herencia);
check("YAML roto se marca inválido", invalido.valido === false);
check("YAML roto mantiene el último diagrama válido", invalido.topology === herencia);
check("YAML roto conserva el issue de error", invalido.issues.some((i) => i.severity === "error"));
check("YAML roto informa de línea", invalido.issues.some((i) => typeof i.line === "number"));
const valido = parsearConRespaldo(BASICO, herencia);
check("YAML válido reemplaza el diagrama", valido.valido && valido.topology !== herencia);
check("YAML válido no arrastra errores", !valido.issues.some((i) => i.severity === "error"));

section("runtime merge, LEDs y enlaces");

const runtime: LabRuntimeStatus = {
  lab: "demo",
  deployed: true,
  state: "RUNNING",
  inspectAt: "2026-01-01T00:00:00Z",
  nodes: [
    {
      name: "r1",
      state: "running",
      status: "Up 2 minutes",
      health: "healthy",
      ipv4: "172.20.0.2",
      interfaces: [
        { name: "eth1", state: "up" },
        { name: "eth2", state: "down", netem: { delay: "50ms" } },
      ],
    },
    {
      name: "r2",
      state: "exited",
      status: "Exited (0)",
      interfaces: [{ name: "eth1", state: "up" }],
    },
  ],
};
const fusion = mergeRuntime(basico, runtime);
check("nodo en marcha se fusiona por nombre", fusion.r1.present && fusion.r1.state === "running");
check("nodo parado se fusiona", fusion.r2.present && fusion.r2.state === "exited");
check("nodo sin contenedor se marca ausente", !mergeRuntime(basico, null).r1.present);
check("LED running", nodeLed(fusion.r1, "RUNNING") === "running");
check("LED stopped", nodeLed(fusion.r2, "STOPPED") === "stopped");
check("LED deploying durante despliegue", nodeLed(fusion.r1, "DEPLOYING") === "deploying");
check("LED undeployed sin runtime", nodeLed(null, "UNDEFINED") === "undeployed");

const vista = buildNodesAndEdges(basico, runtime, "RUNNING");
check("el lienzo genera un nodo por nodo", vista.nodes.length === 2);
check("el lienzo genera un enlace", vista.edges.length === 1);
check("enlace sin interfaz caída", vista.edges[0].data.down === false);
const conCaida = buildNodesAndEdges(
  parseTopology(`name: caida
topology:
  nodes:
    r1: {}
    r2: {}
  links:
    - endpoints: ["r1:eth2", "r2:eth1"]
`),
  runtime,
  "RUNNING",
);
check("interfaz down marcada", conCaida.edges[0].data.down === true);
check("netem detectado", conCaida.edges[0].data.netem === true);
const inventario = Object.values(fusion) as RuntimeNodeView[];
check("el runtime conserva health", inventario[0].health === "healthy");

section("kindStyles");

check("frr se reconoce como router", kindStyle("frr").icon === "router" && kindStyle("frr").label === "FRR");
check("linux se reconoce como servidor", kindStyle("linux").icon === "server");
check("bridge se reconoce como switch", kindStyle("bridge").icon === "network");
check("kind desconocido tiene fallback", kindStyle("raro-increible").icon === "boxes");
check("kind vacío tiene fallback legible", kindStyle(null).label.length > 0);
check("consola por kind", kindStyle("frr").consoleCommand === "vtysh");
check("router, switch y host conservan icono", kindStyle("frr").icon === "router" && kindStyle("arista_ceos").icon === "network" && kindStyle("linux").icon === "server" && kindStyle("host").icon === "monitor");
check("firewall y seguridad usan escudo", kindStyle("paloalto").icon === "firewall" && kindStyle("fortinet").icon === "firewall" && kindStyle("firewall").family === "security");
check("cliente/terminal usa terminal", kindStyle("client").icon === "terminal" && kindStyle("pc").icon === "terminal");
check(
  "kinds exponen clave i18n (sin texto fijo en la UI)",
  kindStyle("frr").labelKey === "frr" &&
    kindStyle("ovs-bridge").labelKey === "ovs" &&
    kindStyle(null).labelKey === "unknown",
);

section("bandas CLOS");

const topoCLOS = parseTopology(`name: clos
topology:
  groups:
    super-spine: { kind: frr }
    spine: { kind: frr }
    leaf: { kind: frr }
    hosts: { kind: linux }
  nodes:
    ss1: { group: super-spine }
    ss2: { group: super-spine }
    sp1: { group: spine }
    sp2: { group: spine }
    lf1: { group: leaf }
    lf2: { group: leaf }
    h1: { group: hosts }
    h2: { group: hosts }
    aislado: {}
  links:
    - endpoints: ["ss1:eth1", "sp1:eth1"]
`);
const nodosCLOS = buildNodesAndEdges(topoCLOS, null, "UNDEFINED").nodes;
const bandasCLOS = calcularBandas(topoCLOS, nodosCLOS);
const rolPorGrupo: Record<string, string> = {
  "super-spine": "superSpine",
  spine: "spine",
  leaf: "leaf",
  hosts: "hosts",
};
check("bandas por grupo", bandasCLOS.map((b) => b.rol).join(",") === "superSpine,spine,leaf,hosts", bandasCLOS.map((b) => b.rol).join(","));
check("cada banda cuenta al menos dos nodos", bandasCLOS.every((b) => b.count >= 2));
check("un nodo aislado no crea banda", !bandasCLOS.some((b) => b.count === 1));
check(
  "bounds: cada banda contiene todos sus miembros con márgenes",
  bandasCLOS.every((banda) => {
    const miembros = nodosCLOS.filter(
      (nodo) => rolPorGrupo[nodo.data.info.group ?? ""] === banda.rol,
    );
    return (
      miembros.length === banda.count &&
      miembros.every(
        (nodo) =>
          nodo.position.x >= banda.x + 40 &&
          nodo.position.y >= banda.y + 48 &&
          nodo.position.x <= banda.x + banda.width - 220 &&
          nodo.position.y <= banda.y + banda.height - 120,
      )
    );
  }),
  JSON.stringify(bandasCLOS),
);
check(
  "ids de banda no colisionan con nodos reales",
  bandasCLOS.every((b) => b.id === `banda::${b.rol}` && !nodosCLOS.some((n) => n.id === b.id)),
);
check("bandas ordenadas por Y", bandasCLOS.every((b, i) => i === 0 || (bandasCLOS[i - 1]?.y ?? 0) <= b.y));
const topoPrefijos = parseTopology(`name: prefijos
topology:
  nodes:
    spine-a: {}
    spine-b: {}
    leaf-a: {}
    leaf-b: {}
    server-a: {}
    server-b: {}
    otro: {}
`);
const bandasPrefijos = calcularBandas(topoPrefijos, buildNodesAndEdges(topoPrefijos, null, "UNDEFINED").nodes);
check("bandas por prefijo de nombre", bandasPrefijos.map((b) => b.rol).join(",") === "spine,leaf,hosts", bandasPrefijos.map((b) => b.rol).join(","));
check("topología sin nodos no genera bandas", calcularBandas(topoCLOS, []).length === 0);

section("resaltarYaml (escapa HTML)");

const peligro = '<img src=x onerror="alert(1)"> & <script>alert(2)</script>';
const resaltado = resaltarYaml(peligro);
check("no emite etiquetas del usuario", !resaltado.includes("<img") && !resaltado.includes("<script>"));
check("escapa < y >", resaltado.includes("&lt;img") && resaltado.includes("&lt;script&gt;"));
check("escapa &", resaltado.includes("&amp;"));
check("escapa comillas", resaltado.includes("&quot;alert(1)&quot;"));
check("solo genera spans propios", !/<(?!span|\/span)/.test(resaltado));
const coloreado = resaltarYaml('# comentario\nclave: "valor"\nactivo: true\n');
check("resalta comentarios", coloreado.includes('class="cyaml-comment"'));
check("resalta claves", coloreado.includes('class="cyaml-key"'));
check("resalta cadenas", coloreado.includes('class="cyaml-string"'));
check("resalta booleanos", coloreado.includes('class="cyaml-value"'));

section("normalizadores de contrato (forma antigua y nueva)");

const logNuevo = normalizarLineaLog({ id: "l1", at: "2026-12-06T10:00:00Z", text: "listo", stream: "stdout" });
check(
  "LogLine nueva conserva id/at/text",
  logNuevo.id === "l1" && logNuevo.at === "2026-12-06T10:00:00Z" && logNuevo.text === "listo",
  JSON.stringify(logNuevo),
);
const logViejo = normalizarLineaLog({ ts: "2026-12-06T11:00:00Z", line: "arrancando", level: "stderr" });
check(
  "LogLine antigua ts/line se convierte",
  logViejo.at === "2026-12-06T11:00:00Z" &&
    logViejo.text === "arrancando" &&
    logViejo.stream === "stderr" &&
    Boolean(logViejo.id),
  JSON.stringify(logViejo),
);
const logVacio = normalizarLineaLog({});
check(
  "línea vacía nunca imprime undefined",
  logVacio.text === "" && typeof logVacio.at === "string" && typeof logVacio.id === "string",
  JSON.stringify(logVacio),
);

const capsAnidadas = normalizarCapabilities({
  enabled: true,
  mode: "WSL2",
  platform: "linux",
  wsl: { distros: ["Ubuntu-24.04"], selected: "Ubuntu-24.04" },
  docker: { available: true, version: "28.0.1" },
  containerlab: { available: true, version: "1.0.0", path: "/usr/local/bin/clab" },
  labsRoot: { path: "/home/user/labs", exists: true, writable: true },
  requirements: ["docker", "containerlab"],
});
check("capabilities anidadas disponibles", capsAnidadas.disponible === true);
check("versión de containerlab", capsAnidadas.containerlabVersion === "1.0.0");
check("versión de docker", capsAnidadas.dockerVersion === "28.0.1");
check("labsRoot anidado", capsAnidadas.labsRoot === "/home/user/labs" && capsAnidadas.labsRootOk);
check("wsl leído", capsAnidadas.wslSelected === "Ubuntu-24.04" && capsAnidadas.wslDistros.length === 1);
check(
  "requirements como strings",
  capsAnidadas.requirements.length === 2 &&
    capsAnidadas.requirements.every((r) => typeof r.name === "string"),
);
const capsSinDocker = normalizarCapabilities({
  ...capsAnidadas,
  docker: { available: false, version: "", error: "Docker no responde" },
});
check("sin docker no se puede desplegar", capsSinDocker.disponible === false);
check("error de docker se conserva", capsSinDocker.errors.some((e) => e.includes("Docker")));
const capsPlanas = normalizarCapabilities({
  available: true,
  mode: "local",
  containerlabVersion: "0.70.0",
  dockerVersion: "27.0.0",
  labsRoot: "/labs",
});
check("capabilities planas siguen funcionando", capsPlanas.disponible && capsPlanas.labsRoot === "/labs");

const impairmentReal = normalizarImpairments([
  {
    node: "r1",
    container: "clab-r1",
    output: "eth1  delay 50ms  loss 10%  rate 1000  corruption 2%",
    error: "",
    interfaces: [
      {
        interface: "eth1",
        alias: "eth1",
        delay: "50ms",
        jitter: "5ms",
        loss: 0,
        rate: 0,
        corruption: 0,
      },
    ],
  },
]);
check(
  "respuesta real: array con interfaces[] y duraciones '50ms'",
  impairmentReal.length === 1 &&
    impairmentReal[0].interface === "eth1" &&
    impairmentReal[0].alias === "eth1" &&
    impairmentReal[0].delay === 50 &&
    impairmentReal[0].jitter === 5,
  JSON.stringify(impairmentReal),
);
const impairmentSegundos = normalizarImpairments([
  {
    interfaces: [
      { interface: "eth2", delay: "3s", jitter: "0s", loss: "0%", rate: 0, corruption: 0 },
    ],
  },
]);
check(
  "duraciones '3s' y '0s' se convierten a ms",
  impairmentSegundos[0]?.delay === 3000 && impairmentSegundos[0]?.jitter === 0,
  JSON.stringify(impairmentSegundos),
);
const impairmentSalida = normalizarImpairments([
  { node: "r1", container: "clab-r1", output: "eth3  delay 50ms loss 10% rate 1000 corruption 2%", error: "" },
]);
check(
  "impairment desde output cuando no hay interfaces[]",
  impairmentSalida.length === 1 &&
    impairmentSalida[0].interface === "eth3" &&
    impairmentSalida[0].delay === 50 &&
    impairmentSalida[0].loss === 10 &&
    impairmentSalida[0].rate === 1000,
  JSON.stringify(impairmentSalida),
);
const impairmentInterfaz = normalizarImpairments({
  interfaces: [{ interface: "eth2", alias: "eth2", delay: 7, jitter: 2, loss: 1, rate: 500, corruption: 0 }],
});
check(
  "impairment desde objeto único (compatibilidad)",
  impairmentInterfaz.length === 1 && impairmentInterfaz[0].alias === "eth2" && impairmentInterfaz[0].jitter === 2,
  JSON.stringify(impairmentInterfaz),
);
check("sin datos no inventa impairment", normalizarImpairments({}).length === 0);

section("estado, guard de respuesta y operaciones");

check("status explícito gana", estadoDesdeDatos({ status: "RUNNING" }, null) === "RUNNING");
check(
  "estado derivado de deployed/runningNodes/totalNodes",
  estadoDesdeDatos({ deployed: true, runningNodes: 1, totalNodes: 3 }, null) === "PARTIAL",
);
check(
  "lab no desplegado",
  estadoDesdeDatos({ deployed: false, runningNodes: 0, totalNodes: 2 }, null) === "UNDEFINED",
);
check("runtime.state como respaldo", estadoDesdeDatos({}, { state: "STOPPED" }) === "STOPPED");
check("sin datos no inventa RUNNING", estadoDesdeDatos({}, null) === "UNDEFINED");
check("respuesta vigente solo con el mismo lab", respuestaVigente("lab-a", "lab-a"));
check("respuesta tardía de otro lab se descarta", !respuestaVigente("lab-b", "lab-a"));
check("respuesta sin lab activo se descarta", !respuestaVigente(null, "lab-a"));
check("operación succeeded cuenta como terminada", operacionTerminada({ status: "SUCCEEDED" }));
check("operación en curso no cuenta como terminada", !operacionTerminada({ status: "RUNNING" }));

section("alias id/nombre en enlaces");

const conAlias = parseTopology(`name: alias
topology:
  nodes:
    clave1:
      name: routerA
    clave2:
      name: routerB
  links:
    - endpoints: ["routerA:eth1", "routerB:eth1"]
`);
const vistaAlias = buildNodesAndEdges(conAlias, null, "UNDEFINED");
check(
  "los enlaces usan ids aunque el YAML use otro nombre",
  vistaAlias.edges[0]?.source === "clave1" && vistaAlias.edges[0]?.target === "clave2",
  JSON.stringify(vistaAlias.edges[0]),
);
check(
  "los nodos conservan el id de la clave YAML",
  vistaAlias.nodes.map((n) => n.id).join(",") === "clave1,clave2",
);

section("LabSummary / LabDetail / LabRuntimeStatus normalizados");

const resumenPlano = normalizarResumenLab({
  name: "mezcla",
  file: "mezcla.clab.yml",
  status: "RUNNING",
  deployed: true,
  runningNodes: 2,
  totalNodes: 2,
  nodeCount: 2,
  linkCount: 1,
  kindCounts: { linux: 2 },
  needsRedeploy: false,
});
check(
  "resumen plano conserva status y kindCounts",
  resumenPlano.status === "RUNNING" &&
    resumenPlano.kindCounts?.linux === 2 &&
    resumenPlano.nodeCount === 2,
  JSON.stringify(resumenPlano),
);
const resumenAnidado = normalizarResumenLab({
  lab: { name: "anidado", needsRedeploy: true, nodeCount: 3, linkCount: 2 },
  status: { state: "STOPPED", deployed: true, nodes: [] },
});
check(
  "resumen anidado usa needsRedeploy del hijo",
  resumenAnidado.name === "anidado" &&
    resumenAnidado.needsRedeploy === true &&
    resumenAnidado.status === "STOPPED",
  JSON.stringify(resumenAnidado),
);
const detalleReal = normalizarLabDetail({
  lab: { name: "detalle", needsRedeploy: true },
  yaml: "name: detalle\ntopology:\n  nodes: {}\n",
  topology: { name: "detalle", nodes: [], links: [], groups: [], issues: [] },
  status: {
    lab: "detalle",
    deployed: true,
    state: "RUNNING",
    inspectAt: "2026-12-06T12:00:00Z",
    nodes: [
      {
        name: "r1",
        container: "clab-detalle-r1",
        state: "running",
        status: "Up",
        interfaces: [{ interface: "eth1", state: "up" }],
      },
    ],
  },
  logs: [{ ts: "2026-12-06T12:00:01Z", line: "arrancando" }],
});
check("detalle anidado: lab", detalleReal.lab.name === "detalle");
check("detalle anidado: status e inspectAt", detalleReal.status?.state === "RUNNING" && detalleReal.status.inspectAt === "2026-12-06T12:00:00Z");
check("detalle anidado: logs antiguos", detalleReal.logs[0]?.text === "arrancando");
check(
  "detalle anidado: nodo con alias de contenedor/interfaz",
  detalleReal.status?.nodes[0]?.containerName === "clab-detalle-r1" &&
    detalleReal.status?.nodes[0]?.interfaces[0]?.name === "eth1",
  JSON.stringify(detalleReal.status?.nodes[0]),
);
const runtimeNormalizado = normalizarRuntimeStatus({ lab: "x", deployed: false, nodes: [] });
check(
  "runtime sin estado no inventa despliegue",
  runtimeNormalizado.state === "UNDEFINED" && runtimeNormalizado.deployed === false,
);
check(
  "estadoLab prefiere runtime reciente sobre listado obsoleto",
  estadoLab({ status: "RUNNING" } as never, { state: "STOPPED" } as never) === "STOPPED",
);
check(
  "estadoLab conserva fallback del listado",
  estadoLab({ status: "RUNNING" } as never, null) === "RUNNING",
);

section("posiciones aplicadas al YAML actual");

const yamlConComentario = `name: comment
topology:
  nodes:
    r1:
      labels:
        graph-posX: "10" #Posición X
        graph-posY: "20"
`;
const yamlReposicionado = aplicarPosicionesAYaml(yamlConComentario, { r1: { x: 120, y: 240 } });
check(
  "reaplicar posiciones conserva comentarios",
  yamlReposicionado.includes("#Posición X"),
  yamlReposicionado,
);
check(
  "reaplicar posiciones actualiza el parsed topology",
  parseTopology(yamlReposicionado).nodes[0]?.position?.x === 120 &&
    parseTopology(yamlReposicionado).nodes[0]?.position?.y === 240,
);
const yamlSinLabels = `name: sinlabels
topology:
  nodes:
    r1: {}
    r2:
      kind: linux
`;
const yamlSinLabelsReposicionado = aplicarPosicionesAYaml(yamlSinLabels, {
  r1: { x: 300, y: 400 },
  r2: { x: 500, y: 600 },
});
const topoSinLabels = parseTopology(yamlSinLabelsReposicionado);
check(
  "nodos sin labels reciben graph-posX/graph-posY",
  topoSinLabels.nodes[0]?.position?.x === 300 &&
    topoSinLabels.nodes[0]?.position?.y === 400 &&
    topoSinLabels.nodes[1]?.position?.x === 500,
  yamlSinLabelsReposicionado,
);
check(
  "nodo con configuración conserva su kind al reposicionar",
  topoSinLabels.nodes[1]?.kind === "linux",
);

let pendientes: Record<string, { x: number; y: number }> = { a: { x: 10, y: 10 } };
let enVuelo: Record<string, { x: number; y: number }> = {};
const yamlScalar = `name: scalar
topology:
  nodes:
    r1:
    r2: linux
    r3: {}
`;
let sinExcepcion = true;
let resultadoScalar = "";
try {
  resultadoScalar = aplicarPosicionesAYaml(yamlScalar, {
    r1: { x: 1, y: 1 },
    r2: { x: 2, y: 2 },
    r3: { x: 3, y: 3 },
  });
} catch {
  sinExcepcion = false;
}
const topoScalar = parseTopology(resultadoScalar);
check(
  "nodos null o escalares se omiten sin lanzar; el mapa sí se actualiza",
  sinExcepcion &&
    topoScalar.nodes[0]?.position === null &&
    topoScalar.nodes[1]?.position === null &&
    topoScalar.nodes[2]?.position?.x === 3,
  resultadoScalar,
);

const loteA = iniciarEnvioPosiciones(pendientes, enVuelo);
pendientes = loteA.pendientes;
enVuelo = loteA.enVuelo;
check("flush A envía A y lo deja en vuelo", Object.keys(loteA.enviadas).join() === "a" && Object.keys(pendientes).length === 0);
pendientes = { ...pendientes, b: { x: 20, y: 20 } };
enVuelo = finalizarEnvioPosiciones(enVuelo, loteA.enviadas);
check(
  "drag B durante el POST sobrevive a la resolución de A",
  Object.keys(enVuelo).length === 0 && pendientes.b?.x === 20,
  JSON.stringify({ enVuelo, pendientes }),
);
const loteB = iniciarEnvioPosiciones(pendientes, enVuelo);
check(
  "flush B envía solo B y lo persiste",
  Object.keys(loteB.enviadas).join() === "b" && Object.keys(loteB.pendientes).length === 0,
  JSON.stringify(loteB),
);

let pendientesMismo: Record<string, { x: number; y: number }> = { n: { x: 1, y: 1 } };
let enVueloMismo: Record<string, { x: number; y: number }> = {};
const loteMismoA = iniciarEnvioPosiciones(pendientesMismo, enVueloMismo);
pendientesMismo = { ...loteMismoA.pendientes, n: { x: 2, y: 2 } };
enVueloMismo = loteMismoA.enVuelo;
check(
  "mismo nodo arrastrado dos veces: gana la posición pendiente",
  iniciarEnvioPosiciones(pendientesMismo, enVueloMismo).enviadas.n.x === 2,
);
enVueloMismo = finalizarEnvioPosiciones(enVueloMismo, loteMismoA.enviadas);
check(
  "resolver el lote antiguo no borra la posición nueva pendiente",
  enVueloMismo.n === undefined && pendientesMismo.n?.x === 2,
  JSON.stringify({ enVueloMismo, pendientesMismo }),
);

const idLog1 = normalizarLineaLog({}).id;
const idLog2 = normalizarLineaLog({}).id;
check("ids sintéticos de log no se repiten", idLog1 !== idLog2, `${idLog1} / ${idLog2}`);

section("fusionarLogs: deduplica por id (replay del socket y recarga)");

const lineaLog = (id: string, text = id, at = "2026-12-06T10:00:00Z"): LabLogLine => ({
  id,
  at,
  stream: "info",
  text,
});
const idsDe = (lineas: LabLogLine[]) => lineas.map((l) => l.id).join(",");

const replay = fusionarLogs(
  [lineaLog("a"), lineaLog("b"), lineaLog("c")],
  lineaLog("b", "b actualizada"),
);
check(
  "replay de una línea ya presente no la duplica y la deja en su última posición",
  replay.length === 3 && idsDe(replay) === "a,c,b" && replay[2]?.text === "b actualizada",
  JSON.stringify(replay),
);
check(
  "entrante en array deduplica también dentro del propio array",
  idsDe(fusionarLogs([lineaLog("a")], [lineaLog("b"), lineaLog("b", "b2"), lineaLog("c")])) ===
    "a,b,c" &&
    fusionarLogs([lineaLog("a")], [lineaLog("b"), lineaLog("b", "b2"), lineaLog("c")])[1]?.text ===
      "b2",
);
check(
  "duplicados ya presentes en las actuales se eliminan al fusionar",
  idsDe(fusionarLogs([lineaLog("a"), lineaLog("b"), lineaLog("a", "a2")], [])) === "b,a",
);
check(
  "sin duplicados conserva el orden cronológico de entrada",
  idsDe(fusionarLogs([lineaLog("a"), lineaLog("b")], [lineaLog("c"), lineaLog("d")])) ===
    "a,b,c,d",
);
check(
  "una línea sola y en array fusionan igual",
  idsDe(fusionarLogs([lineaLog("a")], lineaLog("b"))) ===
    idsDe(fusionarLogs([lineaLog("a")], [lineaLog("b")])),
);
check(
  "líneas sin id no se deduplican entre sí",
  fusionarLogs([lineaLog("")], [lineaLog("")]).length === 2,
);
check(
  "el tope explícito conserva solo las últimas líneas",
  idsDe(
    fusionarLogs(
      [lineaLog("1"), lineaLog("2"), lineaLog("3"), lineaLog("4"), lineaLog("5")],
      lineaLog("6"),
      3,
    ),
  ) === "4,5,6",
);
const sobresaturado = fusionarLogs(
  [],
  Array.from({ length: MAX_LOGS + 25 }, (_, i) => lineaLog(`id-${i}`)),
);
check(
  "el tope por defecto es MAX_LOGS y descarta las más antiguas",
  sobresaturado.length === MAX_LOGS && sobresaturado[0]?.id === "id-25",
  `len=${sobresaturado.length} first=${sobresaturado[0]?.id}`,
);

const T1 = "2026-12-06T10:00:01Z";
const T2 = "2026-12-06T10:00:02Z";
const T3 = "2026-12-06T10:00:03Z";
// Caso del rechazo: loadLogs fusiona estado.logs (socket, T2..T3) con el
// snapshot de la API (entrante, T1). Sin ordenar por `at`, T1 quedaba tras T3.
check(
  "snapshot de API más antiguo que el socket no invierte el orden cronológico",
  idsDe(
    fusionarLogs(
      [lineaLog("sock-t2", "sock-t2", T2), lineaLog("sock-t3", "sock-t3", T3)],
      [lineaLog("api-t1", "api-t1", T1)],
    ),
  ) === "api-t1,sock-t2,sock-t3",
  idsDe(
    fusionarLogs(
      [lineaLog("sock-t2", "sock-t2", T2), lineaLog("sock-t3", "sock-t3", T3)],
      [lineaLog("api-t1", "api-t1", T1)],
    ),
  ),
);
check(
  "mismo `at` conserva el orden de entrada (desempate estable)",
  idsDe(
    fusionarLogs(
      [lineaLog("a", "a", T2)],
      [lineaLog("b", "b", T2), lineaLog("c", "c", T1)],
    ),
  ) === "c,a,b",
);
check(
  "`at` ausente o inválido no reordena: manda el orden de entrada",
  idsDe(
    fusionarLogs(
      [lineaLog("a", "a", ""), lineaLog("b", "b", "no-es-fecha")],
      [lineaLog("c", "c", "")],
    ),
  ) === "a,b,c",
);
check(
  "el tope se aplica tras ordenar: conserva las líneas más recientes",
  idsDe(
    fusionarLogs(
      [lineaLog("sock-t3", "sock-t3", T3)],
      [lineaLog("api-t1", "api-t1", T1), lineaLog("api-t2", "api-t2", T2)],
      2,
    ),
  ) === "api-t2,sock-t3",
);

useContainerlabStore.setState({
  activeLab: "demo-fusion",
  logs: [lineaLog("a"), lineaLog("b")],
});
useContainerlabStore.getState().applySocketLog("demo-fusion", {
  id: "a",
  at: "2026-12-06T10:00:00Z",
  stream: "info",
  text: "a repetida por socket",
});
const trasReplay = useContainerlabStore.getState().logs;
check(
  "applySocketLog no duplica la línea reproducida por el socket",
  trasReplay.length === 2 && idsDe(trasReplay) === "b,a",
  JSON.stringify(trasReplay),
);
useContainerlabStore.getState().applySocketLog(
  "demo-fusion",
  lineaLog("vieja", "vieja", "2026-12-06T09:59:59Z"),
);
check(
  "applySocketLog con `at` más antiguo se inserta en orden cronológico",
  idsDe(useContainerlabStore.getState().logs) === "vieja,b,a",
  idsDe(useContainerlabStore.getState().logs),
);
useContainerlabStore.getState().applySocketLog("otro-lab", lineaLog("z"));
check(
  "applySocketLog de otro lab se ignora",
  useContainerlabStore.getState().logs.length === 3,
);
useContainerlabStore.getState().clearLogs();
check("clearLogs deja la consola vacía", useContainerlabStore.getState().logs.length === 0);
useContainerlabStore.setState({ activeLab: null, logs: [] });

section("layout de paneles");

check("editor por debajo del mínimo", clampEditorWidth(-50, 1200) === EDITOR_MIN_WIDTH);
check(
  "editor por encima del máximo permitido por el lienzo",
  clampEditorWidth(5000, 1200) === Math.min(EDITOR_MAX_WIDTH, 1200 - CANVAS_MIN_WIDTH),
);
check("NaN de editor usa el ancho por defecto", clampEditorWidth(Number.NaN, 1200) === EDITOR_DEFAULT_WIDTH);
check("contenedor estrecho preserva el lienzo", clampEditorWidth(900, 500) === EDITOR_MIN_WIDTH);
check("contenedor inválido no rompe el editor", clampEditorWidth(900, Number.NaN) === EDITOR_MIN_WIDTH);
check("consola por debajo del mínimo", clampConsoleHeight(-20, 800) === CONSOLE_MIN_HEIGHT);
check("consola limitada al 55vh", clampConsoleHeight(9999, 800) === 440);
check("NaN de consola usa la altura por defecto", clampConsoleHeight(Number.NaN, 800) === CONSOLE_DEFAULT_HEIGHT);
check("viewport inválido no rompe la consola", clampConsoleHeight(900, Number.NaN) === CONSOLE_DEFAULT_HEIGHT);
check(
  "layout inicial usa los defaults (canvas primero)",
  EDITOR_DEFAULT_WIDTH === 440 &&
    layoutInicial().editorWidth === EDITOR_DEFAULT_WIDTH &&
    layoutInicial().consoleHeight === CONSOLE_DEFAULT_HEIGHT &&
    layoutInicial().editorCollapsed &&
    !layoutInicial().canvasCollapsed &&
    layoutInicial().consoleCollapsed,
);
check(
  "normaliza JSON de layout corrupto",
  (() => {
    const normalizado = normalizarLayout({
      editorWidth: -5,
      consoleHeight: "220",
      editorCollapsed: "si",
      canvasCollapsed: 1,
      consoleCollapsed: null,
    });
    return (
      normalizado.editorWidth === EDITOR_MIN_WIDTH &&
      normalizado.consoleHeight === CONSOLE_DEFAULT_HEIGHT &&
      normalizado.editorCollapsed &&
      !normalizado.canvasCollapsed &&
      normalizado.consoleCollapsed
    );
  })(),
);
check(
  "normaliza null con defaults",
  JSON.stringify(normalizarLayout(null)) === JSON.stringify(LAYOUT_DEFAULTS),
);
check(
  "migración v2 conserva tamaños y colapsa los paneles",
  (() => {
    const migrado = migrarLayout({
      editorWidth: 700,
      consoleHeight: 340,
      editorCollapsed: false,
      consoleCollapsed: false,
    });
    return (
      migrado.editorWidth === 700 &&
      migrado.consoleHeight === 340 &&
      migrado.editorCollapsed &&
      migrado.consoleCollapsed &&
      !migrado.canvasCollapsed
    );
  })(),
);
check(
  "toggle de colapso idempotente",
  JSON.stringify(alternarColapso(alternarColapso(layoutInicial(), "editorCollapsed"), "editorCollapsed")) ===
    JSON.stringify(layoutInicial()),
);
check(
  "reset devuelve los defaults",
  resetEditorWidth() === EDITOR_DEFAULT_WIDTH && resetConsoleHeight() === CONSOLE_DEFAULT_HEIGHT,
);
check(
  "la altura colapsada cubre la cabecera de la consola",
  CONSOLE_COLLAPSED_HEIGHT > 36,
);
check(
  "la consola colapsada se puede reabrir",
  (() => {
    useContainerlabLayoutStore.getState().setConsoleCollapsed(true);
    const colapsada = useContainerlabLayoutStore.getState().consoleCollapsed;
    useContainerlabLayoutStore.getState().setConsoleCollapsed(false);
    return colapsada && !useContainerlabLayoutStore.getState().consoleCollapsed;
  })(),
);

const layoutAntesDeCerrar = JSON.stringify({
  editorWidth: useContainerlabLayoutStore.getState().editorWidth,
  consoleHeight: useContainerlabLayoutStore.getState().consoleHeight,
  editorCollapsed: useContainerlabLayoutStore.getState().editorCollapsed,
  canvasCollapsed: useContainerlabLayoutStore.getState().canvasCollapsed,
  consoleCollapsed: useContainerlabLayoutStore.getState().consoleCollapsed,
});
void useContainerlabStore.getState().closeLab();
const layoutDespuesDeCerrar = JSON.stringify({
  editorWidth: useContainerlabLayoutStore.getState().editorWidth,
  consoleHeight: useContainerlabLayoutStore.getState().consoleHeight,
  editorCollapsed: useContainerlabLayoutStore.getState().editorCollapsed,
  canvasCollapsed: useContainerlabLayoutStore.getState().canvasCollapsed,
  consoleCollapsed: useContainerlabLayoutStore.getState().consoleCollapsed,
});
check("closeLab no altera el layout persistido", layoutAntesDeCerrar === layoutDespuesDeCerrar);

section("plantillas del diálogo Laboratorios");

const analisisPlantillas = new Map(
  PLANTILLAS.map((plantilla) => [plantilla.id, parseTopology(plantilla.yaml)] as const),
);
check(
  "las seis plantillas están disponibles",
  PLANTILLAS.length === 6,
  PLANTILLAS.map((plantilla) => plantilla.id).join(","),
);
for (const plantilla of PLANTILLAS) {
  const analizada = analisisPlantillas.get(plantilla.id);
  check(
    `plantilla ${plantilla.id}: sin errores de parseo`,
    analizada !== undefined && analizada.issues.every((issue) => issue.severity !== "error"),
    JSON.stringify(analizada?.issues),
  );
  check(
    `plantilla ${plantilla.id}: endpoints parseados con interfaz`,
    analizada !== undefined &&
      analizada.links.every((enlace) =>
        enlace.endpoints.every(
          (endpoint) => typeof endpoint.iface === "string" && endpoint.iface.length > 0,
        ),
      ),
    JSON.stringify(analizada?.links.map((enlace) => enlace.endpoints)),
  );
  // Guardián extra para la forma en bloque; la garantía real es el error de parseTopology,
  // que también cubre la forma en flujo `endpoints: [{ node: ... }]`.
  check(
    `plantilla ${plantilla.id}: endpoints sin mapas en el YAML crudo`,
    !/endpoints:\s*\n\s*-\s+node:/.test(plantilla.yaml),
  );
}
const plantillaBlank = analisisPlantillas.get("blank");
const plantillaFrr = analisisPlantillas.get("frr-pair");
const plantillaLinux = analisisPlantillas.get("linux-pair");
const plantillaSpine = analisisPlantillas.get("spine-leaf");
const plantillaCisco = analisisPlantillas.get("cisco-iol-pc");
const plantillaMikrotik = analisisPlantillas.get("mikrotik-pc");
check(
  "blank: sin nodos ni enlaces",
  plantillaBlank !== undefined && plantillaBlank.nodes.length === 0 && plantillaBlank.links.length === 0,
);
check(
  "frr-pair: 2 nodos y 1 enlace",
  plantillaFrr !== undefined && plantillaFrr.nodes.length === 2 && plantillaFrr.links.length === 1,
);
check(
  "frr-pair: enlace r1:eth1 — r2:eth1",
  plantillaFrr !== undefined &&
    plantillaFrr.links[0]?.endpoints.map((e) => `${e.node}:${e.iface}`).join(",") === "r1:eth1,r2:eth1",
);
check(
  "linux-pair: 2 nodos y 1 enlace",
  plantillaLinux !== undefined && plantillaLinux.nodes.length === 2 && plantillaLinux.links.length === 1,
);
check(
  "spine-leaf: 5 nodos y 6 enlaces",
  plantillaSpine !== undefined && plantillaSpine.nodes.length === 5 && plantillaSpine.links.length === 6,
);
check(
  "cisco-iol-pc: 2 nodos y r1 con kind cisco_iol",
  plantillaCisco !== undefined &&
    plantillaCisco.nodes.length === 2 &&
    plantillaCisco.nodes.some((nodo) => nodo.id === "r1" && nodo.kind === "cisco_iol"),
);
check(
  "mikrotik-pc: 2 nodos y r1 con kind mikrotik_chr",
  plantillaMikrotik !== undefined &&
    plantillaMikrotik.nodes.length === 2 &&
    plantillaMikrotik.nodes.some((nodo) => nodo.id === "r1" && nodo.kind === "mikrotik_chr"),
);
check(
  "cisco-iol-pc: enlace r1:Ethernet0/1 — pc1:eth1",
  plantillaCisco !== undefined &&
    plantillaCisco.links[0]?.endpoints.map((e) => `${e.node}:${e.iface}`).join(",") ===
      "r1:Ethernet0/1,pc1:eth1",
);
check(
  "mikrotik-pc: enlace r1:ether2 — pc1:eth1",
  plantillaMikrotik !== undefined &&
    plantillaMikrotik.links[0]?.endpoints.map((e) => `${e.node}:${e.iface}`).join(",") ===
      "r1:ether2,pc1:eth1",
);
check(
  "mikrotik-pc: nunca usa ether1 (puerto de management)",
  plantillaMikrotik !== undefined &&
    plantillaMikrotik.links.every((enlace) =>
      enlace.endpoints.every((endpoint) => endpoint.iface !== "ether1"),
    ),
);

console.log(
  `\n${failures === 0 ? "PASS" : "FAIL"} · ${total - failures}/${total} checks en verde`,
);
process.exit(failures === 0 ? 0 : 1);

import { parseTopology } from "../src/component/containerlab/topology";
import {
  construirSugerencias,
  debeAutoAbrir,
  type ContextoSugerencias,
} from "../src/component/containerlab/yamlSugerencias";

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

const topologia = parseTopology(`name: clos
prefix: lab
topology:
  defaults:
    kind: linux
  kinds:
    frr:
      image: frrouting/frr:v10
  groups:
    core:
      kind: frr
  nodes:
    r1:
      kind: frr
      group: core
    r2:
      kind: nokia_srlinux
    h1:
      kind: linux
  links:
    - endpoints: ["r1:eth1", "r2:e1-1"]
`);

const contexto: ContextoSugerencias = {
  kinds: [
    { name: "frr", defaultImage: "frrouting/frr:v10" },
    { name: "linux", defaultImage: "alpine:3" },
    { name: "nokia_srlinux", defaultImage: "ghcr.io/nokia/srlinux:latest" },
  ],
  images: ["alpine:3", "busybox:latest", "frrouting/frr:v10"],
  topology: topologia,
};

function sug(yaml: string, contextoUsado: ContextoSugerencias = contexto, cursor = yaml.length) {
  return construirSugerencias(yaml, cursor, contextoUsado);
}

function etiquetas(yaml: string, contextoUsado: ContextoSugerencias = contexto): string[] {
  return sug(yaml, contextoUsado).map((s) => s.label);
}

section("claves por contexto");

check("raíz sugiere name", etiquetas("na").includes("name"), etiquetas("na").join(","));
check("raíz sugiere topology", etiquetas("topol").includes("topology"));
check("topology sugiere nodes", etiquetas("topology:\n  nod").includes("nodes"));
check("topology sugiere links", etiquetas("topology:\n  lin").includes("links"));
check("topology sugiere groups", etiquetas("topology:\n  grou").includes("groups"));
check("nodo sugiere kind", etiquetas("topology:\n  nodes:\n    r1:\n      ki").includes("kind"));
check("nodo sugiere image", etiquetas("topology:\n  nodes:\n    r1:\n      im").includes("image"));
check("nodo sugiere group", etiquetas("topology:\n  nodes:\n    r1:\n      gro").includes("group"));
check("nodo sugiere mgmt-ipv4", etiquetas("topology:\n  nodes:\n    r1:\n      mgmt-ip").includes("mgmt-ipv4"));
check("defaults sugiere image", etiquetas("topology:\n  defaults:\n    im").includes("image"));
check("group sugiere kind", etiquetas("topology:\n  groups:\n    core:\n      ki").includes("kind"));
check(
  "labels sugiere graph-posX",
  etiquetas("topology:\n  nodes:\n    r1:\n      labels:\n        graph").includes("graph-posX"),
);
check("nodes sugiere nombres existentes", etiquetas("topology:\n  nodes:\n    r").includes("r1"));
check(
  "nodo con valor vacío sugiere claves de nodo",
  etiquetas("topology:\n  nodes:\n    leaf1:").includes("kind"),
  etiquetas("topology:\n  nodes:\n    leaf1:").join(","),
);
check(
  "enlace prioriza claves sobre valores",
  sug("topology:\n  links:\n    - e")[0]?.type === "key",
  JSON.stringify(sug("topology:\n  links:\n    - e")),
);

section("valores del catálogo");

check("kind usa ids del catálogo", etiquetas("topology:\n  nodes:\n    r1:\n      kind: fr").includes("frr"));
check("kind incluye fallback base", etiquetas("topology:\n  nodes:\n    r1:\n      kind: vy").includes("vyos"));
check("image usa imágenes", etiquetas("topology:\n  nodes:\n    r1:\n      image: al").includes("alpine:3"));
check(
  "image usa defaultImage de kinds",
  etiquetas("topology:\n  nodes:\n    r1:\n      image: ghc").includes("ghcr.io/nokia/srlinux:latest"),
);
check("group usa grupos de la topología", etiquetas("topology:\n  nodes:\n    r1:\n      group: cor").includes("core"));
check(
  "type de enlace usa veth/macvlan/bridge",
  etiquetas("topology:\n  links:\n    - type: v").includes("veth"),
);
check(
  "host-interface usa eth0/eth1",
  etiquetas("topology:\n  links:\n    - host-interface: et").includes("eth0"),
);

section("endpoints");

check(
  "endpoints sugiere nodo:iface",
  etiquetas('topology:\n  links:\n    - endpoints: ["r').includes("r1:eth2"),
  etiquetas('topology:\n  links:\n    - endpoints: ["r').join(","),
);
check(
  "endpoint respeta kind srlinux (e1-N)",
  etiquetas('topology:\n  links:\n    - endpoints: ["r2:').includes("r2:e1-2"),
  etiquetas('topology:\n  links:\n    - endpoints: ["r2:').join(","),
);
check(
  "prefijo de endpoint filtra",
  etiquetas('topology:\n  links:\n    - endpoints: ["h1:e').every((s) => s.startsWith("h1:")),
);

section("prefijo, reemplazo y límites");

const conPrefijo = "topology:\n  nodes:\n    r1:\n      ki";
const resultadosPrefijo = sug(conPrefijo);
check(
  "replaceStart/End cubren solo el token",
  resultadosPrefijo.every(
    (s) =>
      s.replaceEnd === conPrefijo.length &&
      conPrefijo.slice(s.replaceStart, s.replaceEnd) === "ki",
  ),
  JSON.stringify(resultadosPrefijo[0]),
);
check("insertText termina en dos puntos", resultadosPrefijo[0]?.insertText === "kind:");
check(
  "prefijo desconocido no sugiere",
  sug("topology:\n  nodes:\n    r1:\n      zzzz").length === 0,
);
check(
  "límite de 12 sugerencias",
  sug(
    "topology:\n  nodes:\n    r1:\n      image: ",
    {
      ...contexto,
      images: Array.from({ length: 30 }, (_, i) => `repo/imagen-${String(i).padStart(2, "0")}`),
    },
  ).length === 12,
);
check(
  "sin duplicados",
  (() => {
    const lista = sug("topology:\n  nodes:\n    r1:\n      image: ", {
      ...contexto,
      images: ["alpine:3", "alpine:3"],
    });
    return new Set(lista.map((s) => s.label)).size === lista.length;
  })(),
);

section("ignora comentarios, vacío y comillas");

check("línea de comentario", sug("# kind: frr").length === 0);
check(
  "línea vacía sugiere claves del contexto",
  sug("topology:\n  nodes:\n    r1:\n      ").some((s) => s.label === "kind"),
);
check("documento vacío sugiere claves raíz", etiquetas("").includes("name"));
check("valor entre comillas", sug('topology:\n  nodes:\n    r1:\n      kind: "fr').length === 0);
check(
  "comentario después del token",
  sug("topology:\n  nodes:\n    r1:\n      kind: fr # comentario").length === 0,
);
check(
  "cursor fuera de rango se normaliza",
  construirSugerencias("na", 9999, contexto).length === 1,
);
check("contexto sin catálogo sigue sugiriendo claves", etiquetas("na", { ...contexto, kinds: [], images: [] }).includes("name"));

section("auto-apertura del popover");

check(
  "línea vacía sugiere, pero no auto-abre",
  (() => {
    const lista = sug("topology:\n  nodes:\n    r1:\n      ");
    return lista.length > 0 && !debeAutoAbrir(lista);
  })(),
);
check(
  "valor vacío tras kind: no auto-abre",
  (() => {
    const lista = sug("topology:\n  nodes:\n    r1:\n      kind: ");
    return lista.length > 0 && !debeAutoAbrir(lista);
  })(),
);
check(
  "token con prefijo sí auto-abre",
  debeAutoAbrir(sug("topology:\n  nodes:\n    r1:\n      ki")),
);
check("Ctrl+Espacio abre aunque no haya sugerencias", debeAutoAbrir([], true));

console.log(`\n${failures === 0 ? "PASS" : "FAIL"} · ${total - failures}/${total} checks en verde`);
process.exit(failures === 0 ? 0 : 1);

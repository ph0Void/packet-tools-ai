import {
  agregarEnlace,
  agregarNodo,
  EdicionError,
  eliminarEnlace,
  eliminarNodo,
  type CodigoErrorEdicion,
} from "../src/component/containerlab/edicion";
import { parseTopology } from "../src/component/containerlab/topology";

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

function esperarCodigo(
  nombre: string,
  accion: () => unknown,
  codigo: CodigoErrorEdicion,
): void {
  let error: unknown;
  try {
    accion();
  } catch (fallo) {
    error = fallo;
  }
  check(
    nombre,
    error instanceof EdicionError && error.code === codigo,
    error instanceof Error ? `${error.name}: ${error.message}` : String(error),
  );
}

const BASE = [
  "# laboratorio de prueba",
  "name: demo",
  "topology:",
  "  nodes:",
  "    r1:",
  "      kind: frr",
  "    h1:",
  "      kind: linux",
  "    sw1:",
  "      kind: bridge",
  "  links:",
  '    - ":eth1"',
  '    - endpoints: ["r1:eth1", "h1:eth1"]',
  '    - endpoints: ["h1:eth2", "sw1:eth1"]',
].join("\n");

const SIN_ENLACES = [
  "# sin enlaces",
  "name: demo",
  "topology:",
  "  nodes:",
  "    r1:",
  "      kind: frr",
  "    h1:",
  "      kind: linux",
].join("\n");

section("agregarNodo");
{
  const resultado = agregarNodo(BASE, {
    name: "sw2",
    kind: "bridge",
    image: "ghcr.io/srl-labs/alpine:latest",
  });
  const topologia = parseTopology(resultado.yaml);
  check("nodo creado", topologia.nodes.length === 4);
  check(
    "kind e imagen",
    topologia.nodes[3]?.kind === "bridge" &&
      topologia.nodes[3]?.image === "ghcr.io/srl-labs/alpine:latest",
  );
  check("nodo devuelto", resultado.nodo.name === "sw2" && resultado.nodo.kind === "bridge");
  check("comentario preservado", resultado.yaml.startsWith("# laboratorio de prueba"));

  const conPosiciones = agregarNodo(
    [
      "name: demo",
      "topology:",
      "  nodes:",
      "    r1:",
      "      kind: frr",
      "      labels:",
      '        graph-posX: "100"',
      '        graph-posY: "200"',
    ].join("\n"),
    { name: "r2", kind: "frr" },
  ).nodo;
  check(
    "posición tras la última existente",
    conPosiciones.position.x === 380 && conPosiciones.position.y === 200,
    JSON.stringify(conPosiciones.position),
  );

  esperarCodigo("nombre inválido", () => agregarNodo(BASE, { name: "r1!", kind: "frr" }), "NOMBRE_INVALIDO");
  esperarCodigo("nombre duplicado", () => agregarNodo(BASE, { name: "r1", kind: "frr" }), "NODO_DUPLICADO");
  esperarCodigo("kind vacío", () => agregarNodo(BASE, { name: "r3", kind: "  " }), "KIND_REQUERIDO");

  const sinEstructura = agregarNodo("# sin topología\nname: demo\n", {
    name: "r1",
    kind: "frr",
  });
  check("crea topology/nodes si faltan", parseTopology(sinEstructura.yaml).nodes.length === 1);
}

section("agregarEnlace · interfaces y paralelos");
{
  const primero = agregarEnlace(SIN_ENLACES, { from: "r1:eth1", to: "h1:eth1" });
  const segundo = agregarEnlace(primero.yaml, { from: "r1:eth2", to: "h1:eth2" });
  check("LAG/bond permitido", parseTopology(segundo.yaml).links.length === 2);
  check("índice 1-based", segundo.enlace.index === 2);
  check("comentario preservado", segundo.yaml.startsWith("# sin enlaces"));

  esperarCodigo(
    "duplicado exacto",
    () => agregarEnlace(segundo.yaml, { from: "h1:eth1", to: "r1:eth1" }),
    "ENLACE_DUPLICADO",
  );
  esperarCodigo(
    "interfaz ya usada",
    () => agregarEnlace(segundo.yaml, { from: "r1:eth2", to: "h1:eth3" }),
    "INTERFAZ_EN_USO",
  );
  esperarCodigo(
    "interfaz inválida",
    () => agregarEnlace(SIN_ENLACES, { from: "r1:eth 1", to: "h1:eth1" }),
    "INTERFAZ_INVALIDA",
  );
  esperarCodigo(
    "mismo nodo",
    () => agregarEnlace(SIN_ENLACES, { from: "r1", to: "r1" }),
    "MISMO_NODO",
  );
  esperarCodigo(
    "nodo inexistente",
    () => agregarEnlace(SIN_ENLACES, { from: "r1", to: "nope" }),
    "NODO_INEXISTENTE",
  );

  const sinLinks = "# vacío\nname: demo\ntopology:\n  nodes:\n    a:\n      kind: linux\n    b:\n      kind: linux\n";
  const creado = agregarEnlace(sinLinks, { from: "a", to: "b" });
  check("crea topology/links si faltan", parseTopology(creado.yaml).links.length === 1);
}

section("agregarEnlace · interfaz automática");
{
  const resultado = agregarEnlace(SIN_ENLACES, { from: "r1", to: "h1" });
  check(
    "endpoints objeto sin interfaz inventada",
    JSON.stringify(resultado.enlace.endpoints) ===
      JSON.stringify([{ node: "r1" }, { node: "h1" }]),
    JSON.stringify(resultado.enlace.endpoints),
  );
  check("no escribe ethN", !resultado.yaml.includes("eth1"));
  check("topología resultante", parseTopology(resultado.yaml).links.length === 1);
}

section("eliminarNodo · índice absoluto del YAML");
{
  const sinNodo = eliminarNodo(BASE, "r1");
  const topologia = parseTopology(sinNodo);
  check("nodo eliminado", topologia.nodes.length === 2 && !topologia.nodes.some((n) => n.id === "r1"));
  check(
    "solo queda el enlace no relacionado",
    topologia.links.length === 1 &&
      topologia.links[0]?.endpoints.some((e) => e.node === "sw1") === true,
    JSON.stringify(topologia.links),
  );
  check("ningún enlace cuelga del nodo borrado", !sinNodo.includes('"r1:eth1"'));
  check("enlace malformado previo conservado", sinNodo.includes('":eth1"'));
  check("comentario preservado", sinNodo.startsWith("# laboratorio de prueba"));
  esperarCodigo("nodo inexistente", () => eliminarNodo(BASE, "nope"), "NODO_INEXISTENTE");
  esperarCodigo(
    "último nodo protegido",
    () =>
      eliminarNodo(
        "name: demo\ntopology:\n  nodes:\n    r1:\n      kind: frr\n",
        "r1",
      ),
    "ULTIMO_NODO",
  );
}

section("eliminarEnlace");
{
  const sinEnlace = parseTopology(eliminarEnlace(BASE, 2));
  check("enlace por índice 1-based eliminado", sinEnlace.links.length === 1);
  check(
    "se conserva el enlace malformado y el de sw1",
    eliminarEnlace(BASE, 2).includes('":eth1"') && sinEnlace.links[0]?.endpoints.some((e) => e.node === "sw1") === true,
  );
  check("nodos intactos", sinEnlace.nodes.length === 3);
  esperarCodigo("índice 0", () => eliminarEnlace(BASE, 0), "INDICE_INVALIDO");
  esperarCodigo("índice fuera de rango", () => eliminarEnlace(BASE, 20), "ENLACE_INEXISTENTE");
}

console.log(
  `\n${failures === 0 ? "PASS" : "FAIL"} · ${total - failures}/${total} checks en verde`,
);
if (failures > 0) process.exitCode = 1;

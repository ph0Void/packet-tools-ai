import {
  admiteComandosManual,
  descartarSeleccionColgante,
  equiposSeleccionados,
  MAX_EQUIPOS_JOB,
  restriccionesManual,
  validarEquiposJob,
  type EquipoJob,
} from "../src/component/jobs/validacionEquipos";

let failures = 0;
let total = 0;

function check(name: string, condition: boolean, detail?: string): void {
  total += 1;
  if (condition) {
    console.log(`  ok   ${name}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${name}${detail ? ` -> ${detail}` : ""}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function equipo(
  id: string,
  typeDevice: string,
  protocol: string,
  name = id,
): EquipoJob {
  return { id, name, typeDevice, protocol };
}

const cisco1 = equipo("sw1", "CISCO", "SSH", "Core SW1");
const cisco2 = equipo("sw2", "CISCO", "TELNET", "Acceso SW2");
const huawei = equipo("hw1", "HUAWEI", "SSH", "Huawei HW1");
const packetTracer = equipo("pt1", "PACKET_TRACER", "SIMULATION", "PT-1");
const gns3 = equipo("gns1", "GNS3", "SIMULATION", "GNS3-1");
const ciscoSimulado = equipo("sim1", "CISCO", "SIMULATION", "Cisco simulado");

function motivo(
  actionType: "STANDARD" | "INTELLIGENT",
  equipos: EquipoJob[],
  seleccion: string[],
): string {
  const resultado = validarEquiposJob({ actionType, equipos, seleccion });
  return resultado.ok ? "ok" : resultado.motivo;
}

function idsValidos(
  actionType: "STANDARD" | "INTELLIGENT",
  equipos: EquipoJob[],
  seleccion: string[],
): string {
  const resultado = validarEquiposJob({ actionType, equipos, seleccion });
  return resultado.ok ? resultado.ids.join("|") : `!${resultado.motivo}`;
}

section("validarEquiposJob · manual (STANDARD)");

check(
  "misma marca: OK",
  motivo("STANDARD", [cisco1, cisco2, huawei], ["sw1", "sw2"]) === "ok",
  motivo("STANDARD", [cisco1, cisco2, huawei], ["sw1", "sw2"]),
);
check(
  "marca mixta: bloqueada",
  motivo("STANDARD", [cisco1, cisco2, huawei], ["sw1", "hw1"]) ===
    "marcaMixta",
  motivo("STANDARD", [cisco1, cisco2, huawei], ["sw1", "hw1"]),
);
check(
  "Packet Tracer no se agrupa con Cisco: marca mixta",
  motivo("STANDARD", [cisco1, packetTracer], ["sw1", "pt1"]) === "marcaMixta",
  motivo("STANDARD", [cisco1, packetTracer], ["sw1", "pt1"]),
);
check(
  "GNS3 en manual: tipo no soportado",
  motivo("STANDARD", [gns3], ["gns1"]) === "tipoNoSoportado",
  motivo("STANDARD", [gns3], ["gns1"]),
);
check(
  "SIMULATION con tipo no soportado: tipo no soportado",
  motivo("STANDARD", [ciscoSimulado], ["sim1"]) === "tipoNoSoportado",
  motivo("STANDARD", [ciscoSimulado], ["sim1"]),
);
check(
  "0 equipos en manual: bloqueado",
  motivo("STANDARD", [cisco1], []) === "sinEquipos",
  motivo("STANDARD", [cisco1], []),
);
check(
  "Packet Tracer solo en manual: OK",
  motivo("STANDARD", [packetTracer], ["pt1"]) === "ok",
);

section("validarEquiposJob · agéntico (INTELLIGENT)");

check(
  "marca mixta: OK",
  motivo("INTELLIGENT", [cisco1, huawei, gns3], ["sw1", "hw1", "gns1"]) ===
    "ok",
  motivo("INTELLIGENT", [cisco1, huawei, gns3], ["sw1", "hw1", "gns1"]),
);
check(
  "0 equipos: OK (el agente elige el destino)",
  motivo("INTELLIGENT", [cisco1], []) === "ok",
);
check(
  "GNS3: OK",
  motivo("INTELLIGENT", [gns3], ["gns1"]) === "ok",
);

section("tope y duplicados");

check("el tope es 20 como en el backend", MAX_EQUIPOS_JOB === 20);

const veinte = Array.from({ length: MAX_EQUIPOS_JOB }, (_, index) =>
  equipo(`e${index}`, "CISCO", "SSH"),
);
check(
  "20 equipos: OK",
  motivo("STANDARD", veinte, veinte.map((item) => item.id)) === "ok",
);
check(
  "21 equipos: demasiados (también en agéntico)",
  motivo("INTELLIGENT", [
    ...veinte,
    equipo("e20", "CISCO", "SSH"),
  ], [...veinte, equipo("e20", "CISCO", "SSH")].map((item) => item.id)) ===
    "demasiados",
);
check(
  "id repetido: duplicado",
  motivo("INTELLIGENT", [cisco1], ["sw1", "sw1"]) === "duplicado",
  motivo("INTELLIGENT", [cisco1], ["sw1", "sw1"]),
);

section("selección colgante (ids que ya no existen)");

check(
  "descarta los ids desconocidos",
  descartarSeleccionColgante([cisco1], ["sw1", "borrado"]).join("|") === "sw1",
  descartarSeleccionColgante([cisco1], ["sw1", "borrado"]).join("|"),
);
check(
  "un id colgante en manual no cuenta para el tope ni para la marca",
  motivo("STANDARD", [cisco1, huawei], ["sw1", "borrado"]) === "ok",
  motivo("STANDARD", [cisco1, huawei], ["sw1", "borrado"]),
);
check(
  "solo ids colgantes en manual: sin equipos",
  motivo("STANDARD", [cisco1], ["borrado"]) === "sinEquipos",
  motivo("STANDARD", [cisco1], ["borrado"]),
);
check(
  "id colgante en agéntico: OK",
  motivo("INTELLIGENT", [cisco1], ["borrado"]) === "ok",
);
check(
  "el payload solo lleva ids existentes (manual)",
  idsValidos("STANDARD", [cisco1, huawei], ["sw1", "borrado"]) === "sw1",
  idsValidos("STANDARD", [cisco1, huawei], ["sw1", "borrado"]),
);
check(
  "el payload conserva el orden y descarta los colgantes (agéntico)",
  idsValidos("INTELLIGENT", [cisco1, cisco2, huawei], [
    "hw1",
    "borrado",
    "sw1",
  ]) === "hw1|sw1",
  idsValidos("INTELLIGENT", [cisco1, cisco2, huawei], [
    "hw1",
    "borrado",
    "sw1",
  ]),
);
check(
  "solo ids colgantes en agéntico: el payload va vacío",
  idsValidos("INTELLIGENT", [cisco1], ["borrado"]) === "",
  idsValidos("INTELLIGENT", [cisco1], ["borrado"]),
);
check(
  "equiposSeleccionados mantiene el orden y no repite",
  equiposSeleccionados([cisco1, huawei], ["hw1", "sw1", "hw1"])
    .map((item) => item.id)
    .join("|") === "hw1|sw1",
  equiposSeleccionados([cisco1, huawei], ["hw1", "sw1", "hw1"])
    .map((item) => item.id)
    .join("|"),
);

section("restriccionesManual (lo que bloquea y oculta el selector)");

const restriccionVacia = restriccionesManual([cisco1, huawei, gns3], []);
check(
  "sin selección no hay marca permitida ni bloqueos",
  restriccionVacia.marcaPermitida === null &&
    restriccionVacia.marcasBloqueadas.length === 0,
);
check(
  "GNS3 se oculta en manual",
  restriccionVacia.tiposOcultos.includes("GNS3"),
  restriccionVacia.tiposOcultos.join("|"),
);
check(
  "Cisco y Huawei sí se ofrecen en manual",
  !restriccionVacia.tiposOcultos.includes("CISCO") &&
    !restriccionVacia.tiposOcultos.includes("HUAWEI"),
);

const restriccionCisco = restriccionesManual([cisco1, huawei, gns3], ["sw1"]);
check(
  "la primera marca elegida manda",
  restriccionCisco.marcaPermitida === "CISCO",
  String(restriccionCisco.marcaPermitida),
);
check(
  "las demás marcas quedan bloqueadas",
  restriccionCisco.marcasBloqueadas.includes("HUAWEI"),
  restriccionCisco.marcasBloqueadas.join("|"),
);
check(
  "la marca permitida no se bloquea a sí misma",
  !restriccionCisco.marcasBloqueadas.includes("CISCO"),
);

section("admiteComandosManual (espejo de motivoDispositivoNoSoportado)");

check("SSH", admiteComandosManual(cisco1));
check("TELNET", admiteComandosManual(cisco2));
check(
  "SERIAL",
  admiteComandosManual(equipo("ser1", "GENERIC", "SERIAL")),
);
check("SIMULATION + PACKET_TRACER", admiteComandosManual(packetTracer));
check("SIMULATION + GNS3 NO", !admiteComandosManual(gns3));
check("SIMULATION + otro tipo NO", !admiteComandosManual(ciscoSimulado));

console.log(
  `\n${failures === 0 ? "PASS" : "FAIL"} · ${total - failures}/${total} checks en verde`,
);
process.exit(failures === 0 ? 0 : 1);

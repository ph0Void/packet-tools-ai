import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  ApprovalRequest,
  ChatMessageRecord,
} from "../src/hooks/useCiscoChat";
import {
  claveToastAprobaciones,
  numeroAprobaciones,
  puedeCambiarModoAutonomo,
  resolverModoAutonomo,
  urlModoAutonomo,
} from "../src/component/chat/modoAutonomo";
import chatEs from "../src/i18n/messages/es/chat";
import chatEn from "../src/i18n/messages/en/chat";
import {
  RESPUESTA_PROPIA_PLAN,
  idRespuestaPlan,
  referenciaTurnoVivo,
  respondidasPorTarjetaPlan,
  type ReferenciaTarjetaPlan,
} from "../src/component/chat/planRespondidas";
import {
  planIncompleto,
  progresoPlan,
} from "../src/component/chat/planProgreso";
import {
  normalizarAprobacionesPendientes,
  resolverAprobacionEnMapa,
} from "../src/service/ApprovalService";
import {
  opcionesCancelacionTurno,
  urlCancelarTurno,
} from "../src/component/chat/cancelacionTurno";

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

function msg(
  id: string,
  role: ChatMessageRecord["role"],
  content: string,
  createdAt: string,
): ChatMessageRecord {
  return { id, role, content, createdAt };
}

const base = "2026-01-01T00:00:00.000Z";
const despues = "2026-01-01T00:01:00.000Z";
const antigua = "2025-12-31T23:59:00.000Z";

section("respondidas por tarjeta (índice + createdAt, nunca global)");

check("sin referencia no hay respondidas", respondidasPorTarjetaPlan([msg("u", "user", "[plan:a] sí", base)], null).size === 0);

check(
  "marcador en primera línea",
  idRespuestaPlan("[plan:custom] mi texto") === "custom" &&
    idRespuestaPlan("texto [plan:a] no cuenta") === null,
);

const tarjetaVieja: ReferenciaTarjetaPlan = { indice: 1, createdAt: base };
const tarjetaNueva: ReferenciaTarjetaPlan = { indice: 3, createdAt: despues };

const hilo = [
  msg("u0", "user", "pregunta", antigua),
  msg("a0", "assistant", "tarjeta vieja", base),
  msg("u1", "user", "[plan:a] respuesta vieja", despues),
  msg("a1", "assistant", "tarjeta nueva", despues),
  msg("u2", "user", "[plan:a] respuesta nueva", "2026-01-01T00:02:00.000Z"),
];

const viejas = respondidasPorTarjetaPlan(hilo, tarjetaVieja);
const nuevas = respondidasPorTarjetaPlan(hilo, tarjetaNueva);
check("la tarjeta vieja ve su respuesta", viejas.has("a"), [...viejas].join(","));
check("la tarjeta nueva ve la suya", nuevas.has("a"), [...nuevas].join(","));
check(
  "la tarjeta nueva ignora la respuesta anterior con el mismo id",
  respondidasPorTarjetaPlan([...hilo.slice(0, 4)], tarjetaNueva).size === 0,
);
check(
  "la tarjeta vieja no ve la respuesta de la nueva",
  !respondidasPorTarjetaPlan(hilo.slice(0, 4), tarjetaVieja).has("custom"),
);
check(
  "índice posterior con fecha anterior no cuenta",
  !respondidasPorTarjetaPlan(
    [msg("a", "assistant", "", despues), msg("u", "user", "[plan:b] vieja", antigua)],
    { indice: 0, createdAt: despues },
  ).has("b"),
);
check(
  "fechas no parseables se resuelven por índice",
  respondidasPorTarjetaPlan(
    [msg("a", "assistant", "", "?"), msg("u", "user", "[plan:c] sí", "?")],
    { indice: 0, createdAt: "?" },
  ).has("c"),
);
check(
  "la respuesta libre usa el id sintético estable",
  RESPUESTA_PROPIA_PLAN === "custom" &&
    respondidasPorTarjetaPlan(
      [msg("a", "assistant", "", base), msg("u", "user", "[plan:custom] texto", despues)],
      { indice: 0, createdAt: base },
    ).has("custom"),
);
check(
  "solo mensajes de usuario cuentan",
  !respondidasPorTarjetaPlan(
    [msg("a", "assistant", "", base), msg("a2", "assistant", "[plan:d] no", despues)],
    { indice: 0, createdAt: base },
  ).has("d"),
);

section("referencia de la tarjeta en vivo");

check(
  "parte del último mensaje de usuario",
  referenciaTurnoVivo(hilo)?.indice === 4,
);
check("sin usuario no hay referencia", referenciaTurnoVivo([]) === null);
check(
  "la tarjeta en vivo no ve respuestas del turno anterior",
  respondidasPorTarjetaPlan(hilo, referenciaTurnoVivo(hilo)).has("a") === false,
);

section("normalización defensiva de GET /approvals (404 no rompe)");

const crudo = {
  success: true,
  message: "ok",
  data: {
    approvals: [
      {
        approvalId: "ap-1",
        toolCallId: "tc-1",
        name: "configure_device",
        toolLabel: "Configuración",
        level: "config",
        commands: ["show ip int brief", 7],
        deviceName: "R1",
        providerId: null,
        summary: "Cambiar OSPF",
        expiresAt: despues,
        risk: "dangerous",
        status: "pending",
        createdAt: base,
      },
      { approvalId: "ap-2" },
    ],
  },
};

const aprobaciones = normalizarAprobacionesPendientes(crudo.data.approvals);
check("ignora forma inválida", normalizarAprobacionesPendientes(null).length === 0);
check("ignora data sin array", normalizarAprobacionesPendientes({ data: {} }).length === 0);
check("una aprobación válida", aprobaciones.length === 1);
check("comandos filtrados", aprobaciones[0]?.commands.length === 1 && aprobaciones[0]?.commands[0] === "show ip int brief");
check("riesgo conservado", aprobaciones[0]?.risk === "dangerous");
check("createdAt opcional", aprobaciones[0]?.createdAt === base);
check("entrada incompleta descartada", !aprobaciones.some((a) => a.approvalId === "ap-2"));
check("estado siempre pending", aprobaciones.every((a) => a.status === "pending"));

section("cancelación del turno desde Stop");

check(
  "ruta exacta del backend",
  urlCancelarTurno("http://localhost:7531", "chat-1") ===
    "http://localhost:7531/api/chats/chat-1/cancel",
);
check(
  "sin base queda relativa (rewrite)",
  urlCancelarTurno("", "chat-1") === "/api/chats/chat-1/cancel",
);
check(
  "barras finales no duplican segmento",
  urlCancelarTurno("http://host///", "chat-1") ===
    "http://host/api/chats/chat-1/cancel",
);
check(
  "id escapado",
  urlCancelarTurno("http://host", "a/b?c=1") ===
    "http://host/api/chats/a%2Fb%3Fc%3D1/cancel",
);
const opciones = opcionesCancelacionTurno();
check("POST", opciones.method === "POST");
check("cookie de sesión", opciones.credentials === "include");
check("sobrevive al abort de la página", opciones.keepalive === true);
check("sin caché", opciones.cache === "no-store");

section("modo autónomo por conversación");

check(
  "chat nuevo usa el modo por defecto",
  resolverModoAutonomo({}, "chat-nuevo", true) === true &&
    resolverModoAutonomo({}, null, true) === true,
);
check(
  "chat existente usa su valor guardado",
  resolverModoAutonomo({ "chat-a": true }, "chat-a", false) === true &&
    resolverModoAutonomo({ "chat-a": false }, "chat-a", true) === false,
);
check(
  "cambiar el default no sobrescribe un chat con valor propio",
  resolverModoAutonomo({ "chat-a": false }, "chat-a", true) === false &&
    resolverModoAutonomo({ "chat-a": false }, "chat-b", true) === true,
);
check(
  "el reintento resuelve el modo vigente, no el de la closure",
  (() => {
    const mapa: Record<string, boolean> = { "chat-a": false };
    const payloadInicial = {
      content: "",
      autonomousMode: resolverModoAutonomo(mapa, "chat-a", false),
    };
    mapa["chat-a"] = true;
    const payloadReintento = {
      content: "",
      autonomousMode: resolverModoAutonomo(mapa, "chat-a", false),
    };
    return payloadInicial.autonomousMode === false &&
      payloadReintento.autonomousMode === true;
  })(),
);
check(
  "USER no puede activar el modo",
  !puedeCambiarModoAutonomo("USER") &&
    !puedeCambiarModoAutonomo(null) &&
    puedeCambiarModoAutonomo("STAFF") &&
    puedeCambiarModoAutonomo("ADMIN"),
);
check(
  "endpoint directo del backend con id escapado",
  urlModoAutonomo("http://host///", "a/b") ===
    "http://host/api/chats/a%2Fb/autonomous",
);
check(
  "approved ausente o inválido no inventa aprobaciones",
  numeroAprobaciones(undefined) === 0 &&
    numeroAprobaciones(-2) === 0 &&
    numeroAprobaciones(2.7) === 2,
);

section("aprobaciones resueltas en ambos mapas");

function aprobacion(
  id: string,
  status: ApprovalRequest["status"] = "pending",
): ApprovalRequest {
  return {
    approvalId: id,
    toolCallId: id,
    name: "configure_device",
    toolLabel: "Configuración",
    level: "config",
    commands: [],
    deviceName: "R1",
    providerId: null,
    summary: "",
    expiresAt: "",
    status,
  };
}

const enVivo = { "tc-1": aprobacion("tc-1"), "tc-2": aprobacion("tc-2") };
const sueltas = { "tc-1": aprobacion("tc-1") };
const resueltasVivas = resolverAprobacionEnMapa(enVivo, "tc-1", "approved");
const resueltasSueltas = resolverAprobacionEnMapa(sueltas, "tc-1", "approved");
check("marca la aprobación en vivo", resueltasVivas["tc-1"]?.status === "approved");
check("marca también la tarjeta suelta", resueltasSueltas["tc-1"]?.status === "approved");
check("no toca las demás", resueltasVivas["tc-2"]?.status === "pending");
check("no muta el mapa original", enVivo["tc-1"]?.status === "pending");
check(
  "id ausente devuelve el mismo objeto",
  resolverAprobacionEnMapa(enVivo, "tc-otro", "approved") === enVivo,
);
check(
  "ya resuelta no se reescribe",
  resolverAprobacionEnMapa(
    { "tc-1": aprobacion("tc-1", "rejected") },
    "tc-1",
    "approved",
  )["tc-1"]?.status === "rejected",
);

section("toast de aprobaciones automáticas");

check(
  "una acción usa el singular",
  claveToastAprobaciones(1) === "one" &&
    chatEs.context.autonomousApprovedOne.includes("se aprobó 1 acción pendiente"),
);
check(
  "varias acciones usan el plural",
  claveToastAprobaciones(3) === "many" &&
    claveToastAprobaciones(2) === "many" &&
    chatEs.context.autonomousApprovedMany.includes(
      "se aprobaron {count} acciones pendientes",
    ),
);
check(
  "cero también usa el plural",
  claveToastAprobaciones(0) === "many",
);
check(
  "inglés distingue singular y plural",
  chatEn.context.autonomousApprovedOne.includes("approved 1 pending action") &&
    chatEn.context.autonomousApprovedMany.includes(
      "approved {count} pending actions",
    ),
);
check(
  "clave anterior conservada por compatibilidad",
  chatEs.context.autonomousApproved === chatEs.context.autonomousApprovedMany,
);

section("respuesta libre del plan: marcador [plan:custom]");

check("el id sintético es custom", RESPUESTA_PROPIA_PLAN === "custom");
check(
  "el marcador de la respuesta libre se reconoce",
  idRespuestaPlan("[plan:custom] ajusta el MTU") === "custom",
);
check(
  "un texto sin marcador no responde la tarjeta",
  idRespuestaPlan("ajusta el MTU") === null &&
    respondidasPorTarjetaPlan(
      [msg("a", "assistant", "", base), msg("u", "user", "ajusta el MTU", despues)],
      { indice: 0, createdAt: base },
    ).size === 0,
);
check(
  "[plan:custom] cierra solo su tarjeta",
  respondidasPorTarjetaPlan(
    [msg("a", "assistant", "", base), msg("u", "user", "[plan:custom] texto", despues)],
    { indice: 0, createdAt: base },
  ).has("custom") &&
    respondidasPorTarjetaPlan(
      [msg("a", "assistant", "", base), msg("u", "user", "[plan:custom] texto", despues)],
      tarjetaNueva,
    ).size === 0,
);
check(
  "la tarjeta ofrece etiqueta, pista y placeholder en ambos idiomas",
  chatEs.plan.customLabel.includes("Escribe tu propia respuesta") &&
    chatEs.plan.customHint.includes("continúa el plan") &&
    chatEn.plan.customLabel.includes("Write your own answer") &&
    chatEn.plan.customHint.includes("continues the plan") &&
    chatEs.plan.customPlaceholder.length > 0 &&
    chatEn.plan.customPlaceholder.length > 0,
);

function rutaFuente(relativa: string): string {
  let directorio = process.cwd();
  for (;;) {
    const candidata = resolve(directorio, relativa);
    if (existsSync(candidata)) return candidata;
    const padre = resolve(directorio, "..");
    if (padre === directorio) return candidata;
    directorio = padre;
  }
}

function leerFuente(relativa: string): string {
  const ruta = rutaFuente(relativa);
  if (!existsSync(ruta)) throw new Error(`Fuente requerida no encontrada: ${ruta}`);
  return readFileSync(ruta, "utf8");
}

const fuenteContexto = leerFuente("src/context/ChatContext.tsx");
const fuenteOpciones = leerFuente("src/component/chat/items/PlanOpciones.tsx");
const fuenteEnvoltorio = leerFuente("src/component/chat/ChatPrincipalWraper.tsx");
const fuenteTodos = leerFuente("src/component/chat/items/PlanTodos.tsx");

check(
  "el chat envía la elección con [plan:<id>]",
  fuenteContexto.includes("[plan:${opcionId}] ${titulo}"),
);
check(
  "la tarjeta espera el resultado y usa el id sintético",
  fuenteOpciones.includes("await onEscribirPropia(texto)") &&
    fuenteEnvoltorio.includes("elegirOpcionPlan(RESPUESTA_PROPIA_PLAN, texto)"),
);
check(
  "si el envío falla conserva el texto y muestra el aviso",
  fuenteOpciones.includes("if (enviado) {") &&
    fuenteOpciones.includes("setErrorEnvio(true)") &&
    chatEs.plan.customSendError.includes("No se pudo enviar") &&
    chatEn.plan.customSendError.includes("Could not send"),
);
check(
  "la tarjeta persistida se bloquea durante el turno",
  /respondidas=\{respondidas\}\s+disabled=\{showStreaming\}/.test(fuenteEnvoltorio),
);
check(
  "solo retira la tarjeta cuando el envío terminó bien",
  /if \(resultado\.enviado\) setOpcionesPlan\(null\)/.test(fuenteContexto) &&
    /isStreaming\) return false/.test(fuenteContexto),
);

section("toast de aprobaciones automáticas: verde en singular y plural");

const inicio = fuenteContexto.indexOf("claveToastAprobaciones(resultado.approved)");
const bloque = inicio >= 0 ? fuenteContexto.slice(inicio, inicio + 700) : "";
check(
  "singular y plural comparten toast.success (verde)",
  bloque.includes("toast.success(") &&
    bloque.includes("autonomousApprovedOne") &&
    bloque.includes("autonomousApprovedMany"),
);
check(
  "ninguna rama usa un tono de error o aviso",
  !/toast\.(error|warning|info)\(/.test(bloque),
);

section("plan incompleto: solo cuando ya no hay streaming");

const completos = [
  { id: "1", content: "uno", status: "completed" as const },
  { id: "2", content: "dos", status: "completed" as const },
];
const enCurso = [completos[0], { id: "2", content: "dos", status: "in_progress" as const }];

check("un plan vacío no está incompleto", !planIncompleto([]));
check("todo completo no está incompleto", !planIncompleto(completos));
check("un paso en curso marca el plan incompleto", planIncompleto(enCurso));
check("durante el streaming no se marca incompleto", !planIncompleto(enCurso, true));
check("el progreso refleja los pasos completos", progresoPlan(enCurso) === 50 && progresoPlan([]) === 0);
check(
  "la barra avisa mientras falten pasos, incluso en streaming",
  /sinCompletar \? "bg-warning" : "bg-success"/.test(fuenteTodos),
);
check(
  "la etiqueta de plan incompleto existe en ambos idiomas",
  chatEs.todos.incomplete === "Plan incompleto" &&
    chatEn.todos.incomplete === "Plan incomplete",
);

console.log(
  `\n${failures === 0 ? "PASS" : "FAIL"} · ${total - failures}/${total} checks en verde`,
);
if (failures > 0) process.exitCode = 1;

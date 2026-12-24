import {
  alternarSeleccionVisible,
  cambiarTipoSeleccion,
  contarSeleccionados,
  conmutarSeleccion,
  filtrarModelosDescubiertos,
  normalizarModalidadesEntrada,
  seleccionAInputs,
  type SeleccionDescubierta,
} from "../src/component/configuration/modelDiscovery";
import type { DiscoveredModel } from "../src/service/ConfigService";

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

const modelos: DiscoveredModel[] = [
  { id: "openai/gpt-4o-mini", name: "GPT-4o mini", type: "CHAT", alreadyAdded: false, contextWindow: 128000, inputModalities: ["text", "image"] },
  { id: "openai/text-embedding-3-small", name: "Embedding 3", type: "EMBEDDING", alreadyAdded: false },
  { id: "anthropic/claude-sonnet", name: "Claude Sonnet", type: "CHAT", alreadyAdded: true, inputModalities: ["pdf", "text", "image"] },
  { id: "meta/llama-3", name: "Llama 3", type: "CHAT", alreadyAdded: false },
];

section("normalizarModalidadesEntrada");
check(
  "ordena canonica y deduplica",
  normalizarModalidadesEntrada(["pdf", "text", "pdf", "image"]).join(",") === "text,image,pdf",
);
check(
  "filtra desconocidas y no-cadenas",
  normalizarModalidadesEntrada(["video", "hologram", 42, null]).join(",") === "video",
);
check(
  "acepta mayusculas/espacios de forma defensiva",
  normalizarModalidadesEntrada([" Image ", "AUDIO"]).join(",") === "image,audio",
);
check("ausente cae a text", normalizarModalidadesEntrada(undefined).join(",") === "text");
check("vacio cae a text", normalizarModalidadesEntrada([]).join(",") === "text");
check(
  "solo desconocidas cae a text",
  normalizarModalidadesEntrada(["hologram"]).join(",") === "text",
);
check(
  "el fixture ya agregado se ordena sin duplicar",
  normalizarModalidadesEntrada(modelos[2].inputModalities).join(",") === "text,image,pdf",
);

section("filtrarModelosDescubiertos");
check("busqueda vacia muestra todos", filtrarModelosDescubiertos(modelos, "").length === 4);
check("filtra por id sin mayusculas", filtrarModelosDescubiertos(modelos, "GPT-4O").length === 1);
check("filtra por nombre", filtrarModelosDescubiertos(modelos, "claude").length === 1);
check("sin coincidencias devuelve vacio", filtrarModelosDescubiertos(modelos, "zzz").length === 0);
check("recorta espacios", filtrarModelosDescubiertos(modelos, "  llama ").length === 1);

section("conmutarSeleccion");
let sel: SeleccionDescubierta = {};
sel = conmutarSeleccion(sel, modelos[0]);
check("selecciona con el tipo inferido", sel["openai/gpt-4o-mini"] === "CHAT");
sel = conmutarSeleccion(sel, modelos[0]);
check("vuelve a deseleccionar", contarSeleccionados(sel) === 0);
const conYaAgregado = conmutarSeleccion({}, modelos[2]);
check("alreadyAdded nunca se selecciona", contarSeleccionados(conYaAgregado) === 0);

section("alternarSeleccionVisible (solo visibles)");
const visibles = filtrarModelosDescubiertos(modelos, "openai");
let sel2 = alternarSeleccionVisible({}, visibles);
check(
  "selecciona todos los visibles seleccionables",
  contarSeleccionados(sel2) === 2 && !("anthropic/claude-sonnet" in sel2),
  JSON.stringify(sel2),
);
sel2 = alternarSeleccionVisible({ ...sel2, "meta/llama-3": "CHAT" }, visibles);
check(
  "segundo toggle deselecciona solo los visibles",
  contarSeleccionados(sel2) === 1 && sel2["meta/llama-3"] === "CHAT",
  JSON.stringify(sel2),
);
const selParcial = alternarSeleccionVisible({ "openai/gpt-4o-mini": "EMBEDDING" }, visibles);
check("seleccion parcial se completa conservando el tipo elegido", selParcial["openai/gpt-4o-mini"] === "EMBEDDING" && selParcial["openai/text-embedding-3-small"] === "EMBEDDING");

section("cambiarTipoSeleccion");
let sel3: SeleccionDescubierta = { "openai/gpt-4o-mini": "CHAT" };
sel3 = cambiarTipoSeleccion(sel3, "openai/gpt-4o-mini", "EMBEDDING", modelos[0]);
check("cambia el tipo de un seleccionado", sel3["openai/gpt-4o-mini"] === "EMBEDDING");
check(
  "no inventa seleccion para un id no elegido",
  contarSeleccionados(cambiarTipoSeleccion(sel3, "meta/llama-3", "EMBEDDING", modelos[3])) === 1,
);

section("seleccionAInputs");
const inputs = seleccionAInputs(modelos, {
  "openai/gpt-4o-mini": "CHAT",
  "anthropic/claude-sonnet": "CHAT",
  "meta/llama-3": "EMBEDDING",
});
check(
  "excluye alreadyAdded y ordena por modelName",
  inputs.map((i) => i.modelName).join(",") === "meta/llama-3,openai/gpt-4o-mini",
  JSON.stringify(inputs),
);
check(
  "name/contextWindow del payload (contextWindow ya no se pinta en la lista)",
  inputs[1].name === "GPT-4o mini" && inputs[1].contextWindow === 128000 && inputs[0].typeModel === "EMBEDDING",
);

console.log(`\n${failures === 0 ? "PASS" : "FAIL"} · ${total - failures}/${total} checks en verde`);
process.exit(failures === 0 ? 0 : 1);

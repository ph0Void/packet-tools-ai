import {
  derivarServidoresMcp,
  etiquetaHerramienta,
  limpiarErrorHerramienta,
  mcpDeToolName,
  parseResultadoMcp,
  resolverMcpServerIdsEfectivos,
  salidaMcpEsError,
} from "../src/component/chat/card/toolOutput";
import { normalizarMapaSecretos } from "../src/component/mcp/secretosMcp";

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

const json = (value: unknown): string => JSON.stringify(value);

section("parseResultadoMcp: content text/image/resource");
{
  const salida = json({
    content: [
      { type: "text", text: "hola MCP" },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      {
        type: "resource",
        resource: { uri: "file:///tmp/informe.txt", mimeType: "text/plain", text: "contenido" },
      },
    ],
    isError: false,
  });
  const r = parseResultadoMcp(salida);
  check("devuelve resultado", r !== null);
  check("tres bloques", r?.bloques.length === 3, `bloques=${r?.bloques.length}`);
  check("bloque texto", r?.bloques[0]?.tipo === "texto" && r.bloques[0].tipo === "texto" && r.bloques[0].texto === "hola MCP");
  const imagen = r?.bloques[1];
  check(
    "bloque imagen con data y mimeType",
    imagen?.tipo === "imagen" && imagen.data === "iVBORw0KGgo=" && imagen.mimeType === "image/png" && imagen.url === null,
  );
  const recurso = r?.bloques[2];
  check(
    "bloque recurso con uri/texto",
    recurso?.tipo === "recurso" && recurso.uri === "file:///tmp/informe.txt" && recurso.texto === "contenido",
  );
  check("sin error", r?.esError === false);
  check("sin estructurado", r?.estructurado === null);
}

section("parseResultadoMcp: structuredContent e isError");
{
  const r = parseResultadoMcp(
    json({
      content: [{ type: "text", text: "falló al revés" }],
      structuredContent: { filas: 3, ok: true },
      isError: true,
    }),
  );
  check("isError se conserva", r?.esError === true);
  check(
    "structuredContent llega intacto",
    JSON.stringify(r?.estructurado) === json({ filas: 3, ok: true }),
  );
  check("el texto no se pierde", r?.bloques.length === 1 && r.bloques[0]?.tipo === "texto");
}

section("parseResultadoMcp: JSON como string, texto plano y vacíos");
{
  const generico = parseResultadoMcp(json({ a: 1, b: [2, 3] }));
  check("JSON genérico es estructurado", JSON.stringify(generico?.estructurado) === json({ a: 1, b: [2, 3] }));
  check("JSON genérico sin bloques", generico?.bloques.length === 0);

  const comoCadena = parseResultadoMcp(json("texto serializado"));
  check(
    "string JSON → bloque de texto",
    comoCadena?.bloques[0]?.tipo === "texto" && comoCadena.bloques[0].tipo === "texto" && comoCadena.bloques[0].texto === "texto serializado",
  );

  const plano = parseResultadoMcp("salida en texto plano");
  check(
    "texto plano → bloque de texto",
    plano?.bloques[0]?.tipo === "texto" && plano.bloques[0].tipo === "texto" && plano.bloques[0].texto === "salida en texto plano",
  );
  check("texto plano sin error", plano?.esError === false);

  check("cadena vacía → null", parseResultadoMcp("") === null);
  check("solo espacios → null", parseResultadoMcp("  \n ") === null);
  check("undefined → null", parseResultadoMcp(undefined) === null);
  check("null → null", parseResultadoMcp(null) === null);

  const vacio = parseResultadoMcp(json({ content: [], isError: false }));
  check("content vacío no es null", vacio !== null && vacio.bloques.length === 0);

  const truncado = parseResultadoMcp(json({ content: [{ type: "text", text: "x" }], truncated: true }));
  check("truncated se conserva", truncado?.truncado === true);
}

section("parseResultadoMcp: nunca lanza");
{
  const raros: unknown[] = [42, true, [], { content: "directo" }, { content: [null, 7, { type: "audio", data: "AA" }] }];
  let lanzo = false;
  try {
    for (const raro of raros) parseResultadoMcp(raro);
    parseResultadoMcp("{json roto");
  } catch {
    lanzo = true;
  }
  check("entradas raras no lanzan", !lanzo);
  const directo = parseResultadoMcp({ content: "directo" });
  check("content string directo → texto", directo?.bloques[0]?.tipo === "texto");
  const conOtro = parseResultadoMcp({ content: [{ type: "audio", data: "AA" }] });
  check(
    "tipo desconocido → bloque otro",
    conOtro?.bloques[0]?.tipo === "otro" && conOtro.bloques[0].tipo === "otro" && conOtro.bloques[0].tipoContenido === "audio",
  );
}

section("mcpDeToolName");
{
  const normal = mcpDeToolName("mcp__everything__echo");
  check("alias normal", normal?.server === "everything" && normal?.tool === "echo");
  const conGuiones = mcpDeToolName("mcp__mi-servidor__get_weather_now");
  check(
    "slug con guion y tool con guiones bajos",
    conGuiones?.server === "mi-servidor" && conGuiones?.tool === "get_weather_now",
  );
  const truncado = mcpDeToolName("mcp__servidor__una_tool_muy_larga_que_se_corta_abc123");
  check(
    "alias truncado conserva server y el resto como tool (con sufijo hash)",
    truncado?.server === "servidor" && truncado?.tool === "una_tool_muy_larga_que_se_corta_abc123",
  );
  check("sin prefijo → null", mcpDeToolName("search_web_tool") === null);
  check("prefijo sin separador → null", mcpDeToolName("mcp__everything") === null);
  check("prefijo con server vacío → null", mcpDeToolName("mcp____echo") === null);
  check("no-string → null", mcpDeToolName(42) === null && mcpDeToolName(undefined) === null);
}

section("etiquetaHerramienta");
{
  check(
    "MCP por alias usa el slug",
    etiquetaHerramienta("mcp__everything__echo") === "everything · echo",
  );
  check(
    "MCP con metadata del segmento manda sobre el alias",
    etiquetaHerramienta("mcp__everything__echo", { server: "everything", tool: "ping" }) === "everything · ping",
  );
  check(
    "nombre legible del servidor si está disponible",
    etiquetaHerramienta("mcp__everything__echo", undefined, "Everything Server") === "Everything Server · echo",
  );
  check(
    "las tools nativas no cambian",
    etiquetaHerramienta("search_web_tool") === "Búsqueda web",
  );
}

section("normalizarMapaSecretos: env/headers defensivo");
{
  const mapaNuevo = normalizarMapaSecretos({ Authorization: "[configured]" });
  check(
    "mapa nuevo pasa intacto",
    JSON.stringify(mapaNuevo.mapa) === json({ Authorization: "[configured]" }),
  );
  check("mapa nuevo sin aviso", mapaNuevo.secretosSinListar === false);
  check(
    "mapa nuevo: quitar fila sabe la clave guardada",
    new Set(Object.keys(mapaNuevo.mapa)).has("Authorization"),
  );

  const comoString = normalizarMapaSecretos("[configured]");
  check("string → mapa vacío (sin filas 0…11)", Object.keys(comoString.mapa).length === 0);
  check("string → aviso secretosSinListar", comoString.secretosSinListar === true);
  check(
    "string: ninguna clave fantasma para removeEnvKeys/removeHeaderKeys",
    !new Set(Object.keys(comoString.mapa)).has("0"),
  );

  check("string cualquiera → vacío + aviso", normalizarMapaSecretos("secreto").secretosSinListar === true);
  check("string vacío → vacío sin aviso", normalizarMapaSecretos("").secretosSinListar === false && Object.keys(normalizarMapaSecretos("").mapa).length === 0);
  check("null → vacío sin aviso", normalizarMapaSecretos(null).secretosSinListar === false && Object.keys(normalizarMapaSecretos(null).mapa).length === 0);
  check("undefined → vacío sin aviso", normalizarMapaSecretos(undefined).secretosSinListar === false);
  check("array → vacío sin aviso (nunca se itera)", normalizarMapaSecretos(["[configured]"]).secretosSinListar === false && Object.keys(normalizarMapaSecretos(["[configured]"]).mapa).length === 0);
  check(
    "valores no-string se descartan",
    JSON.stringify(normalizarMapaSecretos({ A: 1, B: "x" }).mapa) === json({ B: "x" }),
  );
}

section("resolverMcpServerIdsEfectivos: primer turno de un chat nuevo");
{
  check(
    "chat nuevo (sin ids del chat) usa la selección pendiente",
    JSON.stringify(resolverMcpServerIdsEfectivos(null, ["srv-a"])) === json(["srv-a"]),
  );
  check(
    "chat existente usa sus ids, no la pendiente",
    JSON.stringify(resolverMcpServerIdsEfectivos(["srv-b"], ["srv-a"])) === json(["srv-b"]),
  );
  check(
    "chat con selección vacía explícita no resucita la pendiente",
    JSON.stringify(resolverMcpServerIdsEfectivos([], ["srv-a"])) === json([]),
  );
  check(
    "sin chat ni pendiente → vacío",
    JSON.stringify(resolverMcpServerIdsEfectivos(null, null)) === json([]) &&
      JSON.stringify(resolverMcpServerIdsEfectivos(undefined, undefined)) === json([]),
  );
}

section("limpiarErrorHerramienta: sin marcador ni instrucción interna");
{
  const sucio =
    "[HERRAMIENTA_FALLIDA] ECONNREFUSED 127.0.0.1:9000\n" +
    "No es un error del turno: informa del resultado obtenido hasta aquí y de este fallo concreto, y termina el turno.";
  const detalle = "ECONNREFUSED 127.0.0.1:9000";
  check("el helper deja solo el detalle real", limpiarErrorHerramienta(sucio) === detalle);
  check(
    "un texto normal vuelve intacto",
    limpiarErrorHerramienta("salida   normal\n  con espacios  ") === "salida   normal\n  con espacios  ",
  );

  const plano = parseResultadoMcp(sucio);
  const textoPlano =
    plano?.bloques[0]?.tipo === "texto" ? plano.bloques[0].texto : "";
  check("texto plano: bloque limpio", textoPlano === detalle, `texto=${JSON.stringify(textoPlano)}`);
  check("texto plano: marcado como error", plano?.esError === true);
  check(
    "texto plano: sin marcador ni instrucción",
    !textoPlano.includes("[HERRAMIENTA_FALLIDA]") && !textoPlano.includes("No es un error del turno"),
  );
  check("salidaMcpEsError detecta el marcador en crudo", salidaMcpEsError(sucio) === true);

  const enJson = parseResultadoMcp(
    json({ content: [{ type: "text", text: sucio }], isError: false }),
  );
  const textoJson =
    enJson?.bloques[0]?.tipo === "texto" ? enJson.bloques[0].texto : "";
  check("JSON con marcador: bloque limpio", textoJson === detalle);
  check("JSON con marcador: esError aunque isError venga false", enJson?.esError === true);

  const isErrorJson = json({
    content: [{ type: "text", text: "el servidor se cayó" }],
    isError: true,
  });
  check("salidaMcpEsError detecta isError:true", salidaMcpEsError(isErrorJson) === true);
  check(
    "salidaMcpEsError no marca un OK",
    salidaMcpEsError(json({ content: [{ type: "text", text: "ok" }], isError: false })) === false,
  );
  check("salidaMcpEsError con vacío/undefined → false", salidaMcpEsError("") === false && salidaMcpEsError(undefined) === false);
}

section("derivarServidoresMcp: el chip refleja el fallo de las tools");
{
  const fallo =
    "[HERRAMIENTA_FALLIDA] ECONNREFUSED 127.0.0.1:9000\n" +
    "No es un error del turno: informa del resultado obtenido hasta aquí y de este fallo concreto, y termina el turno.";
  const baseListo = [
    { slug: "srv", name: "Srv", estado: "listo" as const, tools: 7, ms: 12 },
  ];

  const persistido = derivarServidoresMcp([], [
    { name: "mcp__srv__echo", status: "completed", output: fallo },
  ]);
  check(
    "persistido: tool completada pero fallida → chip en error",
    persistido.length === 1 && persistido[0]?.estado === "error" && persistido[0]?.tools === 1,
    `estado=${persistido[0]?.estado}`,
  );

  const vivoFallido = derivarServidoresMcp(baseListo, [
    { name: "mcp__srv__echo", status: "completed", output: fallo },
  ]);
  check(
    "vivo: cargó bien pero la tool falló → error",
    vivoFallido[0]?.estado === "error" && vivoFallido[0]?.name === "Srv",
  );
  check(
    "vivo: el catálogo de la base no se suma a lo ejecutado",
    vivoFallido[0]?.tools === 7,
    `tools=${vivoFallido[0]?.tools}`,
  );

  const vivoOk = derivarServidoresMcp(baseListo, [
    {
      name: "mcp__srv__echo",
      status: "completed",
      output: json({ content: [{ type: "text", text: "hola" }], isError: false }),
    },
  ]);
  check("vivo: tool OK mantiene listo", vivoOk[0]?.estado === "listo" && vivoOk[0]?.tools === 7);

  const porStatus = derivarServidoresMcp(baseListo, [
    { name: "mcp__srv__echo", status: "error", output: "falló la conexión" },
  ]);
  check("vivo: status error sin marcador → chip en error", porStatus[0]?.estado === "error");

  const porIsError = derivarServidoresMcp([], [
    {
      name: "mcp__srv2__ping",
      status: "completed",
      output: json({ content: [{ type: "text", text: "caído" }], isError: true }),
      mcp: { server: "srv2", tool: "ping" },
    },
  ]);
  check(
    "persistido: isError:true con ref mcp → error del servidor de la ref",
    porIsError.length === 1 && porIsError[0]?.slug === "srv2" && porIsError[0]?.estado === "error",
  );

  const dosTools = derivarServidoresMcp([], [
    { name: "mcp__srv__a", status: "completed", output: json({ content: [{ type: "text", text: "ok" }] }) },
    { name: "mcp__srv__b", status: "completed", output: fallo },
    { name: "mcp__srv__c", status: "completed", output: json({ content: [{ type: "text", text: "ok" }] }) },
  ]);
  check(
    "error no se deshace con una tool posterior buena y se cuentan ejecutadas",
    dosTools[0]?.estado === "error" && dosTools[0]?.tools === 3,
  );

  check(
    "tool no MCP no crea servidor",
    derivarServidoresMcp([], [
      { name: "search_web_tool", status: "completed", output: fallo },
    ]).length === 0,
  );
  check(
    "cargando sin tools se conserva",
    derivarServidoresMcp(
      [{ slug: "srv", name: "Srv", estado: "cargando" }],
      [],
    )[0]?.estado === "cargando",
  );
}

console.log(`\n${total - failures}/${total} checks OK`);
if (failures > 0) {
  console.error(`${failures} check(s) fallaron`);
  process.exit(1);
}

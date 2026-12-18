import { isMap, isSeq, parseDocument, type Document } from "yaml";
import { parseTopology } from "./topology";
import type { ParsedTopology } from "../../service/client/ContainerlabService";

export const CODIGOS_ERROR_EDICION = [
  "EDICION_BLOQUEADA",
  "NOMBRE_INVALIDO",
  "KIND_REQUERIDO",
  "NODO_DUPLICADO",
  "NODO_INEXISTENTE",
  "MISMO_NODO",
  "ENLACE_DUPLICADO",
  "INTERFAZ_INVALIDA",
  "INTERFAZ_EN_USO",
  "YAML_INVALIDO",
  "ULTIMO_NODO",
  "INDICE_INVALIDO",
  "ENLACE_INEXISTENTE",
] as const;

export type CodigoErrorEdicion = (typeof CODIGOS_ERROR_EDICION)[number];

export class EdicionError extends Error {
  readonly code: CodigoErrorEdicion;

  constructor(code: CodigoErrorEdicion, message: string) {
    super(message);
    this.name = "EdicionError";
    this.code = code;
  }
}

export interface ResultadoEdicion {
  ok: boolean;
  code?: string;
  message?: string;
}

export function mensajeResultadoEdicion(
  resultado: ResultadoEdicion,
  errores: Record<string, string | undefined>,
  respaldo: string,
): string {
  if (resultado.ok) return "";
  return (
    (resultado.code ? errores[resultado.code] : undefined) ??
    resultado.message ??
    respaldo
  );
}

export interface AgregarNodoInput {
  name: string;
  kind: string;
  image?: string;
}

export interface NodoAgregado {
  name: string;
  kind: string;
  image?: string;
  position: { x: number; y: number };
}

export interface AgregarEnlaceInput {
  from: string;
  to: string;
}

export interface EnlaceAgregado {
  endpoints: string[];
  index: number;
}

interface ExtremoCrudo {
  node: string;
  iface: string | null;
}

type DocumentoYaml = Document.Parsed;

function documentoSeguro(yamlTexto: string): DocumentoYaml {
  const documento = parseDocument(yamlTexto);
  if (documento.errors.length > 0) {
    throw new EdicionError(
      "YAML_INVALIDO",
      `El YAML no es válido: ${documento.errors[0].message.split("\n")[0]}`,
    );
  }
  return documento;
}

function asegurarMapa(documento: DocumentoYaml, ruta: string[]) {
  const actual = documento.getIn(ruta);
  if (isMap(actual)) return actual;
  const nuevo = documento.createNode({});
  documento.setIn(ruta, nuevo);
  return nuevo;
}

function asegurarSecuencia(documento: DocumentoYaml, ruta: string[]) {
  const actual = documento.getIn(ruta);
  if (isSeq(actual)) return actual;
  const nuevo = documento.createNode([]);
  documento.setIn(ruta, nuevo);
  return nuevo;
}

function textoCrudo(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === "object" && "value" in valor) {
    const interno = (valor as { value: unknown }).value;
    if (interno === null || interno === undefined) return null;
    const limpio = String(interno).trim();
    return limpio || null;
  }
  const limpio = String(valor).trim();
  return limpio || null;
}

function claveNodo(documento: DocumentoYaml, referencia: string): string | null {
  const nodos = documento.getIn(["topology", "nodes"]);
  if (!isMap(nodos)) return null;
  const buscado = referencia.trim();
  if (!buscado) return null;
  if (nodos.has(buscado)) return buscado;
  for (const entrada of nodos.items) {
    const clave = String(entrada.key);
    if (clave === buscado) return clave;
    if (!isMap(entrada.value)) continue;
    const nombre = textoCrudo(entrada.value.get("name"));
    if (nombre === buscado) return clave;
  }
  return null;
}

function nombreNodo(topologia: ParsedTopology, clave: string): string {
  return topologia.nodes.find((nodo) => nodo.id === clave)?.name ?? clave;
}

function separarExtremo(valor: string): ExtremoCrudo {
  const partes = valor.split(":");
  const node = partes[0]?.trim() ?? "";
  const iface = partes.slice(1).join(":").trim();
  return { node, iface: iface || null };
}

function extremoCrudo(valor: unknown): ExtremoCrudo | null {
  if (isMap(valor)) {
    const node = textoCrudo(
      valor.get("node") ?? valor.get("device") ?? valor.get("host"),
    );
    if (!node) return null;
    return {
      node,
      iface: textoCrudo(
        valor.get("iface") ?? valor.get("interface") ?? valor.get("port"),
      ),
    };
  }
  const texto = textoCrudo(valor);
  return texto ? separarExtremo(texto) : null;
}

function extremosDeEnlace(valor: unknown): ExtremoCrudo[] {
  if (!isMap(valor)) {
    const texto = textoCrudo(valor);
    return texto
      ? texto
          .split(/\s*(?:<->|--|—)\s*/)
          .map(extremoCrudo)
          .filter((extremo): extremo is ExtremoCrudo => extremo !== null)
      : [];
  }
  const endpoints = valor.get("endpoints");
  if (isSeq(endpoints)) {
    return endpoints.items
      .map(extremoCrudo)
      .filter((extremo): extremo is ExtremoCrudo => extremo !== null);
  }
  return [
    extremoCrudo(valor.get("a") ?? valor.get("left")),
    extremoCrudo(valor.get("b") ?? valor.get("right")),
  ].filter((extremo): extremo is ExtremoCrudo => extremo !== null);
}

function extremosDelDocumento(documento: DocumentoYaml): ExtremoCrudo[][] {
  const enlaces = documento.getIn(["topology", "links"]);
  if (!isSeq(enlaces)) return [];
  return enlaces.items.map(extremosDeEnlace);
}

function claveDeExtremo(
  documento: DocumentoYaml,
  extremo: ExtremoCrudo,
): string {
  return claveNodo(documento, extremo.node) ?? extremo.node;
}

function claveDePar(documento: DocumentoYaml, extremo: ExtremoCrudo): string {
  const nodo = claveDeExtremo(documento, extremo);
  return extremo.iface ? `${nodo}:${extremo.iface}` : nodo;
}

function validarInterfaz(valor: string): string {
  const iface = valor.trim();
  if (!iface) return "";
  if (!/^[A-Za-z0-9_.:/-]+$/.test(iface)) {
    throw new EdicionError(
      "INTERFAZ_INVALIDA",
      `La interfaz "${iface}" no es válida.`,
    );
  }
  return iface;
}

export function siguienteInterfaz(yamlTexto: string, nodo: string): string {
  const documento = parseDocument(yamlTexto);
  const referencia = nodo.trim();
  const clave = claveNodo(documento, referencia) ?? referencia;
  const topologia = parseTopology(yamlTexto);
  const info = topologia.nodes.find(
    (candidato) =>
      candidato.id === clave ||
      candidato.name === referencia ||
      candidato.name === clave,
  );
  const srlinux = /srlinux|srsim|nokia/i.test(info?.kind ?? "");
  const prefijo = srlinux ? "e1-" : "eth";
  const usadas = new Set<string>();
  for (const extremos of extremosDelDocumento(documento)) {
    for (const extremo of extremos) {
      if (
        extremo.iface &&
        (claveDeExtremo(documento, extremo) === clave ||
          extremo.node === referencia)
      ) {
        usadas.add(extremo.iface);
      }
    }
  }
  let numero = 1;
  while (usadas.has(`${prefijo}${numero}`)) numero += 1;
  return `${prefijo}${numero}`;
}

export function agregarNodo(
  yamlTexto: string,
  entrada: AgregarNodoInput,
): { yaml: string; nodo: NodoAgregado } {
  const name = entrada.name?.trim() ?? "";
  const kind = entrada.kind?.trim() ?? "";
  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    throw new EdicionError(
      "NOMBRE_INVALIDO",
      "El nombre solo admite letras, números, guiones y guiones bajos.",
    );
  }
  if (!kind) {
    throw new EdicionError("KIND_REQUERIDO", "Indica el tipo (kind) del nodo.");
  }

  const documento = documentoSeguro(yamlTexto);
  const nodos = asegurarMapa(documento, ["topology", "nodes"]);
  if (nodos.has(name)) {
    throw new EdicionError(
      "NODO_DUPLICADO",
      `Ya existe un nodo con el nombre "${name}".`,
    );
  }

  const posiciones = parseTopology(yamlTexto)
    .nodes.map((nodo) => nodo.position)
    .filter((posicion): posicion is { x: number; y: number } => posicion !== null);
  const position = {
    x: Math.max(0, ...posiciones.map((posicion) => posicion.x)) + 280,
    y: Math.max(0, ...posiciones.map((posicion) => posicion.y)),
  };
  const image = entrada.image?.trim() ?? "";
  const configuracion: Record<string, unknown> = {
    kind,
    labels: {
      "graph-posX": String(position.x),
      "graph-posY": String(position.y),
    },
  };
  if (image) configuracion.image = image;
  nodos.set(name, documento.createNode(configuracion));

  return {
    yaml: documento.toString(),
    nodo: { name, kind, ...(image ? { image } : {}), position },
  };
}

export function agregarEnlace(
  yamlTexto: string,
  entrada: AgregarEnlaceInput,
): { yaml: string; enlace: EnlaceAgregado } {
  const documento = documentoSeguro(yamlTexto);
  const origen = separarExtremo(entrada.from ?? "");
  const destino = separarExtremo(entrada.to ?? "");
  const claveOrigen = claveNodo(documento, origen.node);
  const claveDestino = claveNodo(documento, destino.node);
  if (!claveOrigen) {
    throw new EdicionError(
      "NODO_INEXISTENTE",
      `El nodo "${origen.node}" no existe en el esquema.`,
    );
  }
  if (!claveDestino) {
    throw new EdicionError(
      "NODO_INEXISTENTE",
      `El nodo "${destino.node}" no existe en el esquema.`,
    );
  }
  if (claveOrigen === claveDestino) {
    throw new EdicionError(
      "MISMO_NODO",
      "Un enlace debe conectar dos nodos distintos.",
    );
  }

  const ifaceOrigen = validarInterfaz(origen.iface ?? "");
  const ifaceDestino = validarInterfaz(destino.iface ?? "");
  const extremosPrevios = extremosDelDocumento(documento);
  const parSolicitado = [claveDePar(documento, { node: claveOrigen, iface: ifaceOrigen || null }), claveDePar(documento, { node: claveDestino, iface: ifaceDestino || null })].sort().join("|");
  const duplicado = extremosPrevios.some((extremos) => {
    if (extremos.length !== 2) return false;
    return extremos.map((extremo) => claveDePar(documento, extremo)).sort().join("|") === parSolicitado;
  });
  if (duplicado) {
    throw new EdicionError(
      "ENLACE_DUPLICADO",
      `Ya existe un enlace entre "${origen.node}" y "${destino.node}" con esas interfaces.`,
    );
  }

  const enUso = (clave: string, iface: string) =>
    extremosPrevios.some(
      (extremos) =>
        extremoUsado(extremos, documento, clave, iface),
    );
  if (ifaceOrigen && enUso(claveOrigen, ifaceOrigen)) {
    throw new EdicionError(
      "INTERFAZ_EN_USO",
      `La interfaz "${ifaceOrigen}" de "${origen.node}" ya está en uso.`,
    );
  }
  if (ifaceDestino && enUso(claveDestino, ifaceDestino)) {
    throw new EdicionError(
      "INTERFAZ_EN_USO",
      `La interfaz "${ifaceDestino}" de "${destino.node}" ya está en uso.`,
    );
  }

  const topologia = parseTopology(yamlTexto);
  const nombreOrigen = nombreNodo(topologia, claveOrigen);
  const nombreDestino = nombreNodo(topologia, claveDestino);
  const endpoints: EnlaceAgregado["endpoints"] = [
    `${nombreOrigen}:${ifaceOrigen || siguienteInterfaz(yamlTexto, claveOrigen)}`,
    `${nombreDestino}:${ifaceDestino || siguienteInterfaz(yamlTexto, claveDestino)}`,
  ];
  const enlaces = asegurarSecuencia(documento, ["topology", "links"]);
  enlaces.add(documento.createNode({ endpoints }));

  return {
    yaml: documento.toString(),
    enlace: { endpoints, index: enlaces.items.length },
  };
}

function extremoUsado(
  extremos: ExtremoCrudo[],
  documento: DocumentoYaml,
  clave: string,
  iface: string,
): boolean {
  return extremos.some(
    (extremo) =>
      extremo.iface === iface && claveDeExtremo(documento, extremo) === clave,
  );
}

export function eliminarNodo(yamlTexto: string, nombre: string): string {
  const documento = documentoSeguro(yamlTexto);
  const clave = claveNodo(documento, nombre);
  if (!clave) {
    throw new EdicionError(
      "NODO_INEXISTENTE",
      `El nodo "${nombre}" no existe en el esquema.`,
    );
  }
  const nodos = documento.getIn(["topology", "nodes"]);
  if (isMap(nodos) && nodos.items.length <= 1) {
    throw new EdicionError(
      "ULTIMO_NODO",
      "El esquema necesita al menos un nodo.",
    );
  }

  const topologia = parseTopology(yamlTexto);
  const indices = topologia.links.flatMap((enlace) =>
    enlace.endpoints.some(
      (extremo) => (claveNodo(documento, extremo.node) ?? extremo.node) === clave,
    )
      ? [enlace.index - 1]
      : [],
  );
  const enlaces = documento.getIn(["topology", "links"]);
  if (isSeq(enlaces)) {
    for (const indice of indices.reverse()) enlaces.delete(indice);
  }
  documento.deleteIn(["topology", "nodes", clave]);
  return documento.toString();
}

export function eliminarEnlace(yamlTexto: string, indice: number): string {
  if (!Number.isInteger(indice) || indice < 1) {
    throw new EdicionError(
      "INDICE_INVALIDO",
      "El índice del enlace no es válido.",
    );
  }
  const documento = documentoSeguro(yamlTexto);
  const enlaces = documento.getIn(["topology", "links"]);
  if (!isSeq(enlaces) || indice > enlaces.items.length) {
    throw new EdicionError(
      "ENLACE_INEXISTENTE",
      `No existe el enlace ${indice}.`,
    );
  }
  enlaces.delete(indice - 1);
  return documento.toString();
}

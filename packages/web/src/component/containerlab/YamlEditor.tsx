"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type UIEvent } from "react";
import { AlertCircle, AlertTriangle, PanelLeftClose } from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { useContainerlabStore } from "@/store/containerlabStore";
import { getImages, getKinds, type ImageInfo, type KindInfo } from "@/service/client/ContainerlabService";
import { resaltarYaml } from "./resaltarYaml";
import { construirSugerencias, debeAutoAbrir, type Sugerencia } from "./yamlSugerencias";

const CLASE_CODIGO = "p-3 font-mono text-[12.5px] leading-[1.55rem]";
const ALTURA_LINEA = 24.8;
const ANCHO_SUGERENCIAS = 248;
const ALTO_SUGERENCIAS = 216;

interface YamlEditorProps {
  readOnly?: boolean;
  onCollapse?: () => void;
  focusToken?: number;
}

interface EstadoSugerencias {
  abierto: boolean;
  sugerencias: Sugerencia[];
  indice: number;
  left: number;
  top: number;
}

const POPOVER_CERRADO: EstadoSugerencias = {
  abierto: false,
  sugerencias: [],
  indice: 0,
  left: 0,
  top: 0,
};

export default function YamlEditor({
  readOnly = false,
  onCollapse,
  focusToken = 0,
}: YamlEditorProps) {
  const t = useT();
  const yaml = useContainerlabStore((s) => s.yaml);
  const issues = useContainerlabStore((s) => s.issues);
  const topologia = useContainerlabStore((s) => s.lastValidTopology);
  const setYaml = useContainerlabStore((s) => s.setYaml);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textoRef = useRef(yaml);
  const catalogoCargado = useRef(false);
  const [catalogo, setCatalogo] = useState<{ kinds: KindInfo[]; images: string[] }>({
    kinds: [],
    images: [],
  });
  const [sugerencias, setSugerencias] = useState<EstadoSugerencias>(POPOVER_CERRADO);

  useEffect(() => {
    if (focusToken === 0 || readOnly) return;
    const id = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [focusToken, readOnly]);

  useEffect(() => {
    if (textoRef.current === yaml) return;
    textoRef.current = yaml;
    setSugerencias(POPOVER_CERRADO);
  }, [yaml]);

  useEffect(() => {
    if (catalogoCargado.current) return;
    catalogoCargado.current = true;
    const kinds = getKinds()
      .then((lista) => (Array.isArray(lista) ? lista : []))
      .catch(() => [] as KindInfo[]);
    const images = getImages()
      .then((lista) => (Array.isArray(lista) ? lista.map((imagen: ImageInfo) => imagen.name) : []))
      .catch(() => [] as string[]);
    void Promise.all([kinds, images])
      .then(([kindsList, imagesList]) => setCatalogo({ kinds: kindsList, images: imagesList }))
      .catch(() => setCatalogo({ kinds: [], images: [] }));
  }, []);

  const lineas = yaml.split("\n");
  const porLinea = new Map<number, (typeof issues)[number]>();
  for (const issue of issues) {
    if (!issue.line) continue;
    const actual = porLinea.get(issue.line);
    if (!actual || (actual.severity === "warning" && issue.severity === "error")) {
      porLinea.set(issue.line, issue);
    }
  }

  const alDesplazar = (evento: UIEvent<HTMLTextAreaElement>) => {
    const destino = evento.currentTarget;
    if (preRef.current) {
      preRef.current.scrollTop = destino.scrollTop;
      preRef.current.scrollLeft = destino.scrollLeft;
    }
    if (gutterRef.current) gutterRef.current.scrollTop = destino.scrollTop;
    if (sugerencias.abierto) setSugerencias(POPOVER_CERRADO);
  };

  const posicionPopover = (elemento: HTMLTextAreaElement, cursor: number) => {
    const hastaCursor = elemento.value.slice(0, cursor);
    const lineasCursor = hastaCursor.split("\n");
    const fila = lineasCursor.length;
    const columna = (lineasCursor[fila - 1] ?? "").length;
    const estilo = getComputedStyle(elemento);
    const paddingIzquierdo = Number.parseFloat(estilo.paddingLeft) || 12;
    const paddingSuperior = Number.parseFloat(estilo.paddingTop) || 12;
    const alturaLinea = Number.parseFloat(estilo.lineHeight) || ALTURA_LINEA;
    const contexto2d = document.createElement("canvas").getContext("2d");
    let anchoCaracter = 7.5;
    if (contexto2d) {
      contexto2d.font = "12.5px 'IBM Plex Mono', monospace";
      anchoCaracter = contexto2d.measureText("M").width || anchoCaracter;
    }
    const x = elemento.offsetLeft + paddingIzquierdo + columna * anchoCaracter - elemento.scrollLeft;
    const y =
      elemento.offsetTop +
      paddingSuperior +
      (fila - 1) * alturaLinea +
      alturaLinea -
      elemento.scrollTop;
    const anchoContenedor = elemento.parentElement?.clientWidth ?? elemento.clientWidth;
    const altoContenedor = elemento.parentElement?.clientHeight ?? elemento.clientHeight;
    const izquierda = x + ANCHO_SUGERENCIAS > anchoContenedor ? x - ANCHO_SUGERENCIAS : x;
    const arriba =
      y + ALTO_SUGERENCIAS > altoContenedor
        ? y - alturaLinea * 2 - ALTO_SUGERENCIAS
        : y;
    return { left: Math.max(4, izquierda), top: Math.max(4, arriba) };
  };

  const actualizarSugerencias = (
    valor: string,
    cursor: number,
    elemento: HTMLTextAreaElement,
    forzar = false,
  ) => {
    if (readOnly) return;
    const lista = construirSugerencias(valor, cursor, {
      ...catalogo,
      topology: topologia,
    });
    const posicion = posicionPopover(elemento, cursor);
    setSugerencias({
      abierto: debeAutoAbrir(lista, forzar),
      sugerencias: lista,
      indice: 0,
      ...posicion,
    });
  };

  const aceptarSugerencia = (sugerencia: Sugerencia) => {
    const base = textareaRef.current?.value ?? yaml;
    const cola =
      base.slice(sugerencia.replaceEnd).match(/^[A-Za-z0-9_.\-/:@]*/)?.[0].length ?? 0;
    const fin = sugerencia.replaceEnd + cola;
    const nuevo = `${base.slice(0, sugerencia.replaceStart)}${sugerencia.insertText}${base.slice(
      fin,
    )}`;
    textoRef.current = nuevo;
    setYaml(nuevo);
    setSugerencias(POPOVER_CERRADO);
    requestAnimationFrame(() => {
      const elemento = textareaRef.current;
      if (!elemento) return;
      const cursor = sugerencia.replaceStart + sugerencia.insertText.length;
      elemento.focus();
      elemento.setSelectionRange(cursor, cursor);
    });
  };

  const alTeclear = (evento: KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly) return;
    const elemento = evento.currentTarget;
    if (evento.key === " " && (evento.ctrlKey || evento.metaKey)) {
      evento.preventDefault();
      actualizarSugerencias(elemento.value, elemento.selectionStart, elemento, true);
      return;
    }
    if (evento.key === "Escape" && sugerencias.abierto) {
      evento.preventDefault();
      setSugerencias(POPOVER_CERRADO);
      return;
    }
    if (sugerencias.abierto && sugerencias.sugerencias.length > 0) {
      if (evento.key === "ArrowDown" || evento.key === "ArrowUp") {
        evento.preventDefault();
        const total = sugerencias.sugerencias.length;
        const delta = evento.key === "ArrowDown" ? 1 : -1;
        setSugerencias((estado) => ({
          ...estado,
          indice: (estado.indice + delta + total) % total,
        }));
        return;
      }
      if (evento.key === "Enter" || evento.key === "Tab") {
        evento.preventDefault();
        const elegida = sugerencias.sugerencias[sugerencias.indice];
        if (elegida) aceptarSugerencia(elegida);
        return;
      }
    }
    if (evento.key !== "Tab") return;
    evento.preventDefault();
    const inicio = elemento.selectionStart;
    const fin = elemento.selectionEnd;
    const base = elemento.value;
    const nuevo = `${base.slice(0, inicio)}  ${base.slice(fin)}`;
    textoRef.current = nuevo;
    setYaml(nuevo);
    requestAnimationFrame(() => {
      elemento.selectionStart = inicio + 2;
      elemento.selectionEnd = inicio + 2;
    });
  };

  const irALinea = (linea: number) => {
    const elemento = textareaRef.current;
    if (!elemento) return;
    let inicio = 0;
    for (let i = 0; i < linea - 1 && i < lineas.length; i += 1) {
      inicio += (lineas[i]?.length ?? 0) + 1;
    }
    elemento.focus();
    elemento.setSelectionRange(inicio, inicio + (lineas[linea - 1]?.length ?? 0));
    elemento.scrollTo({ top: Math.max(0, (linea - 4) * ALTURA_LINEA) });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border/60 px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {t.containerlab.editor.title}
        </span>
        <div className="flex items-center gap-2">
          {!readOnly && (
            <span className="hidden rounded border border-border/70 bg-muted/40 px-1.5 py-px font-mono text-[9px] text-muted-foreground lg:inline-flex">
              {t.containerlab.editor.completionHint}
            </span>
          )}
          <span className="font-mono text-[10px] text-muted-foreground">
            {interp(t.containerlab.editor.lines, { count: lineas.length })}
          </span>
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              title={t.containerlab.layout.collapseEditor}
              aria-label={t.containerlab.layout.collapseEditor}
              className="hidden cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:inline-flex"
            >
              <PanelLeftClose className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={gutterRef}
          aria-hidden="true"
          className={cn(
            "w-11 shrink-0 overflow-hidden border-r border-border/60 bg-muted/20 text-right text-muted-foreground/70",
            "py-3 font-mono text-[12.5px] leading-[1.55rem]",
          )}
        >
          {lineas.map((_, indice) => {
            const numero = indice + 1;
            const issue = porLinea.get(numero);
            return (
              <div key={numero} className="relative h-[1.55rem] pr-2">
                {issue && (
                  <span
                    className={cn(
                      "absolute left-1 top-1.5 size-1.5 rounded-full",
                      issue.severity === "error" ? "bg-destructive" : "bg-warning",
                    )}
                  />
                )}
                {numero}
              </div>
            );
          })}
        </div>

        {yaml.length === 0 ? (
          <div className="flex flex-1 items-center justify-center px-4 text-center text-sm text-muted-foreground">
            {t.containerlab.editor.empty}
          </div>
        ) : (
          <div className="relative min-h-0 flex-1">
            <pre
              ref={preRef}
              aria-hidden="true"
              className={cn(
                CLASE_CODIGO,
                "pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre text-foreground",
              )}
              dangerouslySetInnerHTML={{ __html: `${resaltarYaml(yaml)}\n` }}
            />
            <textarea
              ref={textareaRef}
              value={yaml}
              readOnly={readOnly}
              wrap="off"
              spellCheck={false}
              aria-label={t.containerlab.editor.title}
              role="combobox"
              aria-expanded={sugerencias.abierto}
              aria-controls="clab-yaml-sugerencias"
              aria-autocomplete="list"
              aria-activedescendant={
                sugerencias.abierto && sugerencias.sugerencias.length > 0
                  ? `clab-yaml-sug-${sugerencias.indice}`
                  : undefined
              }
              onChange={(evento) => {
                textoRef.current = evento.currentTarget.value;
                setYaml(evento.currentTarget.value);
                actualizarSugerencias(
                  evento.currentTarget.value,
                  evento.currentTarget.selectionStart,
                  evento.currentTarget,
                );
              }}
              onScroll={alDesplazar}
              onKeyDown={alTeclear}
              onBlur={() => setSugerencias(POPOVER_CERRADO)}
              className={cn(
                CLASE_CODIGO,
                "absolute inset-0 size-full resize-none overflow-auto whitespace-pre bg-transparent text-transparent caret-foreground outline-none selection:bg-primary/30",
                readOnly && "cursor-default",
              )}
            />
            {sugerencias.abierto && !readOnly && (
              <div
                id="clab-yaml-sugerencias"
                role="listbox"
                aria-label={t.containerlab.editor.completion}
                className="absolute z-20 max-h-56 w-[248px] overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-xl"
                style={{ left: sugerencias.left, top: sugerencias.top }}
              >
                <p className="px-1.5 pb-1 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {t.containerlab.editor.completion}
                </p>
                {sugerencias.sugerencias.length === 0 ? (
                  <p className="px-1.5 py-2 text-[11px] text-muted-foreground">
                    {t.containerlab.editor.noSuggestions}
                  </p>
                ) : (
                  sugerencias.sugerencias.map((sugerencia, indice) => (
                    <button
                      key={`${sugerencia.type}-${sugerencia.label}`}
                      id={`clab-yaml-sug-${indice}`}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={indice === sugerencias.indice}
                      onMouseDown={(evento) => evento.preventDefault()}
                      onClick={() => aceptarSugerencia(sugerencia)}
                      onMouseEnter={() =>
                        setSugerencias((estado) => ({ ...estado, indice }))
                      }
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-left text-[11px] transition-colors",
                        indice === sugerencias.indice
                          ? "bg-primary/15 text-foreground"
                          : "text-muted-foreground hover:bg-muted/60",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate font-mono">{sugerencia.label}</span>
                      {sugerencia.detail && (
                        <span className="max-w-24 truncate text-[9px] opacity-70">
                          {sugerencia.detail}
                        </span>
                      )}
                      <span className="text-[8px] uppercase tracking-wide opacity-50">
                        {sugerencia.type}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="max-h-36 shrink-0 overflow-y-auto border-t border-border/60 bg-card/40 px-3 py-2">
        {issues.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">{t.containerlab.editor.noIssues}</p>
        ) : (
          <>
            {issues.some((i) => i.severity === "error") && (
              <p className="mb-1.5 text-[11px] text-destructive">
                {t.containerlab.editor.invalid}
              </p>
            )}
            <ul className="space-y-1">
              {issues.map((issue, indice) => (
                <li key={`${issue.line ?? 0}-${indice}`}>
                  <button
                    type="button"
                    onClick={() => issue.line && irALinea(issue.line)}
                    className="flex w-full cursor-pointer items-start gap-1.5 rounded px-1 py-0.5 text-left text-[11px] transition-colors hover:bg-muted/60"
                  >
                    {issue.severity === "error" ? (
                      <AlertCircle className="mt-px size-3.5 shrink-0 text-destructive" />
                    ) : (
                      <AlertTriangle className="mt-px size-3.5 shrink-0 text-warning" />
                    )}
                    <span className="min-w-0 text-muted-foreground">
                      {issue.line ? `L${issue.line}${issue.column ? `:${issue.column}` : ""} · ` : ""}
                      {issue.message}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

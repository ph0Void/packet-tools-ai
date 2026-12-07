"use client";

import { useRef, type KeyboardEvent, type UIEvent } from "react";
import { AlertCircle, AlertTriangle, PanelLeftClose } from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { useContainerlabStore } from "@/store/containerlabStore";
import { resaltarYaml } from "./resaltarYaml";

const CLASE_CODIGO = "p-3 font-mono text-[12.5px] leading-[1.55rem]";
const ALTURA_LINEA = 24.8;

interface YamlEditorProps {
  readOnly?: boolean;
  onCollapse?: () => void;
}

export default function YamlEditor({ readOnly = false, onCollapse }: YamlEditorProps) {
  const t = useT();
  const yaml = useContainerlabStore((s) => s.yaml);
  const issues = useContainerlabStore((s) => s.issues);
  const setYaml = useContainerlabStore((s) => s.setYaml);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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
  };

  const alTeclear = (evento: KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly || evento.key !== "Tab") return;
    evento.preventDefault();
    const elemento = evento.currentTarget;
    const inicio = elemento.selectionStart;
    const fin = elemento.selectionEnd;
    setYaml(`${yaml.slice(0, inicio)}  ${yaml.slice(fin)}`);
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
              onChange={(evento) => setYaml(evento.currentTarget.value)}
              onScroll={alDesplazar}
              onKeyDown={alTeclear}
              className={cn(
                CLASE_CODIGO,
                "absolute inset-0 size-full resize-none overflow-auto whitespace-pre bg-transparent text-transparent caret-foreground outline-none selection:bg-primary/30",
                readOnly && "cursor-default",
              )}
            />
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

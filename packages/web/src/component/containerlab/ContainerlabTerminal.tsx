"use client";

import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { resizeTerminal, sendTerminalInput } from "@/hooks/useContainerlabSocket";
import type { TerminalSession } from "@/store/containerlabStore";

const VERDE = "\x1b[32m";
const AMARILLO = "\x1b[33m";
const ROJO = "\x1b[31m";
const RESET = "\x1b[0m";

export default function ContainerlabTerminal({ session }: { session: TerminalSession }) {
  const t = useT();
  const tRef = useRef(t);
  const contenedorRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const ultimoSeqRef = useRef(0);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    const contenedor = contenedorRef.current;
    if (!contenedor) return;
    const term = new Terminal({
      theme: {
        background: "#12161e",
        foreground: "#d5dbe6",
        cursor: "#7aa2f7",
        cursorAccent: "#12161e",
        selectionBackground: "rgba(122,162,247,0.3)",
      },
      fontFamily: '"JetBrains Mono", "Fira Code", Consolas, ui-monospace, monospace',
      fontSize: 12,
      lineHeight: 1.3,
      cursorBlink: true,
      scrollback: 3000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(contenedor);
    termRef.current = term;
    ultimoSeqRef.current = 0;

    const ajustar = () => {
      try {
        fit.fit();
        if (termRef.current) resizeTerminal(session.sessionId, term.cols, term.rows);
      } catch {
        // el contenedor todavía no tiene dimensiones
      }
    };
    term.onData((data) => sendTerminalInput(session.sessionId, data));
    const observador = new ResizeObserver(ajustar);
    observador.observe(contenedor);
    const animacion = requestAnimationFrame(ajustar);

    return () => {
      cancelAnimationFrame(animacion);
      observador.disconnect();
      term.dispose();
      termRef.current = null;
    };
  }, [session.sessionId]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    for (const evento of session.eventos) {
      if (evento.seq <= ultimoSeqRef.current) continue;
      ultimoSeqRef.current = evento.seq;
      if (evento.tipo === "data" && evento.data) {
        term.write(evento.data);
      } else if (evento.tipo === "ready") {
        term.writeln(`\r\n${VERDE}[${tRef.current.containerlab.consolePanel.ready}]${RESET}`);
      } else if (evento.tipo === "exit") {
        const codigo = evento.codigo === null || evento.codigo === undefined ? "" : ` · ${interp(tRef.current.containerlab.consolePanel.exitCode, { code: evento.codigo })}`;
        term.writeln(`\r\n${AMARILLO}[${tRef.current.containerlab.consolePanel.exit}]${RESET}${codigo}`);
      } else if (evento.tipo === "disconnected") {
        term.writeln(`\r\n${AMARILLO}[${tRef.current.terminal.status.disconnected}]${RESET}`);
      } else if (evento.tipo === "error") {
        term.writeln(`\r\n${ROJO}[${tRef.current.containerlab.consolePanel.error}]${RESET} ${evento.mensaje ?? ""}`);
      }
    }
  }, [session.eventos, session.sessionId]);

  return <div ref={contenedorRef} className="size-full min-h-0" />;
}

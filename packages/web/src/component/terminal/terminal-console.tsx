"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import type { ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  ArrowDownToLine,
  Bold,
  Copy,
  Download,
  Eraser,
  FileText,
  ListChecks,
  Minus,
  Plus,
} from "lucide-react";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getSocket } from "@/hooks/useCiscoSocket";
import { confirmTerminalOpen } from "@/service/TerminalSessionService";
import { useTerminalStore } from "@/store/terminal.store";
import { cn } from "@/lib/utils";
import { interp } from "@/i18n/interp";
import { useT } from "@/hooks/useT";

export type TerminalRole = "USER" | "STAFF" | "ADMIN";

const SGR = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
};

interface PrefsTerminal {
  fontSize: number;
  bold: boolean;
}

const PREFS_DEFECTO: PrefsTerminal = { fontSize: 14, bold: true };
const FONT_MIN = 10;
const FONT_MAX = 22;
const PREFS_KEY = "terminal-prefs-v1";

/** Máximo de comandos que se guardan en memoria por sesión. */
const MAX_COMANDOS = 5000;

function leerPrefs(): PrefsTerminal {
  try {
    const crudo = window.localStorage.getItem(PREFS_KEY);
    if (!crudo) return PREFS_DEFECTO;
    const p = JSON.parse(crudo) as Partial<PrefsTerminal>;
    const size = Number(p.fontSize);
    return {
      fontSize:
        Number.isFinite(size) && size >= FONT_MIN && size <= FONT_MAX
          ? Math.round(size)
          : PREFS_DEFECTO.fontSize,
      bold: typeof p.bold === "boolean" ? p.bold : PREFS_DEFECTO.bold,
    };
  } catch {
    return PREFS_DEFECTO;
  }
}

function guardarPrefs(prefs: PrefsTerminal) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // almacenamiento no disponible: se ignora
  }
}

function opcionesDePrefs(prefs: PrefsTerminal) {
  return {
    fontSize: prefs.fontSize,
    fontWeight: prefs.bold ? ("bold" as const) : ("normal" as const),
    fontWeightBold: "bold" as const,
  };
}

/**
 * Descarga un texto como archivo .txt.
 * `sufijo` distingue el tipo de archivo, p. ej. "sesion" o "comandos".
 */
function descargarTexto(
  contenido: string,
  nombreDispositivo: string | null,
  sufijo: string,
) {
  const blob = new Blob([contenido], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  const sello = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const nombreBase = (nombreDispositivo ?? "consola").replace(/[^\w.-]+/g, "_");

  const a = document.createElement("a");
  a.href = url;
  a.download = `${nombreBase}-${sufijo}-${sello}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const TEMAS: Record<"light" | "dark", ITheme> = {
  light: {
    background: "#fbfcfd",
    foreground: "#1f2328",
    cursor: "#1d4ed8",
    cursorAccent: "#fbfcfd",
    selectionBackground: "rgba(29, 78, 216, 0.20)",
    selectionInactiveBackground: "rgba(29, 78, 216, 0.10)",
    scrollbarSliderBackground: "rgba(31, 35, 40, 0.20)",
    scrollbarSliderHoverBackground: "rgba(31, 35, 40, 0.35)",
    scrollbarSliderActiveBackground: "rgba(31, 35, 40, 0.50)",

    black: "#1f2328",
    red: "#b91c1c",
    green: "#166534",
    yellow: "#854d0e",
    blue: "#1e40af",
    magenta: "#6b21a8",
    cyan: "#155e75",
    white: "#475569",

    brightBlack: "#57606a",
    brightRed: "#dc2626",
    brightGreen: "#15803d",
    brightYellow: "#a16207",
    brightBlue: "#1d4ed8",
    brightMagenta: "#7e22ce",
    brightCyan: "#0e7490",
    brightWhite: "#64748b",
  },
  dark: {
    background: "#12161e",
    foreground: "#d5dbe6",
    cursor: "#7aa2f7",
    cursorAccent: "#12161e",
    selectionBackground: "rgba(122, 162, 247, 0.30)",
    selectionInactiveBackground: "rgba(122, 162, 247, 0.15)",
    scrollbarSliderBackground: "rgba(213, 219, 230, 0.18)",
    scrollbarSliderHoverBackground: "rgba(213, 219, 230, 0.32)",
    scrollbarSliderActiveBackground: "rgba(213, 219, 230, 0.45)",

    black: "#1b2030",
    red: "#f7768e",
    green: "#9ece6a",
    yellow: "#e0af68",
    blue: "#7aa2f7",
    magenta: "#bb9af7",
    cyan: "#7dcfff",
    white: "#a9b1d6",

    brightBlack: "#5b6482",
    brightRed: "#ff899d",
    brightGreen: "#9fe044",
    brightYellow: "#faba4a",
    brightBlue: "#8db0ff",
    brightMagenta: "#c7a9ff",
    brightCyan: "#a4daff",
    brightWhite: "#e6eaf5",
  },
};

function leerModo(): "light" | "dark" {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function resolverFuente(): string {
  const plex = getComputedStyle(document.documentElement)
    .getPropertyValue("--font-plex-mono")
    .trim();
  return [
    plex,
    '"JetBrains Mono"',
    '"Fira Code"',
    "Consolas",
    "ui-monospace",
    "monospace",
  ]
    .filter(Boolean)
    .join(", ");
}

const MARCO = "border-border bg-card";
const CABECERA = "border-border bg-muted/60 text-muted-foreground";
const TEXTO = "text-foreground";
const TEXTO_SUAVE = "text-muted-foreground";
const SEPARADOR = "bg-border";

const TOKENS: Array<[string, string]> = [
  [
    "sys",
    String.raw`^\*?[A-Z][a-z]{2} +\d+ [\d:.]+: %[^\r\n]*|^%[A-Z0-9_]+-\d-[^\r\n]*`,
  ],

  ["err", String.raw`^[ \t]*%[^\r\n]*`],

  ["cmt", String.raw`^[ \t]*![^\r\n]*`],

  [
    "hdr",
    String.raw`^(?:Interface +IP-Address|Neighbor ID|Device ID|Protocol +Address|Codes:)[^\r\n]*`,
  ],
  ["more", String.raw`--More--`],
  ["ok", String.raw`\[OK\]|\b(?:FULL|connected|established)\b`],
  [
    "warn",
    String.raw`\b(?:INIT|2WAY|EXSTART|EXCHANGE|LOADING|notconnect|err-disabled)\b`,
  ],

  ["prompt", String.raw`(?<![\w.\-])[A-Za-z][\w.\-]*(?:\([^)\r\n]*\))?[>#]`],

  [
    "kw",
    String.raw`^[ \t]*(?:no\s+)?(?:interface|router|hostname|line|vlan|ip|ipv6|network|neighbor|access-list|enable|service|banner|spanning-tree|switchport|shutdown|duplex|speed|description|encapsulation|clock|transport|login|password|username|crypto|end|exit)\b`,
  ],
  ["ip", String.raw`\b\d{1,3}(?:\.\d{1,3}){3}\b`],
  ["mac", String.raw`\b[0-9a-fA-F]{4}\.[0-9a-fA-F]{4}\.[0-9a-fA-F]{4}\b`],
  [
    "iface",
    String.raw`\b(?:FastEthernet|GigabitEthernet|TenGigabitEthernet|Ethernet|Serial|Vlan|Loopback|Tunnel|Port-channel|Fa|Gi|Te|Et|Se|Lo|Vl|Tu|Po)\d+(?:\/\d+)*(?:\.\d+)?\b`,
  ],
  ["down", String.raw`\b(?:administratively down|down|DOWN)\b`],
  ["up", String.raw`\b(?:up|UP)\b`],
  ["yes", String.raw`\bYES\b`],
];

const ESTILO_TOKEN: Record<string, string> = {
  sys: SGR.bold + SGR.yellow,
  err: SGR.bold + SGR.red,
  cmt: SGR.gray,
  hdr: SGR.bold + SGR.blue,
  more: SGR.bold + SGR.yellow,
  ok: SGR.bold + SGR.green,
  warn: SGR.bold + SGR.yellow,
  prompt: SGR.bold + SGR.green,
  kw: SGR.bold + SGR.blue,
  ip: SGR.bold + SGR.cyan,
  mac: SGR.bold + SGR.cyan,
  iface: SGR.bold + SGR.magenta,
  down: SGR.bold + SGR.red,
  up: SGR.bold + SGR.green,
  yes: SGR.bold + SGR.green,
};

const CISCO_TOKENS = new RegExp(
  TOKENS.map(([nombre, patron]) => `(?<${nombre}>${patron})`).join("|"),
  "gm",
);

const TIENE_SGR = /\x1b\[[0-9;]*m/;

function colorizeCiscoOutput(text: string): string {
  if (!text || TIENE_SGR.test(text)) return text;

  return text.replace(CISCO_TOKENS, (...args) => {
    const match = args[0] as string;
    const grupos = args[args.length - 1] as Record<string, string | undefined>;
    for (const nombre in ESTILO_TOKEN) {
      if (grupos[nombre] !== undefined) {
        return `${ESTILO_TOKEN[nombre]}${match}${SGR.reset}`;
      }
    }
    return match;
  });
}

function extractMessage(
  payload: unknown,
  fallback: string,
): string {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "message" in payload &&
    typeof (payload as { message?: unknown }).message === "string"
  ) {
    return (payload as { message: string }).message;
  }
  return fallback;
}

interface TerminalConsoleProps {
  role: TerminalRole;
  className?: string;
}

export function TerminalConsole({ role, className }: TerminalConsoleProps) {
  const t = useT();
  const tRef = useRef(t);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);

  const ajustarRef = useRef<(() => void) | null>(null);
  const pendingEchoRef = useRef("");
  const passwordModeRef = useRef(false);

  // Registro de comandos escritos por el usuario (para "Solo comandos")
  const lineaActualRef = useRef("");
  const comandosRef = useRef<string[]>([]);

  const confirmedOpenRef = useRef<string | null>(null);
  const hadSessionRef = useRef(false);
  const readOnly = role === "USER";
  const status = useTerminalStore((s) => s.status);
  const deviceName = useTerminalStore((s) => s.activeSessionDevice);
  const injections = useTerminalStore((s) => s.pendingInjections);
  const reconnectTick = useTerminalStore((s) => s.reconnectTick);

  // La preferencia se lee de localStorage al inicializar el estado, NO en un efecto:
  // `setPrefs(leerPrefs())` dentro de `useEffect` es un setState sincrónico en efecto,
  // que provoca renders en cascada (regla `react-hooks/set-state-in-effect`).
  const [prefs, setPrefs] = useState<PrefsTerminal>(() => leerPrefs());

  const [hayContenido, setHayContenido] = useState(false);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  // Contador visible en el menú (los refs no provocan re-render)
  const [totalComandos, setTotalComandos] = useState(0);

  /** Agrega un comando al registro y actualiza el contador. */
  const registrarComando = useCallback((comando: string) => {
    const limpio = comando.trim();
    if (!limpio) return;
    const lista = comandosRef.current;
    lista.push(limpio);
    if (lista.length > MAX_COMANDOS) lista.shift();
    setTotalComandos(lista.length);
  }, []);

  /** Vacía el registro (al iniciar una sesión nueva). */
  const reiniciarRegistroComandos = useCallback(() => {
    comandosRef.current = [];
    lineaActualRef.current = "";
    setTotalComandos(0);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      theme: TEMAS[leerModo()],
      fontFamily: resolverFuente(),
      ...opcionesDePrefs(leerPrefs()),
      lineHeight: 1.3,
      letterSpacing: 0,
      cursorBlink: true,
      cursorStyle: "block",
      cursorInactiveStyle: "outline",
      scrollback: 5000,
      disableStdin: readOnly,

      drawBoldTextInBrightColors: true,

      minimumContrastRatio: 4.5,
    });
    termRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);

    try {
      fit.fit();
    } catch {
      // el contenedor aún no tiene tamaño
    }

    const socket = getSocket();
    const store = useTerminalStore;

    const emitResize = () => {
      if (store.getState().status !== "CONNECTED") return;
      socket.emit("terminal:resize", { rows: term.rows, cols: term.cols });
    };

    const ajustar = () => {
      try {
        fit.fit();
      } catch {
        // idem
      }
      emitResize();
    };
    ajustarRef.current = ajustar;

    const observadorTema = new MutationObserver(() => {
      term.options.theme = TEMAS[leerModo()];
    });
    observadorTema.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    if (!readOnly) {
      term.onData((data) => {
        const { localEcho, status: currentStatus } = store.getState();
        if (
          localEcho &&
          currentStatus === "CONNECTED" &&
          !passwordModeRef.current
        ) {
          for (const ch of Array.from(data)) {
            if (ch === "\r" || ch === "\n") continue;
            if (ch === "\x7f" || ch === "\x08") {
              if (pendingEchoRef.current.length > 0) {
                term.write("\b \b");
                pendingEchoRef.current = pendingEchoRef.current.slice(0, -1);
              }
              continue;
            }
            const codePoint = ch.codePointAt(0) ?? 0;
            if (codePoint >= 0x20 && codePoint !== 0x7f) {
              term.write(ch);
              pendingEchoRef.current = (pendingEchoRef.current + ch).slice(
                -256,
              );
            }
          }
        }

        // Registro de comandos (se omiten contraseñas).
        // Las teclas especiales (flechas, Inicio, Fin…) llegan como una
        // secuencia que empieza con ESC: se ignoran para no ensuciar la línea.
        if (!passwordModeRef.current && !data.startsWith("\x1b")) {
          for (const ch of Array.from(data)) {
            if (ch === "\r" || ch === "\n") {
              registrarComando(lineaActualRef.current);
              lineaActualRef.current = "";
            } else if (ch === "\x7f" || ch === "\x08") {
              lineaActualRef.current = lineaActualRef.current.slice(0, -1);
            } else if (ch === "\x03") {
              // Ctrl+C descarta la línea en curso
              lineaActualRef.current = "";
            } else if ((ch.codePointAt(0) ?? 0) >= 0x20) {
              lineaActualRef.current += ch;
            }
          }
        }

        socket.emit("terminal:data", data);
        if (data.includes("\r")) passwordModeRef.current = false;
      });
    }

    const onTerminalData = (chunk: unknown) => {
      let text = typeof chunk === "string" ? chunk : String(chunk ?? "");

      if (store.getState().localEcho && pendingEchoRef.current.length > 0) {
        let i = 0;
        while (
          i < text.length &&
          i < pendingEchoRef.current.length &&
          text[i] === pendingEchoRef.current[i]
        ) {
          i++;
        }
        if (
          i > 0 &&
          (i === text.length || i === pendingEchoRef.current.length)
        ) {
          pendingEchoRef.current = pendingEchoRef.current.slice(i);
          text = text.slice(i);
        } else {
          pendingEchoRef.current = "";
        }
      }

      if (
        /password\s*:?\s*$/i.test(text) ||
        /contrase(ñ|n)a\s*:?\s*$/i.test(text)
      ) {
        passwordModeRef.current = true;
      }

      setHayContenido(true);
      term.write(colorizeCiscoOutput(text));

      store.getState().appendBuffer(text);
    };

    const confirmarAperturaPendiente = async (
      requestId: string,
      body: { accepted: boolean; sessionId?: string; error?: string },
    ) => {
      if (confirmedOpenRef.current === requestId) return;
      confirmedOpenRef.current = requestId;
      const result = await confirmTerminalOpen(requestId, body);

      const terminal = useTerminalStore.getState();
      if (terminal.pendingOpenRequest?.requestId === requestId) {
        terminal.clearPendingOpenRequest();
      }
      if (!result.success) {
        notifyError(result.message);
        return;
      }
      if (body.accepted) {
        toast.success(tRef.current.terminal.console.agentOpened);
      }
    };

    const onConnected = (payload: unknown) => {
      hadSessionRef.current = true;
      const type =
        typeof payload === "object" && payload !== null && "type" in payload
          ? String((payload as { type?: unknown }).type ?? "")
          : "";
      const sessionId =
        typeof payload === "object" &&
        payload !== null &&
        "sessionId" in payload &&
        typeof (payload as { sessionId?: unknown }).sessionId === "string"
          ? (payload as { sessionId: string }).sessionId
          : socket.id;
      const providerId =
        typeof payload === "object" &&
        payload !== null &&
        "providerId" in payload &&
        (typeof (payload as { providerId?: unknown }).providerId === "string" ||
          (payload as { providerId?: unknown }).providerId === null)
          ? (payload as { providerId: string | null }).providerId
          : null;

      useTerminalStore.getState().setActiveSessionInfo({
        sessionId,
        protocol: type || null,
        providerId,
      });
      store.getState().setStatus("CONNECTED");
      store.getState().setTerminalBusy(false);
      store.getState().clearInjections();
      pendingEchoRef.current = "";

      // Nueva sesión: se empieza un registro de comandos limpio
      reiniciarRegistroComandos();

      setHayContenido(true);
      term.writeln(
        `\r\n${SGR.bold}${SGR.green}●${SGR.reset} ${SGR.bold}${interp(
          tRef.current.terminal.console.sessionStarted,
          {
            type: type || tRef.current.terminal.console.sessionRemote,
          },
        )}${SGR.reset}\r\n`,
      );

      ajustar();

      const pendiente = store.getState().pendingOpenRequest;
      if (pendiente) {
        void confirmarAperturaPendiente(pendiente.requestId, {
          accepted: true,
          sessionId,
        });
      }
    };

    const onError = (payload: unknown) => {
      const message = extractMessage(
        payload,
        tRef.current.terminal.console.unknownError,
      );
      const pendiente = store.getState().pendingOpenRequest;
      if (pendiente) {
        void confirmarAperturaPendiente(pendiente.requestId, {
          accepted: false,
          error: message,
        });
      }
      store.getState().setStatus("DISCONNECTED");
      useTerminalStore.getState().clearActiveSessionInfo();
      store.getState().setTerminalBusy(false);
      pendingEchoRef.current = "";
      setHayContenido(true);
      term.writeln(
        `\r\n${SGR.bold}${SGR.red}[${
          tRef.current.terminal.console.errorLabel
        }]${SGR.reset} ${message}\r\n`,
      );
      notifyError(message);
    };

    const onClosed = () => {
      pendingEchoRef.current = "";
      const pendiente = store.getState().pendingOpenRequest;
      if (pendiente) {
        void confirmarAperturaPendiente(pendiente.requestId, {
          accepted: false,
          error: tRef.current.terminal.console.connectionClosedEarly,
        });
      }
      const teniaSesion = hadSessionRef.current;
      hadSessionRef.current = false;
      if (store.getState().status === "CONNECTING") return;
      store.getState().setStatus("DISCONNECTED");
      store.getState().setTerminalBusy(false);
      useTerminalStore.getState().clearActiveSessionInfo();
      if (teniaSesion) {
        term.writeln(
          `\r\n${SGR.bold}${SGR.yellow}[${
            tRef.current.terminal.console.connectionClosed
          }]${SGR.reset}\r\n`,
        );
      }
    };

    const onTerminalBusy = () =>
      useTerminalStore.getState().setTerminalBusy(true);
    const onTerminalFree = () =>
      useTerminalStore.getState().setTerminalBusy(false);

    socket.on("terminal:data", onTerminalData);
    socket.on("terminal:connected", onConnected);
    socket.on("terminal:error", onError);
    socket.on("terminal:closed", onClosed);
    socket.on("terminal:busy", onTerminalBusy);
    socket.on("terminal:free", onTerminalFree);

    const unsubscribeBusy = useTerminalStore.subscribe((state) => {
      term.options.disableStdin = readOnly || state.terminalBusy;
    });

    const unsubscribeEcho = useTerminalStore.subscribe((state, prev) => {
      if (prev.localEcho && !state.localEcho) pendingEchoRef.current = "";
    });

    const observer = new ResizeObserver(() => ajustar());
    observer.observe(container);

    return () => {
      observer.disconnect();
      observadorTema.disconnect();
      unsubscribeBusy();
      unsubscribeEcho();
      socket.off("terminal:data", onTerminalData);
      socket.off("terminal:connected", onConnected);
      socket.off("terminal:error", onError);
      socket.off("terminal:closed", onClosed);
      socket.off("terminal:busy", onTerminalBusy);
      socket.off("terminal:free", onTerminalFree);
      if (socket.connected) socket.emit("terminal:disconnect");
      useTerminalStore.getState().clearActiveSessionInfo();
      ajustarRef.current = null;
      term.dispose();
      termRef.current = null;
    };
  }, [readOnly, registrarComando, reiniciarRegistroComandos]);

  useEffect(() => {
    const term = termRef.current;
    if (!term || injections.length === 0) return;
    const ahora = Date.now();
    for (const inj of injections) {
      if (ahora - inj.createdAt > 60_000) continue;

      for (const cmd of inj.commands) registrarComando(cmd);

      const line = inj.commands.join(" ; ");
      term.write(
        `\r\n${SGR.bold}${SGR.cyan}[${
          tRef.current.terminal.console.assistantTag
        }]${SGR.reset} ${
          inj.routed ? "" : tRef.current.terminal.console.directConnection
        } ➔ ${SGR.bold}${SGR.yellow}${line}${SGR.reset}\r\n`,
      );
    }
    useTerminalStore.getState().clearInjections();
  }, [injections, registrarComando]);

  useEffect(() => {
    if (reconnectTick <= 0) return;
    const payload = useTerminalStore.getState().lastConnectPayload;
    if (!payload) {
      useTerminalStore.setState({ reconnectTick: 0 });
      return;
    }
    const socket = getSocket();
    if (socket.connected) socket.emit("terminal:disconnect");
    useTerminalStore.getState().setStatus("CONNECTING");
    socket.emit("terminal:connect", payload);
    useTerminalStore.setState({ reconnectTick: 0 });
  }, [reconnectTick]);

  const actualizarPrefs = useCallback((cambio: Partial<PrefsTerminal>) => {
    const siguiente: PrefsTerminal = {
      ...leerPrefs(),
      ...cambio,
    };
    siguiente.fontSize = Math.min(
      FONT_MAX,
      Math.max(FONT_MIN, Math.round(siguiente.fontSize)),
    );
    guardarPrefs(siguiente);
    setPrefs(siguiente);
    const term = termRef.current;
    if (term) {
      const opciones = opcionesDePrefs(siguiente);
      term.options.fontSize = opciones.fontSize;
      term.options.fontWeight = opciones.fontWeight;
      term.options.fontWeightBold = opciones.fontWeightBold;

      requestAnimationFrame(() => ajustarRef.current?.());
    }
  }, []);

  const limpiar = useCallback(() => {
    termRef.current?.clear();
  }, []);

  const copiarSeleccion = useCallback(() => {
    const seleccion = termRef.current?.getSelection() ?? "";
    if (!seleccion) {
      toast.info(t.terminal.console.toasts.selectText);
      return;
    }
    void navigator.clipboard
      .writeText(seleccion)
      .then(() => toast.success(t.terminal.console.toasts.copied))
      .catch(() => notifyError(t.terminal.console.toasts.copyError));
  }, [
    t.terminal.console.toasts.copied,
    t.terminal.console.toasts.copyError,
    t.terminal.console.toasts.selectText,
  ]);

  const irAlFinal = useCallback(() => {
    termRef.current?.scrollToBottom();
  }, []);

  /** Opción A: todo lo que se ve en la consola (comandos + salidas). */
  const descargarSesion = useCallback(() => {
    const term = termRef.current;
    if (!term) return;

    const buffer = term.buffer.active;
    const lineas: string[] = [];
    for (let i = 0; i < buffer.length; i++) {
      const linea = buffer.getLine(i);
      if (!linea) continue;
      //  recorta los espacios finales
      const texto = linea.translateToString(true);
      if (linea.isWrapped && lineas.length > 0) {
        lineas[lineas.length - 1] += texto;
      } else {
        lineas.push(texto);
      }
    }

    while (lineas.length > 0 && lineas[lineas.length - 1] === "") lineas.pop();

    if (lineas.length === 0) {
      toast.info(t.terminal.console.toasts.noContent);
      return;
    }

    descargarTexto(lineas.join("\r\n") + "\r\n", deviceName, "sesion");
    toast.success(t.terminal.console.toasts.sessionDownloaded);
  }, [
    deviceName,
    t.terminal.console.toasts.noContent,
    t.terminal.console.toasts.sessionDownloaded,
  ]);

  /** Opción B: solo los comandos escritos por el usuario (y los de la IA). */
  const descargarComandos = useCallback(() => {
    if (comandosRef.current.length === 0) {
      toast.info(t.terminal.console.toasts.noCommands);
      return;
    }
    descargarTexto(
      comandosRef.current.join("\r\n") + "\r\n",
      deviceName,
      "comandos",
    );
    toast.success(t.terminal.console.toasts.commandsDownloaded);
  }, [
    deviceName,
    t.terminal.console.toasts.commandsDownloaded,
    t.terminal.console.toasts.noCommands,
  ]);

  const puntoEstado =
    status === "CONNECTED"
      ? "bg-success"
      : status === "CONNECTING"
        ? "bg-warning animate-pulse"
        : "bg-muted-foreground";
  const textoEstado =
    status === "CONNECTED"
      ? t.terminal.console.status.online
      : status === "CONNECTING"
        ? t.terminal.console.status.connecting
        : t.terminal.console.status.noSession;

  const botonBarra =
    "inline-flex size-8 items-center justify-center rounded-md transition-colors duration-150 hover:bg-black/10 disabled:opacity-40 disabled:hover:bg-transparent dark:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary/15 aria-pressed:text-primary data-[state=open]:bg-black/10 dark:data-[state=open]:bg-white/10";

  return (
    <div
      className={cn(
        "relative flex min-h-0 w-full flex-col overflow-hidden rounded-xl border shadow-sm",
        MARCO,
        className,
      )}
    >
      <div
        className={cn(
          "flex h-10 w-full shrink-0 items-center justify-between gap-3 border-b px-3",
          CABECERA,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", puntoEstado)} />
          <span className={cn("truncate font-mono text-xs font-medium", TEXTO)}>
            {deviceName ?? t.terminal.console.headerFallback}
          </span>
          <span className="hidden font-mono text-[11px] sm:inline">
            {textoEstado}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => actualizarPrefs({ fontSize: prefs.fontSize - 1 })}
            disabled={prefs.fontSize <= FONT_MIN}
            className={botonBarra}
            aria-label={t.terminal.console.fontDecrease}
            title={t.terminal.console.fontDecrease}
          >
            <Minus className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() =>
              actualizarPrefs({ fontSize: PREFS_DEFECTO.fontSize })
            }
            className="h-8 min-w-9 rounded-md px-1 text-center font-mono text-[11px] tabular-nums transition-colors hover:bg-black/10 dark:hover:bg-white/10"
            aria-label={interp(t.terminal.console.fontSizeAria, {
              size: prefs.fontSize,
            })}
            title={t.terminal.console.fontReset}
          >
            {prefs.fontSize}px
          </button>
          <button
            type="button"
            onClick={() => actualizarPrefs({ fontSize: prefs.fontSize + 1 })}
            disabled={prefs.fontSize >= FONT_MAX}
            className={botonBarra}
            aria-label={t.terminal.console.fontIncrease}
            title={t.terminal.console.fontIncrease}
          >
            <Plus className="size-3.5" />
          </button>

          <button
            type="button"
            onClick={() => actualizarPrefs({ bold: !prefs.bold })}
            aria-pressed={prefs.bold}
            className={botonBarra}
            aria-label={
              prefs.bold
                ? t.terminal.console.boldDisable
                : t.terminal.console.boldEnable
            }
            title={
              prefs.bold
                ? t.terminal.console.boldActive
                : t.terminal.console.boldInactive
            }
          >
            <Bold className="size-3.5" />
          </button>

          <span className={cn("mx-1.5 h-4 w-px", SEPARADOR)} aria-hidden />

          <button
            type="button"
            onClick={copiarSeleccion}
            className={botonBarra}
            aria-label={t.terminal.console.copySelection}
            title={t.terminal.console.copySelection}
          >
            <Copy className="size-3.5" />
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={botonBarra}
                aria-label={t.terminal.console.downloadTxt}
                title={t.terminal.console.downloadTxt}
              >
                <Download className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                {t.terminal.console.downloadTxt}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={!hayContenido}
                onSelect={descargarSesion}
                className="cursor-pointer"
              >
                <FileText className="size-4" />
                {t.terminal.console.fullSession}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={totalComandos === 0}
                onSelect={descargarComandos}
                className="cursor-pointer"
              >
                <ListChecks className="size-4" />
                {t.terminal.console.onlyCommands}
                <span className="ml-auto font-mono text-xs tabular-nums text-muted-foreground">
                  {totalComandos}
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <button
            type="button"
            onClick={irAlFinal}
            className={botonBarra}
            aria-label={t.terminal.console.scrollEnd}
            title={t.terminal.console.scrollEnd}
          >
            <ArrowDownToLine className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={limpiar}
            className={botonBarra}
            aria-label={t.terminal.console.clear}
            title={t.terminal.console.clear}
          >
            <Eraser className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="relative min-h-0 w-full flex-1">
        <div ref={containerRef} className="absolute inset-2 md:inset-3" />

        {!hayContenido && status === "DISCONNECTED" && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 text-center">
            <p className={cn("font-mono text-sm font-medium", TEXTO)}>
              {t.terminal.console.emptyTitle}
            </p>
            <p className={cn("max-w-xs text-xs", TEXTO_SUAVE)}>
              {t.terminal.console.emptyBody}
            </p>
          </div>
        )}
      </div>

      {readOnly && status === "CONNECTED" && (
        <div className="pointer-events-none absolute bottom-3 right-3 z-10 rounded-md border border-warning/40 bg-background/90 px-2.5 py-1 text-xs font-medium text-warning">
          {t.terminal.console.readOnly}
        </div>
      )}
    </div>
  );
}

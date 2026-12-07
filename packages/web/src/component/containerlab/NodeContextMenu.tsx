"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  Copy,
  FileText,
  Save,
  Sparkles,
  TerminalSquare,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { notifyError } from "@/lib/notify";
import { useContainerlabStore } from "@/store/containerlabStore";
import { mensajeResultadoEdicion } from "./edicion";
import type { TopologyNode } from "@/service/client/ContainerlabService";
import type { NodeActions } from "./topology";

export interface NodeMenuTarget {
  lab: string | null;
  x: number;
  y: number;
  nodo: TopologyNode;
  ip: string;
}

interface NodeContextMenuProps {
  target: NodeMenuTarget;
  actions: NodeActions;
  onClose: () => void;
}

export default function NodeContextMenu({ target, actions, onClose }: NodeContextMenuProps) {
  const t = useT();
  const removeNode = useContainerlabStore((s) => s.removeNode);
  const busy = useContainerlabStore((s) => s.busy);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const alMousedown = (evento: MouseEvent) => {
      if (!menuRef.current?.contains(evento.target as Node)) onClose();
    };
    const alTecla = (evento: KeyboardEvent) => {
      if (evento.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", alMousedown);
    document.addEventListener("keydown", alTecla);
    return () => {
      document.removeEventListener("mousedown", alMousedown);
      document.removeEventListener("keydown", alTecla);
    };
  }, [onClose]);

  const opciones: Array<{
    clave: string;
    icono: LucideIcon;
    etiqueta: string;
    accion: () => void;
    deshabilitada?: boolean;
  }> = [
    {
      clave: "ip",
      icono: Copy,
      etiqueta: t.containerlab.menu.copyIp,
      accion: () => actions.onCopyIp(target.ip),
      deshabilitada: target.ip === "—",
    },
    {
      clave: "console",
      icono: TerminalSquare,
      etiqueta: t.containerlab.menu.console,
      accion: () => actions.onConsole(target.nodo),
      deshabilitada: !actions.canOperate,
    },
    {
      clave: "logs",
      icono: FileText,
      etiqueta: t.containerlab.menu.logs,
      accion: () => actions.onLogs(target.nodo),
    },
    {
      clave: "save",
      icono: Save,
      etiqueta: t.containerlab.menu.saveConfig,
      accion: () => actions.onSaveConfig(target.nodo),
      deshabilitada: !actions.canOperate,
    },
    {
      clave: "ai",
      icono: Sparkles,
      etiqueta: t.containerlab.menu.askAi,
      accion: () => actions.onAskAi(target.nodo),
    },
    ...(actions.canManage
      ? [
          {
            clave: "delete",
            icono: Trash2,
            etiqueta: t.containerlab.menu.removeFromSchema,
            accion: () => {
              const confirmado = window.confirm(
                interp(t.containerlab.confirm.removeNode, { name: target.nodo.name }),
              );
              if (!confirmado) return;
              const resultado = removeNode(
                target.nodo.name,
                t.containerlab.toasts.nodeRemoved,
              );
              if (!resultado.ok) {
                notifyError(
                  mensajeResultadoEdicion(
                    resultado,
                    t.containerlab.errors as unknown as Record<string, string | undefined>,
                    t.containerlab.toasts.editError,
                  ),
                );
              }
            },
            deshabilitada: busy !== null,
          },
        ]
      : []),
  ];

  if (typeof document === "undefined") return null;
  const x = Math.min(target.x, window.innerWidth - 200);
  const y = Math.min(target.y, window.innerHeight - 260);

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={target.nodo.name}
      style={{ left: x, top: y }}
      className="fixed z-[100] w-48 rounded-lg border border-border bg-card p-1 shadow-xl"
      onContextMenu={(evento) => evento.preventDefault()}
    >
      {opciones.map((opcion) => {
        const IconoOpcion = opcion.icono;
        return (
          <button
            key={opcion.clave}
            type="button"
            role="menuitem"
            disabled={opcion.deshabilitada}
            onClick={() => {
              opcion.accion();
              onClose();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
          >
            <IconoOpcion className="size-3.5 shrink-0 text-muted-foreground" />
            {opcion.etiqueta}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}

"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  FlaskConical,
  Loader2,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import {
  deleteMcpAction,
  getMcpServerAction,
  setMcpToolEnabledAction,
  syncMcpAction,
  testMcpAction,
} from "@/action/McpAction";
import ConfirmDialog from "@/component/ui/ConfirmDialog";
import McpFormDialog from "@/component/mcp/McpFormDialog";
import McpStatusBadge from "@/component/mcp/McpStatusBadge";
import McpToolsList from "@/component/mcp/McpToolsList";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useLocale, useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { notifyError } from "@/lib/notify";
import { DATA_EVENTS, subscribeDataEvent } from "@/lib/dataEvents";
import { playSound } from "@/lib/sounds/playSound";
import { cn } from "@/lib/utils";
import type { McpServer, McpTool } from "@/service/McpService";
import { formatDate } from "@/utils/FormatDate";

interface McpManagerProps {
  initialServers: McpServer[];
  canEdit: boolean;
  canDelete: boolean;
  isAdmin: boolean;
}

function formatearFecha(
  valor: string | null,
  nunca: string,
  dateLocale: string,
): string {
  if (!valor) return nunca;
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) return valor;
  // Mismo patrón que el resto del repo (`formatDate` + `dateLocale` de
  // `useLocale`), con `timeZone: "UTC"` fijo para que SSR y cliente
  // formateen idéntico sin importar locale/zona del servidor o del navegador.
  return formatDate(valor, dateLocale, {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "UTC",
  });
}

function conteoTools(tools: unknown): number {
  return Array.isArray(tools) ? tools.length : 0;
}

export default function McpManager({
  initialServers,
  canEdit,
  canDelete,
  isAdmin,
}: McpManagerProps) {
  const t = useT();
  const router = useRouter();
  const { locale } = useLocale();
  const dateLocale = locale === "en" ? "en-US" : "es-ES";
  // Sin espejo en estado: la lista se deriva siempre de la prop del servidor.
  const servers = initialServers;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<McpServer | null>(null);
  const [deletingServer, setDeletingServer] = useState<McpServer | null>(null);
  const [deletePending, setDeletePending] = useState(false);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [pendingToolId, setPendingToolId] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailTools, setDetailTools] = useState<Record<string, McpTool[]>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);

  useEffect(
    () =>
      subscribeDataEvent(DATA_EVENTS.mcp, () => {
        router.refresh();
      }),
    [router],
  );

  const cargarDetalle = async (id: string, forzar = false) => {
    if (!forzar && detailTools[id]) return;
    setDetailLoadingId(id);
    try {
      const res = await getMcpServerAction(id);
      if (res.success && res.data) {
        setDetailTools((prev) => ({ ...prev, [id]: res.data?.tools ?? [] }));
      } else {
        notifyError(res.message || t.mcp.toasts.toolsLoadFailed);
      }
    } finally {
      setDetailLoadingId(null);
    }
  };

  const invalidarDetalle = (id: string) => {
    setDetailTools((prev) => {
      if (!(id in prev)) return prev;
      const siguiente = { ...prev };
      delete siguiente[id];
      return siguiente;
    });
  };

  const alternarHerramientas = (server: McpServer) => {
    if (expandedId === server.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(server.id);
    void cargarDetalle(server.id);
  };

  const abrirCrear = () => {
    setEditingServer(null);
    setDialogOpen(true);
  };

  const abrirEditar = (server: McpServer) => {
    setEditingServer(server);
    setDialogOpen(true);
  };

  const handleTest = async (server: McpServer) => {
    setTestingId(server.id);
    try {
      const res = await testMcpAction(server.id);
      if (res.success && res.data?.ok) {
        toast.success(
          interp(t.mcp.toasts.testOk, {
            count: conteoTools(res.data.tools),
            ms: res.data.ms,
          }),
        );
        playSound("update");
      } else {
        notifyError(
          res.data?.message || res.message || t.mcp.toasts.testFailed,
        );
      }
    } finally {
      setTestingId(null);
    }
  };

  const handleSync = async (server: McpServer) => {
    setSyncingId(server.id);
    try {
      const res = await syncMcpAction(server.id);
      if (res.success && res.data) {
        toast.success(
          interp(t.mcp.toasts.syncOk, { count: res.data.tools }),
        );
        playSound("update");
        invalidarDetalle(server.id);
        if (expandedId === server.id) {
          await cargarDetalle(server.id, true);
        }
        router.refresh();
      } else {
        notifyError(res.message || t.mcp.toasts.syncFailed);
      }
    } finally {
      setSyncingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deletingServer) return;
    setDeletePending(true);
    try {
      const res = await deleteMcpAction(deletingServer.id);
      if (res.success) {
        toast.success(res.message);
        invalidarDetalle(deletingServer.id);
        if (expandedId === deletingServer.id) setExpandedId(null);
        setDeletingServer(null);
        router.refresh();
      } else {
        notifyError(res.message || t.mcp.toasts.deleteFailed);
      }
    } finally {
      setDeletePending(false);
    }
  };

  const handleToggleTool = async (tool: McpTool, enabled: boolean) => {
    setPendingToolId(tool.id);
    try {
      const res = await setMcpToolEnabledAction(tool.id, enabled);
      if (res.success) {
        toast.success(res.message);
        router.refresh();
        setDetailTools((prev) => {
          const actuales = prev[tool.mcpServerId ?? ""];
          if (!actuales) return prev;
          return {
            ...prev,
            [tool.mcpServerId ?? ""]: actuales.map((item) =>
              item.id === tool.id ? { ...item, enabled } : item,
            ),
          };
        });
      } else {
        notifyError(res.message || t.mcp.toasts.toolToggleFailed);
      }
    } finally {
      setPendingToolId(null);
    }
  };

  const handleDialogSaved = (saved: McpServer | null) => {
    if (saved) invalidarDetalle(saved.id);
    router.refresh();
  };

  const lineaConexion = (server: McpServer): string => {
    if (server.transport === "STDIO") {
      const args = (server.args ?? []).join(" ");
      return [server.command, args].filter(Boolean).join(" ");
    }
    return server.url ?? "";
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 rounded-xl border border-border/40 bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between md:p-5">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Plug className="size-6 text-primary" />
            {t.mcp.title}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">{t.mcp.subtitle}</p>
        </div>
        {canEdit && (
          <Button onClick={abrirCrear} className="gap-2 self-start sm:self-auto shrink-0">
            <Plus className="size-4" />
            {t.mcp.new}
          </Button>
        )}
      </div>

      {servers.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/60 p-8 text-center">
          <Plug className="mx-auto mb-2 size-6 text-muted-foreground/50" />
          <p className="text-sm text-muted-foreground">{t.mcp.empty.title}</p>
          <p className="mt-1 text-xs text-muted-foreground/80">
            {t.mcp.empty.hint}
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {servers.map((server) => {
            const probando = testingId === server.id;
            const sincronizando = syncingId === server.id;
            const expandido = expandedId === server.id;
            const conexion = lineaConexion(server);

            return (
              <li
                key={server.id}
                className="rounded-lg border border-border/60 bg-card/40 p-3 sm:p-4"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-medium">
                    {server.name}
                  </span>
                  <Badge variant="outline" className="gap-1 font-mono text-[10px]">
                    <Plug className="size-2.5" />@{server.slug}
                  </Badge>
                  <McpStatusBadge status={server.status} />
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    {server.transport}
                  </Badge>
                  {!server.enabled && (
                    <Badge variant="secondary" className="text-[10px]">
                      {t.mcp.card.disabled}
                    </Badge>
                  )}
                </div>

                {server.description && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {server.description}
                  </p>
                )}
                {conexion && (
                  <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                    {conexion}
                  </p>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  <span>
                    {interp(t.mcp.card.toolsCount, {
                      count: server.toolCount,
                    })}
                  </span>
                  {server.autoLoad && <span>· {t.mcp.card.autoLoad}</span>}
                  {server.autoApprove && (
                    <span>· {t.mcp.card.autoApprove}</span>
                  )}
                  <span>
                    · {t.mcp.card.lastChecked}:{" "}
                    {formatearFecha(server.lastCheckedAt, t.mcp.card.never, dateLocale)}
                  </span>
                  <span>
                    · {t.mcp.card.lastSync}:{" "}
                    {formatearFecha(server.syncedAt, t.mcp.card.never, dateLocale)}
                  </span>
                </div>

                {server.lastError && (
                  <p className="mt-1.5 text-[11px] break-words text-destructive">
                    {t.mcp.card.lastError}: {server.lastError}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  {canEdit && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={probando || sincronizando}
                        onClick={() => void handleTest(server)}
                        aria-label={interp(t.mcp.actions.testAria, {
                          name: server.name,
                        })}
                        className="gap-1.5"
                      >
                        {probando ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <FlaskConical className="size-3.5" />
                        )}
                        {probando ? t.mcp.actions.testing : t.mcp.actions.test}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={probando || sincronizando}
                        onClick={() => void handleSync(server)}
                        aria-label={interp(t.mcp.actions.syncAria, {
                          name: server.name,
                        })}
                        className="gap-1.5"
                      >
                        {sincronizando ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="size-3.5" />
                        )}
                        {sincronizando
                          ? t.mcp.actions.syncing
                          : t.mcp.actions.sync}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => alternarHerramientas(server)}
                        aria-label={interp(t.mcp.actions.toolsAria, {
                          name: server.name,
                        })}
                        aria-expanded={expandido}
                        className="gap-1.5"
                      >
                        <Wrench className="size-3.5" />
                        {expandido
                          ? t.mcp.actions.hideTools
                          : t.mcp.actions.showTools}
                        <ChevronDown
                          className={cn(
                            "size-3.5 transition-transform",
                            expandido && "rotate-180",
                          )}
                        />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => abrirEditar(server)}
                        aria-label={interp(t.mcp.actions.editAria, {
                          name: server.name,
                        })}
                        className="cursor-pointer"
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                    </>
                  )}
                  {canDelete && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setDeletingServer(server)}
                      aria-label={interp(t.mcp.actions.deleteAria, {
                        name: server.name,
                      })}
                      className="cursor-pointer text-destructive hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>

                {expandido && (
                  <div className="mt-3 border-t border-border/60 pt-3">
                    {detailLoadingId === server.id ? (
                      <p className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Spinner />
                        {t.common.loading}
                      </p>
                    ) : (
                      <McpToolsList
                        tools={detailTools[server.id] ?? []}
                        canEdit={canEdit}
                        pendingToolId={pendingToolId}
                        onToggleEnabled={(tool, enabled) =>
                          void handleToggleTool(tool, enabled)
                        }
                      />
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <McpFormDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditingServer(null);
        }}
        server={editingServer}
        isAdmin={isAdmin}
        onSaved={handleDialogSaved}
      />

      <ConfirmDialog
        open={deletingServer !== null}
        onOpenChange={(open) => {
          if (!open && !deletePending) setDeletingServer(null);
        }}
        title={t.mcp.actions.delete}
        description={
          deletingServer
            ? interp(t.mcp.toasts.deleteConfirm, { name: deletingServer.name })
            : undefined
        }
        confirmLabel={t.mcp.actions.delete}
        cancelLabel={t.common.cancel}
        destructive
        pending={deletePending}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}

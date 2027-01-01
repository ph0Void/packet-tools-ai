"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Cpu,
  Edit2,
  KeyRound,
  Link2,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import {
  DATA_EVENTS,
  emitDataEvent,
  subscribeDataEvent,
} from "@/lib/dataEvents";
import { playSound } from "@/lib/sounds/playSound";
import {
  deleteModelProviderByIdAction,
  deleteProviderConnectionAction,
  getAllModelProvidersAction,
  getProviderConnectionsAction,
  updateModelProviderPartialAction,
} from "@/action/ConfigAction";
import type {
  ModelProvider,
  ProviderConnection,
  ProviderConnectionModel,
  ProviderConnectionsData,
} from "@/service/ConfigService";
import ConfirmDialog from "@/component/ui/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import ModelEditDialog from "./ModelEditDialog";
import ProviderConnectionDialog, {
  ETIQUETAS_PROVEEDOR,
  type ModoDialogoConexion,
} from "./ProviderConnectionDialog";

/**
 * Normaliza la respuesta de conexiones de forma defensiva: se acepta la forma
 * del contrato `{ connections, orphanModels }` y, si el backend no está aún
 * disponible, la lista legacy se muestra como modelos huérfanos.
 */
function normalizarDatos(
  datos: unknown,
): ProviderConnectionsData | null {
  if (!datos || typeof datos !== "object") return null;

  const normalizarModelo = (
    modelo: ProviderConnectionModel,
  ): ProviderConnectionModel => ({
    ...modelo,
    typeModel: modelo.typeModel ?? "CHAT",
    isActive: Boolean(modelo.isActive),
  });

  if (Array.isArray(datos)) {
    return {
      connections: [],
      orphanModels: (datos as ProviderConnectionModel[]).map(
        normalizarModelo,
      ),
    };
  }

  const registro = datos as Partial<ProviderConnectionsData>;
  const connections = (registro.connections ?? []).map((conexion) => ({
    ...conexion,
    models: (conexion.models ?? []).map(normalizarModelo),
    modelCount: conexion.modelCount ?? conexion.models?.length ?? 0,
  }));
  return {
    connections,
    orphanModels: (registro.orphanModels ?? []).map(normalizarModelo),
  };
}

interface DialogoConexionEstado {
  mode: ModoDialogoConexion;
  connection?: ProviderConnection;
}

export default function ModelProvidersManager() {
  const t = useT();
  const router = useRouter();
  const [connections, setConnections] = useState<ProviderConnection[]>([]);
  const [orphanModels, setOrphanModels] = useState<
    ProviderConnectionModel[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [dialogoConexion, setDialogoConexion] =
    useState<DialogoConexionEstado | null>(null);
  const [modeloEditando, setModeloEditando] =
    useState<ProviderConnectionModel | null>(null);
  const [conexionAEliminar, setConexionAEliminar] =
    useState<ProviderConnection | null>(null);
  const [modeloAEliminar, setModeloAEliminar] =
    useState<ProviderConnectionModel | null>(null);
  const [eliminandoConexion, setEliminandoConexion] = useState(false);
  const [eliminandoModelo, setEliminandoModelo] = useState(false);
  const [togglingIds, setTogglingIds] = useState<ReadonlySet<string>>(
    new Set(),
  );

  const providerLabel = (provider: string) =>
    provider === "CUSTOM"
      ? t.configuration.models.providers.custom
      : (ETIQUETAS_PROVEEDOR[provider] ?? provider);

  const loadConnections = useCallback(
    async (mostrarCargando = false) => {
      if (mostrarCargando) setLoading(true);
      const result = await getProviderConnectionsAction();
      const datos = result.success ? normalizarDatos(result.data) : null;

      if (datos) {
        setConnections(datos.connections);
        setOrphanModels(datos.orphanModels);
        setLoading(false);
        return;
      }

      // Respaldo legacy: sin endpoint nuevo, la lista anterior sigue visible.
      const legacy = await getAllModelProvidersAction();
      const legacyDatos = legacy.success
        ? normalizarDatos(legacy.data)
        : null;
      if (legacyDatos) {
        setConnections(legacyDatos.connections);
        setOrphanModels(
          legacyDatos.orphanModels.length > 0
            ? legacyDatos.orphanModels
            : (legacy.data as ModelProvider[]).map((m) => ({
                ...m,
                connectionId: null,
                connectionName: null,
              })),
        );
      } else {
        notifyError(
          result.message || t.configuration.models.toasts.loadError,
        );
      }
      setLoading(false);
    },
    [t],
  );

  useEffect(() => {
    queueMicrotask(() => {
      void loadConnections();
    });
  }, [loadConnections]);

  useEffect(
    () =>
      subscribeDataEvent(DATA_EVENTS.models, () => {
        void loadConnections();
      }),
    [loadConnections],
  );

  /** Recarga tras una mutación: refresco de ruta + evento global de modelos. */
  const recargarTrasMutacion = useCallback(() => {
    router.refresh();
    void loadConnections(true);
    emitDataEvent(DATA_EVENTS.models);
  }, [loadConnections, router]);

  const actualizarModeloEnEstado = useCallback(
    (id: string, parche: Partial<ProviderConnectionModel>) => {
      setConnections((prev) =>
        prev.map((conexion) => ({
          ...conexion,
          models: conexion.models.map((m) =>
            m.id === id ? { ...m, ...parche } : m,
          ),
        })),
      );
      setOrphanModels((prev) =>
        prev.map((m) => (m.id === id ? { ...m, ...parche } : m)),
      );
    },
    [],
  );

  const handleToggleActive = async (
    model: ProviderConnectionModel,
    checked: boolean,
  ) => {
    if (togglingIds.has(model.id)) return;
    const anterior = model.isActive;
    // Optimista: se aplica ya y se revierte si el servidor rechaza.
    actualizarModeloEnEstado(model.id, { isActive: checked });
    setTogglingIds((prev) => new Set(prev).add(model.id));

    try {
      const result = await updateModelProviderPartialAction(
        { success: false, message: "" },
        { id: model.id, isActive: checked },
      );
      if (result.success) {
        toast.success(
          checked
            ? t.configuration.models.toasts.activated
            : t.configuration.models.toasts.deactivated,
        );
        playSound("update");
        emitDataEvent(DATA_EVENTS.models);
      } else {
        actualizarModeloEnEstado(model.id, { isActive: anterior });
        notifyError(
          result.message || t.configuration.models.toasts.toggleError,
        );
      }
    } catch {
      actualizarModeloEnEstado(model.id, { isActive: anterior });
      notifyError(t.configuration.models.toasts.toggleError);
    } finally {
      setTogglingIds((prev) => {
        const siguiente = new Set(prev);
        siguiente.delete(model.id);
        return siguiente;
      });
    }
  };

  const handleEliminarConexion = async () => {
    if (!conexionAEliminar || eliminandoConexion) return;
    setEliminandoConexion(true);
    try {
      const result = await deleteProviderConnectionAction(
        conexionAEliminar.id,
      );
      if (result.success) {
        toast.success(
          result.message ||
            t.configuration.models.toasts.connectionDeleted,
        );
        setConexionAEliminar(null);
        recargarTrasMutacion();
      } else {
        notifyError(
          result.message ||
            t.configuration.models.toasts.connectionDeleteError,
        );
      }
    } finally {
      setEliminandoConexion(false);
    }
  };

  const handleEliminarModelo = async () => {
    if (!modeloAEliminar || eliminandoModelo) return;
    setEliminandoModelo(true);
    try {
      const result = await deleteModelProviderByIdAction(modeloAEliminar.id);
      if (result.success) {
        toast.success(
          result.message || t.configuration.models.toasts.deleted,
        );
        setModeloAEliminar(null);
        recargarTrasMutacion();
      } else {
        notifyError(
          result.message || t.configuration.models.toasts.deleteError,
        );
      }
    } finally {
      setEliminandoModelo(false);
    }
  };

  const handleConexionGuardada = (mode: ModoDialogoConexion) => {
    setDialogoConexion(null);
    playSound(mode === "create" ? "create" : "update");
    recargarTrasMutacion();
  };

  const handleModeloGuardado = () => {
    setModeloEditando(null);
    playSound("update");
    recargarTrasMutacion();
  };

  const filaModelo = (m: ProviderConnectionModel) => (
    <tr key={m.id} className="hover:bg-muted/30 transition-colors">
      <td className="p-4 font-semibold text-foreground">
        <span className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-primary shrink-0" />
          {m.name}
        </span>
      </td>
      <td className="p-4">
        <Badge variant="outline" className="font-mono text-xs">
          {providerLabel(m.provider)}
        </Badge>
      </td>
      <td className="p-4 font-mono text-xs text-muted-foreground">
        {m.modelName}
      </td>
      <td className="p-4">
        <Badge
          variant={m.typeModel === "EMBEDDING" ? "secondary" : "default"}
        >
          {m.typeModel || "CHAT"}
        </Badge>
      </td>
      <td className="p-4 font-mono text-xs text-muted-foreground max-w-[160px] truncate">
        {m.baseUrl || t.configuration.models.defaultCloud}
      </td>
      <td className="p-4 font-mono text-xs text-muted-foreground">
        {m.hasApiKey || m.apiKey ? "[configured]" : "—"}
      </td>
      <td className="p-4 text-center">
        <Switch
          checked={m.isActive}
          disabled={togglingIds.has(m.id)}
          onCheckedChange={(checked: boolean) =>
            void handleToggleActive(m, checked)
          }
          aria-label={interp(t.configuration.models.toggleAria, {
            name: m.name,
          })}
        />
      </td>
      <td className="p-4 text-right space-x-1 whitespace-nowrap">
        <Button
          size="icon"
          variant="ghost"
          aria-label={interp(t.configuration.models.editAria, {
            name: m.name,
          })}
          onClick={() => setModeloEditando(m)}
        >
          <Edit2 className="w-4 h-4" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="text-destructive hover:bg-destructive/10"
          aria-label={interp(t.configuration.models.deleteAria, {
            name: m.name,
          })}
          onClick={() => setModeloAEliminar(m)}
        >
          <Trash2 className="w-4 h-4" />
        </Button>
      </td>
    </tr>
  );

  const sinFilas = connections.length === 0 && orphanModels.length === 0;

  return (
    <section className="rounded-xl border border-border bg-card p-4 md:p-6 shadow-sm space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-primary/10 text-primary">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold tracking-tight">
              {t.configuration.models.title}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t.configuration.models.description}
            </p>
          </div>
        </div>
        <Button
          onClick={() => setDialogoConexion({ mode: "create" })}
          className="gap-2 w-full sm:w-auto"
        >
          <Plus className="w-4 h-4" /> {t.configuration.models.add}
        </Button>
      </div>

      <div className="relative rounded-xl border border-border overflow-hidden">
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/50 text-xs font-semibold text-muted-foreground uppercase border-b border-border">
              <tr>
                <th className="p-4">{t.configuration.models.columnName}</th>
                <th className="p-4">{t.configuration.models.columnProvider}</th>
                <th className="p-4">{t.configuration.models.columnModel}</th>
                <th className="p-4">{t.configuration.models.columnType}</th>
                <th className="p-4">{t.configuration.models.columnUrl}</th>
                <th className="p-4">{t.configuration.models.columnApiKey}</th>
                <th className="p-4 text-center">
                  {t.configuration.models.columnStatus}
                </th>
                <th className="p-4 text-right">
                  {t.configuration.models.columnActions}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td
                    colSpan={8}
                    className="p-8 text-center text-muted-foreground"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Spinner /> {t.configuration.models.loading}
                    </span>
                  </td>
                </tr>
              ) : sinFilas ? (
                <tr>
                  <td
                    colSpan={8}
                    className="p-8 text-center text-muted-foreground"
                  >
                    {t.configuration.models.noConnections}
                  </td>
                </tr>
              ) : (
                <>
                  {connections.map((conexion) => (
                    <React.Fragment key={conexion.id}>
                      <tr className="bg-muted/50">
                        <td colSpan={8} className="p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link2
                              className="h-4 w-4 shrink-0 text-primary"
                              aria-hidden="true"
                            />
                            <span className="font-semibold text-foreground">
                              {conexion.name}
                            </span>
                            <Badge
                              variant="outline"
                              className="font-mono text-xs"
                            >
                              {providerLabel(conexion.provider)}
                            </Badge>
                            <Badge variant="secondary" className="text-xs">
                              {interp(
                                t.configuration.models.modelsCount,
                                {
                                  count:
                                    conexion.modelCount ??
                                    conexion.models.length,
                                },
                              )}
                            </Badge>
                            <span className="hidden max-w-[220px] truncate font-mono text-xs text-muted-foreground md:inline">
                              {conexion.baseUrl ||
                                t.configuration.models.defaultCloud}
                            </span>
                            <span className="hidden items-center gap-1 font-mono text-xs text-muted-foreground sm:inline-flex">
                              <KeyRound
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              {conexion.apiKey ? "[configured]" : "—"}
                            </span>
                            <span className="ml-auto flex flex-wrap items-center gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="gap-1.5"
                                aria-label={interp(
                                  t.configuration.models.editConnectionAria,
                                  { name: conexion.name },
                                )}
                                onClick={() =>
                                  setDialogoConexion({
                                    mode: "edit",
                                    connection: conexion,
                                  })
                                }
                              >
                                <Edit2 className="h-3.5 w-3.5" />
                                {t.configuration.models.editConnection}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="gap-1.5"
                                aria-label={interp(
                                  t.configuration.models.addModelsAria,
                                  { name: conexion.name },
                                )}
                                onClick={() =>
                                  setDialogoConexion({
                                    mode: "add-models",
                                    connection: conexion,
                                  })
                                }
                              >
                                <Plus className="h-3.5 w-3.5" />
                                {t.configuration.models.addModels}
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="text-destructive hover:bg-destructive/10"
                                aria-label={interp(
                                  t.configuration.models
                                    .deleteConnectionAria,
                                  { name: conexion.name },
                                )}
                                onClick={() =>
                                  setConexionAEliminar(conexion)
                                }
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </span>
                          </div>
                        </td>
                      </tr>
                      {conexion.models.map(filaModelo)}
                    </React.Fragment>
                  ))}

                  {orphanModels.length > 0 && (
                    <>
                      <tr className="bg-muted/50">
                        <td colSpan={8} className="p-3">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="font-semibold text-foreground">
                              {t.configuration.models.orphanSection}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {
                                t.configuration.models
                                  .orphanDescription
                              }
                            </span>
                          </div>
                        </td>
                      </tr>
                      {orphanModels.map(filaModelo)}
                    </>
                  )}
                </>
              )}
            </tbody>
          </table>
        </div>
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-10 rounded-r-xl bg-gradient-to-l from-card to-transparent sm:hidden" />
      </div>

      {dialogoConexion && (
        <ProviderConnectionDialog
          open
          mode={dialogoConexion.mode}
          connection={dialogoConexion.connection}
          onOpenChange={(abierto) => {
            if (!abierto) setDialogoConexion(null);
          }}
          onSaved={() => handleConexionGuardada(dialogoConexion.mode)}
        />
      )}

      {modeloEditando && (
        <ModelEditDialog
          open
          model={modeloEditando}
          onOpenChange={(abierto) => {
            if (!abierto) setModeloEditando(null);
          }}
          onSaved={handleModeloGuardado}
        />
      )}

      <ConfirmDialog
        open={conexionAEliminar !== null}
        onOpenChange={(abierto) => {
          if (!abierto && !eliminandoConexion) setConexionAEliminar(null);
        }}
        title={t.configuration.models.deleteConnectionTitle}
        description={
          conexionAEliminar
            ? interp(t.configuration.models.deleteConnectionConfirm, {
                name: conexionAEliminar.name,
                count:
                  conexionAEliminar.modelCount ??
                  conexionAEliminar.models.length,
              })
            : undefined
        }
        confirmLabel={t.configuration.models.deleteConnection}
        cancelLabel={t.common.cancel}
        destructive
        pending={eliminandoConexion}
        onConfirm={() => void handleEliminarConexion()}
      />

      <ConfirmDialog
        open={modeloAEliminar !== null}
        onOpenChange={(abierto) => {
          if (!abierto && !eliminandoModelo) setModeloAEliminar(null);
        }}
        title={t.common.delete}
        description={
          modeloAEliminar
            ? interp(t.configuration.models.toasts.deleteConfirm, {
                name: modeloAEliminar.name,
              })
            : undefined
        }
        confirmLabel={t.common.delete}
        cancelLabel={t.common.cancel}
        destructive
        pending={eliminandoModelo}
        onConfirm={() => void handleEliminarModelo()}
      />
    </section>
  );
}

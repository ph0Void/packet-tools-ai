"use client";

import React, { useEffect, useRef, useState } from "react";
import { Globe, Key, Loader2, PlugZap, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import {
  addConnectionModelsAction,
  createProviderConnectionAction,
  discoverModelsAction,
  updateProviderConnectionAction,
} from "@/action/ConfigAction";
import type {
  DiscoveredModel,
  DiscoveryResult,
  ProviderConnection,
} from "@/service/ConfigService";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import ModelDiscoveryList from "./ModelDiscoveryList";
import {
  contarSeleccionados,
  seleccionAInputs,
  type SeleccionDescubierta,
} from "./modelDiscovery";

/**
 * Espejo del enum `AiProvider` de Prisma. Si se añade un valor al enum hay que
 * añadirlo aquí o el panel no deja elegirlo. Lo comparte el manager agrupado.
 */
export const PROVIDERS = [
  "OPENAI",
  "GOOGLE",
  "OPENROUTER",
  "ANTHROPIC",
  "OLLAMA",
  "LMSTUDIO",
  "CUSTOM",
  "GROK",
  "DEEPSEEK",
  "ZAI",
  "XIAOMI",
  "QWEN",
  "MOONSHOT",
  "META",
] as const;

/** Nombre legible para el `<SelectItem>`: el valor crudo del enum no dice nada al usuario. */
export const ETIQUETAS_PROVEEDOR: Record<string, string> = {
  OPENAI: "OpenAI",
  GOOGLE: "Google Gemini",
  OPENROUTER: "OpenRouter",
  ANTHROPIC: "Anthropic (Claude)",
  OLLAMA: "Ollama",
  LMSTUDIO: "LM Studio",
  GROK: "xAI · Grok",
  DEEPSEEK: "DeepSeek",
  ZAI: "Z.ai · GLM",
  XIAOMI: "Xiaomi · MiMo",
  QWEN: "Qwen · DashScope",
  MOONSHOT: "Moonshot · Kimi",
  META: "Meta · Llama",
};

export const LOCAL_PROVIDERS = ["OLLAMA", "LMSTUDIO", "CUSTOM"];

/** Endpoint por defecto por proveedor (OpenAI-compatible y APIs oficiales). */
export const URL_POR_DEFECTO: Record<string, string> = {
  OPENAI: "https://api.openai.com/v1",
  GOOGLE: "https://generativelanguage.googleapis.com/v1beta",
  ANTHROPIC: "https://api.anthropic.com/v1",
  OPENROUTER: "https://openrouter.ai/api/v1",
  OLLAMA: "http://localhost:11434/v1",
  LMSTUDIO: "http://localhost:1234/v1",
  GROK: "https://api.x.ai/v1",
  DEEPSEEK: "https://api.deepseek.com/v1",
  ZAI: "https://api.z.ai/api/paas/v4",
  XIAOMI: "https://api.xiaomimimo.com/v1",
  QWEN: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  MOONSHOT: "https://api.moonshot.ai/v1",
  META: "https://api.llama.com/compat/v1",
};

export type ModoDialogoConexion = "create" | "edit" | "add-models";

interface ProviderConnectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: ModoDialogoConexion;
  connection?: ProviderConnection;
  onSaved: () => void;
}

export default function ProviderConnectionDialog({
  open,
  onOpenChange,
  mode,
  connection,
  onSaved,
}: ProviderConnectionDialogProps) {
  const t = useT();
  const esCrear = mode === "create";
  const esEditar = mode === "edit";
  const esAgregar = mode === "add-models";
  // Solo con clave guardada tiene sentido el placeholder «[configured]» y la nota de conservarla.
  const tieneClaveGuardada = Boolean(connection?.apiKey);

  const [provider, setProvider] = useState<string>(
    connection?.provider || "OPENAI",
  );
  const [nombre, setNombre] = useState<string>(connection?.name ?? "");
  const [baseUrl, setBaseUrl] = useState<string>(
    connection?.baseUrl ?? (esCrear ? (URL_POR_DEFECTO.OPENAI ?? "") : ""),
  );
  const [apiKey, setApiKey] = useState("");
  const [modelos, setModelos] = useState<DiscoveredModel[]>([]);
  const [seleccion, setSeleccion] = useState<SeleccionDescubierta>({});
  const [descubriendo, setDescubriendo] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [errorDescubrimiento, setErrorDescubrimiento] = useState<string | null>(
    null,
  );
  const autoDescubiertoRef = useRef<string | null>(null);

  const etiquetaProveedor = (valor: string) =>
    valor === "CUSTOM"
      ? t.configuration.models.providers.custom
      : (ETIQUETAS_PROVEEDOR[valor] ?? valor);

  const esLocal = LOCAL_PROVIDERS.includes(provider);
  const totalSeleccionados = contarSeleccionados(seleccion);

  const handleCambiarProveedor = (nuevo: string) => {
    const anterior = URL_POR_DEFECTO[provider];
    const actual = baseUrl.trim();
    // Se sustituye la URL solo si estaba vacía o era el default del proveedor anterior.
    if (!actual || actual === anterior) {
      setBaseUrl(URL_POR_DEFECTO[nuevo] ?? "");
    }
    setProvider(nuevo);
  };

  const ejecutarDescubrimiento = async (automatico = false) => {
    if (esAgregar) {
      if (!connection) return;
    } else if (esCrear) {
      if (!nombre.trim()) {
        const mensaje = t.configuration.models.connectionDialog.nameRequired;
        setErrorDescubrimiento(mensaje);
        notifyError(mensaje);
        return;
      }
      if (provider === "CUSTOM" && !baseUrl.trim()) {
        const mensaje =
          t.configuration.models.connectionDialog.baseUrlCustomRequired;
        setErrorDescubrimiento(mensaje);
        notifyError(mensaje);
        return;
      }
      if (!esLocal && !apiKey.trim()) {
        const mensaje = t.configuration.models.connectionDialog.apiKeyRequired;
        setErrorDescubrimiento(mensaje);
        notifyError(mensaje);
        return;
      }
    }

    setDescubriendo(true);
    setErrorDescubrimiento(null);
    try {
      const result = await discoverModelsAction(
        { success: false, message: "" },
        esAgregar && connection
          ? {
              provider: connection.provider,
              baseUrl: connection.baseUrl ?? undefined,
              connectionId: connection.id,
            }
          : {
              provider,
              baseUrl: baseUrl.trim() || undefined,
              apiKey: apiKey.trim() || undefined,
            },
      );

      if (result.success) {
        const datos = result.data as
          | DiscoveryResult
          | DiscoveredModel[]
          | null
          | undefined;
        const lista = Array.isArray(datos)
          ? datos
          : (datos?.models ?? []);
        setModelos(
          lista.map((m) => ({
            ...m,
            type: m.type === "EMBEDDING" ? "EMBEDDING" : "CHAT",
            alreadyAdded: Boolean(m.alreadyAdded),
          })),
        );
        setSeleccion({});
        if (!automatico) {
          toast.success(
            result.message || t.configuration.models.toasts.discoverOk,
          );
        }
      } else {
        // El backend devuelve el motivo accionable (401, timeout, URL…): se muestra tal cual.
        const mensaje =
          result.message || t.configuration.models.toasts.discoverError;
        setErrorDescubrimiento(mensaje);
        notifyError(mensaje);
      }
    } catch {
      const mensaje = t.configuration.models.toasts.discoverError;
      setErrorDescubrimiento(mensaje);
      notifyError(mensaje);
    } finally {
      setDescubriendo(false);
    }
  };

  // En modo «agregar» se descubre al abrir usando las credenciales guardadas.
  useEffect(() => {
    if (!open || !esAgregar || !connection) return;
    if (autoDescubiertoRef.current === connection.id) return;
    autoDescubiertoRef.current = connection.id;
    queueMicrotask(() => {
      void ejecutarDescubrimiento(true);
    });
    // Solo al montar/abrir: el resto de dependencias cambia con la interacción.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, esAgregar, connection?.id]);

  const handleGuardar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (guardando || descubriendo) return;

    if (esEditar) {
      if (!connection || !nombre.trim()) {
        notifyError(t.configuration.models.connectionDialog.nameRequired);
        return;
      }
      const claveDigitada = apiKey.trim();
      setGuardando(true);
      try {
        const result = await updateProviderConnectionAction(
          { success: false, message: "" },
          {
            id: connection.id,
            name: nombre.trim(),
            provider,
            baseUrl: baseUrl.trim() || null,
            // Vacía o la máscara `[configured]` conserva la guardada.
            apiKey:
              claveDigitada && claveDigitada !== "[configured]"
                ? claveDigitada
                : undefined,
          },
        );
        if (result.success) {
          toast.success(
            result.message || t.configuration.models.toasts.connectionUpdated,
          );
          onSaved();
        } else {
          notifyError(
            result.message ||
              t.configuration.models.toasts.connectionUpdateError,
          );
        }
      } finally {
        setGuardando(false);
      }
      return;
    }

    const inputs = seleccionAInputs(modelos, seleccion);
    if (inputs.length === 0) {
      notifyError(t.configuration.models.connectionDialog.modelsRequired);
      return;
    }

    setGuardando(true);
    try {
      if (esAgregar && connection) {
        const result = await addConnectionModelsAction(
          { success: false, message: "" },
          { id: connection.id, models: inputs },
        );
        if (result.success) {
          const datos = result.data as
            | {
                added?: number;
                addedModels?: unknown[];
                skipped?: string[];
              }
            | null
            | undefined;
          const agregados =
            datos?.added ?? datos?.addedModels?.length ?? inputs.length;
          toast.success(
            agregados > 0
              ? interp(t.configuration.models.toasts.modelsAdded, {
                  count: agregados,
                })
              : t.configuration.models.toasts.modelsAddedNone,
          );
          onSaved();
        } else {
          notifyError(
            result.message || t.configuration.models.toasts.modelsAddError,
          );
        }
        return;
      }

      if (!nombre.trim()) {
        notifyError(t.configuration.models.connectionDialog.nameRequired);
        return;
      }
      const result = await createProviderConnectionAction(
        { success: false, message: "" },
        {
          name: nombre.trim(),
          provider,
          baseUrl: baseUrl.trim() || undefined,
          apiKey: apiKey.trim() || undefined,
          models: inputs,
        },
      );
      if (result.success) {
        toast.success(
          result.message || t.configuration.models.toasts.connectionSaved,
        );
        onSaved();
      } else {
        notifyError(
          result.message || t.configuration.models.toasts.connectionSaveError,
        );
      }
    } finally {
      setGuardando(false);
    }
  };

  const titulo = esCrear
    ? t.configuration.models.connectionDialog.createTitle
    : esEditar
      ? t.configuration.models.connectionDialog.editTitle
      : t.configuration.models.connectionDialog.addModelsTitle;
  const descripcion = esCrear
    ? t.configuration.models.connectionDialog.createDescription
    : esEditar
      ? t.configuration.models.connectionDialog.editDescription
      : t.configuration.models.connectionDialog.addModelsDescription;

  const guardarDeshabilitado =
    guardando ||
    descubriendo ||
    (esEditar ? !nombre.trim() : totalSeleccionados === 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 border-b border-border px-6 py-4 pr-12">
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>{descripcion}</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={handleGuardar}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="custom-scrollbar min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-6 py-4">
            {esAgregar && connection ? (
              <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-sm">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t.configuration.models.connectionDialog.summaryTitle}
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <p className="text-xs text-muted-foreground">
                      {t.configuration.models.fields.connectionName}
                    </p>
                    <p className="font-medium">{connection.name}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">
                      {t.configuration.models.fields.connectionSummaryProvider}
                    </p>
                    <Badge variant="outline" className="font-mono text-xs">
                      {etiquetaProveedor(connection.provider)}
                    </Badge>
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">
                      {t.configuration.models.fields.connectionSummaryUrl}
                    </p>
                    <p className="truncate font-mono text-xs">
                      {connection.baseUrl ||
                        t.configuration.models.defaultCloud}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">
                      {t.configuration.models.fields.connectionSummaryApiKey}
                    </p>
                    <p className="font-mono text-xs">
                      {connection.apiKey ? "[configured]" : "—"}
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="connection-name">
                    {t.configuration.models.fields.connectionName}
                  </Label>
                  <Input
                    id="connection-name"
                    placeholder={
                      t.configuration.models.fields.connectionNamePlaceholder
                    }
                    value={nombre}
                    onChange={(e) => setNombre(e.target.value)}
                    required
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="connection-provider">
                    {t.configuration.models.fields.provider}
                  </Label>
                  <Select value={provider} onValueChange={handleCambiarProveedor}>
                    <SelectTrigger id="connection-provider" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PROVIDERS.map((p) => (
                        <SelectItem key={p} value={p}>
                          {etiquetaProveedor(p)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label className="flex items-center gap-1.5">
                    <Key className="h-3.5 w-3.5" />
                    {t.configuration.models.fields.apiKey}{" "}
                    {esLocal ? t.configuration.models.fields.apiKeyOptional : ""}
                  </Label>
                  <Input
                    id="connection-api-key"
                    type="password"
                    autoComplete="off"
                    placeholder={
                      esEditar && tieneClaveGuardada
                        ? t.configuration.models.fields.apiKeyPlaceholderEdit
                        : t.configuration.models.fields.apiKeyPlaceholderNew
                    }
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                  {esEditar && tieneClaveGuardada && (
                    <p className="text-[11px] text-muted-foreground">
                      {
                        t.configuration.models.connectionDialog
                          .apiKeyKeepHint
                      }
                    </p>
                  )}
                </div>

                <div className="space-y-2 sm:col-span-2">
                  <Label
                    htmlFor="connection-base-url"
                    className="flex items-center gap-1.5"
                  >
                    <Globe className="h-3.5 w-3.5" />
                    {t.configuration.models.fields.baseUrl}
                  </Label>
                  <Input
                    id="connection-base-url"
                    placeholder={
                      URL_POR_DEFECTO[provider] ??
                      t.configuration.models.fields.baseUrlPlaceholder
                    }
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                  />
                  {URL_POR_DEFECTO[provider] && (
                    <p className="text-[11px] text-muted-foreground">
                      {interp(t.configuration.models.fields.defaultEndpoint, {
                        provider: etiquetaProveedor(provider),
                      })}{" "}
                      <code className="font-mono">
                        {URL_POR_DEFECTO[provider]}
                      </code>
                    </p>
                  )}
                  {esEditar && (
                    <p className="text-[11px] text-muted-foreground">
                      {t.configuration.models.connectionDialog.connectionNote}
                    </p>
                  )}
                </div>
              </div>
            )}

            {!esEditar && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">
                    {interp(
                      t.configuration.models.discovery.selectedCount,
                      { count: totalSeleccionados },
                    )}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={descubriendo || guardando}
                    onClick={() => void ejecutarDescubrimiento(false)}
                    className="gap-2"
                  >
                    {descubriendo ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : esAgregar ? (
                      <RefreshCw className="h-4 w-4" />
                    ) : (
                      <PlugZap className="h-4 w-4" />
                    )}
                    {descubriendo
                      ? t.configuration.models.connectionDialog.discovering
                      : t.configuration.models.connectionDialog.discoverModels}
                  </Button>
                </div>

                {errorDescubrimiento && (
                  <p
                    role="alert"
                    className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  >
                    {errorDescubrimiento}
                  </p>
                )}

                <ModelDiscoveryList
                  models={modelos}
                  selected={seleccion}
                  onChange={setSeleccion}
                  loading={descubriendo}
                />
              </div>
            )}
          </div>

          <DialogFooter className="mx-0 mb-0 shrink-0 flex-col gap-2 rounded-b-xl border-t border-border bg-muted/50 px-6 py-4 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={guardando || descubriendo}
              onClick={() => onOpenChange(false)}
              className="w-full sm:w-auto"
            >
              {t.configuration.models.cancel}
            </Button>
            <Button
              type="submit"
              disabled={guardarDeshabilitado}
              className="w-full gap-2 sm:w-auto"
            >
              {guardando && <Loader2 className="h-4 w-4 animate-spin" />}
              {esAgregar
                ? t.configuration.models.connectionDialog.addSelectedModels
                : esEditar
                  ? t.configuration.models.connectionDialog.saveConnection
                  : t.configuration.models.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

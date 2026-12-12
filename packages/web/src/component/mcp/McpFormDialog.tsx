"use client";

import { useActionState, useState } from "react";
import {
  Check,
  Loader2,
  Plus,
  Save,
  TriangleAlert,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import {
  createMcpFromJsonAction,
  importMcpAction,
  previewMcpAction,
  saveMcpAction,
  type FormMcpState,
} from "@/action/McpAction";
import { normalizarMapaSecretos } from "@/component/mcp/secretosMcp";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { notifyError } from "@/lib/notify";
import { playSound } from "@/lib/sounds/playSound";
import { cn } from "@/lib/utils";
import type {
  McpServer,
  McpTransport,
  PreviewResultado,
  ResultadoImportacion,
} from "@/service/McpService";

interface McpFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  server: McpServer | null;
  isAdmin: boolean;
  onSaved?: (saved: McpServer | null) => void;
}

interface ParKV {
  clave: string;
  valor: string;
  configurado: boolean;
}

const ESTADO_INICIAL: FormMcpState<McpServer> = { success: false, message: "" };

function paresDesdeRegistro(
  registro: Record<string, string> | undefined,
): ParKV[] {
  return Object.entries(registro ?? {}).map(([clave, valor]) => ({
    clave,
    valor: valor === "[configured]" ? "" : valor,
    configurado: valor === "[configured]",
  }));
}

export default function McpFormDialog({
  open,
  onOpenChange,
  server,
  isAdmin,
  onSaved,
}: McpFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        {open && (
          <Contenido
            key={server?.id ?? "nuevo"}
            server={server}
            isAdmin={isAdmin}
            onOpenChange={onOpenChange}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Contenido({
  server,
  isAdmin,
  onOpenChange,
  onSaved,
}: Omit<McpFormDialogProps, "open">) {
  const t = useT();
  const [tab, setTab] = useState<"formulario" | "json">("formulario");

  const [nombre, setNombre] = useState(server?.name ?? "");
  const [descripcion, setDescripcion] = useState(server?.description ?? "");
  const [transport, setTransport] = useState<McpTransport>(
    server?.transport ?? "HTTP",
  );
  const [url, setUrl] = useState(server?.url ?? "");
  const [command, setCommand] = useState(server?.command ?? "");
  // `url` puede llegar enmascarada (`[configured]`): solo se reenvía si el
  // usuario la ha tocado; si no, se omite del payload y el servidor la conserva.
  const [urlEditada, setUrlEditada] = useState(false);
  const [commandEditada, setCommandEditada] = useState(false);
  const [removeEnvKeys, setRemoveEnvKeys] = useState<string[]>([]);
  const [removeHeaderKeys, setRemoveHeaderKeys] = useState<string[]>([]);
  const [limpiarSecretos, setLimpiarSecretos] = useState(false);
  // Único punto defensivo: un `env`/`headers` string (backend viejo) se
  // normaliza a `{}` + aviso; nunca se itera carácter a carácter.
  const envNormalizado = normalizarMapaSecretos(server?.env);
  const headersNormalizado = normalizarMapaSecretos(server?.headers);
  const clavesGuardadasEnv = new Set(Object.keys(envNormalizado.mapa));
  const clavesGuardadasHeaders = new Set(Object.keys(headersNormalizado.mapa));
  const [argsTexto, setArgsTexto] = useState((server?.args ?? []).join("\n"));
  const [paresEnv, setParesEnv] = useState<ParKV[]>(() =>
    paresDesdeRegistro(envNormalizado.mapa),
  );
  const [paresHeaders, setParesHeaders] = useState<ParKV[]>(() =>
    paresDesdeRegistro(headersNormalizado.mapa),
  );
  const [autoLoad, setAutoLoad] = useState(server?.autoLoad ?? false);
  const [autoApprove, setAutoApprove] = useState(server?.autoApprove ?? false);
  const [enabled, setEnabled] = useState(server?.enabled ?? true);

  const [jsonTexto, setJsonTexto] = useState("");
  const [preview, setPreview] = useState<PreviewResultado | null>(null);
  const [validando, setValidando] = useState(false);
  const [importando, setImportando] = useState(false);
  const [resultadoImport, setResultadoImport] =
    useState<ResultadoImportacion | null>(null);

  // OJO: el tercer valor de `useActionState` es `isPending` (ver SkillsManager).
  const [estado, guardar, guardando] = useActionState(
    async (prev: FormMcpState<McpServer>, formData: FormData) => {
      const res = await saveMcpAction(prev, formData);
      if (res.success) {
        toast.success(res.message);
        playSound(server ? "update" : "create");
        onSaved?.(res.data ?? null);
        onOpenChange(false);
      } else {
        notifyError(
          res.message ||
            (server ? t.mcp.messages.updateFailed : t.mcp.messages.createFailed),
        );
      }
      return res;
    },
    ESTADO_INICIAL,
  );

  const errorFormulario =
    estado && estado.success === false && estado.message ? estado.message : "";

  const actualizarPar = (
    destino: "env" | "headers",
    indice: number,
    campo: "clave" | "valor",
    valor: string,
  ) => {
    const setter = destino === "env" ? setParesEnv : setParesHeaders;
    setter((prev) =>
      prev.map((par, i) =>
        i === indice
          ? {
              ...par,
              [campo]: valor,
              configurado: campo === "valor" ? false : par.configurado,
            }
          : par,
      ),
    );
    // Si la clave vuelve a una fila tras haberla retirado, deja de estar
    // marcada para borrado: al fusionar debe ganar el valor nuevo.
    if (campo === "clave" && valor.trim()) {
      const setterBorradas =
        destino === "env" ? setRemoveEnvKeys : setRemoveHeaderKeys;
      setterBorradas((prev) => prev.filter((clave) => clave !== valor.trim()));
    }
  };

  const anadirPar = (destino: "env" | "headers") => {
    const setter = destino === "env" ? setParesEnv : setParesHeaders;
    setter((prev) => [...prev, { clave: "", valor: "", configurado: false }]);
  };

  const quitarPar = (destino: "env" | "headers", indice: number) => {
    const setter = destino === "env" ? setParesEnv : setParesHeaders;
    const guardadas = destino === "env" ? clavesGuardadasEnv : clavesGuardadasHeaders;
    const setterBorradas =
      destino === "env" ? setRemoveEnvKeys : setRemoveHeaderKeys;
    setter((prev) => {
      const fila = prev[indice];
      const clave = fila?.clave.trim() ?? "";
      // Solo una clave que existía en el servidor necesita borrado explícito;
      // una fila recién creada simplemente desaparece del formulario.
      if (clave && guardadas.has(clave)) {
        setterBorradas((actuales) =>
          actuales.includes(clave) ? actuales : [...actuales, clave],
        );
      }
      return prev.filter((_, i) => i !== indice);
    });
  };

  const editorPares = (destino: "env" | "headers", pares: ParKV[]) => (
    <div className="space-y-2">
      <div className="space-y-1.5">
        {pares.map((par, indice) => (
          <div
            key={indice}
            className="grid grid-cols-[1fr_1fr_auto] items-center gap-2"
          >
            <Input
              name={destino === "env" ? "envKey" : "headersKey"}
              value={par.clave}
              disabled={limpiarSecretos}
              onChange={(e) => actualizarPar(destino, indice, "clave", e.target.value)}
              placeholder={t.mcp.form.keyPlaceholder}
              aria-label={t.mcp.form.keyPlaceholder}
              className="font-mono text-xs"
              autoComplete="off"
            />
            <Input
              name={destino === "env" ? "envValue" : "headersValue"}
              value={par.valor}
              disabled={limpiarSecretos}
              onChange={(e) => actualizarPar(destino, indice, "valor", e.target.value)}
              placeholder={
                par.configurado
                  ? t.mcp.form.configuredValue
                  : t.mcp.form.valuePlaceholder
              }
              aria-label={t.mcp.form.valuePlaceholder}
              className="font-mono text-xs"
              autoComplete="off"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => quitarPar(destino, indice)}
              className="cursor-pointer text-destructive hover:text-destructive"
              aria-label={t.mcp.form.removePair}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => anadirPar(destino)}
          disabled={limpiarSecretos}
          className="gap-1.5"
        >
          <Plus className="size-3.5" />
          {t.mcp.form.addPair}
        </Button>
        {server && (
          <Button
            type="button"
            variant={limpiarSecretos ? "destructive" : "outline"}
            size="sm"
            onClick={() => setLimpiarSecretos((v) => !v)}
            aria-pressed={limpiarSecretos}
            className="gap-1.5"
          >
            <Trash2 className="size-3.5" />
            {t.mcp.form.clearAllSecrets}
          </Button>
        )}
      </div>
      {(destino === "env"
        ? envNormalizado.secretosSinListar
        : headersNormalizado.secretosSinListar) && (
        <p className="text-[11px] text-muted-foreground">
          {t.mcp.form.secretsUnlistable}
        </p>
      )}
      {limpiarSecretos && server ? (
        <p role="alert" className="text-[11px] text-destructive">
          {t.mcp.form.clearAllSecretsActive}
        </p>
      ) : (
        <p className="text-[11px] text-muted-foreground">{t.mcp.form.secretHint}</p>
      )}
    </div>
  );

  const handlePreview = async () => {
    if (!jsonTexto.trim()) {
      notifyError(t.mcp.json.emptyRequired);
      return;
    }
    setValidando(true);
    try {
      const res = await previewMcpAction(jsonTexto);
      // Un JSON sin servidores válidos llega con `success:false` pero con
      // los errores en `data`: se pinta la lista, no solo el toast.
      if (res.data) {
        setPreview(res.data);
        if (!res.success) notifyError(res.message || t.mcp.json.previewFailed);
      } else {
        setPreview(null);
        notifyError(res.message || t.mcp.json.previewFailed);
      }
    } finally {
      setValidando(false);
    }
  };

  const handleImport = async () => {
    if (!jsonTexto.trim()) {
      notifyError(t.mcp.json.emptyRequired);
      return;
    }
    setImportando(true);
    try {
      // Primero la vista previa: un servidor va a `POST /api/mcp` (el alta
      // individual) y varios a `/import`. `POST /` con varios responde 400.
      const previa = await previewMcpAction(jsonTexto);
      if (previa.data) setPreview(previa.data);
      const cantidad = previa.data?.servidores.length ?? 0;

      if (cantidad === 1 && (previa.data?.errores.length ?? 1) === 0) {
        const creado = await createMcpFromJsonAction(jsonTexto);
        if (creado.success && creado.data) {
          toast.success(creado.message);
          playSound("create");
          onSaved?.(creado.data);
          onOpenChange(false);
        } else {
          notifyError(creado.message || t.mcp.json.importFailed);
        }
        return;
      }

      if (cantidad === 0) {
        notifyError(previa.message || t.mcp.json.importFailed);
        return;
      }

      const fd = new FormData();
      fd.set("json", jsonTexto);
      const res = await importMcpAction(
        { success: false, message: "" },
        fd,
      );
      if (res.success && res.data) {
        setResultadoImport(res.data);
        toast.success(res.message);
        playSound("create");
        onSaved?.(null);
        if (res.data.conflictos.length === 0 && res.data.errores.length === 0) {
          onOpenChange(false);
        }
      } else {
        notifyError(res.message || t.mcp.json.importFailed);
      }
    } finally {
      setImportando(false);
    }
  };

  const esStdio = transport === "STDIO";
  const paresActivos = esStdio ? paresEnv : paresHeaders;
  const destinoPares = esStdio ? "env" : "headers";

  const interruptores = [
    {
      id: "mcp-auto-load",
      titulo: t.mcp.form.autoLoad,
      pista: t.mcp.form.autoLoadHint,
      valor: autoLoad,
      alCambiar: setAutoLoad,
      campo: "autoLoad",
    },
    {
      id: "mcp-auto-approve",
      titulo: t.mcp.form.autoApprove,
      pista: t.mcp.form.autoApproveHint,
      valor: autoApprove,
      alCambiar: setAutoApprove,
      campo: "autoApprove",
    },
    {
      id: "mcp-enabled",
      titulo: t.mcp.form.enabled,
      pista: t.mcp.form.enabledHint,
      valor: enabled,
      alCambiar: setEnabled,
      campo: "enabled",
    },
  ];

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>
          {server ? t.mcp.form.editTitle : t.mcp.form.createTitle}
        </DialogTitle>
      </DialogHeader>

      <div role="tablist" aria-label={t.mcp.form.tabForm} className="flex gap-1 border-b border-border/60">
        {(
          [
            { id: "formulario", etiqueta: t.mcp.form.tabForm },
            { id: "json", etiqueta: t.mcp.form.tabJson },
          ] as const
        ).map((pestana) => (
          <Button
            key={pestana.id}
            type="button"
            role="tab"
            aria-selected={tab === pestana.id}
            variant="ghost"
            size="sm"
            onClick={() => setTab(pestana.id)}
            className={cn(
              "rounded-b-none",
              tab === pestana.id &&
                "bg-muted/60 text-foreground shadow-[inset_0_-2px_0_0_var(--color-primary)]",
            )}
          >
            {pestana.etiqueta}
          </Button>
        ))}
      </div>

      {tab === "formulario" ? (
        <form action={guardar} className="space-y-4">
          <input type="hidden" name="id" value={server?.id ?? ""} />
          <input type="hidden" name="transport" value={transport} />
          <input type="hidden" name="autoLoad" value={String(autoLoad)} />
          <input type="hidden" name="autoApprove" value={String(autoApprove)} />
          <input type="hidden" name="enabled" value={String(enabled)} />
          <input type="hidden" name="urlEditada" value={String(urlEditada)} />
          <input type="hidden" name="commandEditada" value={String(commandEditada)} />
          <input
            type="hidden"
            name="limpiarEnv"
            value={String(limpiarSecretos && esStdio)}
          />
          <input
            type="hidden"
            name="limpiarHeaders"
            value={String(limpiarSecretos && !esStdio)}
          />
          {removeEnvKeys.map((clave) => (
            <input key={`rm-env-${clave}`} type="hidden" name="removeEnvKeys" value={clave} />
          ))}
          {removeHeaderKeys.map((clave) => (
            <input key={`rm-headers-${clave}`} type="hidden" name="removeHeaderKeys" value={clave} />
          ))}

          {errorFormulario && (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {errorFormulario}
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="mcp-name">{t.mcp.form.name}</Label>
              <Input
                id="mcp-name"
                name="name"
                value={nombre}
                onChange={(e) => setNombre(e.target.value)}
                placeholder={t.mcp.form.namePlaceholder}
                required
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mcp-description">{t.mcp.form.description}</Label>
              <Input
                id="mcp-description"
                name="description"
                value={descripcion}
                onChange={(e) => setDescripcion(e.target.value)}
                placeholder={t.mcp.form.descriptionPlaceholder}
              />
            </div>
          </div>

          {server && (
            <p className="text-[11px] text-muted-foreground">
              {t.mcp.form.slugLabel}{" "}
              <code className="font-mono">@mcp:{server.slug}</code>.{" "}
              {t.mcp.form.slugHintStart}{" "}
              <code className="font-mono">@mcp:{server.slug}</code>
              {t.mcp.form.slugHintEnd}
            </p>
          )}

          <div className="space-y-1">
            <Label>{t.mcp.form.transport}</Label>
            <Select
              value={transport}
              onValueChange={(valor) => setTransport(valor as McpTransport)}
            >
              <SelectTrigger className="w-full" aria-label={t.mcp.form.transport}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="STDIO" disabled={!isAdmin}>
                  {t.mcp.form.transportStdio}
                </SelectItem>
                <SelectItem value="HTTP">{t.mcp.form.transportHttp}</SelectItem>
                <SelectItem value="SSE">{t.mcp.form.transportSse}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {esStdio && (
            <p
              role="note"
              className="flex items-center gap-2 rounded-md border border-warning/35 bg-warning/15 px-3 py-2 text-xs text-warning"
            >
              <TriangleAlert className="size-4 shrink-0" />
              {t.mcp.form.stdioWarning}
            </p>
          )}

          {esStdio ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="mcp-command">{t.mcp.form.command}</Label>
                <Input
                  id="mcp-command"
                  name="command"
                  value={command}
                  onChange={(e) => {
                    setCommand(e.target.value);
                    setCommandEditada(true);
                  }}
                  placeholder={t.mcp.form.commandPlaceholder}
                  className="font-mono text-xs"
                  autoComplete="off"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mcp-args">{t.mcp.form.args}</Label>
                <Textarea
                  id="mcp-args"
                  name="args"
                  value={argsTexto}
                  onChange={(e) => setArgsTexto(e.target.value)}
                  placeholder={t.mcp.form.argsPlaceholder}
                  rows={3}
                  className="font-mono text-xs"
                />
                <p className="text-[11px] text-muted-foreground">
                  {t.mcp.form.argsHint}
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="mcp-url">{t.mcp.form.url}</Label>
              <Input
                id="mcp-url"
                name="url"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setUrlEditada(true);
                }}
                placeholder={t.mcp.form.urlPlaceholder}
                inputMode="url"
                className="font-mono text-xs"
                autoComplete="off"
              />
              <p className="text-[11px] text-muted-foreground">
                {t.mcp.form.urlHint}
              </p>
            </div>
          )}

          <div className="space-y-2">
            <Label>
              {esStdio ? t.mcp.form.env : t.mcp.form.headers}
            </Label>
            {editorPares(destinoPares, paresActivos)}
          </div>

          <div className="space-y-2">
            {interruptores.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3"
              >
                <div>
                  <p id={`${item.id}-label`} className="text-sm font-medium">
                    {item.titulo}
                  </p>
                  <p className="text-xs text-muted-foreground">{item.pista}</p>
                </div>
                <Switch
                  checked={item.valor}
                  onCheckedChange={item.alCambiar}
                  aria-labelledby={`${item.id}-label`}
                />
              </div>
            ))}
          </div>

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={guardando}
              className="w-full sm:w-auto"
            >
              {t.common.cancel}
            </Button>
            <Button
              type="submit"
              disabled={guardando || (esStdio && !isAdmin)}
              className="w-full gap-2 sm:w-auto"
            >
              {guardando ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Save className="size-4" />
              )}
              {server ? t.mcp.form.saveChanges : t.mcp.form.create}
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="mcp-json">{t.mcp.json.label}</Label>
            <Textarea
              id="mcp-json"
              value={jsonTexto}
              onChange={(e) => setJsonTexto(e.target.value)}
              placeholder={t.mcp.json.placeholder}
              rows={12}
              className="font-mono text-xs"
            />
            <p className="text-[11px] text-muted-foreground">{t.mcp.json.hint}</p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={() => void handlePreview()}
              disabled={validando || importando}
              className="gap-2"
            >
              {validando ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Check className="size-4" />
              )}
              {validando ? t.mcp.json.validating : t.mcp.json.validate}
            </Button>
            <Button
              type="button"
              onClick={() => void handleImport()}
              disabled={validando || importando}
              className="gap-2"
            >
              {importando ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Upload className="size-4" />
              )}
              {importando ? t.mcp.json.importing : t.mcp.json.import}
            </Button>
          </div>

          {preview && (
            <div className="space-y-2">
              <p className="text-xs font-medium">
                {interp(t.mcp.json.validCount, { count: preview.servidores.length })}
              </p>
              {preview.servidores.length > 0 && (
                <ul className="space-y-1.5">
                  {preview.servidores.map((draft, indice) => (
                    <li
                      key={`${draft.name}-${indice}`}
                      className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-xs"
                    >
                      <span className="font-medium">{draft.name}</span>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {t.mcp.json.assignedSlug}: {draft.slug}
                      </Badge>
                      <Badge variant="secondary" className="font-mono text-[10px]">
                        {draft.transport}
                      </Badge>
                      <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                        {draft.transport === "STDIO"
                          ? draft.command
                          : draft.url}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {preview.errores.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-destructive">
                    {t.mcp.json.errorsTitle}
                  </p>
                  <ul className="space-y-1">
                    {preview.errores.map((error, indice) => (
                      <li
                        key={indice}
                        className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive"
                      >
                        {error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {resultadoImport && (
            <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-3 text-xs">
              <p className="font-medium">
                {interp(t.mcp.json.importOk, {
                  created: resultadoImport.creados,
                  conflicts: resultadoImport.conflictos.length,
                  errors: resultadoImport.errores.length,
                })}
              </p>
              {resultadoImport.conflictos.length > 0 && (
                <div className="space-y-1">
                  <p className="font-medium text-warning">
                    {t.mcp.json.conflictsTitle}
                  </p>
                  <ul className="space-y-1">
                    {resultadoImport.conflictos.map((conflicto, indice) => (
                      <li key={indice} className="text-warning">
                        {conflicto}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {resultadoImport.errores.length > 0 && (
                <div className="space-y-1">
                  <p className="font-medium text-destructive">
                    {t.mcp.json.errorsTitle}
                  </p>
                  <ul className="space-y-1">
                    {resultadoImport.errores.map((error, indice) => (
                      <li key={indice} className="text-destructive">
                        {error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

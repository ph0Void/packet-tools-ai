"use client";

import React, { useState } from "react";
import { Loader2, PlugZap } from "lucide-react";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import {
  testModelProviderAction,
  updateModelProviderPartialAction,
} from "@/action/ConfigAction";
import type { ProviderConnectionModel } from "@/service/ConfigService";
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
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/useT";

interface ModelEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  model: ProviderConnectionModel;
  onSaved: () => void;
}

export default function ModelEditDialog({
  open,
  onOpenChange,
  model,
  onSaved,
}: ModelEditDialogProps) {
  const t = useT();
  const [nombre, setNombre] = useState(model.name);
  const [tipo, setTipo] = useState<"CHAT" | "EMBEDDING">(
    model.typeModel === "EMBEDDING" ? "EMBEDDING" : "CHAT",
  );
  // String para que vaciar el campo no se convierta en 0 en silencio.
  const [temperatura, setTemperatura] = useState<string>(
    String(model.temperature ?? 0.7),
  );
  const [contexto, setContexto] = useState<string>(
    typeof model.contextWindow === "number" ? String(model.contextWindow) : "",
  );
  const [permisos, setPermisos] = useState<string>(
    model.userPermission ?? "USER,STAFF,ADMIN",
  );
  const [activo, setActivo] = useState(model.isActive);
  const [guardando, setGuardando] = useState(false);
  const [probando, setProbando] = useState(false);

  const contextoNumero =
    contexto.trim() === "" ? null : Number(contexto);
  const contextoValido =
    contextoNumero === null ||
    (Number.isInteger(contextoNumero) && contextoNumero >= 1);

  const temperaturaNumero =
    temperatura.trim() === "" ? NaN : Number(temperatura);
  const temperaturaValida =
    Number.isFinite(temperaturaNumero) &&
    temperaturaNumero >= 0 &&
    temperaturaNumero <= 2;

  const handleGuardar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nombre.trim()) {
      notifyError(t.configuration.models.toasts.required);
      return;
    }
    if (!temperaturaValida) {
      notifyError(t.configuration.models.toasts.temperatureRange);
      return;
    }
    if (!contextoValido) {
      notifyError(t.configuration.models.toasts.required);
      return;
    }

    setGuardando(true);
    try {
      const result = await updateModelProviderPartialAction(
        { success: false, message: "" },
        {
          id: model.id,
          name: nombre.trim(),
          typeModel: tipo,
          temperature: temperaturaNumero,
          contextWindow: contextoNumero,
          userPermission: permisos.trim() || "USER,STAFF,ADMIN",
          isActive: activo,
        },
      );
      if (result.success) {
        toast.success(
          result.message || t.configuration.models.toasts.modelUpdated,
        );
        onSaved();
      } else {
        notifyError(
          result.message || t.configuration.models.toasts.modelUpdateError,
        );
      }
    } finally {
      setGuardando(false);
    }
  };

  const handleProbar = async () => {
    if (!temperaturaValida) {
      notifyError(t.configuration.models.toasts.temperatureRange);
      return;
    }
    setProbando(true);
    try {
      // Sin credenciales en el payload: el backend usa las guardadas de la conexión.
      // Con conexión vinculada tampoco se envía baseUrl: manda la URL actual de la
      // conexión y una foto antigua no puede pisarla.
      const result = await testModelProviderAction(
        { success: false, message: "" },
        {
          id: model.id,
          provider: model.provider,
          modelName: model.modelName,
          typeModel: tipo,
          baseUrl: model.connectionId
            ? undefined
            : (model.baseUrl ?? undefined),
          temperature: temperaturaNumero,
        },
      );
      if (result.success) {
        toast.success(result.message || t.configuration.models.toasts.testOk);
      } else {
        notifyError(result.message || t.configuration.models.toasts.testError);
      }
    } finally {
      setProbando(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="shrink-0 border-b border-border px-6 py-4 pr-12">
          <DialogTitle>
            {t.configuration.models.modelDialog.editTitle}
          </DialogTitle>
          <DialogDescription>
            {t.configuration.models.modelDialog.credentialsNote}{" "}
            {t.configuration.models.modelDialog.editConnectionHint}
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={handleGuardar}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="custom-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-6 py-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="model-edit-name">
                  {t.configuration.models.fields.name}
                </Label>
                <Input
                  id="model-edit-name"
                  value={nombre}
                  onChange={(e) => setNombre(e.target.value)}
                  required
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="model-edit-type">
                  {t.configuration.models.fields.typeModel}
                </Label>
                <Select
                  value={tipo}
                  onValueChange={(valor) =>
                    setTipo(valor as "CHAT" | "EMBEDDING")
                  }
                >
                  <SelectTrigger id="model-edit-type" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="CHAT">CHAT</SelectItem>
                    <SelectItem value="EMBEDDING">EMBEDDING</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="model-edit-id">
                  {t.configuration.models.fields.modelId}
                </Label>
                <Input
                  id="model-edit-id"
                  value={model.modelName}
                  readOnly
                  aria-describedby="model-edit-id-hint"
                  className="font-mono"
                />
                <p
                  id="model-edit-id-hint"
                  className="text-[11px] text-muted-foreground"
                >
                  {t.configuration.models.modelDialog.modelIdReadOnlyHint}
                </p>
              </div>

              <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-sm sm:col-span-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {t.configuration.models.modelDialog.providerReadOnly}
                  </span>
                  <Badge variant="outline" className="font-mono text-xs">
                    {model.provider}
                  </Badge>
                  {model.connectionName && (
                    <>
                      <span className="text-xs text-muted-foreground">
                        {t.configuration.models.modelDialog.connectionReadOnly}
                      </span>
                      <span className="font-medium">{model.connectionName}</span>
                    </>
                  )}
                </div>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {model.baseUrl || t.configuration.models.defaultCloud} ·{" "}
                  {model.hasApiKey || model.apiKey
                    ? "[configured]"
                    : "—"}
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="model-edit-temperature">
                  {t.configuration.models.fields.temperature}
                </Label>
                <Input
                  id="model-edit-temperature"
                  type="number"
                  step="0.1"
                  min="0"
                  max="2"
                  value={temperatura}
                  onChange={(e) => setTemperatura(e.target.value)}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="model-edit-context">
                  {t.configuration.models.fields.contextWindow}
                </Label>
                <Input
                  id="model-edit-context"
                  type="number"
                  min="1"
                  step="1"
                  placeholder={
                    t.configuration.models.fields.contextWindowPlaceholder
                  }
                  value={contexto}
                  onChange={(e) => setContexto(e.target.value)}
                />
              </div>

              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="model-edit-permissions">
                  {t.configuration.models.fields.permissions}
                </Label>
                <Input
                  id="model-edit-permissions"
                  placeholder={
                    t.configuration.models.fields.permissionsPlaceholder
                  }
                  value={permisos}
                  onChange={(e) => setPermisos(e.target.value)}
                />
              </div>

              <div className="flex items-center justify-between rounded-lg border border-border p-3 sm:col-span-2">
                <div>
                  <p className="text-sm font-medium">
                    {t.configuration.models.fields.active}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t.configuration.models.fields.activeHint}
                  </p>
                </div>
                <Switch
                  checked={activo}
                  onCheckedChange={setActivo}
                  aria-label={t.configuration.models.fields.activeAria}
                />
              </div>
            </div>
          </div>

          <DialogFooter className="mx-0 mb-0 shrink-0 flex-col gap-2 rounded-b-xl border-t border-border bg-muted/50 px-6 py-4 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={probando || guardando}
              onClick={() => void handleProbar()}
              className="w-full gap-2 sm:w-auto"
            >
              {probando ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <PlugZap className="h-4 w-4" />
              )}
              {probando
                ? t.configuration.models.testing
                : t.configuration.models.test}
            </Button>
            <div className="flex w-full gap-2 sm:w-auto">
              <Button
                type="button"
                variant="outline"
                disabled={guardando}
                onClick={() => onOpenChange(false)}
                className="flex-1 sm:flex-none"
              >
                {t.configuration.models.cancel}
              </Button>
              <Button
                type="submit"
                disabled={guardando || probando}
                className="flex-1 gap-2 sm:flex-none"
              >
                {guardando && <Loader2 className="h-4 w-4 animate-spin" />}
                {t.configuration.models.save}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

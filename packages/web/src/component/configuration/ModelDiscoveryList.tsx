"use client";

import React, { useState } from "react";
import {
  AudioLines,
  Check,
  FileText,
  Image as ImageIcon,
  Search,
  Type,
  Video as VideoIcon,
  X,
} from "lucide-react";
import type {
  DiscoveredModel,
  DiscoveryInputModality,
} from "@/service/ConfigService";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { cn } from "@/lib/utils";
import {
  alternarSeleccionVisible,
  cambiarTipoSeleccion,
  contarSeleccionados,
  conmutarSeleccion,
  filtrarModelosDescubiertos,
  normalizarModalidadesEntrada,
  seleccionablesVisibles,
  type SeleccionDescubierta,
  type TipoModeloDescubierto,
} from "./modelDiscovery";

/** Icono por modalidad de entrada aceptada por el modelo. */
const ICONOS_MODALIDAD: Record<
  DiscoveryInputModality,
  typeof Type
> = {
  text: Type,
  image: ImageIcon,
  audio: AudioLines,
  video: VideoIcon,
  pdf: FileText,
};

interface ModelDiscoveryListProps {
  models: DiscoveredModel[];
  selected: SeleccionDescubierta;
  onChange: (selected: SeleccionDescubierta) => void;
  loading?: boolean;
}

export default function ModelDiscoveryList({
  models,
  selected,
  onChange,
  loading = false,
}: ModelDiscoveryListProps) {
  const t = useT();
  const [busqueda, setBusqueda] = useState("");

  const visibles = filtrarModelosDescubiertos(models, busqueda);
  const seleccionables = seleccionablesVisibles(visibles);
  const todosElegidos =
    seleccionables.length > 0 &&
    seleccionables.every((m) => m.id in selected);
  const totalSeleccionados = contarSeleccionados(selected);

  const handleToggleModel = (modelo: DiscoveredModel) => {
    onChange(conmutarSeleccion(selected, modelo));
  };

  const handleToggleVisibles = () => {
    onChange(alternarSeleccionVisible(selected, visibles));
  };

  const handleCambiarTipo = (
    modelo: DiscoveredModel,
    tipo: TipoModeloDescubierto,
  ) => {
    if (modelo.alreadyAdded) return;
    // Elegir tipo sin marcar la casilla selecciona el modelo con ese tipo.
    if (!(modelo.id in selected)) {
      onChange({ ...selected, [modelo.id]: tipo });
      return;
    }
    onChange(cambiarTipoSeleccion(selected, modelo.id, tipo, modelo));
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder={
              t.configuration.models.discovery.searchPlaceholder
            }
            aria-label={
              t.configuration.models.discovery.searchPlaceholder
            }
            className="pl-9 pr-8"
          />
          {busqueda && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2"
              aria-label={t.configuration.models.discovery.clearSearch}
              onClick={() => setBusqueda("")}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading || seleccionables.length === 0}
          onClick={handleToggleVisibles}
          className="shrink-0"
        >
          {todosElegidos
            ? t.configuration.models.discovery.deselectAll
            : t.configuration.models.discovery.selectAll}
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {interp(t.configuration.models.discovery.resultsCount, {
            count: visibles.length,
            total: models.length,
          })}
        </span>
        <span aria-live="polite">
          {interp(t.configuration.models.discovery.selectedCount, {
            count: totalSeleccionados,
          })}
        </span>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-border p-8 text-sm text-muted-foreground">
          <Spinner /> {t.configuration.models.connectionDialog.discovering}
        </div>
      ) : models.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {t.configuration.models.discovery.discoverEmpty}
        </p>
      ) : visibles.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {t.configuration.models.discovery.noModelsFound}
        </p>
      ) : (
        <ul className="custom-scrollbar max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {visibles.map((modelo) => {
            const elegido = modelo.id in selected;
            const tipoElegido = selected[modelo.id] ?? modelo.type;
            const modalidadesEntrada = normalizarModalidadesEntrada(
              modelo.inputModalities,
            );
            return (
              <li
                key={modelo.id}
                className={cn(
                  "flex items-center gap-3 px-3 py-2.5",
                  modelo.alreadyAdded && "opacity-60",
                  elegido && "bg-muted/40",
                )}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={elegido}
                  aria-label={interp(
                    t.configuration.models.discovery.selectModelAria,
                    { id: modelo.id },
                  )}
                  disabled={modelo.alreadyAdded || loading}
                  onClick={() => handleToggleModel(modelo)}
                  className="shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed rounded-[4px]"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-4 w-4 items-center justify-center rounded-[4px] border transition-colors",
                      elegido
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-muted-foreground/40 bg-background",
                    )}
                  >
                    {elegido && <Check className="h-3 w-3" />}
                  </span>
                </button>

                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs font-medium text-foreground">
                    {modelo.id}
                  </p>
                  {modelo.name && modelo.name !== modelo.id && (
                    <p className="truncate text-xs text-muted-foreground">
                      {modelo.name}
                    </p>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <span className="text-[11px] text-muted-foreground">
                      {t.configuration.models.discovery.inputsLabel}
                    </span>
                    {modalidadesEntrada.map((modalidad) => {
                      const Icono = ICONOS_MODALIDAD[modalidad];
                      return (
                        <span
                          key={modalidad}
                          className="inline-flex items-center gap-1 rounded border border-border/60 bg-muted/30 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        >
                          <Icono
                            className="h-3 w-3 shrink-0"
                            aria-hidden="true"
                          />
                          {
                            t.configuration.models.discovery.modalities[
                              modalidad
                            ]
                          }
                        </span>
                      );
                    })}
                  </div>
                </div>

                {modelo.alreadyAdded && (
                  <Badge variant="secondary" className="shrink-0 text-[10px]">
                    {t.configuration.models.discovery.alreadyAdded}
                  </Badge>
                )}

                <Select
                  value={tipoElegido}
                  disabled={modelo.alreadyAdded || loading}
                  onValueChange={(valor) =>
                    handleCambiarTipo(
                      modelo,
                      valor as TipoModeloDescubierto,
                    )
                  }
                >
                  <SelectTrigger
                    className="h-8 w-[112px] shrink-0 text-xs"
                    aria-label={interp(
                      t.configuration.models.discovery.typeAria,
                      { id: modelo.id },
                    )}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="CHAT">CHAT</SelectItem>
                    <SelectItem value="EMBEDDING">EMBEDDING</SelectItem>
                  </SelectContent>
                </Select>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

"use client";

import { useState } from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { interp } from "@/i18n/interp";
import { useT } from "@/hooks/useT";
import { etiquetaTipoDevice } from "@/component/device/typeDeviceOptions";
import {
  MAX_EQUIPOS_JOB,
  admiteComandosManual,
  equiposSeleccionados,
  restriccionesManual,
  type ActionTypeJob,
  type EquipoJob,
} from "@/component/jobs/validacionEquipos";

interface SelectorEquiposProps {
  id: string;
  label: string;
  equipos: readonly EquipoJob[];
  seleccion: readonly string[];
  onSeleccionChange: (ids: string[]) => void;
  actionType: ActionTypeJob;
  disabled?: boolean;
}

export default function SelectorEquipos({
  id,
  label,
  equipos,
  seleccion,
  onSeleccionChange,
  actionType,
  disabled = false,
}: SelectorEquiposProps) {
  const t = useT();
  const [abierto, setAbierto] = useState(false);

  const esManual = actionType === "STANDARD";
  const { marcaPermitida, marcasBloqueadas, tiposOcultos } =
    restriccionesManual(equipos, seleccion);
  const elegidos = equiposSeleccionados(equipos, seleccion);
  const visibles = esManual
    ? equipos.filter((equipo) => !tiposOcultos.includes(equipo.typeDevice))
    : equipos;
  const listId = `${id}-lista`;

  const alternar = (equipo: EquipoJob) => {
    if (seleccion.includes(equipo.id)) {
      onSeleccionChange(seleccion.filter((deviceId) => deviceId !== equipo.id));
      return;
    }
    if (seleccion.length >= MAX_EQUIPOS_JOB) return;
    onSeleccionChange([...seleccion, equipo.id]);
  };

  const quitar = (deviceId: string) =>
    onSeleccionChange(seleccion.filter((elegido) => elegido !== deviceId));

  const resumen =
    elegidos.length === 0
      ? t.jobs.equipos.placeholder
      : elegidos.length === 1
        ? elegidos[0].name
        : interp(t.jobs.equipos.placeholderCount, { count: elegidos.length });

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <span className="text-xs tabular-nums text-muted-foreground">
          {interp(t.jobs.equipos.count, {
            count: elegidos.length,
            max: MAX_EQUIPOS_JOB,
          })}
        </span>
      </div>

      <Popover open={abierto} onOpenChange={setAbierto}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={abierto}
            aria-haspopup="listbox"
            aria-controls={listId}
            disabled={disabled}
            className="w-full cursor-pointer justify-between gap-2 font-normal"
          >
            <span
              className={cn(
                "truncate",
                elegidos.length === 0 && "text-muted-foreground",
              )}
            >
              {resumen}
            </span>
            <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[var(--radix-popover-trigger-width)] p-0"
          align="start"
        >
          <Command>
            <CommandInput placeholder={t.jobs.equipos.search} />
            <CommandList
              id={listId}
              label={t.jobs.equipos.listAria}
              aria-multiselectable="true"
            >
              <CommandEmpty>
                {equipos.length === 0
                  ? t.jobs.equipos.noDevices
                  : t.jobs.equipos.noResults}
              </CommandEmpty>
              {visibles.map((equipo) => {
                const seleccionado = seleccion.includes(equipo.id);
                const soportado = admiteComandosManual(equipo);
                const otraMarca =
                  esManual && marcasBloqueadas.includes(equipo.typeDevice);
                const bloqueado =
                  !seleccionado && (otraMarca || (esManual && !soportado));
                const motivo = otraMarca
                  ? interp(t.jobs.equipos.otherBrandHint, {
                      marca: etiquetaTipoDevice(marcaPermitida ?? ""),
                    })
                  : esManual && !soportado
                    ? t.jobs.equipos.notManualHint
                    : undefined;

                return (
                  <CommandItem
                    key={equipo.id}
                    value={`${equipo.name} ${equipo.typeDevice} ${etiquetaTipoDevice(equipo.typeDevice)}`}
                    disabled={bloqueado}
                    onSelect={() => alternar(equipo)}
                    aria-label={`${equipo.name} (${etiquetaTipoDevice(equipo.typeDevice)}) ${
                      seleccionado
                        ? t.jobs.equipos.selected
                        : t.jobs.equipos.notSelected
                    }`}
                    className={cn(
                      "items-start gap-2",
                      bloqueado && "cursor-not-allowed opacity-60",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                        seleccionado
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-muted-foreground/40",
                      )}
                    >
                      {seleccionado && <Check className="h-3 w-3" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{equipo.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {etiquetaTipoDevice(equipo.typeDevice)}
                        {motivo ? ` · ${motivo}` : ""}
                      </span>
                    </span>
                  </CommandItem>
                );
              })}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {elegidos.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {elegidos.map((equipo) => (
            <Badge
              key={equipo.id}
              variant="outline"
              className="gap-1 pr-1"
              data-icon="inline-end"
            >
              <span className="max-w-44 truncate">{equipo.name}</span>
              <span className="text-muted-foreground">
                {etiquetaTipoDevice(equipo.typeDevice)}
              </span>
              <button
                type="button"
                onClick={() => quitar(equipo.id)}
                aria-label={interp(t.jobs.equipos.remove, {
                  name: equipo.name,
                })}
                className="ml-0.5 cursor-pointer rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

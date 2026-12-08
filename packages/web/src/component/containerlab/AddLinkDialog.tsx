"use client";

import { useState, type FormEvent } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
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
import { useContainerlabStore } from "@/store/containerlabStore";
import { mensajeResultadoEdicion, siguienteInterfaz } from "./edicion";

interface AddLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function AddLinkDialog({ open, onOpenChange }: AddLinkDialogProps) {
  const t = useT();
  const textos = t.containerlab.dialogs.addLink;
  const nodos = useContainerlabStore((s) => s.lastValidTopology.nodes);
  const yaml = useContainerlabStore((s) => s.yaml);
  const addLink = useContainerlabStore((s) => s.addLink);
  const [origen, setOrigen] = useState(nodos[0]?.name ?? "");
  const [destino, setDestino] = useState(nodos[1]?.name ?? "");
  const [ifaceOrigen, setIfaceOrigen] = useState("");
  const [ifaceDestino, setIfaceDestino] = useState("");
  const [error, setError] = useState("");

  const enviar = (evento: FormEvent<HTMLFormElement>) => {
    evento.preventDefault();
    if (nodos.length < 2) {
      setError(textos.insufficient);
      return;
    }
    const resultado = addLink(
      {
        from: ifaceOrigen.trim() ? `${origen}:${ifaceOrigen.trim()}` : origen,
        to: ifaceDestino.trim() ? `${destino}:${ifaceDestino.trim()}` : destino,
      },
      t.containerlab.toasts.linkAdded,
    );
    if (!resultado.ok) {
      setError(
        mensajeResultadoEdicion(
          resultado,
          t.containerlab.errors as unknown as Record<string, string | undefined>,
          textos.error,
        ),
      );
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{textos.title}</DialogTitle>
          <DialogDescription>{textos.description}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={enviar}>
          <div className="grid gap-1.5">
            <Label htmlFor="clab-enlace-origen">{textos.from}</Label>
            <Select
              value={origen}
              onValueChange={(valor) => {
                setOrigen(valor);
                setError("");
              }}
            >
              <SelectTrigger
                id="clab-enlace-origen"
                aria-label={textos.from}
                autoFocus
              >
                <SelectValue placeholder={textos.selectNode} />
              </SelectTrigger>
              <SelectContent>
                {nodos.map((nodo) => (
                  <SelectItem key={nodo.id} value={nodo.name}>
                    {nodo.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Label htmlFor="clab-enlace-iface-origen">{textos.fromIface}</Label>
            <Input
              id="clab-enlace-iface-origen"
              value={ifaceOrigen}
              placeholder={`${textos.auto} (${siguienteInterfaz(yaml, origen)})`}
              aria-label={textos.fromIface}
              onChange={(evento) => {
                setIfaceOrigen(evento.currentTarget.value);
                setError("");
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="clab-enlace-destino">{textos.to}</Label>
            <Select
              value={destino}
              onValueChange={(valor) => {
                setDestino(valor);
                setError("");
              }}
            >
              <SelectTrigger id="clab-enlace-destino" aria-label={textos.to}>
                <SelectValue placeholder={textos.selectNode} />
              </SelectTrigger>
              <SelectContent>
                {nodos.map((nodo) => (
                  <SelectItem key={nodo.id} value={nodo.name}>
                    {nodo.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Label htmlFor="clab-enlace-iface-destino">{textos.toIface}</Label>
            <Input
              id="clab-enlace-iface-destino"
              value={ifaceDestino}
              placeholder={`${textos.auto} (${siguienteInterfaz(yaml, destino)})`}
              aria-label={textos.toIface}
              onChange={(evento) => {
                setIfaceDestino(evento.currentTarget.value);
                setError("");
              }}
            />
          </div>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t.common.cancel}
            </Button>
            <Button type="submit">{textos.submit}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

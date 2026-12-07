"use client";

import { useEffect, useState, type FormEvent } from "react";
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
import { useT } from "@/hooks/useT";
import { useContainerlabStore } from "@/store/containerlabStore";
import { getKinds } from "@/service/client/ContainerlabService";
import { mensajeResultadoEdicion } from "./edicion";

interface AddNodeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function AddNodeDialog({ open, onOpenChange }: AddNodeDialogProps) {
  const t = useT();
  const textos = t.containerlab.dialogs.addNode;
  const addNode = useContainerlabStore((s) => s.addNode);
  const [nombre, setNombre] = useState("");
  const [kind, setKind] = useState("");
  const [image, setImage] = useState("");
  const [error, setError] = useState("");
  const [kinds, setKinds] = useState<string[]>([]);

  useEffect(() => {
    let vigente = true;
    getKinds()
      .then((lista) => {
        if (vigente) setKinds(lista.map((item) => item.name));
      })
      .catch(() => {
        // Catálogo opcional: el campo admite texto libre.
      });
    return () => {
      vigente = false;
    };
  }, []);

  const enviar = (evento: FormEvent<HTMLFormElement>) => {
    evento.preventDefault();
    const limpio = nombre.trim();
    if (!/^[A-Za-z0-9_-]+$/.test(limpio)) {
      setError(textos.invalidName);
      return;
    }
    if (!kind.trim()) {
      setError(textos.emptyKind);
      return;
    }
    const resultado = addNode(
      { name: limpio, kind: kind.trim(), image: image.trim() || undefined },
      t.containerlab.toasts.nodeAdded,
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
            <Label htmlFor="clab-nuevo-nodo">{textos.name}</Label>
            <Input
              id="clab-nuevo-nodo"
              value={nombre}
              onChange={(evento) => {
                setNombre(evento.currentTarget.value);
                setError("");
              }}
              placeholder={textos.namePlaceholder}
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="clab-nuevo-kind">{textos.kind}</Label>
            <Input
              id="clab-nuevo-kind"
              list="clab-kinds-disponibles"
              value={kind}
              onChange={(evento) => {
                setKind(evento.currentTarget.value);
                setError("");
              }}
              placeholder={textos.kindPlaceholder}
            />
            <datalist id="clab-kinds-disponibles">
              {kinds.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="clab-nueva-imagen">{textos.image}</Label>
            <Input
              id="clab-nueva-imagen"
              value={image}
              onChange={(evento) => setImage(evento.currentTarget.value)}
              placeholder={textos.imagePlaceholder}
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

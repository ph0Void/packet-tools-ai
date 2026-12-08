import type { Server } from "socket.io";
import { Logger } from "@/utils/Logger";
import { containerlabService } from "./ContainerlabService";
import { getContainerlabProfile } from "./profile";
import { resolveRunner } from "./runner";
import { mensajeDeError } from "./types";

const DEBOUNCE_MS = 400;
const RECONCILIACION_MS = 10_000;
const ACTOR_SISTEMA = { id: "containerlab-watcher", role: "ADMIN" };

function texto(valor: unknown): string | null {
  if (typeof valor === "string") return valor.trim() || null;
  return null;
}

/**
 * Vigilante en vivo: abre `containerlab events --format json --initial-state --interface-stats`
 * cuando hay el primer suscriptor y lo cierra cuando no queda ninguno. Cada evento (NDJSON) se
 * agrupa con un debounce de 400 ms y se traduce a un `containerlab:status` real vía
 * `containerlab inspect`.
 *
 * Fallback documentado: si el stream de eventos muere, mientras sigan existiendo suscriptores
 * se reconcilia cada 10 s con `inspect`. Nunca se emite nada por token ni se deja una promesa
 * rechazada: `runStream` se lanza con `.catch()`.
 */
class ContainerlabWatcher {
  private readonly suscriptores = new Map<string, number>();

  private io: Server | null = null;

  private proceso: { kill: () => void } | null = null;

  private arrancando = false;

  private readonly debounces = new Map<string, NodeJS.Timeout>();

  private reconciliacion: NodeJS.Timeout | null = null;

  setIo(io: Server | null): void {
    this.io = io;
  }

  subscribe(lab: string): void {
    this.suscriptores.set(lab, (this.suscriptores.get(lab) ?? 0) + 1);
    void this.asegurarStream();
  }

  unsubscribe(lab: string): void {
    const actual = this.suscriptores.get(lab) ?? 0;
    if (actual <= 1) this.suscriptores.delete(lab);
    else this.suscriptores.set(lab, actual - 1);

    const timer = this.debounces.get(lab);
    if (timer) {
      clearTimeout(timer);
      this.debounces.delete(lab);
    }

    if (this.suscriptores.size === 0) this.detener();
  }

  private async asegurarStream(): Promise<void> {
    if (this.proceso || this.arrancando) return;
    if (this.suscriptores.size === 0) return;

    this.arrancando = true;
    try {
      const perfil = await getContainerlabProfile();
      const runner = await resolveRunner(perfil ?? undefined);
      if (this.suscriptores.size === 0) return;

      const ejecucion = runner.runStream(
        runner.bin,
        ["events", "--format", "json", "--initial-state", "--interface-stats"],
        {
          // 0 = sin límite: es un stream de larga duración.
          timeoutMs: 0,
          onSpawn: (handle) => {
            // Carrera con unsubscribe mientras se resolvía el runner: si ya no queda nadie,
            // se mata el hijo recién creado y no se registra.
            if (this.suscriptores.size === 0) {
              handle.kill();
              return;
            }
            this.proceso = handle;
            if (this.reconciliacion) {
              clearInterval(this.reconciliacion);
              this.reconciliacion = null;
            }
          },
          onStdout: (linea) => this.procesarLinea(linea),
          onStderr: (linea) => this.procesarLinea(linea),
        },
      );

      void ejecucion
        .then(() => {
          // Stream cerrado (sin suscriptores o el propio binario terminó).
        })
        .catch((error) => {
          Logger.warning({
            message:
              "[CONTAINERLAB] El stream de eventos terminó con error; se pasa a reconciliación periódica.",
            data: mensajeDeError(error),
          });
        })
        .finally(() => {
          this.proceso = null;
          this.iniciarReconciliacion();
        });
    } catch (error) {
      Logger.warning({
        message:
          "[CONTAINERLAB] No se pudo abrir el stream de eventos; se usa reconciliación periódica.",
        data: mensajeDeError(error),
      });
      this.iniciarReconciliacion();
    } finally {
      this.arrancando = false;
    }
  }

  private procesarLinea(linea: string): void {
    const limpio = String(linea ?? "").trim();
    if (!limpio || !limpio.startsWith("{")) return;

    let evento: unknown;
    try {
      evento = JSON.parse(limpio);
    } catch {
      return;
    }
    if (!evento || typeof evento !== "object") return;

    const registro = evento as Record<string, unknown>;
    const anidado =
      registro.data && typeof registro.data === "object"
        ? (registro.data as Record<string, unknown>)
        : null;

    const lab =
      texto(registro.lab) ??
      texto(registro.lab_name) ??
      texto(registro.labName) ??
      (anidado ? texto(anidado.lab) ?? texto(anidado.lab_name) : null) ??
      texto(registro.container_name)?.match(/^clab-([A-Za-z0-9_-]+)-/)?.[1] ??
      null;

    if (!lab || !this.suscriptores.has(lab)) return;
    this.programarRefresco(lab);
  }

  private programarRefresco(lab: string): void {
    const previo = this.debounces.get(lab);
    if (previo) clearTimeout(previo);
    const timer = setTimeout(() => {
      this.debounces.delete(lab);
      void this.refrescar(lab);
    }, DEBOUNCE_MS);
    this.debounces.set(lab, timer);
  }

  private async refrescar(lab: string): Promise<void> {
    if (!this.suscriptores.has(lab)) return;
    try {
      const status = await containerlabService.inspect(ACTOR_SISTEMA, lab);
      this.io?.to(`containerlab:${lab}`).emit("containerlab:status", { lab, status });
    } catch (error) {
      Logger.warning({
        message: `[CONTAINERLAB] No se pudo refrescar el estado del laboratorio '${lab}'.`,
        data: mensajeDeError(error),
      });
    }
  }

  private iniciarReconciliacion(): void {
    if (this.reconciliacion || this.suscriptores.size === 0) return;
    this.reconciliacion = setInterval(() => {
      if (this.suscriptores.size === 0) {
        this.detener();
        return;
      }
      for (const lab of this.suscriptores.keys()) {
        void this.refrescar(lab);
      }
      // Si el stream se recupera, deja de haber reconciliación: `asegurarStream` lo relanza
      // cuando llega un suscriptor nuevo y el proceso ya no está vivo.
    }, RECONCILIACION_MS);
    this.reconciliacion.unref?.();
  }

  private detener(): void {
    if (this.proceso) {
      try {
        this.proceso.kill();
      } catch {
        // ya cerrado
      }
      this.proceso = null;
    }
    for (const timer of this.debounces.values()) clearTimeout(timer);
    this.debounces.clear();
    if (this.reconciliacion) {
      clearInterval(this.reconciliacion);
      this.reconciliacion = null;
    }
  }
}

export const containerlabWatcher = new ContainerlabWatcher();

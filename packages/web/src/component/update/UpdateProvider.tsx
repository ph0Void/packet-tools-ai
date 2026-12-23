"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useT } from "@/hooks/useT";
import {
  mergeBrowserUpdateStatus,
  mergeDesktopUpdaterState,
  normalizeRuntime,
  normalizeVersion,
  type AppRuntime,
  type AppUpdateCoreState,
  type DesktopUpdaterState,
  type PacketToolsUpdaterApi,
  type UpdateStatusData,
  type UpdateStatusResponse,
} from "@/lib/appUpdate";

export interface AppUpdateContextValue extends AppUpdateCoreState {
  applyUpdate: () => void;
  retry: () => void;
  openRelease: () => void;
  refresh: () => void;
}

const UpdateContext = createContext<AppUpdateContextValue | null>(null);

const STATUS_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 1_500;
const POLL_TIMEOUT_MS = 5 * 60 * 1000;
const STATUS_REFRESH_STALE_MS = 5 * 60 * 1000;

function getDesktopUpdater(): PacketToolsUpdaterApi | undefined {
  return typeof window !== "undefined" ? window.packetToolsUpdater : undefined;
}

function getUpdateToken(): string {
  if (typeof window === "undefined") return "";
  return (window.__PACKET_TOOLS_RUNTIME__?.updateToken ?? "").trim();
}

async function fetchUpdateStatus({
  refresh = false,
}: { refresh?: boolean } = {}): Promise<UpdateStatusData | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);
  try {
    const path = refresh ? "/api/update/status?refresh=1" : "/api/update/status";
    const res = await fetch(path, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as UpdateStatusResponse;
    if (!payload.success || !payload.data) return null;
    return payload.data;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function isSafeHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

interface UpdateProviderProps {
  initialVersion: string;
  initialRuntime: AppRuntime;
  children: ReactNode;
}

export function UpdateProvider({
  initialVersion,
  initialRuntime,
  children,
}: UpdateProviderProps) {
  const t = useT();
  const [state, setState] = useState<AppUpdateCoreState>(() => ({
    runtime: initialRuntime,
    currentVersion: normalizeVersion(initialVersion),
    latestVersion: null,
    updateAvailable: false,
    phase: "idle",
    progress: null,
    canSelfUpdate: false,
    releaseUrl: null,
    error: null,
  }));
  const stateRef = useRef(state);
  const mountedRef = useRef(true);
  const lastStatusCheckRef = useRef(0);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    mountedRef.current = true;
    let vivo = true;
    const updater = getDesktopUpdater();
    let unsubscribe: (() => void) | undefined;
    let cleanupBrowserListeners: (() => void) | undefined;

    const applyDesktop = (incoming: DesktopUpdaterState) => {
      if (!vivo) return;
      setState((prev) => mergeDesktopUpdaterState(prev, incoming));
    };

    if (updater) {
      let broadcastReceived = false;
      unsubscribe = updater.onState((incoming) => {
        broadcastReceived = true;
        applyDesktop(incoming);
      });
      void updater
        .getState()
        .then((initial) => {
          // Si ya llegó un broadcast, el getState puede ser más antiguo: no pisarlo.
          // Sin check() al montar: el proceso principal ya comprueba al cargar.
          if (!vivo || broadcastReceived) return;
          applyDesktop(initial);
        })
        .catch(() => {});
    } else {
      lastStatusCheckRef.current = Date.now();
      void fetchUpdateStatus({ refresh: true }).then((data) => {
        if (vivo && data) {
          setState((prev) => mergeBrowserUpdateStatus(prev, data));
        }
      });
      const recheckIfStale = () => {
        if (!vivo) return;
        if (Date.now() - lastStatusCheckRef.current < STATUS_REFRESH_STALE_MS) return;
        lastStatusCheckRef.current = Date.now();
        void fetchUpdateStatus({ refresh: true }).then((data) => {
          if (vivo && data) {
            setState((prev) => mergeBrowserUpdateStatus(prev, data));
          }
        });
      };
      const onVisibilityChange = () => {
        if (document.visibilityState === "visible") recheckIfStale();
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      window.addEventListener("focus", recheckIfStale);
      cleanupBrowserListeners = () => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("focus", recheckIfStale);
      };
    }

    return () => {
      vivo = false;
      mountedRef.current = false;
      unsubscribe?.();
      cleanupBrowserListeners?.();
    };
  }, []);

  const openRelease = () => {
    const url = stateRef.current.releaseUrl;
    if (!url || !isSafeHttpUrl(url)) return;
    const updater = getDesktopUpdater();
    if (updater) {
      void updater.openExternal(url).catch(() => {
        window.open(url, "_blank", "noopener,noreferrer");
      });
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const refresh = () => {
    const updater = getDesktopUpdater();
    if (updater) {
      void updater
        .getState()
        .then((current) => {
          if (!mountedRef.current) return;
          setState((prev) => mergeDesktopUpdaterState(prev, current));
          if (current.status === "idle" || current.status === "error") {
            void updater
              .check()
              .then((checked) => {
                if (mountedRef.current) {
                  setState((prev) => mergeDesktopUpdaterState(prev, checked));
                }
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
      return;
    }
    lastStatusCheckRef.current = Date.now();
    void fetchUpdateStatus({ refresh: true }).then((data) => {
      if (mountedRef.current && data) {
        setState((prev) => mergeBrowserUpdateStatus(prev, data));
      }
    });
  };

  const applyUpdate = () => {
    const updater = getDesktopUpdater();
    if (updater) {
      if (!stateRef.current.canSelfUpdate) {
        openRelease();
        return;
      }
      setState((prev) => ({ ...prev, phase: "downloading", error: null }));
      void updater
        .download()
        .then((downloaded) => {
          if (mountedRef.current) {
            setState((prev) => mergeDesktopUpdaterState(prev, downloaded));
          }
        })
        .catch((err: unknown) => {
          if (mountedRef.current) {
            setState((prev) => ({
              ...prev,
              phase: "error",
              error: errorMessage(err, t.updates.updateFailed),
            }));
          }
        });
      return;
    }

    const current = stateRef.current;
    if (current.runtime !== "app" || !current.canSelfUpdate || !current.updateAvailable) {
      openRelease();
      return;
    }

    const startingVersion = normalizeVersion(current.currentVersion);
    setState((prev) => ({ ...prev, phase: "installing", error: null }));

    void (async () => {
      try {
        const res = await fetch("/api/update/apply", {
          method: "POST",
          cache: "no-store",
          headers: {
            "x-packet-tools-action": "update",
            "x-packet-tools-update-token": getUpdateToken(),
          },
        });
        if (!res.ok) {
          let message = t.updates.updateFailed;
          try {
            const payload = (await res.json()) as { message?: string };
            if (payload.message) message = payload.message;
          } catch {
            // respuesta sin cuerpo JSON: se conserva el mensaje genérico
          }
          if (mountedRef.current) {
            setState((prev) => ({ ...prev, phase: "error", error: message }));
          }
          return;
        }
      } catch (err) {
        if (mountedRef.current) {
          setState((prev) => ({
            ...prev,
            phase: "error",
            error: errorMessage(err, t.updates.updateFailed),
          }));
        }
        return;
      }

      const deadline = Date.now() + POLL_TIMEOUT_MS;
      while (mountedRef.current && Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS);
        if (!mountedRef.current) return;
        lastStatusCheckRef.current = Date.now();
        const data = await fetchUpdateStatus();
        if (!mountedRef.current) return;
        if (!data) continue;
        if (data.lastUpdateError) {
          setState((prev) => ({
            ...prev,
            phase: "error",
            error: data.lastUpdateError,
          }));
          return;
        }
        const polledVersion = normalizeVersion(data.currentVersion);
        if (polledVersion && polledVersion !== startingVersion) {
          const polledRuntime = normalizeRuntime(data.runtime);
          setState((prev) => ({
            ...prev,
            runtime: polledRuntime === "unknown" ? prev.runtime : polledRuntime,
            currentVersion: polledVersion,
            latestVersion: normalizeVersion(data.latestVersion) || null,
            updateAvailable: false,
            phase: "reloading",
            error: null,
          }));
          setTimeout(() => {
            if (mountedRef.current) window.location.reload();
          }, 1000);
          return;
        }
      }
      if (mountedRef.current) {
        setState((prev) => ({
          ...prev,
          phase: "error",
          error: t.updates.installTimeout,
        }));
      }
    })();
  };

  const retry = () => {
    const current = stateRef.current;
    if (
      current.phase === "error" &&
      current.canSelfUpdate &&
      current.updateAvailable
    ) {
      applyUpdate();
      return;
    }
    refresh();
  };

  const value: AppUpdateContextValue = {
    ...state,
    applyUpdate,
    retry,
    openRelease,
    refresh,
  };

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useAppUpdate(): AppUpdateContextValue {
  const ctx = useContext(UpdateContext);
  if (!ctx) throw new Error("useAppUpdate debe usarse dentro de <UpdateProvider>");
  return ctx;
}

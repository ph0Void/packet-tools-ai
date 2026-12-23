export type AppRuntime = "desktop" | "app" | "web" | "unknown";

export type UpdatePhase =
  | "idle"
  | "available"
  | "downloading"
  | "installing"
  | "downloaded"
  | "reloading"
  | "error";

export interface DesktopUpdaterState {
  status: "idle" | "checking" | "available" | "downloading" | "downloaded" | "error";
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  progress: number | null;
  canAutoUpdate: boolean;
  releaseUrl: string | null;
  releaseNotes: string | null;
  error: string | null;
}

export interface PacketToolsUpdaterApi {
  getState(): Promise<DesktopUpdaterState>;
  check(): Promise<DesktopUpdaterState>;
  download(): Promise<DesktopUpdaterState>;
  openExternal(url: string): Promise<void>;
  onState(listener: (state: DesktopUpdaterState) => void): () => void;
}

declare global {
  interface Window {
    packetToolsUpdater?: PacketToolsUpdaterApi;
  }
}

export interface UpdateStatusData {
  runtime: "desktop" | "app" | "web";
  platform: string;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  canSelfUpdate: boolean;
  releaseUrl: string | null;
  releaseNotes: string | null;
  checkedAt: string;
  lastUpdateError: string | null;
}

export interface UpdateStatusResponse {
  success: boolean;
  message?: string;
  data?: UpdateStatusData;
}

export interface AppUpdateCoreState {
  runtime: AppRuntime;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  phase: UpdatePhase;
  progress: number | null;
  canSelfUpdate: boolean;
  releaseUrl: string | null;
  error: string | null;
}

export const FALLBACK_VERSION = "1.0.0";
export const UPDATE_SNOOZE_MS = 24 * 60 * 60 * 1000;

export function normalizeVersion(input?: string | null): string {
  if (typeof input !== "string") return "";
  return input.trim().replace(/^v/i, "").trim();
}

export function versionLabel(input?: string | null): string {
  const normalized = normalizeVersion(input);
  return `v${normalized || FALLBACK_VERSION}`;
}

export function normalizeRuntime(input?: string | null): AppRuntime {
  if (typeof input !== "string") return "unknown";
  const value = input.trim().toLowerCase();
  if (value === "desktop" || value === "app" || value === "web") return value;
  return "unknown";
}

export interface ShouldShowUpdateNotificationInput {
  updateAvailable: boolean;
  latestVersion: string | null;
  snoozedVersion: string | null;
  snoozedUntil: number | null;
  dismissedVersion: string | null;
  now: number;
}

export function shouldShowUpdateNotification({
  updateAvailable,
  latestVersion,
  snoozedVersion,
  snoozedUntil,
  dismissedVersion,
  now,
}: ShouldShowUpdateNotificationInput): boolean {
  if (!updateAvailable) return false;
  const latest = normalizeVersion(latestVersion);
  if (!latest) return false;
  if (normalizeVersion(dismissedVersion) === latest) return false;
  if (
    normalizeVersion(snoozedVersion) === latest &&
    snoozedUntil !== null &&
    now < snoozedUntil
  ) {
    return false;
  }
  return true;
}

const ACTIVE_PHASES: UpdatePhase[] = [
  "downloading",
  "installing",
  "downloaded",
  "reloading",
];

function clampProgress(value: number | null, fallback: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return fallback;
  return Math.min(100, Math.max(0, value));
}

export function mergeDesktopUpdaterState(
  prev: AppUpdateCoreState,
  incoming: DesktopUpdaterState,
): AppUpdateCoreState {
  const currentVersion = normalizeVersion(incoming.currentVersion) || prev.currentVersion;
  const normalizedLatest = normalizeVersion(incoming.latestVersion);

  // "checking"/"idle" son estados de fondo: no deben pisar una fase activa ya alcanzada.
  const preservePhase: UpdatePhase | null =
    incoming.status === "checking" &&
    (prev.phase === "downloading" ||
      prev.phase === "downloaded" ||
      prev.phase === "reloading" ||
      prev.phase === "available")
      ? prev.phase
      : incoming.status === "idle" &&
          (prev.phase === "downloaded" || prev.phase === "reloading")
        ? prev.phase
        : null;

  const latestVersion = normalizedLatest
    ? normalizedLatest
    : incoming.updateAvailable ||
        incoming.status === "downloaded" ||
        preservePhase !== null
      ? prev.latestVersion
      : null;

  let phase: UpdatePhase;
  if (preservePhase !== null) {
    phase = preservePhase;
  } else {
    switch (incoming.status) {
      case "available":
        phase = "available";
        break;
      case "downloading":
        phase = "downloading";
        break;
      case "downloaded":
        phase = "downloaded";
        break;
      case "error":
        phase = "error";
        break;
      default:
        phase = incoming.updateAvailable ? "available" : "idle";
    }
  }

  const progress =
    incoming.status === "downloading"
      ? clampProgress(incoming.progress, prev.progress ?? 0)
      : incoming.status === "downloaded" || preservePhase === "downloaded"
        ? 100
        : preservePhase !== null
          ? prev.progress
          : phase === "available" || phase === "idle"
            ? null
            : prev.progress;

  return {
    runtime: "desktop",
    currentVersion,
    latestVersion,
    updateAvailable:
      incoming.updateAvailable ||
      incoming.status === "available" ||
      incoming.status === "downloading" ||
      incoming.status === "downloaded" ||
      preservePhase === "downloaded" ||
      preservePhase === "available" ||
      preservePhase === "downloading" ||
      (preservePhase !== null && prev.updateAvailable),
    phase,
    progress,
    canSelfUpdate: incoming.canAutoUpdate,
    releaseUrl: incoming.releaseUrl,
    error: incoming.status === "error" ? incoming.error : null,
  };
}

export function mergeBrowserUpdateStatus(
  prev: AppUpdateCoreState,
  data: UpdateStatusData,
): AppUpdateCoreState {
  const runtime = normalizeRuntime(data.runtime);
  const active = ACTIVE_PHASES.includes(prev.phase);
  const preserveProgress =
    prev.phase === "downloading" ||
    prev.phase === "reloading" ||
    prev.phase === "installing";
  return {
    runtime: runtime === "unknown" ? prev.runtime : runtime,
    currentVersion: normalizeVersion(data.currentVersion) || prev.currentVersion,
    latestVersion: normalizeVersion(data.latestVersion) || null,
    updateAvailable: data.updateAvailable,
    phase: active ? prev.phase : data.updateAvailable ? "available" : "idle",
    progress: active && preserveProgress ? prev.progress : null,
    canSelfUpdate: data.canSelfUpdate,
    releaseUrl: data.releaseUrl,
    error: null,
  };
}

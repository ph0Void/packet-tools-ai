"use client";

import { useEffect, useState } from "react";
import { Download, ExternalLink, RefreshCw, X } from "lucide-react";
import { useAppUpdate } from "@/component/update/UpdateProvider";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { shouldShowUpdateNotification, versionLabel } from "@/lib/appUpdate";
import { useUiStore } from "@/store/uiStore";
import { cn } from "@/lib/utils";

export default function UpdateBanner() {
  const t = useT();
  const {
    currentVersion,
    latestVersion,
    updateAvailable,
    phase,
    progress,
    canSelfUpdate,
    releaseUrl,
    error,
    applyUpdate,
    retry,
    openRelease,
  } = useAppUpdate();
  const snoozedVersion = useUiStore((state) => state.updateSnoozedVersion);
  const snoozedUntil = useUiStore((state) => state.updateSnoozedUntil);
  const dismissedVersion = useUiStore((state) => state.updateDismissedVersion);
  const snoozeUpdate = useUiStore((state) => state.snoozeUpdate);
  const dismissUpdate = useUiStore((state) => state.dismissUpdate);

  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!updateAvailable || !latestVersion || snoozedUntil === null) return;
    const delay = snoozedUntil - Date.now();
    if (delay <= 0) return;
    const id = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(id);
  }, [updateAvailable, latestVersion, snoozedUntil, snoozedVersion]);

  useEffect(() => {
    const reeval = () => setNow(Date.now());
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") reeval();
    };
    window.addEventListener("focus", reeval);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", reeval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const activePhase =
    phase === "downloading" ||
    phase === "installing" ||
    phase === "downloaded" ||
    phase === "reloading" ||
    phase === "error";

  const showBySnooze = shouldShowUpdateNotification({
    updateAvailable,
    latestVersion,
    snoozedVersion,
    snoozedUntil,
    dismissedVersion,
    now,
  });

  if (!activePhase && !showBySnooze) return null;

  const currentLabel = versionLabel(currentVersion);
  const latestLabel = versionLabel(latestVersion ?? currentVersion);
  const percent = progress === null ? null : Math.round(progress);
  const isAvailable = phase === "available" || (showBySnooze && phase === "idle");
  const showProgress = phase === "downloading" || phase === "installing";

  let title: string = t.updates.updateAvailableTitle;
  let description: string = interp(t.updates.updateAvailableDescription, {
    current: currentLabel,
    version: latestLabel,
  });

  if (phase === "downloading") {
    title = t.updates.downloading;
    description =
      percent === null
        ? t.updates.downloading
        : interp(t.updates.downloadingDescription, {
            version: latestLabel,
            percent,
          });
  } else if (phase === "installing") {
    title = t.updates.installing;
    description = t.updates.installing;
  } else if (phase === "downloaded") {
    title = t.updates.downloadedTitle;
    description = interp(t.updates.downloadedDescription, {
      version: latestLabel,
    });
  } else if (phase === "reloading") {
    title = t.updates.restarting;
    description = t.updates.restarting;
  } else if (phase === "error") {
    title = t.updates.updateFailed;
    description = error ?? t.updates.updateFailed;
  }

  return (
    <div
      className="flex flex-col gap-3 border-b border-border bg-muted/40 px-4 py-3 sm:flex-row sm:items-center md:px-6"
      role={phase === "error" ? "alert" : "status"}
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
        {showProgress && (
          <div
            role="progressbar"
            aria-label={
              percent === null
                ? title
                : interp(t.updates.downloadingProgress, { percent })
            }
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
            className="mt-2 h-1.5 w-full max-w-md overflow-hidden rounded-full bg-border"
          >
            <div
              className={cn(
                "h-full rounded-full bg-primary transition-[width] duration-300",
                phase === "installing" && "w-2/3 animate-pulse",
              )}
              style={
                phase === "downloading"
                  ? { width: `${percent ?? 0}%` }
                  : undefined
              }
            />
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {isAvailable && canSelfUpdate && (
          <Button type="button" size="sm" onClick={applyUpdate}>
            <Download aria-hidden="true" />
            {t.updates.updateNow}
          </Button>
        )}
        {isAvailable && !canSelfUpdate && releaseUrl && (
          <Button type="button" size="sm" onClick={openRelease}>
            <ExternalLink aria-hidden="true" />
            {t.updates.viewRelease}
          </Button>
        )}

        {phase === "error" && (
          <Button type="button" size="sm" onClick={retry}>
            <RefreshCw aria-hidden="true" />
            {t.updates.retry}
          </Button>
        )}
        {phase === "error" && !canSelfUpdate && releaseUrl && (
          <Button type="button" size="sm" variant="outline" onClick={openRelease}>
            <ExternalLink aria-hidden="true" />
            {t.updates.viewRelease}
          </Button>
        )}

        {isAvailable && (
          <>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              title={t.updates.laterHint}
              aria-label={t.updates.laterHint}
              onClick={() => snoozeUpdate(latestVersion)}
            >
              {t.updates.later}
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t.updates.dismiss}
              title={t.updates.dismiss}
              onClick={() => dismissUpdate(latestVersion)}
            >
              <X aria-hidden="true" />
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

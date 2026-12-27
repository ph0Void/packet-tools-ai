"use client";

import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { useAppUpdate } from "@/component/update/UpdateProvider";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { versionLabel } from "@/lib/appUpdate";

const buttonClassName =
  "border-cyan-500/40 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 hover:text-cyan-200";

export default function AuthVersion() {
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

  const label = versionLabel(currentVersion);
  const latestLabel = versionLabel(latestVersion ?? currentVersion);
  const percent = progress === null ? null : Math.round(progress);

  return (
    <div className="mt-8 mb-2 flex flex-col items-center gap-2 text-center">
      <p
        className="font-mono text-sm text-slate-400"
        aria-label={interp(t.updates.versionLabel, { version: label })}
      >
        {label}
      </p>

      {phase === "available" && updateAvailable && canSelfUpdate && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={buttonClassName}
          onClick={applyUpdate}
        >
          <Download aria-hidden="true" />
          {interp(t.updates.updateToVersion, { version: latestLabel })}
        </Button>
      )}

      {phase === "available" && updateAvailable && !canSelfUpdate && releaseUrl && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={buttonClassName}
          onClick={openRelease}
        >
          <ExternalLink aria-hidden="true" />
          {t.updates.viewRelease}
        </Button>
      )}

      {phase === "downloading" && (
        <div className="flex w-full max-w-xs flex-col items-center gap-1.5">
          <p className="text-xs text-slate-400" role="status">
            {percent === null
              ? t.updates.downloading
              : interp(t.updates.downloadingDescription, {
                  version: latestLabel,
                  percent,
                })}
          </p>
          <div
            role="progressbar"
            aria-label={
              percent === null
                ? t.updates.downloading
                : interp(t.updates.downloadingProgress, { percent })
            }
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
            className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800"
          >
            <div
              className="h-full rounded-full bg-cyan-500 transition-[width] duration-300"
              style={{ width: `${percent ?? 0}%` }}
            />
          </div>
        </div>
      )}

      {phase === "installing" && (
        <p className="text-xs text-slate-400" role="status">
          {t.updates.installing}
        </p>
      )}

      {phase === "downloaded" && (
        <p className="max-w-xs text-xs text-cyan-300" role="status">
          {interp(t.updates.downloadedDescription, { version: latestLabel })}
        </p>
      )}

      {phase === "reloading" && (
        <p className="text-xs text-slate-400" role="status">
          {t.updates.restarting}
        </p>
      )}

      {phase === "error" && (
        <div className="flex flex-col items-center gap-1.5">
          <p className="text-xs text-red-400" role="alert">
            {error ?? t.updates.updateFailed}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={buttonClassName}
            onClick={retry}
          >
            <RefreshCw aria-hidden="true" />
            {t.updates.retry}
          </Button>
        </div>
      )}
    </div>
  );
}

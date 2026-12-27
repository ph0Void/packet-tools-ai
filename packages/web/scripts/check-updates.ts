import {
  FALLBACK_VERSION,
  UPDATE_SNOOZE_MS,
  mergeBrowserUpdateStatus,
  mergeDesktopUpdaterState,
  normalizeRuntime,
  normalizeVersion,
  shouldShowUpdateNotification,
  versionLabel,
  type AppUpdateCoreState,
} from "../src/lib/appUpdate";

let failures = 0;
let total = 0;

function check(name: string, condition: boolean, detail?: string): void {
  total += 1;
  if (condition) {
    console.log(`  ok   ${name}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${name}${detail ? ` -> ${detail}` : ""}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

section("normalizeVersion");

check('quita la v inicial: "v1.4.2"', normalizeVersion("v1.4.2") === "1.4.2", normalizeVersion("v1.4.2"));
check('quita la V inicial: "V1.4.2"', normalizeVersion("V1.4.2") === "1.4.2", normalizeVersion("V1.4.2"));
check("recorta espacios", normalizeVersion("  1.4.2  ") === "1.4.2", normalizeVersion("  1.4.2  "));
check('"" -> ""', normalizeVersion("") === "");
check("null -> \"\"", normalizeVersion(null) === "");
check("undefined -> \"\"", normalizeVersion(undefined) === "");
check(
  "conserva el sufijo prerelease",
  normalizeVersion("v1.4.2-beta.1") === "1.4.2-beta.1",
  normalizeVersion("v1.4.2-beta.1"),
);
check(
  "sin versión no inventa una",
  normalizeVersion("   ") === "" && normalizeVersion("v") === "",
);

section("versionLabel");

check('"1.4.2" -> "v1.4.2"', versionLabel("1.4.2") === "v1.4.2", versionLabel("1.4.2"));
check('no duplica la v: "v1.4.2" -> "v1.4.2"', versionLabel("v1.4.2") === "v1.4.2", versionLabel("v1.4.2"));
check(
  `vacío cae al fallback v${FALLBACK_VERSION}`,
  versionLabel("") === `v${FALLBACK_VERSION}`,
  versionLabel(""),
);
check(
  "null cae al fallback",
  versionLabel(null) === `v${FALLBACK_VERSION}`,
  versionLabel(null),
);
check(
  `FALLBACK_VERSION es "${FALLBACK_VERSION}"`,
  FALLBACK_VERSION === "1.0.0",
  FALLBACK_VERSION,
);

section("normalizeRuntime");

check('"desktop" se conserva', normalizeRuntime("desktop") === "desktop");
check('"app" se conserva', normalizeRuntime("app") === "app");
check('"web" se conserva', normalizeRuntime("web") === "web");
check('"DESKTOP" se normaliza a minúsculas', normalizeRuntime("DESKTOP") === "desktop");
check("valor desconocido -> unknown", normalizeRuntime("electron") === "unknown");
check("null -> unknown", normalizeRuntime(null) === "unknown");

section("shouldShowUpdateNotification");

const base = {
  updateAvailable: true,
  latestVersion: "1.4.3",
  snoozedVersion: null as string | null,
  snoozedUntil: null as number | null,
  dismissedVersion: null as string | null,
  now: 1_000_000,
};

check("sin actualización no se muestra", !shouldShowUpdateNotification({ ...base, updateAvailable: false }));
check("disponible sin aplazar ni omitir se muestra", shouldShowUpdateNotification(base));
check("sin latestVersion no se muestra", !shouldShowUpdateNotification({ ...base, latestVersion: null }));
check('latestVersion "" no se muestra', !shouldShowUpdateNotification({ ...base, latestVersion: "" }));
check(
  "aplazada la misma versión (futuro) no se muestra",
  !shouldShowUpdateNotification({ ...base, snoozedVersion: "1.4.3", snoozedUntil: base.now + 1000 }),
);
check(
  "aplazada 1ms antes de expirar no se muestra",
  !shouldShowUpdateNotification({ ...base, snoozedVersion: "1.4.3", snoozedUntil: base.now + 1 }),
);
check(
  "al expirar el aplazamiento vuelve a mostrarse",
  shouldShowUpdateNotification({ ...base, snoozedVersion: "1.4.3", snoozedUntil: base.now }),
);
check(
  "aplazamiento ya expirado se muestra",
  shouldShowUpdateNotification({ ...base, snoozedVersion: "1.4.3", snoozedUntil: base.now - 1 }),
);
check(
  "una versión más nueva que la aplazada se muestra aunque el aplazamiento siga vigente",
  shouldShowUpdateNotification({
    ...base,
    latestVersion: "1.5.0",
    snoozedVersion: "1.4.3",
    snoozedUntil: base.now + UPDATE_SNOOZE_MS,
  }),
);
check(
  "omitida la misma versión no se muestra nunca",
  !shouldShowUpdateNotification({
    ...base,
    dismissedVersion: "1.4.3",
    now: base.now + 365 * UPDATE_SNOOZE_MS,
  }),
);
check(
  "omitida una versión anterior, la nueva sí se muestra",
  shouldShowUpdateNotification({ ...base, dismissedVersion: "1.4.2" }),
);
check(
  "la comparación ignora la v inicial (omitida 'v1.4.3', latest '1.4.3')",
  !shouldShowUpdateNotification({ ...base, dismissedVersion: "v1.4.3" }),
);
check(
  "la comparación ignora la v inicial al aplazar",
  !shouldShowUpdateNotification({
    ...base,
    latestVersion: "v1.4.3",
    snoozedVersion: "1.4.3",
    snoozedUntil: base.now + 1000,
  }),
);
check(
  "aplazada sin fecha de expiración no oculta",
  shouldShowUpdateNotification({ ...base, snoozedVersion: "1.4.3", snoozedUntil: null }),
);
check("UPDATE_SNOOZE_MS es 24h", UPDATE_SNOOZE_MS === 24 * 60 * 60 * 1000, String(UPDATE_SNOOZE_MS));

section("mergeDesktopUpdaterState");

const idleState: AppUpdateCoreState = {
  runtime: "unknown",
  currentVersion: "1.4.2",
  latestVersion: null,
  updateAvailable: false,
  phase: "idle",
  progress: null,
  canSelfUpdate: false,
  releaseUrl: null,
  error: null,
};

const available = mergeDesktopUpdaterState(idleState, {
  status: "available",
  currentVersion: "v1.4.2",
  latestVersion: "v1.4.3",
  updateAvailable: true,
  progress: null,
  canAutoUpdate: true,
  releaseUrl: null,
  releaseNotes: null,
  error: null,
});
check("available -> fase available, runtime desktop", available.phase === "available" && available.runtime === "desktop", JSON.stringify(available));
check("available normaliza versiones sin v", available.currentVersion === "1.4.2" && available.latestVersion === "1.4.3", JSON.stringify(available));
check("available mapea canAutoUpdate a canSelfUpdate", available.canSelfUpdate === true);

const downloading = mergeDesktopUpdaterState(available, {
  status: "downloading",
  currentVersion: "1.4.2",
  latestVersion: "1.4.3",
  updateAvailable: true,
  progress: 42.4,
  canAutoUpdate: true,
  releaseUrl: null,
  releaseNotes: null,
  error: null,
});
check("downloading conserva el progreso", downloading.phase === "downloading" && downloading.progress === 42.4, JSON.stringify(downloading));

const downloaded = mergeDesktopUpdaterState(downloading, {
  status: "downloaded",
  currentVersion: "1.4.2",
  latestVersion: "1.4.3",
  updateAvailable: true,
  progress: null,
  canAutoUpdate: true,
  releaseUrl: null,
  releaseNotes: null,
  error: null,
});
check("downloaded -> fase downloaded con progreso 100", downloaded.phase === "downloaded" && downloaded.progress === 100, JSON.stringify(downloaded));

const failed = mergeDesktopUpdaterState(downloading, {
  status: "error",
  currentVersion: "1.4.2",
  latestVersion: "1.4.3",
  updateAvailable: true,
  progress: null,
  canAutoUpdate: true,
  releaseUrl: null,
  releaseNotes: null,
  error: "fallo de red",
});
check("error -> fase error con mensaje", failed.phase === "error" && failed.error === "fallo de red", JSON.stringify(failed));

const checkingIdle = mergeDesktopUpdaterState(idleState, {
  status: "idle",
  currentVersion: "1.4.2",
  latestVersion: null,
  updateAvailable: false,
  progress: null,
  canAutoUpdate: false,
  releaseUrl: "https://example.com/release",
  releaseNotes: null,
  error: "error silencioso de fondo",
});
check(
  "idle sin actualización no arrastra error de fondo ni marca available",
  checkingIdle.phase === "idle" && checkingIdle.error === null && !checkingIdle.updateAvailable,
  JSON.stringify(checkingIdle),
);
check("idle conserva releaseUrl y canAutoUpdate=false", checkingIdle.releaseUrl === "https://example.com/release" && checkingIdle.canSelfUpdate === false);

const backgroundState = {
  currentVersion: "1.4.2",
  latestVersion: null,
  updateAvailable: false,
  progress: null,
  canAutoUpdate: true,
  releaseUrl: null,
  releaseNotes: null,
  error: null,
};

const checkingOverDownloaded = mergeDesktopUpdaterState(downloaded, {
  ...backgroundState,
  status: "checking",
});
check(
  "checking sobre downloaded preserva fase, versión, disponibilidad y progreso 100",
  checkingOverDownloaded.phase === "downloaded" &&
    checkingOverDownloaded.updateAvailable &&
    checkingOverDownloaded.latestVersion === "1.4.3" &&
    checkingOverDownloaded.progress === 100,
  JSON.stringify(checkingOverDownloaded),
);

const checkingOverDownloading = mergeDesktopUpdaterState(downloading, {
  ...backgroundState,
  status: "checking",
});
check(
  "checking sobre downloading preserva fase y progreso",
  checkingOverDownloading.phase === "downloading" && checkingOverDownloading.progress === 42.4,
  JSON.stringify(checkingOverDownloading),
);

const checkingOverAvailable = mergeDesktopUpdaterState(available, {
  ...backgroundState,
  status: "checking",
});
check(
  "checking sobre available conserva available",
  checkingOverAvailable.phase === "available" && checkingOverAvailable.updateAvailable,
  JSON.stringify(checkingOverAvailable),
);

const checkingOverIdle = mergeDesktopUpdaterState(idleState, {
  ...backgroundState,
  status: "checking",
});
check(
  "checking desde idle se queda en idle",
  checkingOverIdle.phase === "idle" && !checkingOverIdle.updateAvailable,
  JSON.stringify(checkingOverIdle),
);

const idleOverDownloaded = mergeDesktopUpdaterState(downloaded, {
  ...backgroundState,
  status: "idle",
});
check(
  "idle no regresa downloaded ni limpia latestVersion/updateAvailable",
  idleOverDownloaded.phase === "downloaded" &&
    idleOverDownloaded.updateAvailable &&
    idleOverDownloaded.latestVersion === "1.4.3" &&
    idleOverDownloaded.progress === 100,
  JSON.stringify(idleOverDownloaded),
);

const reloading: AppUpdateCoreState = { ...downloaded, phase: "reloading", progress: null };
const idleOverReloading = mergeDesktopUpdaterState(reloading, {
  ...backgroundState,
  status: "idle",
});
check(
  "idle sobre reloading preserva reloading",
  idleOverReloading.phase === "reloading",
  JSON.stringify(idleOverReloading),
);

const checkingOverReloading = mergeDesktopUpdaterState(reloading, {
  ...backgroundState,
  status: "checking",
});
check(
  "checking sobre reloading preserva reloading",
  checkingOverReloading.phase === "reloading",
  JSON.stringify(checkingOverReloading),
);

section("mergeBrowserUpdateStatus");

const browserAvailable = mergeBrowserUpdateStatus(idleState, {
  runtime: "app",
  platform: "linux",
  currentVersion: "1.4.2",
  latestVersion: "1.4.3",
  updateAvailable: true,
  canSelfUpdate: true,
  releaseUrl: null,
  releaseNotes: null,
  checkedAt: "2026-01-01T00:00:00.000Z",
  lastUpdateError: null,
});
check(
  "status web con actualización -> fase available y runtime app",
  browserAvailable.phase === "available" && browserAvailable.runtime === "app" && browserAvailable.canSelfUpdate,
  JSON.stringify(browserAvailable),
);

const installing: AppUpdateCoreState = { ...browserAvailable, phase: "installing" };
const stillInstalling = mergeBrowserUpdateStatus(installing, {
  runtime: "app",
  platform: "linux",
  currentVersion: "1.4.2",
  latestVersion: "1.4.3",
  updateAvailable: true,
  canSelfUpdate: true,
  releaseUrl: null,
  releaseNotes: null,
  checkedAt: "2026-01-01T00:01:00.000Z",
  lastUpdateError: null,
});
check("un refresh no pisa la fase installing en curso", stillInstalling.phase === "installing", JSON.stringify(stillInstalling));

const errorBrowser: AppUpdateCoreState = {
  ...idleState,
  runtime: "app",
  latestVersion: "1.4.3",
  updateAvailable: true,
  phase: "error",
  progress: 42,
  canSelfUpdate: true,
  error: "fallo de red",
};
const recoveredWithUpdate = mergeBrowserUpdateStatus(errorBrowser, {
  runtime: "app",
  platform: "linux",
  currentVersion: "1.4.2",
  latestVersion: "1.4.3",
  updateAvailable: true,
  canSelfUpdate: true,
  releaseUrl: null,
  releaseNotes: null,
  checkedAt: "2026-01-01T00:02:00.000Z",
  lastUpdateError: "fallo previo",
});
check(
  "refresh desde fase error con actualización disponible pasa a available y limpia el error",
  recoveredWithUpdate.phase === "available" && recoveredWithUpdate.error === null && recoveredWithUpdate.progress === null,
  JSON.stringify(recoveredWithUpdate),
);

const recoveredWithoutUpdate = mergeBrowserUpdateStatus(errorBrowser, {
  runtime: "app",
  platform: "linux",
  currentVersion: "1.4.2",
  latestVersion: null,
  updateAvailable: false,
  canSelfUpdate: true,
  releaseUrl: null,
  releaseNotes: null,
  checkedAt: "2026-01-01T00:03:00.000Z",
  lastUpdateError: "fallo previo",
});
check(
  "refresh desde fase error sin actualización pasa a idle y limpia el error",
  recoveredWithoutUpdate.phase === "idle" && recoveredWithoutUpdate.error === null && recoveredWithoutUpdate.progress === null,
  JSON.stringify(recoveredWithoutUpdate),
);

console.log(
  `\n${failures === 0 ? "PASS" : "FAIL"} · ${total - failures}/${total} checks en verde`,
);
process.exit(failures === 0 ? 0 : 1);

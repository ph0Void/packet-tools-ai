# Desktop — Packet Tools (`@package/desktop`)

Electron packager (NSIS/AppImage/deb installers) for all of Packet Tools: Express backend, standalone Next frontend and seeded SQLite, with no Node required on the target machine.

Conventions: no comments in `main.js`/`scripts/` (removed on purpose); identifiers in English; user-facing log/error strings stay in Spanish.

## Command

From the monorepo root:

```
npm run build-desktop            # current platform (--win on Windows)
npm run build-desktop -- --linux # or --win / --mac
```

With `DESKTOP_OBFUSCATE=true` in the root `.env`, the pipeline also compiles the first-party code (backend and frontend) to V8 bytecode with bytenode before packaging (see `obfuscate.mjs` below). Default comes from `.example.env`.

It runs `packages/desktop/scripts/build.mjs` and leaves artifacts in `packages/desktop/dist/` (`*.exe` NSIS, `*.AppImage`, `*.deb`). There is intentionally no `build` script in this package: root `turbo build` must not pick it up; do not add one.

## Pipeline (`scripts/`)

1. `build.mjs` — orchestrator: downloads Electron if missing (`node_modules/electron/dist`), builds server (`tsc`) and web (standalone `next build`), runs `prepare.mjs`, `verify-native.mjs`, `obfuscate.mjs` (only when `DESKTOP_OBFUSCATE=true`), then `npx electron-builder -c.extraMetadata.version=<root version> -c.electronVersion=<installed version>`. Entry points: `runCommand`, `ensureElectron`, `resolvePlatformFlag`, `listArtifacts`.
2. `prepare.mjs` — wipes `.staging/` and assembles `.staging/resources/` (copied by `extraResources` to `<install>/resources/app`):
   ```
   .staging/resources/
   ├── build-info.json               # { name, version, serverPort, webPort, backendUrl }
   ├── node/                         # Node runtime (node.exe | bin/node)
   ├── server/
   │   ├── dist/                     # includes dist/desktop/Bootstrap.js and dist/package.json
   │   ├── migrations/               # copy of packages/server/prisma/migrations
   │   ├── package.json
   │   └── node_modules/             # production deps (npm ls --omit=dev --parseable)
   └── web/
       ├── node_modules/
       └── packages/web/{server.js,.next,public}
   ```
   Excludes `chromadb*`, `ffmpeg-static` and `fluent-ffmpeg`. `npm ls` may exit 1 on warnings (`extraneous`/`missing`) while still printing the full tree on stdout: the script parses stdout and ignores the status. On top of the `npm ls` tree, it adds the dependency closure of every package imported by `server/dist` (guards against hoisted-but-undeclared imports, e.g. `socket.io-client`). It also validates the reports engine: `dist/report/index.js` must exist and `pdfkit`, `docx`, `@resvg/resvg-js` plus the platform `@resvg/resvg-js-*` native binding must be in the staged `node_modules`. Key functions: `selectProductionDependencies`, `getImportedPackages`, `completeWithDistImports`, `getPackageNames`, `writeBuildInfo`, `locateWebServer`, `copyDirectory`, `resolveResvgBinding`, `validateReportDependencies`.
3. `node-runtime.mjs` (called by `prepare.mjs`) — downloads the official Node distribution matching `process.versions.node` (verified against `SHASUMS256.txt`), caches it in `.cache/` and copies the binary to `resources/node/`. It aborts if the build machine's Node is **< 22.12** (AI SDK 7 needs it to load ESM from CJS): build with **Node 24 LTS or 26**. It is the backend runtime: Electron's Node is **not** used. Key functions: `prepareNodeRuntime`, `ensureDistribution`, `verifyChecksum`, `download`.
4. `verify-native.mjs` — checks that `better-sqlite3`, `serialport` and `@resvg/resvg-js` load under the packaged Node (correct ABI) before packing, then renders a real PDF and DOCX with `dist/report` through `report-smoke.mjs`.
5. `report-smoke.mjs` — helper shared by `verify-native.mjs` and `obfuscate.mjs`: writes a temporary CJS script **inside the staged `server/` dir** (so `require` resolves the staged dependencies), calls `renderReport()` for `pdf` and `docx` with a spec that covers heading, paragraph, table and bar chart, checks the `%PDF`/`PK` signatures and returns `{ pdf, docx }` sizes. It proves the reports engine works with the packaged Node and, later, with the obfuscated bytecode.
6. `obfuscate.mjs` — only with `DESKTOP_OBFUSCATE=true`; otherwise exits 0 without touching anything. Over `.staging/resources` (never over `packages/server/dist`, which must stay readable for dev/tests/Docker):
   - compiles to `.jsc` with the **packaged Node** (`resources/node/node.exe`, same V8 as the runtime; a `.jsc` is not portable across versions) every `.js` in `server/dist` and in the standalone (`web/**/server.js` + `.next/server/**`), **except `**/*manifest*.js`** (Next reads them with `readFileSync` + `vm.runInNewContext` and stubs would break them);
   - each compiled `.js` is replaced by a 2-line stub (`require("bytenode"); module.exports = require("./X.jsc")`) — literal-extension `require`s resolve to the real `.jsc` — `*.js.map` files are deleted and `bytenode` is copied into `server/node_modules` and `web/node_modules`;
   - final smoke run with the packaged Node: `require()` of one backend stub and one pure turbopack chunk; if any `.jsc` is rejected the build aborts. When `server/dist/report/index.js` is present it also runs `report-smoke.mjs` against the obfuscated engine (a missing engine only warns, so `--root` fixtures keep working).
   - Dev flags: `--root <dir>` (another staging dir, e.g. fixtures) and `--force`. Key functions: `parseArgs`, `splitBatches`, `buildWorkerSource`, `runWorker`, `accumulate` (`{ compiled, skipped }`), `deleteSourceMaps`, `resolveBytenodeSource`, `copyBytenode`, `verifyResolution`, `pickBackendSmoke`, `pickFrontendSmoke`, `runSmoke`, `resolveNodeBinary`, `verifyCommonjsOutput`.
7. `env.mjs` — minimal root-`.env` parser (`parseEnv`, `loadRootEnv`) plus installed-Electron version reader (`readElectronVersion`), dependency-free.

## Runtime (`main.js`)

- Dev (`!app.isPackaged`): opens `ELECTRON_START_URL` or `http://localhost:3090` (turbo dev runs everything).
- Production (`startProduction`): pins the name `Packet Tools` (`app.setName` + `app.setPath("userData", ...)`; otherwise it would land in `%APPDATA%\@package\desktop` because of the workspace name); creates `userData`, `userData/uploads/documents` and `userData/logs`; generates/reads `userData/.jwt-secret` (64 hex) and uses `userData/packet_tool_database.db`.
- Resolves a free port for the backend (preferred `build-info.json`'s `serverPort`, 7531) and one for the public web (preferred `webPort`, 3090, excluding the backend's), then spawns children with the packaged Node (`resources/app/node/...`, never `fork` nor `process.execPath`): `Bootstrap.js` (migrations+seed, exit 0, 120 s) → `dist/app.js` (`SERVER_PORT`, health `/api/health`, 60 s) → `web/**/server.js` on an internal ephemeral port bound to `127.0.0.1` (90 s) → public HTTP proxy on the chosen web port → 1200x800 window at `http://localhost:<webPort>`. The proxy forwards `/api/*` and `/socket.io/*` (including WebSocket upgrades) to the real backend and the rest to the internal Next, without buffering (SSE/downloads), and passes `PACKET_TOOLS_BACKEND_URL=http://localhost:<serverPort>` to the web. Helpers: `readBuildInfo`, `getJwtSecret`, `resolveNode`, `launchChild`, `waitForExit`, `waitForHttp`, `locateWebServer`, `resolveIcon`, `createWindow`, `killChildren`, `failWithError`.
- On exit it kills the children (`before-quit`/`will-quit`/`exit`) so no orphans remain; any failure shows `dialog.showErrorBox` with the cause plus the log tail and exits 1.
- **Report downloads (`will-download`)**: `createWindow` calls `registerDownloadHandler(mainWindow)` before `loadURL`; the only preload/IPC in the window belongs to the updater, downloads use no IPC. Every download (the chat card's `<a href="/api/reports/:id/download" download>`) is configured with `item.setSaveDialogOptions({ title: "Guardar archivo", defaultPath: resolveDownloadPath(fileName), buttonLabel: "Guardar" })`, so Electron itself opens a **single** native save dialog; the file name comes from `Content-Disposition` through `sanitizeFileName` (`path.basename`, `<>:"/\|?*` and control chars → `_`, trailing dots/spaces trimmed, empty/`.`/`..` → `informe`, Windows reserved names `con|prn|aux|nul|com1-9|lpt1-9` prefixed with `informe_`). The default path comes from `resolveDownloadPath` (`app.getPath("downloads")`, fallback `documents`). Cancelling the dialog aborts natively with `USER_CANCELED`, so nothing is written without the user choosing a location. Async `dialog.showSaveDialog` + `item.setSavePath` are deliberately avoided: `DetermineDownloadTarget` reads the save path synchronously, so setting it later would open a second dialog and race the target path.
- **Where reports are stored**: the backend keeps the generated files in `userData/uploads/reports` (`REPORTS_DIR` defaults to `uploads/reports` and is resolved from the server cwd, which the installer sets to `userData`). The native dialog only decides where the copy the user downloads is saved.

## Auto-updater

- `electron-updater` (production dependency) is initialized only when `app.isPackaged`; in dev `canAutoUpdate` is `false`, `status` stays `idle` and no network check runs. `package.json` declares `build.publish` (`github`, `ph0Void/packet-tools-ai`), and `scripts/build.mjs` passes `--publish never` so local builds still generate `dist/latest.yml` without uploading.
- `preload.js` (listed in `build.files`) exposes `window.packetToolsUpdater` through `contextBridge`: `getState()`, `check()`, `download()`, `openExternal(url)` (only `http://`/`https://`) and `onState(listener)` (returns an unsubscribe function). Main registers the IPC handlers at startup before any window loads and broadcasts `packet-tools:update-state` on every state change.
- State contract: `{ status: "idle" | "checking" | "available" | "downloading" | "downloaded" | "error", currentVersion, latestVersion, updateAvailable, progress, canAutoUpdate, releaseUrl, releaseNotes, error }`. Versions are raw without a leading `v`; `progress` is `0..100` during download; `canAutoUpdate` is `true` only on `win32` and Linux AppImage (`APPIMAGE` env set). `build.artifactName` is `Packet.Tools.Setup.${version}.${ext}` so `latest.yml` and the installer/blockmap always reference `Packet.Tools.Setup.<version>.exe` (or the matching per-platform artifact).
- `autoDownload = false` and `autoInstallOnAppQuit = true`: on `update-downloaded` main does **not** call `quitAndInstall`; the UI shows a "cerrar y reabrir" prompt. On Windows NSIS the pending update is applied when the user closes the app, so reopening launches the new version. `killChildren` on `before-quit` still stops the backend/web children first.
- On platforms without electron-updater support (e.g. Linux `.deb`, macOS), main checks `https://api.github.com/repos/ph0Void/packet-tools-ai/releases/latest` (8 s timeout) with a pure semver helper and notifies via `status: "available"`, `canAutoUpdate: false` with the release URL/notes so the user can open the release page. Background check failures are silent; user-initiated check and download failures surface `status: "error"` (retrying `download()` from `error` resumes when `updateAvailable` and `latestVersion` are set).

### Publishing a release (required for auto-update)

1. Align versions across all `package.json` files and build with `npm run build-desktop` (stamps `-c.extraMetadata.version` + `build-info.json` from the root version).
2. Create a **published, non-draft, non-prerelease** GitHub release in `ph0Void/packet-tools-ai` tagged `v<version>` (recommended).
3. Upload from `packages/desktop/dist/`: `dist/latest.yml` (plus per-platform metadata generated by electron-builder such as `latest-linux.yml`/`latest-mac.yml` when applicable) and the installer/artifacts with the **exact** filenames referenced inside those metadata files — e.g. `Packet.Tools.Setup.<version>.exe` and `Packet.Tools.Setup.<version>.exe.blockmap`, plus the AppImage and `*.blockmap` when shipping Linux. Never rename assets after the build: `latest.yml`/`.blockmap` are mandatory for electron-updater to detect and apply updates, and a renamed asset breaks the checksum/path lookup; existing releases without `latest.yml` cannot auto-update and remain manual-only.
4. Platform scope: Windows NSIS and Linux AppImage auto-update via electron-updater; Linux `.deb` and macOS fall back to the GitHub latest-release link. macOS needs a `zip` target and signing configured before enabling auto-update.

Pushing a `v<version>` tag triggers `.github/workflows/release-desktop.yml`, which builds and publishes the release on GitHub-hosted runners (`windows-latest` for NSIS `.exe`, `ubuntu-latest` for `.AppImage` + `.deb`), with Node 24 and `DESKTOP_OBFUSCATE=true`; the tag must match the root `package.json` version. It uploads the artifacts under their exact names and reads the per-version notes from `.github/release-notes/v<version>.md` (a generic English fallback is generated when the file is missing). Manual `workflow_dispatch` runs build only and skips the release job.

## Ports

- Both ports are preferred, not fixed: the backend starts at `build-info.json`'s `serverPort` (7531) and takes the next free one if busy (logged as `El puerto 7531 del backend está ocupado; usando 7532.`); the public web starts at `webPort` (3090) and takes the next free one excluding the backend's. The backend really listens on its dynamic port; the Next standalone server runs on an internal ephemeral port on `127.0.0.1` and the launcher exposes a public HTTP proxy on the chosen web port. The proxy forwards `/api/*` and `/socket.io/*` (including WebSocket upgrades) to the backend and the rest to Next, without buffering (streaming/downloads). The printed/opened URL is always `http://localhost:<webPort>`.
- The launcher passes `PACKET_TOOLS_BACKEND_URL=http://localhost:<serverPort>` to the web process: the root layout injects `window.__PACKET_TOOLS_RUNTIME__ = { backendUrl }` and the client uses it at runtime for SSE, HITL approvals, autonomous mode and Socket.IO, while server actions read the env var at runtime. Both fall back to the build-time `NEXT_PUBLIC_BACKEND_URL` in dev. The backend's CORS already accepts local `http`/`https` origins on any `localhost`/`127.0.0.1`/`::1` port; `CORS_ORIGINS` adds external ones. The web's origin still reaches the backend as `CORS_ORIGINS`.
- **The UI is served and opened via `localhost`, never `127.0.0.1`**: the session cookie is host-only (no `domain`). If the page lived on `127.0.0.1`, the browser would not send the cookie and chat SSE (401 "Autenticación requerida") and Socket.IO (NavBar "Desconectado", terminal stuck on "Conectando…") would fail. The public proxy listens on `localhost` (dual-stack) so it works over IPv4 and IPv6; the internal Next binds to `127.0.0.1`.

## Gotchas

- **Version alignment**: `scripts/build.mjs` stamps the installer with the **root** `package.json` version (`-c.extraMetadata.version`), and `build-info.json` uses the same so the app reports what is installed (the updater's `currentVersion` comes from it, stripping any leading `v`). Keep all four `package.json` files aligned before shipping a build.
- **Node ABI, not Electron's**: the backend runs on the packaged Node (`resources/app/node/`), so `better-sqlite3` uses the Node prebuild from `node_modules` and Visual Studio Build Tools are **not** needed. If `node_modules` was installed with another Node version, `verify-native.mjs` catches it; re-run `npm install` with the current Node.
- **`.cache/`**: downloaded Node distribution; gitignored, reused across builds. `packages/desktop/dist` and `.staging` are also gitignored and regenerated every build — never edit them by hand.
- **Network required**: downloading Electron, the Node distribution, electron-builder binaries (NSIS/winCodeSign) and `next/font` sources.
- **Cross-platform**: NSIS only builds on Windows; `.deb`/AppImage need Linux (or Docker/WSL).
- **Do not run `electron-builder` standalone**: it depends on `.staging/resources` already prepared by the pipeline.
- **Obfuscation (`DESKTOP_OBFUSCATE`)**: `bytenode` is a devDependency of this package (never packed); the compile worker resolves it by absolute path from the monorepo node_modules. Moving `packages/server` to ESM would break `obfuscate.mjs` (bytenode only compiles CJS) — the contract lives in `packages/server/AGENTS.md`. A `.jsc` is pinned to the exact V8 of the build machine's `process.versions.node`: on Node upgrades, rebuild (the script's own smoke test detects it). `.next/static` (client JS) is **not** obfuscated: unavoidable.
- **Packet Tracer extension**: it still points to `127.0.0.1:7531`; the instance that lands on 7531 (usually the first) keeps the integration, a backend on a fallback port is not auto-detected.
- **Never commit runtime data**: `userData/` (database, `.jwt-secret`, `uploads/`, `logs/`) lives outside the repo by design; likewise `packages/server/.packet_tool_database.db` and `packages/server/uploads/` are gitignored and must stay untracked before any public push.

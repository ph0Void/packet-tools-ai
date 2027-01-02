# Changelog

Release notes for Packet Tools AI, newest first.

## v1.4.6

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.4.6.

- **Containerlab deploy recovery**: `containerlab deploy` now detects stopped/stale containers belonging to the lab before deploying and automatically passes `--reconfigure`, with a single retry on stale-container runner failures (`container "..." exited`, `network namespace is not available`, `cannot be reconciled`, `cannot exec a command`). Transient states, other labs' containers, `TIMEOUT` and unrelated errors never trigger reconfiguration; inspect failures are logged to the operation console without blocking the deploy. The UI "Redesplegar" button also forces `reconfigure: true`.
- **Node context menu lifecycle actions**: right-clicking a node now offers `Iniciar`, `Detener`, `Reiniciar`, `Eliminar del esquema` (ADMIN/STAFF), `Abrir consola` and `Copiar IP de gestión` in that order, while the side panel keeps all options.
- **Containerlab console log deduplication**: Socket.IO replayed log lines are merged by `id` and sorted chronologically by `at`, eliminating React duplicate-key warnings and keeping the console in order when loading API snapshots alongside newer socket lines.
- **Tests and checks**: 9 new backend tests for stale-container recovery and 16 new web checks for log merging; targeted backend suites, web logic checks, lint, typecheck, build and browser E2E all pass.

## v1.4.5

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.4.5.

- **Chat attachments aligned with the server MIME list**: the web composer's `accept` attribute and client-side validation now mirror the server's closed MIME allowlist (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `application/pdf`, `text/plain`, `text/markdown`, `text/csv`, `application/json`), without `image/*` or `.doc/.xls` tokens the backend rejects; browsers reporting empty, `application/octet-stream` or generic `image/*` types have the MIME normalized from the allowed extension, the check runs on file picker selection, drag-and-drop and paste, and unsupported files are rejected with clear ES/EN messages listing the supported formats. The server `MIME_NO_ADMITIDO` message now lists the supported formats and suggests converting AVIF images to PNG, JPEG or WEBP.
- **AVIF to WebP conversion**: AVIF images are decoded and converted to WebP in the browser (file picker, drag-and-drop and paste) before attachment validation, with 10 MB / 4096² pixel limits, a stale-conversion guard and canvas/object-URL cleanup; when the browser cannot decode the file, the user gets a notice to convert it manually and is reminded that supported image inputs are PNG, JPEG, GIF and WEBP.
- **Duplicate toasts removed**: dropped the second Sonner toaster mounted in the dashboard layout so notifications under `/dashboard/*` render once, keeping only the root layout toaster.
- **Packet Tracer connection test**: `testDeviceProviderConnection` now handles `PACKET_TRACER` providers by checking the simulation bridge extension status (`simulationBridge.isPacketTracerConnected`), updating the provider to `ONLINE`/`UNREACHABLE` and writing the audit entry, and the GNS3 branch is restricted to `GNS3` providers instead of every `SIMULATION` protocol provider.
- **Tests and checks**: added regression tests for the `PACKET_TRACER` and `GNS3` provider connection tests, AVIF rejection and the `MIME_NO_ADMITIDO` message, fixed a stale `parsearDataUrl` test expectation, and expanded `packages/web/scripts/check-adjuntos.ts` to 64 checks covering the allowed MIME mirror, `accept` tokens, MIME normalization and AVIF detection.

## v1.4.4

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.4.4.

- **Centralized AI provider credentials**: new `AiProviderConnection` table (1:N with `ModelProvider`) stores the connection name, provider, base URL, API key and headers; secrets are encrypted with AES-256-GCM and masked as `[configured]`. Editing a connection's API key or base URL applies automatically to every linked model. The migration backfills existing rows idempotently into connections grouped by identical credentials, while legacy row fields remain as a fallback for rows without a connection. Runtime resolution, embeddings, chat validation, agent admin tools, `/api/config/available-models` and `/api/config/models/test` resolve credentials from the connection.
- **Model discovery and bulk management**: new ADMIN-only `/api/ai-providers` API with `POST /discover-models` (server-side OpenAI-compatible, Google Gemini and Anthropic adapters with URL validation, 10 s timeout and clear auth/URL/network errors), connection CRUD, batch add and per-model PATCH/DELETE. The configuration UI is grouped by connection (edit connection, add models, delete connection) and adds a discovery dialog with search, select-all/deselect-all respecting the current filter, selected counter, per-model CHAT/EMBEDDING type, input-modality chips (text, image, audio, video, PDF) and batch save; model rows support active toggle, edit and delete, plus connection testing with stored credentials.
- **Tests and hardening**: migration backfill, secret encryption/masking, centralized credential updates, discovery adapters/errors, duplicate handling, role checks, header merge semantics and cascade delete are covered by `packages/server/test/ai-providers.test.ts`; i18n ES/EN and a pure discovery-selection check (`packages/web/scripts/check-model-discovery.ts`).

## v1.4.3

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.4.3.

- **In-app updater for desktop and web app**: the login page shows `v{version}` with an update button when a newer release exists; the dashboard shows a dismissible notification with a 24-hour snooze. On Electron, `electron-updater` downloads and stages the NSIS/AppImage update and prompts to close and reopen; other platforms open the release page. The npm web app updates through its launcher (`@packet-tools-ai/app@latest`), reloads the open tab, and retries safely after failures with a persistent local token. Backend adds `GET /api/update/status` and token-protected `POST /api/update/apply`.
- **Release metadata**: desktop builds use `Packet.Tools.Setup.<version>.exe`, publish config for GitHub and `latest.yml`; upload `latest.yml`, installer and `.blockmap` together in a published GitHub release.

## v1.4.2

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.4.2.

### Agent and chat

- **Provider errors surfaced and redacted**: unwraps AI SDK `RetryError`/`APICallError` (`lastError`, `responseBody`, `data`, OpenRouter `metadata.raw`/`previous_errors`) and shows the real HTTP status and provider detail in the chat, SSE and logs (e.g. `HTTP 503 ... Detalle: Nvidia: ...; Google AI Studio (429): ...`); secrets (`sk-*`, `Bearer`, API keys, URL credentials/query tokens) are redacted before reaching SSE, the database or logs, including sub-agent failures and MCP approval summaries.
- **Large-context hardening**: history is trimmed per role and capped by `AGENT_CONTEXT_TOKENS` and the model window; retries no longer include later messages; `prepareStep` prunes old tool calls/results when approaching the model window; failed turns without text persist the durable cut notice so retry is available after reload; AI SDK step-count exhaustion is reported as `budget_exhausted` ("Continue task"); fallback to a configured backup model now also triggers on `CONTEXT_LENGTH`.
- **Usage and agent fixes**: fixed `contextTokens` double-counting cached/reasoning tokens; fixed token estimates blowing up on image buffers; fixed skills/knowledge authorship (`ctx.id`); fixed PT tool policies/scope and `USER` toolset; `configure_device` detects a missing console before asking approval; `knowledge_specialist` enforces role/HITL for ingestion; nested timeouts/aborts are classified correctly; GNS3 auto-layout defaults no longer produce `NaN`; agent logs show the real model label.
- **Chat UI**: added Copy on user questions, Retry on completed assistant responses, and fixed retry/re-send of persisted attachments (uses `attachmentId` instead of an empty `fileUrl`). Responses that ended early keep their retry bar and Copy button.

### MCP and model providers

- **Agent administration**: the system admin specialist can list/create/update/delete/test/sync MCP servers (JSON or fields, automatic tool sync, STDIO restricted to ADMIN with `MCP_ALLOW_STDIO`) and list/create/update/delete model providers (encrypted API keys/headers, single default, role checks and audit logs); these tools are blocked in cron turns.
- **Automatic UI refresh**: backend emits Socket.IO `mcp:changed` and `models:changed` events; the chat model selector, MCP selector, `@mcp:` autocomplete, MCP dashboard and model configuration reload without a full page reload (Electron-safe).
- **MCP form and stdio languages**: the description field is now a multi-line textarea; stdio documentation, UI hints and agent prompts state that any installed executable/language works (`python`, `py`, `uv`, `uvx`, `node`, `npx`, `java`, etc.); added an end-to-end Python stdio MCP test.

## v1.4.1

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.4.1.

- **Preferred Packet Tracer bridge port with fallback**: `MCP_BRIDGE_PORT` / the saved bridge setting (default 7532) is now a preferred port. If it is busy, the MCP tries subsequent free ports within a bounded range (skipping the MCP HTTP port when HTTP transport is active) and listens on the first free one instead of crashing with `EADDRINUSE`; the other domains keep working. Startup warns about the busy preference and prints the actual URL, and `packet_tracer_connection_status` / `connections_packet_tracer_status` expose it as `bridge.url` with `appliedConfig.boundPort` (`appliedConfig.port` remains the preferred port). `connections_packet_tracer_configure` still sets the preferred port, and the extension (v1.1.0+) must point at the actual URL.
- **Docs and verification**: bridge section, env reference, troubleshooting rows, agent notes and website copy updated for the preferred port and automatic fallback.

## v1.4.0

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.4.0.

### MCP (`@packet-tools-ai/mcp`)

- **Compact mode is now the default**: 177 tools across 11 domains (packet_tracer 45, gns3 35, labs 39, containerlab 28, serial 5, telnet 3, ssh 3, plan 4, report 1, skills 5, connections 9). With no env or flags, `tools/list` exposes only 4 meta-tools (`execute_tool`, `get_tool_schema`, `list_tools`, `read_output`), about 900 tokens instead of ~33k in full mode, so clients discover and call tools on demand. `--full` / `MCP_MODE=full` / `MCP_MODE=native` opts into full mode (177 domain tools plus `read_output` = 178); `--compact` / `MCP_MODE=compact` remain accepted. Flags override env, the last flag wins, and an invalid `MCP_MODE` warns and falls back to compact. The default startup log ends with `(compact mode: 4 meta-tools exposed)`.
- **Domain filter**: `--domains <csv>` / `MCP_DOMAINS` restricts the exposed domains by prefix or module id, in both modes and over stdio and HTTP (`/mcp`, `/sse`); unknown names fail fast.
- **Output middleware and `read_output`**: non-binary outputs above `MCP_OUTPUT_TRUNCATE_CHARS` (8000) are saved (up to the `MCP_MAX_OUTPUT_CHARS` hard cap) to a temp artifact (0700 dir / 0600 file, 24 h TTL, 50-file cap, strict id validation, cleanup on SIGINT/SIGTERM) and the model gets a header plus head/tail with instructions to keep reading. `read_output` paginates and greps in both modes, with `startChar` for long single-line output; `MCP_MAX_OUTPUT_CHARS` (20000) caps stored artifact content and thus readable output, and binary report resources are untouched. Removed the old pre-truncations in commandEngine/containerlab/labs.
- **Determinism and prompt caching**: `tools/list` is sorted by name, JSON Schema keys are sorted recursively, schemas are reused across stdio and per-request HTTP builds, descriptions and `instructions` are static (no bridge-port interpolation) and stale names were fixed to `plan_execute`, `skills_list` and `skills_read`; JSON output is compact to save tokens.
- **Docs and verification**: ES/EN root README, MCP README, `.example.env`, `turbo.json` and agent notes updated for the compact default and `--full` opt-out; the report client verification now expects 178 listed tools.

## v1.3.13

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.3.13.

- **Complete v1.3.12 installer published**: `@packet-tools-ai/root@1.3.12` was published to npm before the final v1.3.12 installer changes landed, so 1.3.13 republishes every package with the global Web install (`npm install -g @packet-tools-ai/root @packet-tools-ai/app`), the `v{current} -> v{latest}` banner, `-update`/`-version` and the other single-dash aliases, plus the EVE-NG/PNetLab/Containerlab package metadata.
- **Reported issue fixes re-released**: bundles the v1.3.10-v1.3.12 fixes for the open reports: missing app runtime dependencies (`MODULE_NOT_FOUND` in `topology.js`, #2), resilient `task` delegation with `repairToolCall` for `AI_InvalidToolInputError` on local models (#3), and local CORS, dynamic backend/frontend ports and runtime backend URL for login connectivity (#5).

## v1.3.12

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.3.12.

- **Web installs globally**: choosing Web (menu, `--web`) now installs `@packet-tools-ai/root` and `@packet-tools-ai/app` with a single `npm install -g ...` call when missing (only the missing one otherwise); a global app takes priority over the old managed `~/.packet-tools/app-runtime` install. After installing, the CLI shows the `packet-tools-ai --web` / `packet-tools --web` hint and asks whether to open the app now (`n` exits 0 without launching); Ctrl+C on the app is a clean exit.
- **Installer banner and aliases**: the menu banner paints `v{current} → v{latest}` when the update check answers within ~0.9 s, the technologies line includes PNetLab, and `-update`/`-version` (plus single-dash aliases for the documented flags and `update` flags) work as their double-dash counterparts.
- **Root package metadata**: description and keywords now mention EVE-NG, PNetLab and Containerlab.
- **Installer robustness**: Ctrl+C/Ctrl+Break (SIGINT, SIGTERM, SIGHUP and Windows SIGBREAK) are forwarded to the launched app and exit cleanly; menu update checks resolve `npm root -g` asynchronously so the banner still paints within ~900 ms, and both sync/async resolution honor `PACKET_TOOLS_NPM_BIN`. `update --version` / `-v` keep printing the version.
- **Dynamic backend and frontend ports**: the npm web app launcher, the desktop app and the development scripts (`npm run dev`, `dev:web`, `dev:server`) now pick the next free port for the backend (starting at 7531) as well as for the frontend (starting at 3090), using the `.env`/environment values as preferences. Development also rewires `NEXT_PUBLIC_API_URL`/`PACKET_TOOLS_BACKEND_URL`, uses a per-port Next `distDir` and lets `dev:web` reuse the running dev backend. In the packaged apps, the Next standalone server runs on an internal ephemeral port behind a streaming HTTP proxy that forwards `/api` and `/socket.io` to the real backend.
- **Runtime backend URL**: `PACKET_TOOLS_BACKEND_URL` and `window.__PACKET_TOOLS_RUNTIME__` propagate the chosen backend port to server actions, SSE, HITL approvals, autonomous mode and Socket.IO, while dev and manual builds keep the `NEXT_PUBLIC_BACKEND_URL` (7531) fallback.
- **App inner-port behind the scenes**: the backend still prefers 7531 and the frontend still prefers 3090, so single-instance setups and the Packet Tracer extension keep working unchanged.

## v1.3.11

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.3.11.

- **Web app launcher self-heals native ABI mismatches**: `@packet-tools-ai/app` checks `better-sqlite3` before boot and runs `npm rebuild better-sqlite3` automatically when the binary was compiled for another Node version (common after upgrading Node with an npx cache), then retries.
- **Persistent web install and updater**: the CLI installs the web app persistently in `~/.packet-tools/app-runtime` when missing, prints the configured relaunch command, and `update` now detects and updates the installed web app (root and app use their own npm tag). `update --json` includes an `app` object.
- **Update menu and version notice**: the interactive menu adds an **Update** option and warns when a newer root or web app version is available on npm.
- **Dynamic frontend port and local CORS**: the backend stays on 7531 while the web frontend (npm app and desktop) takes 3090 or the next free port; the backend accepts local `localhost`/`127.0.0.1`/`::1` origins on any port while external origins remain blocked unless listed in `CORS_ORIGINS`.

## v1.3.10

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.3.10.

- **App runtime dependencies fixed**: `@packet-tools-ai/app` now declares every package imported by the compiled server (`yaml`, `docx`, `pdfkit`, `@resvg/resvg-js`, `@ai-sdk/mcp`), fixing `MODULE_NOT_FOUND` on clean `npx` installs (e.g. loading `labs/containerlab/topology.js`). `packages/app/scripts/build.mjs` now validates that `packages/server/dist` imports are declared before assembling the runtime.
- **Resilient task delegation**: the `task` tool accepts specialist aliases and short briefs, and AI SDK `repairToolCall` repairs malformed/aliased/wrapped/plain-text tool calls from smaller/local models (e.g. `qwen3.5-4b`), preventing `AI_InvalidToolInputError` loops.
- **Friendlier chat errors**: invalid tool-call errors are translated into an actionable message in tool cards instead of the generic failure text.

## v1.3.8

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.3.8.

- **Containerlab canvas redesigned**: the overlays and the minimap are gone, replaced by node icons, CLOS spine/leaf bands and YAML autocompletion in the topology editor.
- **Containerlab agent expanded**: CLOS topologies, per-vendor configuration, startup-config handling and new wait/ping/interfaces/images operations.
- **Containerlab link endpoints fixed**: the canvas editor and the backend builders always emit `links[].endpoints` as `"node:iface"` strings (auto-assigning `ethN`/`e1-N`), map endpoints are reported as errors and `deploy` runs a topology preflight, so Containerlab 0.83 no longer fails with `cannot unmarshal !!map into string`.
- **Containerlab labs and templates**: a blank lab (`nodes: {}`) can be saved as a draft and edited; `deploy` rejects it until it has at least one node. The New Lab dialog now offers Cisco IOL + PC and MikroTik + PC templates, and the destroy dialog confirms with Cancel/Destroy instead of typing the lab name.
- **Containerlab settings fully database-backed** from the Connections section: local/WSL/SSH mode, WSL distro, binaries, labs root, SSH credentials and default profile. WSL detection now ignores the `docker-desktop` distro.
- **MCP**: Containerlab profiles live in their own database, and `connections_save`/`connections_test` no longer depend on `.env`.

## v1.3.7

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.3.7.

- Publishes the three npm packages together: `@packet-tools-ai/root` (installer + MCP runtime), `@packet-tools-ai/app` (web app with the AI SDK 7 backend) and `@packet-tools-ai/mcp`. The 1.3.6 release only published `root`, so 1.3.7 aligns the published artifacts with the repository version.
- Requires **Node >= 22.12** for the web app and the desktop installer (AI SDK 7 is ESM-only and is loaded from CommonJS with `require(esm)`).

## v1.3.6

All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.3.6.

### Server (`@packet-tools/server`)

- **Agent engine migrated to AI SDK 7** (`ai@7.1.1`) and the `@ai-sdk/*` v7 providers (OpenAI 4, Anthropic 4, Google 4, OpenAI-compatible 3, DeepSeek 3, Alibaba 2, Moonshot 3). LangChain, LangGraph and Deep Agents remain removed.
- **CommonJS preserved**: AI SDK 7 is ESM-only and is loaded from the CJS build with `require(esm)`. `tsconfig` now uses `module: "node20"` + `moduleResolution: "node16"`, so the desktop's bytenode obfuscation keeps working. Runtime requires **Node >= 22.12**.
- Migrated the v7 renames: `stepCountIs` -> `isStepCount`, `fullStream` -> `stream`, `system` -> `instructions`. The language-model fallback middleware now declares spec `v4`.
- Removed `experimental_context`: tools receive the turn runtime through their closure (same object as before, so lazy loading and the duplicate guard are unchanged).
- Chat image attachments now use the v7 `file` content part.
- Grok keeps Chat Completions through `@ai-sdk/openai-compatible`; `@ai-sdk/xai` was removed because v5 dropped Chat Completions.
- Anthropic prompt caching keeps travelling in `instructions` with its `providerOptions`.
- Tests updated to the v4 model spec and the `grok.chat` provider id.

### Web (`@packet-tools/web`)

- Declares `ai@^7.1.1` explicitly (types only). No SSE contract or rendering changes: the chat still consumes the same custom events and the tool cards keep their states.

### App and desktop

- Node **>= 22.12** is enforced when launching the npm app and when packaging the desktop installer (the bundled Node is the build machine's runtime).

## v1.3.5

Accumulated changes since v1.3.0. All packages (`root`, `server`, `web`, `mcp`, `app`, `desktop`) share version 1.3.5; the Packet Tracer extension interfaces ships as v1.2.7.

### Cisco Packet Tracer (extension)

- **`addModule` fixed**: the Packet Tracer API expects the slot **path** (`"0/0"`), not an index. The extension now resolves it with `getRootModule()` → `getModuleCount()`/`getModuleAt()` → `getSlotPath()`, accepts an explicit path, validates the model against `getSupportedModule()` and returns the new `interfaces`.
- **Cloud and IoT tools**: `getCloudInfo`, `configureCloudConnection` (port bridging, sub-links, POTS numbers, DSL/cable), `getIotState` (Thing sensors, MCU/SBC programming output) and `mcuProject` (`start`, `stop`, `status`, `runCode`, `clearOutput`).
- **`getDeviceApi`**: read-only diagnostic that lists a device's ports and the Packet Tracer API processes/methods it exposes.
- **`setSimulationMode`** now understands `"realtime"`/`"simulation"` (previously any string enabled simulation).
- **`skipBoot`** is only called when the method exists, so `Cloud-PT` no longer throws when adding a module.
- **`linkType:"auto"` resolved** to serial/coaxial/console/modem and, for copper, straight with a cross retry; failures list both devices' free ports.
- **`configurePcIp`** validates the host methods and returns a clear error instead of a `TypeError` on `MCU-PT`/`SBC-PT`.
- **Console robustness**: waits for a booting console before sending, and trusts a valid prompt even when `isBooting()` stays `true` (2960 switches).
- **`ping` over CLI** fills `sourceIp`/`targetIp`.
- **Fixed crash** `Property 'getPort1' ... is not a function` when the canvas contains wireless-only IoT devices (`Thing`, `Light`).
- Documented Packet Tracer limits: `Cloud-PT` has no IP/NAT/DHCP/DNS in the API, IoT sensors are not exposed on the tested models, `PLC` is not in this installation's catalog, and MCU projects must be created in the GUI.

### MCP (`@packet-tools-ai/mcp`)

- New tools: `packet_tracer_get_device_api`, `packet_tracer_get_iot_state`, `packet_tracer_mcu_project`, `packet_tracer_get_cloud_info`, `packet_tracer_configure_cloud_connection`.
- `packet_tracer_configure_ios_device`: retries the batch (sending an Enter to wake the console) and falls back to `runDeviceCommands` when the two-phase engine still rejects it.
- `packet_tracer_add_module`: `slot` accepts an index (0-3) or a path such as `"0/0"`.
- Database-backed connection manager for SSH, Telnet, serial, GNS3, EVE-NG, PNetLab, Containerlab and Packet Tracer.

### Server (`@packet-tools/server`)

- Console engine: per-device mutex, automatic chunking of long batches (8 commands), config-mode confirmation and interactive-prompt handling, with a new `pt-consola-lotes` test suite.
- Durable HITL approvals that rehydrate after a reload, live autonomous mode, and cancellable turns.
- LLM provider layer phase 1 (registry, factory, resolver, encrypted secrets).
- Chat token usage persisted per chat and streamed as the additive `usage` SSE event.

### Web (`@packet-tools/web`)

- Rehydratable HITL and plan option cards in the chat.
- Animated ECG trace behind the login card.
- Removed the free-model warning from chat.

### Virtual labs and tooling

- EVE-NG and PNetLab integrated as connections, agent tools and MCP tools.
- Containerlab: lab editor, runtime and MCP tools.

### CLI

- `packet-tools-ai update`: checks the npm registry, detects global/local/npx installs and updates with confirmation (`--check`, `--json`, `--yes`, `--pre`), covered by `scripts/verify-update.mjs`.

## v1.3.0

- Agent engine migrated to **AI SDK 6** (`ToolLoopAgent`); LangChain, LangGraph and Deep Agents removed.
- Per-chat token usage with the `ChatContextMeter` in the chat header.
- Multi-agent specialists rebuilt on AI SDK 6 with HITL approvals through `ApprovalBroker`.

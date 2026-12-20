# MCP — Packet Tools (`@packet-tools-ai/mcp`)

Servidor **MCP** que expone el motor de Packet Tools (Packet Tracer, GNS3,
EVE-NG, PNetLab, Containerlab, serial, Telnet, SSH, planes y skills) como
herramientas para cualquier cliente MCP.
El paquete se publica como `@packet-tools-ai/mcp` en npm y puede
lanzarse por **stdio**, por **HTTP** (`/mcp` y `/sse`) o por ambos.

## Mapa de carpetas

- `src/core/` — `McpServer` (SDK MCP v2 + `serveStdio`), `ToolRegistry`, errores, `MetaTools` (modo compacto por defecto: `list_tools`/`get_tool_schema`/`execute_tool`/`read_output`), `OutputLimit` (truncado, artefactos y lectura paginada), `ToolSchema` (caché determinista de esquemas) y `McpHttpServer` (`createMcpHandler` + `toNodeHandler` para `/mcp`, puente `/sse` legacy y `/health`).
- `src/connections/` — `ConnectionStore` (perfiles CRUD en `DeviceProviderMcp`, secretos enmascarados) y `PacketTracerSettings` (`McpSetting`).
- `src/domains/` — un módulo por dominio (`packetTracer`, `gns3`, `labs`, `containerlab`, `connections`, `serial`, `telnet`, `ssh`, `plan`, `skills`, `report`). `labs` cubre EVE-NG y PNetLab (API clásica y API de sesión de PNetLab 5/6); `containerlab` ejecuta el CLI real en local, WSL2 o SSH.
- `src/transports/` — `DeviceTransport`, adaptadores y motor multi-fabricante (incluye modo `enable` opcional).
- `src/skills/` — cargador de skills y exposición como resources MCP.
- `src/prisma/` — cliente de la BD propia y `Migrator` (aplica migraciones en runtime).
- `src/config/` — `EnvConfig.ts` (defaults) y `CliArgs.ts` (flags `--transport`, `--http-port`, `--full`, `--compact` y `--domains`).
- `prisma/` — esquema y migraciones del SQLite propio.
- `scripts/` — `prisma-generate.mjs`, `rewrite-dist.mjs` (reescribe el alias `@/` en `dist`), `verify-protocol.cjs`, `verify-http.cjs` e `inspect-db.cjs`.
- `test/` — `smoke.ts`, `bridge.test.ts` y `compact.ts` (optimización de contexto).
- `skills/*.md` y `plans/*.md` — datos de usuario (en un clon; con `npx`, en `~/.packet-tools/mcp`).

## Comandos (dentro del paquete)

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | `tsx watch src/app.ts` |
| `npm run build` | `prisma generate` + `tsc` + reescritura del alias en `dist` |
| `npm start` | `node dist/app.js` |
| `npm run migrate` / `migrate:deploy` | migraciones del SQLite propio |
| `npm test` | prueba de humo (stdio) |
| `npm run test:containerlab` | comprobaciones puras del dominio Containerlab |
| `npm run test:protocol` | verifica el protocolo MCP contra el servidor |
| `npm run test:http` | verifica `/mcp`, `/sse`, `/health` y las tools `connections_*` |
| `npm run test:client` | cliente oficial v2 sobre stdio y HTTP (protocolo 2026-07-28) |
| `npm run test:compact` | suite de optimización: modo compacto, filtro de dominios, truncado, `read_output` y determinismo |
| `npm run test:connections` | guarda configuración en BD y comprueba que Packet Tracer la aplica al reiniciar |
| `npm run inspect-db` | inspecciona la BD del MCP |

El modo compacto es el default (4 meta-tools); `--full` (o `MCP_MODE=full`/`native`)
activa el modo completo (178 tools). `--compact` sigue aceptado. Los flags
`--full`/`--compact`, `--domains <csv>`, `--transport=` y `--http-port=` se pasan
al binario, mandan sobre `MCP_MODE`, `MCP_DOMAINS`, `MCP_TRANSPORT` y
`MCP_HTTP_PORT` (gana el último), y funcionan en stdio y HTTP.

## Transportes y endpoints

- `MCP_TRANSPORT` (`stdio` default | `http` | `both`) o flags `--transport=` y `--http-port=` (los flags mandan sobre el env).
- `POST/GET/DELETE /mcp` — Streamable HTTP `2026-07-28` con `createMcpHandler`; los clientes `2025-*` se sirven con el fallback legacy stateless (sin `mcp-session-id`).
- `GET /sse` + `POST /messages?sessionId=` — HTTP+SSE legacy (`2024-11-05`) sólo con `MCP_LEGACY_SSE=true`; sin la variable responden `404`.
- `GET /health` — estado JSON sin auth. La validación de `Host`/`Origin` protege contra DNS rebinding.
- **Puente PT**: `MCP_BRIDGE_PORT` (o el ajuste guardado, 7532) es preferido; si está ocupado se prueban los siguientes libres dentro de un rango acotado, omitiendo `MCP_HTTP_PORT` cuando el transporte HTTP está activo. Se enlaza el primero libre (sin `EADDRINUSE`; otros dominios siguen activos), se avisa en el log y la URL real se expone como `bridge.url` en `packet_tracer_connection_status` / `connections_packet_tracer_status` (`appliedConfig.boundPort`; `appliedConfig.port` es el preferido). La extensión v1.1.0+ debe apuntar a esa URL real.
- **Conexiones en BD**: `connections_*` guarda perfiles (SSH, Telnet, serial, GNS3, EVE-NG, PNetLab, Containerlab) y Packet Tracer en `McpSetting`. Las tools usan `connectionId`/`providerId` y, si se omite, el perfil por defecto del protocolo/plataforma (o el más reciente). Precedencia: SSH/Telnet/serial/GNS3 usan la BD y `MCP_GNS3_URL` sólo si no hay perfil; en Packet Tracer las variables `MCP_BRIDGE_*`/`PT_EXTENSION_SECRET` explícitas mandan sobre la BD.
- Paquetes: `@modelcontextprotocol/server`, `@modelcontextprotocol/node`, `@modelcontextprotocol/server-legacy` (runtime) y `@modelcontextprotocol/client` (sólo tests). El build sigue siendo CJS con `module`/`moduleResolution` `Node16`.

## Variables de entorno propias

`MCP_TRANSPORT`, `MCP_HTTP_HOST`, `MCP_HTTP_PORT`, `MCP_HTTP_TOKEN`,
`MCP_HTTP_CORS_ORIGIN`, `MCP_HTTP_ALLOWED_HOSTS`, `MCP_LEGACY_SSE`,
`MCP_BRIDGE_PORT` (preferido; fallback al siguiente libre, excluyendo el puerto HTTP activo), `MCP_BRIDGE_ENABLED`, `MCP_DATA_DIR`, `DATABASE_URL_MCP`,
`MCP_GNS3_URL`, `PT_EXTENSION_SECRET`, `MCP_CONTAINERLAB_ENABLED`,
`MCP_CONTAINERLAB_BIN`, `MCP_CONTAINERLAB_DOCKER_BIN`, `MCP_CONTAINERLAB_MODE`,
`MCP_CONTAINERLAB_WSL_DISTRO`, `MCP_CONTAINERLAB_LABS_DIR`,
`MCP_CONTAINERLAB_TIMEOUT_MS`, `MCP_CONTAINERLAB_DEPLOY_TIMEOUT_MS`, `MCP_MODE`
(default `compact`; acepta `full`|`native`|`compact`), `MCP_DOMAINS`, `MCP_OUTPUT_TRUNCATE_CHARS`,
`MCP_OUTPUT_HEAD_CHARS`, `MCP_OUTPUT_TAIL_CHARS`, `MCP_MAX_OUTPUT_CHARS` y
`MCP_DEBUG`. Las nuevas deben listarse en el `globalEnv` de `turbo.json` del root.

## Reglas de código

- **Sin comentarios** en `src/`, `scripts/` y `test/` (se eliminan a propósito).
- Identificadores en **inglés**; documentación y mensajes para el usuario en español.
- El alias `@/` de los imports lo reescribe `scripts/rewrite-dist.mjs` al compilar.
- `dist/` **se commitea a propósito**: es lo que ejecuta el `npx` desde GitHub y lo que se publica en npm. Corre `npm run build` antes de hacer push de cambios del MCP.

## Publicación npm

- Nombre `@packet-tools-ai/mcp`; `files` incluye `dist`, `prisma/schema.prisma` y `prisma/migrations` (el `Migrator` aplica las migraciones en runtime).
- `prepublishOnly` compila (`npm run build`) antes de publicar.
- Al correr desde `node_modules`, los datos de usuario (BD, skills, planes) se guardan en `~/.packet-tools/mcp`.

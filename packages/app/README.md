# @packet-tools-ai/app

Aplicación web completa de **Packet Tools AI** para ejecutar en local: API Express (puerto preferido 7531 o el siguiente libre), frontend Next.js en modo standalone (puerto preferido 3090 o el siguiente libre, excluyendo el del backend) y base de datos SQLite propia. No incluye Electron ni un runtime de Node empaquetado: usa el Node del sistema (>= 22.12, necesario para cargar AI SDK 7 ESM desde CommonJS con `require(esm)`).

## Uso

```
npx -y --package=@packet-tools-ai/app packet-tools-ai-app
```

Cuando se elige **Web** en el menú del CLI, el instalador instala `@packet-tools-ai/app` globalmente con `npm install -g` (junta `@packet-tools-ai/root@latest` en la misma llamada si el CLI no es global), sin depender de la caché efímera de `npx` ni de la instalación managed antigua en `~/.packet-tools/app-runtime` (configurable con `PACKET_TOOLS_APP_RUNTIME_DIR`, que se mantiene solo para `update` y compatibilidad). Si la app global ya está instalada, se reutiliza sin invocar npm. Tras instalar, el CLI imprime el comando para relanzarla (`packet-tools-ai --web` o `packet-tools --web`, y `packet-tools-ai` para el menú) y pregunta si abrirla ahora; con `n` imprime el hint para abrirla después y termina sin lanzarla.

Al arrancar:

- crea los datos en `~/.packet-tools/app` (o en `PACKET_TOOLS_APP_DATA_DIR`);
- migra/siembra la base SQLite;
- si `better-sqlite3` falla por una ABI distinta (típico tras actualizar Node con caché de npx), ejecuta `npm rebuild better-sqlite3` en la instalación y reintenta;
- levanta la API en `http://localhost:7531` o el siguiente puerto libre (registra el cambio: `El puerto 7531 del backend está ocupado; usando 7532.`) y abre el frontend en `http://localhost:3090` o el siguiente libre, excluyendo el del backend, imprimiendo la URL real: `✅ Web corriendo en http://localhost:<puerto> (Ctrl+C para detener)`.

El backend escucha en su puerto dinámico; el puerto web publicado es un proxy HTTP que reenvía `/api/*` y `/socket.io/*` al backend real (incluidos los upgrades WebSocket) y el resto a un servidor Next interno efímero en `127.0.0.1`, sin bufferizar (streaming y descargas). El lanzador pasa `PACKET_TOOLS_BACKEND_URL=http://localhost:<serverPort>` al proceso Next para que el cliente resuelva la URL real en runtime; en el navegador se sigue abriendo `http://localhost:<webPort>`. Los datos siguen en `~/.packet-tools/app`.

Detén la aplicación con Ctrl+C.

## Actualización desde la aplicación

El lanzador pasa `PACKET_TOOLS_RUNTIME=app`, `PACKET_TOOLS_VERSION` (versión de `build-info.json`) y `PACKET_TOOLS_SELF_UPDATE=1|0` al backend y al frontend, de modo que la API expone la versión en ejecución, si la actualización automática está disponible y el estado/resultado de la última actualización. Cuando la autoactualización está habilitada, el lanzador persiste un token secreto estable entre reinicios en `<dataDir>/.update-token` y lo pasa al backend y al frontend como `PACKET_TOOLS_UPDATE_TOKEN` (usado por el frontend en la cabecera `x-packet-tools-update-token` y exigido por `POST /api/update/apply`); no requiere acción del usuario. El backend solicita la actualización al lanzador por IPC (`PACKET_TOOLS_LAUNCHER_IPC=1`, mensaje `packet-tools:update`) tras responder `202` a `POST /api/update/apply`.

La autoactualización solo funciona cuando `@packet-tools-ai/app` está instalado globalmente (`npm install -g`) o en el runtime managed (`~/.packet-tools/app-runtime`, configurable con `PACKET_TOOLS_APP_RUNTIME_DIR`). En instalaciones con `npx` o locales no se puede reemplazar el paquete en ejecución: la interfaz muestra el enlace de la última versión. Define `PACKET_TOOLS_NO_SELF_UPDATE=1` para desactivarla incluso en instalaciones compatibles.

Al actualizar, el lanzador detiene los procesos hijos y el proxy, libera los puertos y ejecuta `npm install -g --no-audit --no-fund @packet-tools-ai/app@latest` (global) o `npm install --no-audit --no-fund @packet-tools-ai/app@latest` en el directorio del runtime managed. El binario de npm se puede sustituir con `PACKET_TOOLS_NPM_BIN`. El registro de la instalación se guarda en `~/.packet-tools/app/logs/update.log` (o `<PACKET_TOOLS_APP_DATA_DIR>/logs/update.log`).

Después de instalar, el lanzador relanza `bin/launch.mjs` en el mismo puerto sin abrir una pestaña duplicada; la pestaña ya abierta consulta `/api/update/status` y se recarga al detectar la nueva versión. Si la instalación falla, relanza la versión actual con `PACKET_TOOLS_UPDATE_ERROR` y `PACKET_TOOLS_UPDATED=1` para que el backend exponga el error y la interfaz lo muestre. Para que la actualización encuentre una versión nueva debe publicarse antes `@packet-tools-ai/app@latest` en npm.

## Variables de entorno

| Variable | Descripción |
| --- | --- |
| `PACKET_TOOLS_APP_DATA_DIR` | Directorio de datos (base SQLite, `uploads/`, `logs/`, `.jwt-secret`, `.update-token`). Por defecto `~/.packet-tools/app`. |
| `PACKET_TOOLS_NO_OPEN` | `1` = no abre el navegador automáticamente (modo headless). En ese modo, cerrar stdin también detiene la aplicación. |
| `SERVER_PORT` | Puerto **preferido** del backend (7531 por defecto): si está ocupado, el lanzador toma el siguiente libre y lo registra en el log. El lanzador comunica el puerto real al frontend como `PACKET_TOOLS_BACKEND_URL`. |
| `PORT` | Puerto **preferido** del frontend (3090 por defecto): si está ocupado, el lanzador toma el siguiente libre (excluyendo el del backend) e imprime la URL real. La interfaz debe abrirse con `localhost`, nunca `127.0.0.1`. |
| `CORS_ORIGINS` | Orígenes permitidos además de los locales (`localhost`/`127.0.0.1`/`::1`, cualquier puerto). El lanzador pasa el origen real del frontend al backend. |
| `PACKET_TOOLS_APP_RUNTIME_DIR` | Directorio del runtime managed (`~/.packet-tools/app-runtime` por defecto); usado para detectar si la autoactualización es posible. |
| `PACKET_TOOLS_NO_SELF_UPDATE` | `1` = desactiva la autoactualización desde la aplicación. |
| `PACKET_TOOLS_NPM_BIN` | Binario de npm usado para detectar la instalación global e instalar actualizaciones (`npm` por defecto). |
| `PACKET_TOOLS_UPDATED`, `PACKET_TOOLS_UPDATE_ERROR` | Variables internas del relanzamiento tras actualizar: evitan abrir una pestaña duplicada y propagan el último error al backend. |
| `PACKET_TOOLS_UPDATE_TOKEN`, `PACKET_TOOLS_LAUNCHER_IPC` | Variables internas de la autoactualización: token secreto persistente en `<dataDir>/.update-token` (compartido por backend y frontend, requerido por `POST /api/update/apply`, estable entre reinicios del lanzador) y habilitación del canal IPC con el lanzador en el backend. No requieren configuración manual. |

## Publicación

Publicado en npm como [`@packet-tools-ai/app`](https://www.npmjs.com/package/@packet-tools-ai/app). Para empaquetarlo en local: `npm run build` en la raíz del monorepo (ensambla `runtime/` con el server y el web ya compilados) y después `npm pack` dentro de este paquete.

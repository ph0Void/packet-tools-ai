# Desktop — Packet Tools (`@packet-tools/desktop`)

Aplicación de escritorio de **Packet Tools**: empaqueta el backend, el frontend y la base de datos SQLite en un solo programa instalable. **No requiere Node.js, Docker ni dependencias adicionales** en el equipo donde se instala: la aplicación trae su propio runtime de Node y arranca todo automáticamente.

- [README principal](../../README.md)
- [Documentación técnica (agentes)](./AGENTS.md)

## Descarga e instalación

1. Descarga `Packet.Tools.Setup.<versión>.exe` desde la sección [Releases](https://github.com/ph0Void/packet-tools-ai/releases).
2. Ejecuta el instalador (permite elegir la carpeta de instalación y crea accesos directos).
3. Abre **Packet Tools**: la aplicación levanta el backend y el frontend, y abre su propia ventana.

| Detalle | Valor |
| --- | --- |
| Requisitos | Windows 10/11 (x64); sin puerto obligatorio: backend y frontend prefieren `7531`/`3090` y toman el siguiente libre si están ocupados |
| Servicios | Backend en `http://localhost:7531` o siguiente libre; frontend en `http://localhost:3090` o siguiente libre (URL real impresa). El puerto web proxifica `/api` y `/socket.io` al backend real; el cliente resuelve la URL del backend en runtime vía `PACKET_TOOLS_BACKEND_URL` |
| Datos y configuración | `%APPDATA%\Packet Tools` (base de datos, `uploads/`, `logs/` y secreto JWT generado automáticamente) |
| Otras plataformas | El mismo pipeline genera `AppImage` y `.deb` para Linux |

## Primer arranque

En el primer arranque la aplicación aplica las migraciones de la base de datos, ejecuta el seed y crea el usuario inicial:

| Usuario | Contraseña | Rol |
| --- | --- | --- |
| `admin` | `admin123` | `ADMIN` |

> Cambia la contraseña de `admin` después del primer acceso.

## Informes

Los informes que genera el asistente (PDF y DOCX) se descargan desde la tarjeta del chat. En la aplicación de escritorio, el botón **Guardar** abre el diálogo nativo del sistema para elegir la ubicación y el nombre del archivo; si cancelas, no se guarda nada. La copia generada por el servidor queda además en `%APPDATA%\Packet Tools\uploads\reports`.

## Generar el instalador desde el código fuente

Desde la raíz del monorepo:

```bash
npm run build-desktop -- --win     # instalador NSIS (.exe) — se compila en Windows
npm run build-desktop -- --linux   # AppImage / .deb — se compila en Linux
```

Los artefactos quedan en `packages/desktop/dist/`. El proceso descarga Electron, el runtime de Node y las herramientas de empaquetado (requiere conexión a internet) y no necesita Visual Studio Build Tools. Con `DESKTOP_OBFUSCATE=true` en el `.env` raíz, el código propio se compila además a bytecode V8 antes de empaquetar. Detalles técnicos del pipeline en [`AGENTS.md`](./AGENTS.md).

Al empujar un tag `v<versión>` (por ejemplo `v1.4.5`), el workflow `.github/workflows/release-desktop.yml` compila automáticamente los instaladores `.exe`, `.AppImage` y `.deb` en runners de GitHub (`windows-latest` y `ubuntu-latest`) y los publica en el GitHub Release del tag. Las notas de cada versión se leen de `.github/release-notes/v<versión>.md`; si el archivo no existe se publica una nota genérica. El workflow también se puede lanzar manualmente (`workflow_dispatch`), en cuyo caso solo compila y no publica el Release.

## Solución de problemas

- **"El puerto ya está en uso"**: en la app de escritorio no hace falta cerrar nada: backend y frontend prefieren `7531`/`3090` y, si están ocupados, el lanzador toma el siguiente libre (el cambio del backend se registra en el log) y abre la URL impresa. El desarrollo con `npm run dev` sí usa los puertos del `.env` fijos: libera el puerto o exporta otro `SERVER_PORT`/`PORT`.
- **La extensión de Packet Tracer no conecta**: apunta a `127.0.0.1:7531`; si el backend tomó otro puerto, la integración la conserva la instancia que quedó en `7531` (normalmente la primera) y no hay autodetección.
- **La ventana muestra "No se pudo cargar la interfaz"**: el frontend no terminó de arrancar; revisa el log correspondiente en `%APPDATA%\Packet Tools\logs\` (`server.log`, `web.log`, `bootstrap.log`).
- **Chat con "Autenticación requerida" o terminal en "Conectando…"**: abre siempre la aplicación desde su propia ventana (va por `localhost`); no la sustituyas por `127.0.0.1` en el navegador, la cookie de sesión no se enviaría.

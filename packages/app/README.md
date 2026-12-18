# @packet-tools-ai/app

Aplicación web completa de **Packet Tools AI** para ejecutar en local: API Express (puerto fijo 7531), frontend Next.js en modo standalone (puerto 3090 o el siguiente libre) y base de datos SQLite propia. No incluye Electron ni un runtime de Node empaquetado: usa el Node del sistema (>= 22.12, necesario para cargar AI SDK 7 ESM desde CommonJS con `require(esm)`).

## Uso

```
npx -y --package=@packet-tools-ai/app packet-tools-ai-app
```

Cuando se lanza desde el menú del CLI, el instalador guarda `@packet-tools-ai/app` de forma persistente en `~/.packet-tools/app-runtime` (configurable con `PACKET_TOOLS_APP_RUNTIME_DIR`) y, tras instalar, imprime el comando para relanzarla (`packet-tools-ai --web`, o su equivalente con `npx` si no está en global, sugiriendo `npm install -g @packet-tools-ai/root` para el comando corto), sin depender de la caché efímera de `npx`. Si ya está instalada (en esa carpeta o en global), la usa directamente.

Al arrancar:

- crea los datos en `~/.packet-tools/app` (o en `PACKET_TOOLS_APP_DATA_DIR`);
- migra/siembra la base SQLite;
- si `better-sqlite3` falla por una ABI distinta (típico tras actualizar Node con caché de npx), ejecuta `npm rebuild better-sqlite3` en la instalación y reintenta;
- levanta la API en `http://localhost:7531` (fijo) y abre el frontend en `http://localhost:3090` o el siguiente puerto libre, imprimiendo la URL real: `✅ Web corriendo en http://localhost:<puerto> (Ctrl+C para detener)`.

Detén la aplicación con Ctrl+C.

## Variables de entorno

| Variable | Descripción |
| --- | --- |
| `PACKET_TOOLS_APP_DATA_DIR` | Directorio de datos (base SQLite, `uploads/`, `logs/`, JWT secret). Por defecto `~/.packet-tools/app`. |
| `PACKET_TOOLS_NO_OPEN` | `1` = no abre el navegador automáticamente (modo headless). En ese modo, cerrar stdin también detiene la aplicación. |
| `SERVER_PORT` | Puerto del backend (7531 por defecto, fijo). El frontend se compila contra `http://localhost:7531`. |
| `PORT` | Puerto **preferido** del frontend (3090 por defecto): si está ocupado, el lanzador toma el siguiente libre e imprime la URL real. La interfaz debe abrirse con `localhost`, nunca `127.0.0.1`. |
| `CORS_ORIGINS` | Orígenes permitidos además de los locales (`localhost`/`127.0.0.1`/`::1`, cualquier puerto). El lanzador pasa el origen real del frontend al backend. |

## Publicación

Publicado en npm como [`@packet-tools-ai/app`](https://www.npmjs.com/package/@packet-tools-ai/app). Para empaquetarlo en local: `npm run build` en la raíz del monorepo (ensambla `runtime/` con el server y el web ya compilados) y después `npm pack` dentro de este paquete.

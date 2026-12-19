import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { homeDir } from "./paths.mjs";

const LANGS = ["es", "en"];

const CATALOG = {
  es: {
    "menu.title": "Packet Tools AI — instalador (v{version})",
    "menu.question": "¿Qué quieres instalar?",
    "menu.question.hint": "Usa las flechas para moverte y Enter para elegir.",
    "menu.lang.es.hint": "menú, ayuda y mensajes en español",
    "menu.lang.en.hint": "menu, help and messages in English",
    "menu.web.label": "Web",
    "menu.web.hint": "instala globalmente el CLI y la app web (si faltan) y arranca la aplicación en tu equipo (se abre en el navegador)",
    "menu.mcp.label": "MCP",
    "menu.mcp.hint": "conecta Packet Tools a tus agentes de código (Claude, Cursor, OpenCode, VS Code, Codex…)",
    "menu.desktop.label": "Desktop",
    "menu.desktop.hint": "instalador de escritorio (Windows; descarga desde GitHub Releases)",
    "menu.update.label": "Actualizar",
    "menu.update.hint": "actualiza el instalador y la app web instalada a la última versión",
    "menu.update.hint.available": "nueva versión disponible: {version}",
    "menu.update.hint.appAvailable": "nueva versión de la app web disponible: {version}",
    "menu.notice.root": "Hay una versión nueva de Packet Tools ({version}). Elige Actualizar para instalarla.",
    "menu.notice.app": "Hay una versión nueva de la app web ({version}). Elige Actualizar para instalarla.",
    "menu.exit.label": "Salir",
    "menu.exit.hint": "cerrar el instalador sin tocar nada",
    "menu.goodbye": "Hasta luego.",
    "menu.cancelled": "Operación cancelada.",
    "prompt.default": " (por defecto)",
    "prompt.choice": "Elige una opción: ",
    "prompt.range": "Opción fuera de rango: {value}",
    "prompt.invalid": 'Opción no válida: "{value}"',
    "prompt.multi.hint": 'Escribe números separados por comas (ej: 1,3 · "todos"): ',
    "prompt.multi.none": "No elegiste ninguno.",
    "prompt.select.keys": "↑ ↓ mover · Enter elegir · Ctrl+C cancelar",
    "prompt.select.fallback": "Escribe el número y pulsa Enter.",
    "prompt.multi.keys": "↑ ↓ mover · Espacio marcar · A todos · Enter confirmar",
    "prompt.multi.count": "{count} de {total} seleccionados",
    "prompt.multi.empty": "Marca al menos un agente con Espacio.",
    "mcp.question": "¿En qué agentes quieres instalar el servidor MCP?",
    "mcp.header": "Agentes de código compatibles",
    "mcp.question.hint": "{detected} de {total} agentes detectados en este equipo",
    "mcp.willCreate": "(se creará)",
    "mcp.detected": " (detectado)",
    "mcp.status.installed": "instalado",
    "mcp.status.already": "ya estaba",
    "mcp.status.skipped": "omitido ({reason})",
    "mcp.json.invalid": "JSON inválido",
    "mcp.done": "✅ MCP instalado en {count} agente(s): {names}. Reinicia cada agente para que cargue el servidor.",
    "mcp.none": "No se configuró ningún agente.",
    "mcp.manual": "Añade Packet Tools MCP a mano en tu agente con:",
    "web.starting": "Iniciando la aplicación web de Packet Tools...",
    "web.launcher.missing": "⚠ PACKET_TOOLS_APP_LAUNCHER no existe: {path}",
    "web.npx": "Arrancando la app web con npx ({package})...",
    "web.notPublished": "✗ La app web aún no está publicada en npm. Comando manual: {command}",
    "web.installing": "Instalando la app web ({package}) de forma persistente...",
    "web.installingGlobal": "Instalando globalmente el CLI y la app web ({packages})...",
    "web.installingGlobalApp": "Instalando globalmente la app web ({packages})...",
    "web.installFailed": "✗ No se pudo instalar la app web. Comando manual: {command}",
    "web.installed": "App web instalada ({kind}) en {dir}: v{version}",
    "web.launchHint": "Para arrancarla de nuevo en esta terminal: {command}",
    "web.shortCommandHint": "Si usas npx o un proyecto local, instala la versión global con {install} y después arranca con: {command}",
    "web.openPrompt": "¿Abrir la aplicación web ahora? (S/n)",
    "web.openHint": "Para abrir la aplicación ejecuta: packet-tools-ai --web o packet-tools --web (también puedes ejecutar packet-tools-ai para abrir el menú)",
    "web.openLater": "Puedes abrirla más tarde con: packet-tools-ai --web o packet-tools --web (o packet-tools-ai para el menú)",
    "web.startFailed": "✗ La app web terminó con el código {code}. Comando manual: {command}",
    "desktop.download": "Descarga el instalador de escritorio:",
    "desktop.windows": "Instalador disponible para Windows.",
    "desktop.other": "Aún no hay instalador para {platform} (solo Windows por ahora).",
    "update.checking": "Comprobando la última versión en npm...",
    "update.current": "Versión actual: {version}",
    "update.latest": "Última versión: {version}",
    "update.available": "Actualización disponible: {current} → {latest}",
    "update.none": "Ya tienes la última versión ({current}). No hay nada que actualizar.",
    "update.mode.global": "Modo de instalación: global",
    "update.mode.local": "Modo de instalación: local (proyecto)",
    "update.mode.npx": "Modo de instalación: npx (temporal)",
    "update.mode.unknown": "Modo de instalación: desconocido",
    "update.confirm": "¿Actualizar ahora? (s/N)",
    "update.cancelled": "Actualización cancelada.",
    "update.running": "Ejecutando: {command}",
    "update.success": "Actualizado a la versión {version}. Arranca con: {command}",
    "update.unverified": "La instalación terminó, pero no se pudo verificar la versión {version}. Arranca con: {command}",
    "update.versionUnknown": "desconocida",
    "update.failed": "La actualización falló (código {code}).",
    "update.eacces": "No se pudo completar la instalación (permisos o red). Ejecuta el comando manualmente: {command}",
    "update.offline": "No se pudo consultar el registro de npm: {error}",
    "update.npxHint": "Con npx no hace falta actualizar: usa {command}",
    "update.npmMissing": "npm no está disponible en el PATH. Instala npm o ejecuta el comando manualmente.",
    "update.manual": "Comando manual: {command}",
    "update.unknownFlag": "Opción no reconocida: {flag}",
    "update.usage.app": "  (actualiza también la app web instalada)",
    "update.app.notInstalled": "App web: no instalada",
    "update.app.installed": "App web instalada ({kind}) en {dir}: v{version}",
    "update.app.latest": "Última versión de la app web: {version}",
    "update.app.available": "Actualización de la app web disponible: {current} → {latest}",
    "update.app.none": "La app web ya está al día (v{version}).",
    "update.app.running": "Actualizando la app web: {command}",
    "update.app.success": "App web actualizada a la versión {version}. Arranca con: {command}",
    "update.app.unverified": "La app web se instaló, pero no se pudo verificar la versión {version}. Arranca con: {command}",
    "update.app.failed": "La actualización de la app web falló (código {code}).",
    "update.app.manual": "Comando manual para la app web: {command}",
    "update.app.checkFailed": "No se pudo consultar la versión de la app web: {error}",
    "help.title": "Packet Tools AI — instalador",
    "help.usage": "Uso:",
    "help.menu": "Menú interactivo (Web / MCP / Desktop / Actualizar)",
    "help.noGlobal": "Menú sin instalación global",
    "help.web": "Instala globalmente el CLI y la app web (si faltan) y arranca la aplicación",
    "help.mcp": "Conecta Packet Tools a tus agentes de código",
    "help.desktop": "Descarga el instalador de escritorio (GitHub Releases)",
    "help.mcpServer": "Arranca el servidor MCP por stdio (bin: packet-tools-mcp)",
    "help.lang": "Cambia el idioma (es | en)",
    "help.noColor": "Desactiva los colores (también NO_COLOR=1)",
    "help.help": "Muestra esta ayuda",
    "help.version": "Muestra la versión (-v, -version)",
    "help.update": "Comprueba e instala la última versión (update, -update)",
    "help.updateCheck": "Solo comprueba si hay una versión nueva",
    "help.updateJson": "Salida JSON para scripts y CI",
    "help.tech": "Tecnologías: Packet Tracer · GNS3 · PNetLab · SSH · Telnet · Serial · MCP",
    "help.langNote": "Idioma: {lang} · cámbialo con --lang es|en o la variable PACKET_TOOLS_LANG",
    "help.colorNote": "Color: {mode} · desactívalo con --no-color o NO_COLOR=1",
    "help.color.none": "sin color",
    "help.color.basic": "16 colores",
    "help.color.256": "256 colores",
    "help.color.true": "truecolor",
    "help.docs": "Documentación: {url}",
    "flag.unknown": "Opción no reconocida: {args}",
    "postinstall.banner": "Packet Tools instalado ✓ — ejecuta: npx -y --package={package} packet-tools-ai (o simplemente packet-tools-ai si usaste -g) para elegir Web/MCP/Desktop.",
    "postinstall.ready": "Packet Tools instalado",
    "postinstall.hint": "— elige Web, MCP o Desktop con el menú interactivo:",
    "installMcp.title": "Packet Tools MCP — configuración automática",
    "installMcp.server": "Servidor: {command}",
    "installMcp.notDetected": "no detectado ({dir})",
    "installMcp.done": "Listo. {count} cliente(s) configurado(s).",
    "installMcp.restart": "Reinicia el cliente para que cargue el servidor MCP.",
    "installMcp.manual": "Si tu agente no aparece en la lista, añade a mano:",
    "installMcp.pt": "Recuerda: la integración de Packet Tracer requiere la extensión v1.1.0+.",
  },
  en: {
    "menu.title": "Packet Tools AI — installer (v{version})",
    "menu.question": "What do you want to install?",
    "menu.question.hint": "Use the arrow keys to move and Enter to choose.",
    "menu.lang.es.hint": "menu, help and messages in Spanish",
    "menu.lang.en.hint": "menu, help and messages in English",
    "menu.web.label": "Web",
    "menu.web.hint": "installs the CLI and the web app globally (if missing) and starts the app on your machine (opens in the browser)",
    "menu.mcp.label": "MCP",
    "menu.mcp.hint": "connects Packet Tools to your coding agents (Claude, Cursor, OpenCode, VS Code, Codex…)",
    "menu.desktop.label": "Desktop",
    "menu.desktop.hint": "desktop installer (Windows; downloads from GitHub Releases)",
    "menu.update.label": "Update",
    "menu.update.hint": "updates the installer and the installed web app to the latest version",
    "menu.update.hint.available": "new version available: {version}",
    "menu.update.hint.appAvailable": "new web app version available: {version}",
    "menu.notice.root": "A new Packet Tools version is available ({version}). Choose Update to install it.",
    "menu.notice.app": "A new web app version is available ({version}). Choose Update to install it.",
    "menu.exit.label": "Exit",
    "menu.exit.hint": "close the installer without changing anything",
    "menu.goodbye": "See you soon.",
    "menu.cancelled": "Operation cancelled.",
    "prompt.default": " (default)",
    "prompt.choice": "Choose an option: ",
    "prompt.range": "Option out of range: {value}",
    "prompt.invalid": 'Invalid option: "{value}"',
    "prompt.multi.hint": 'Type numbers separated by commas (e.g. 1,3 · "all"): ',
    "prompt.multi.none": "You didn't select any.",
    "prompt.select.keys": "↑ ↓ move · Enter select · Ctrl+C cancel",
    "prompt.select.fallback": "Type the number and press Enter.",
    "prompt.multi.keys": "↑ ↓ move · Space toggle · A all · Enter confirm",
    "prompt.multi.count": "{count} of {total} selected",
    "prompt.multi.empty": "Select at least one agent with Space.",
    "mcp.question": "Which agents do you want to install the MCP server into?",
    "mcp.header": "Supported coding agents",
    "mcp.question.hint": "{detected} of {total} agents detected on this machine",
    "mcp.willCreate": "(will be created)",
    "mcp.detected": " (detected)",
    "mcp.status.installed": "installed",
    "mcp.status.already": "already there",
    "mcp.status.skipped": "skipped ({reason})",
    "mcp.json.invalid": "invalid JSON",
    "mcp.done": "✅ MCP installed in {count} agent(s): {names}. Restart each agent so it loads the server.",
    "mcp.none": "No agent was configured.",
    "mcp.manual": "Add Packet Tools MCP to your agent manually with:",
    "web.starting": "Starting the Packet Tools web app...",
    "web.launcher.missing": "⚠ PACKET_TOOLS_APP_LAUNCHER does not exist: {path}",
    "web.npx": "Starting the web app with npx ({package})...",
    "web.notPublished": "✗ The web app is not published on npm yet. Manual command: {command}",
    "web.installing": "Installing the web app ({package}) persistently...",
    "web.installingGlobal": "Installing the CLI and the web app globally ({packages})...",
    "web.installingGlobalApp": "Installing the web app globally ({packages})...",
    "web.installFailed": "✗ Could not install the web app. Manual command: {command}",
    "web.installed": "Web app installed ({kind}) in {dir}: v{version}",
    "web.launchHint": "To start it again in this terminal: {command}",
    "web.shortCommandHint": "If you use npx or a local project, install the global version with {install} and then start it with: {command}",
    "web.openPrompt": "Open the web app now? (Y/n)",
    "web.openHint": "To open the app run: packet-tools-ai --web or packet-tools --web (you can also run packet-tools-ai to open the menu)",
    "web.openLater": "You can open it later with: packet-tools-ai --web or packet-tools --web (or packet-tools-ai for the menu)",
    "web.startFailed": "✗ The web app exited with code {code}. Manual command: {command}",
    "desktop.download": "Download the desktop installer:",
    "desktop.windows": "Installer available for Windows.",
    "desktop.other": "No installer for {platform} yet (Windows only for now).",
    "update.checking": "Checking the latest version on npm...",
    "update.current": "Current version: {version}",
    "update.latest": "Latest version: {version}",
    "update.available": "Update available: {current} → {latest}",
    "update.none": "You already have the latest version ({current}). Nothing to update.",
    "update.mode.global": "Install mode: global",
    "update.mode.local": "Install mode: local (project)",
    "update.mode.npx": "Install mode: npx (temporary)",
    "update.mode.unknown": "Install mode: unknown",
    "update.confirm": "Update now? (y/N)",
    "update.cancelled": "Update cancelled.",
    "update.running": "Running: {command}",
    "update.success": "Updated to version {version}. Start it with: {command}",
    "update.unverified": "The install finished, but version {version} could not be verified. Start it with: {command}",
    "update.versionUnknown": "unknown",
    "update.failed": "The update failed (code {code}).",
    "update.eacces": "The install could not complete (permissions or network). Run the command manually: {command}",
    "update.offline": "Could not reach the npm registry: {error}",
    "update.npxHint": "With npx you do not need to update: use {command}",
    "update.npmMissing": "npm is not available on PATH. Install npm or run the command manually.",
    "update.manual": "Manual command: {command}",
    "update.unknownFlag": "Unknown option: {flag}",
    "update.usage.app": "  (also updates the installed web app)",
    "update.app.notInstalled": "Web app: not installed",
    "update.app.installed": "Web app installed ({kind}) in {dir}: v{version}",
    "update.app.latest": "Latest web app version: {version}",
    "update.app.available": "Web app update available: {current} → {latest}",
    "update.app.none": "The web app is already up to date (v{version}).",
    "update.app.running": "Updating the web app: {command}",
    "update.app.success": "Web app updated to version {version}. Start it with: {command}",
    "update.app.unverified": "The web app install finished, but version {version} could not be verified. Start it with: {command}",
    "update.app.failed": "The web app update failed (code {code}).",
    "update.app.manual": "Manual command for the web app: {command}",
    "update.app.checkFailed": "Could not check the web app version: {error}",
    "help.title": "Packet Tools AI — installer",
    "help.usage": "Usage:",
    "help.menu": "Interactive menu (Web / MCP / Desktop / Update)",
    "help.noGlobal": "Menu without a global install",
    "help.web": "Installs the CLI and the web app globally (if missing), then starts the app",
    "help.mcp": "Connects Packet Tools to your coding agents",
    "help.desktop": "Downloads the desktop installer (GitHub Releases)",
    "help.mcpServer": "Starts the MCP server over stdio (bin: packet-tools-mcp)",
    "help.lang": "Changes the language (es | en)",
    "help.noColor": "Disables colors (also NO_COLOR=1)",
    "help.help": "Shows this help",
    "help.version": "Shows the version (-v, -version)",
    "help.update": "Checks for and installs the latest version (update, -update)",
    "help.updateCheck": "Only checks whether a newer version exists",
    "help.updateJson": "JSON output for scripts and CI",
    "help.tech": "Technologies: Packet Tracer · GNS3 · PNetLab · SSH · Telnet · Serial · MCP",
    "help.langNote": "Language: {lang} · change it with --lang es|en or the PACKET_TOOLS_LANG environment variable",
    "help.colorNote": "Color: {mode} · disable it with --no-color or NO_COLOR=1",
    "help.color.none": "no color",
    "help.color.basic": "16 colors",
    "help.color.256": "256 colors",
    "help.color.true": "truecolor",
    "help.docs": "Documentation: {url}",
    "flag.unknown": "Unknown option: {args}",
    "postinstall.banner": "Packet Tools installed ✓ — run: npx -y --package={package} packet-tools-ai (or simply packet-tools-ai if you installed it globally) to choose Web/MCP/Desktop.",
    "postinstall.ready": "Packet Tools installed",
    "postinstall.hint": "— pick Web, MCP or Desktop from the interactive menu:",
    "installMcp.title": "Packet Tools MCP — automatic configuration",
    "installMcp.server": "Server: {command}",
    "installMcp.notDetected": "not detected ({dir})",
    "installMcp.done": "Done. {count} client(s) configured.",
    "installMcp.restart": "Restart the client so it loads the MCP server.",
    "installMcp.manual": "If your agent is not listed, add it manually:",
    "installMcp.pt": "Remember: the Packet Tracer integration requires the extension v1.1.0+.",
  },
};

let current = "es";

function normalize(value) {
  const text = String(value ?? "").trim().toLowerCase();
  return LANGS.includes(text) ? text : null;
}

function preferencesFile() {
  return path.join(homeDir(), ".packet-tools", "preferences.json");
}

function readSavedLang() {
  const file = preferencesFile();
  if (!existsSync(file)) return null;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    return normalize(saved?.lang);
  } catch {
    return null;
  }
}

export function isLang(lang) {
  return LANGS.includes(normalize(lang));
}

export function setLang(lang) {
  const value = normalize(lang);
  if (value) current = value;
  return current;
}

export function getLang() {
  return current;
}

export function loadLang() {
  const fromEnv = normalize(process.env.PACKET_TOOLS_LANG);
  if (fromEnv) return setLang(fromEnv);
  const saved = readSavedLang();
  if (saved) return setLang(saved);
  return setLang("es");
}

export function saveLang(lang) {
  const value = normalize(lang);
  if (!value) return false;
  try {
    const file = preferencesFile();
    mkdirSync(path.dirname(file), { recursive: true });
    let data = {};
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed;
      } catch {}
    }
    data.lang = value;
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

export function t(key, vars) {
  const table = CATALOG[current] ?? CATALOG.es;
  let text = table[key] ?? CATALOG.es[key] ?? key;
  if (vars) {
    text = text.replace(/\{(\w+)\}/g, (match, name) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
    );
  }
  return text;
}

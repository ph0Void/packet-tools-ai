# SERVER MCP - PACKET TOOLS

Servidor **MCP (Model Context Protocol)** que habla **stdio** y **HTTP remoto**
(`/mcp` Streamable HTTP y `/sse` legacy) y expone las capacidades de
automatización de red de Packet Tools como herramientas que cualquier terminal
de IA puede invocar: **Claude Code / Claude Desktop, Codex CLI, OpenCode, GitHub
Copilot (VS Code), LM Studio** y cualquier cliente MCP estándar. El transporte
HTTP permite además integrarlo en clientes web como **Gemini Apps**, que no
lanzan procesos locales.

Permite diseñar topologías en **Packet Tracer, GNS3, EVE-NG, PNetLab y
Containerlab**, configurar equipos IOS por CLI y hablar con dispositivos reales
por **puerto serie, Telnet y SSH**, exactamente con el mismo motor que usa la
aplicación web/desktop. Las conexiones se guardan en la base de datos del MCP y
se gestionan con las tools `connections_*`.

---

## 1. Qué problema resuelve

Packet Tools ya sabía hacer todo esto, pero **solo desde su propia interfaz**:
había que abrir la app web, escribir en su chat y tener el backend corriendo con
sesión iniciada. Este servidor MCP saca ese motor fuera de la app para que el
usuario trabaje desde **su** terminal de IA, con sus propias reglas y sin
depender de una UI.

### Estructura de carpetas

```
packages/mcp/
├── prisma/schema.prisma      # esquema de la BD propia del MCP
├── skills/*.md               # skills del usuario (markdown libre)
├── plans/*.md                # checklists generados por plan_task
├── reports/                  # informes PDF/DOCX generados por report_create_document
├── scripts/                  # generate de Prisma y reescritor de dist
├── scripts/verify-http.cjs   # prueba de los endpoints HTTP (`npm run test:http`)
├── test/smoke.ts             # prueba de humo
└── src/
    ├── app.ts                # entrypoint (bin)
    ├── config/EnvConfig.ts   # configuración con defaults
    ├── config/CliArgs.ts     # flags --transport / --http-port / --full / --compact / --domains (mandan sobre el env)
    ├── core/                 # McpServer, ToolRegistry, errores
    ├── core/MetaTools.ts     # modo compacto: list_tools / get_tool_schema / execute_tool / read_output
    ├── core/OutputLimit.ts   # truncado de salidas, artefactos temporales y lectura paginada
    ├── core/ToolSchema.ts    # caché determinista de esquemas y wrapper de tools
    ├── core/McpHttpServer.ts # transportes HTTP /mcp y /sse + /health
    ├── connections/          # perfiles de conexión en la BD + ajustes de Packet Tracer
    ├── domains/              # un módulo por dominio
    ├── transports/           # DeviceTransport + adaptadores + motor
    ├── skills/               # cargador y exposición como resources
    ├── prisma/               # cliente de la BD propia
    ├── utils/Logger.ts       # logs SIEMPRE por stderr
    └── scripts/verify-connections.cjs # BD -> puente PT al reiniciar
```

---

## 3. Herramientas expuestas

**177 herramientas en 11 dominios.** El prefijo de cada nombre indica su dominio,
para que el modelo lo deduzca sin leer la descripción. Por defecto (`compact`)
`tools/list` expone solo 4 meta-tools; con `--full`/`MCP_MODE=full` (o `native`)
se listan las 177 de dominio más `read_output` (178 en total). Ver
[§9](#9-modo-compacto-por-defecto-y-filtrado-de-dominios).

### `@connections` — 9 herramientas

Gestor de conexiones guardadas en la base de datos propia del MCP, para no
repetir host, puerto, usuario y contraseña en cada llamada ni depender de
variables de entorno:

| Herramienta                             | Qué hace                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------ |
| `connections_catalog`                   | Protocolos, tipos de dispositivo, perfiles por defecto y ajustes de PT   |
| `connections_list`                      | Lista los perfiles; nunca devuelve contraseñas, claves ni secretos       |
| `connections_get`                       | Devuelve un perfil por id o nombre, con los secretos enmascarados        |
| `connections_save`                      | Crea o actualiza un perfil (idempotente por nombre)                      |
| `connections_set_default`               | Marca el perfil por defecto de su protocolo                              |
| `connections_delete`                    | Borra un perfil y promociona otro como predeterminado                    |
| `connections_test`                      | Prueba SSH/Telnet/serie/GNS3/EVE-NG/PNetLab/Containerlab sin configurar   |
| `connections_packet_tracer_status`      | Estado del puente, `bridge.url` real, puerto preferido y `appliedConfig.boundPort`, ajustes guardados (host, puerto, enabled, secreto) |
| `connections_packet_tracer_configure`   | Guarda los ajustes del puente (el `port` es el preferido, no el enlazado); se aplican al reiniciar el MCP |

Protocolos y plataformas previstas:

- `SSH`, `TELNET` y `SERIAL` para equipos reales; guardan host, puerto, usuario,
  contraseña, clave privada y contraseña de modo privilegiado (`enable`).
- `SIMULATION` con `typeDevice` `GNS3`, `EVE_NG`, `PNETLAB` o `CONTAINERLAB`.
  Para EVE-NG/PNetLab, `host` es la URL web y `username`/`password` las
  credenciales del API; `insecureTls` acepta certificados autofirmados. En
  Containerlab, `host`/usuario son los usados para llegar a su CLI por SSH
  (vacío = se ejecuta en la máquina del MCP) y los campos `containerlabMode`,
  `wslDistro`, `containerlabBin`, `dockerBin` y `labsRoot` guardan todo su
  entorno en la BD; `defaultTarget` sigue sirviendo como carpeta por defecto si
  no hay `labsRoot`.
- Las tools de cada dominio aceptan `connectionId` (o `providerId` en GNS3) y,
  si se omite, usan el perfil predeterminado del protocolo (y de la plataforma
  en `SIMULATION`). Si no hay ninguno marcado, se usa el más reciente.
- **Precedencia:** SSH/Telnet/serial/GNS3 usan primero el perfil de la BD;
  `MCP_GNS3_URL` sólo actúa si no hay ningún perfil GNS3. Containerlab usa el
  perfil (modo, distro WSL, binarios, carpeta y credenciales) y `MCP_CONTAINERLAB_*`
  queda sólo como respaldo. En Packet Tracer,
  `MCP_BRIDGE_HOST`, `MCP_BRIDGE_PORT`, `MCP_BRIDGE_ENABLED` y
  `PT_EXTENSION_SECRET` **explícitas** mandan sobre la BD; si no están
  definidas, se usan los valores de `connections_packet_tracer_configure`.
  `MCP_BRIDGE_PORT`/`connections_packet_tracer_configure.port` es el puerto
  **preferido**: si está ocupado se enlaza el primero libre del rango.

> El gestor guarda y prueba perfiles de EVE-NG, PNetLab y Containerlab. Las
> tools de operación de EVE-NG y PNetLab están disponibles con el prefijo
> `labs_*`; las de Containerlab, con `containerlab_*`. Ambas reutilizan estos
> perfiles.
>
> **Secretos:** las contraseñas, claves privadas y el secreto de Packet Tracer se
> guardan en el SQLite local del MCP, igual que en el backend. Las tools nunca
> los devuelven (sólo `hasPassword`/`hasPrivateKey`/`hasEnablePassword`) y se
> redactan en los logs. Protege el archivo de base de datos con permisos
> restrictivos (`chmod 600` en Linux/macOS) y deja el puente en `127.0.0.1`
> (valor por defecto de `MCP_BRIDGE_HOST`) salvo que necesites otra interfaz.

### `@labs` — 39 herramientas

Laboratorios **EVE-NG y PNetLab** por su API REST, usando el perfil
`SIMULATION` + `typeDevice` `EVE_NG` o `PNETLAB` de `connections_*`:

| Herramienta                  | Qué hace                                                                 |
| ---------------------------- | ------------------------------------------------------------------------ |
| `labs_list_servers`          | Servidores EVE-NG/PNetLab configurados (sin contraseñas)                 |
| `labs_test_connection`       | Login, modo de API (clásica/sesión), versión y latencia                  |
| `labs_list`                  | Laboratorios con su ruta real (`path`)                                    |
| `labs_get`                   | Detalle de un laboratorio con nodos y consolas                           |
| `labs_list_nodes`            | Nodos, estado real de energía e interfaces                               |
| `labs_node_start`            | Enciende un nodo y confirma el estado real                               |
| `labs_node_stop`             | Apaga un nodo y confirma el estado real                                  |
| `labs_node_restart`          | Reinicia un nodo (stop + start)                                          |
| `labs_node_wipe`             | Wipe de un nodo (borra NVRAM/config de usuario)                          |
| `labs_node_config_get`       | Lee la startup-config almacenada                                         |
| `labs_node_config_push`      | Guarda una startup-config (se aplica en el próximo arranque)             |
| `labs_node_config_export`    | Guarda la running-config de un nodo encendido como startup-config        |
| `labs_console_info`          | Destino Telnet/SSH de la consola de un nodo                              |
| `labs_console_commands`      | Envía comandos a la consola Telnet y devuelve la salida                  |
| `labs_create`                | Crea un laboratorio vacío (requiere `confirmation=create`)               |
| `labs_delete`                | Borra el `.unl` del laboratorio (requiere `confirmation=delete`)         |
| `labs_snapshots_list`        | Snapshots de nodos (PNetLab QEMU/Docker)                                 |
| `labs_snapshot_create`       | Crea un snapshot (requiere `confirmation=create`)                        |
| `labs_snapshot_restore`      | Restaura un snapshot (requiere `confirmation=restore`)                   |
| `labs_snapshot_delete`       | Borra un snapshot (requiere `confirmation=delete`)                       |
| `labs_boot_configs_list`     | Configuraciones de arranque del laboratorio                              |
| `labs_boot_config_select`    | Selecciona la configuración del próximo arranque                         |

EVE-NG usa la API clásica (`/api/labs/...`); PNetLab 5.x/6.x se detecta y usa
su API de sesión (`/api/labs/session/*`) con login local
(`/store/public/auth/login/login`). Si el servidor no expone snapshots o
configuraciones de arranque, la tool lo dice y no reintenta. En PNetLab usa una
cuenta dedicada: solo hay una sesión activa por cuenta y el MCP puede competir
con la pestaña del navegador.
En la app, estas conexiones se guardan en `DeviceProviders` (`typeDevice`
`EVE_NG`/`PNETLAB`, `protocol=SIMULATION`); el MCP usa su propia tabla
`DeviceProviderMcp` con el mismo contrato, así que ambas persisten en su base de
datos.

### `@containerlab` — 28 herramientas

Laboratorios **Containerlab** ejecutando el **CLI real** (`containerlab` y
`docker`), sin depender de ningún API HTTP. Toda su configuración vive en la BD
del MCP, en el perfil `SIMULATION` + `typeDevice` `CONTAINERLAB` que se crea o
edita con `connections_save`: `containerlabMode` (`auto`, `local`, `wsl` o
`ssh`), `wslDistro`, `containerlabBin`, `dockerBin` y `labsRoot`, más
`host`/`port`/`username`/`password`/`privateKey` para operar por **SSH**.
`MCP_CONTAINERLAB_*` queda sólo como respaldo cuando el perfil no define el
valor. Se pueden guardar varios perfiles (WSL local, SSH a un servidor, etc.) y
elegir el predeterminado con `connections_set_default`.

| Herramienta                                | Qué hace                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------ |
| `containerlab_capabilities`                | Modo, plataforma, WSL, versiones de Docker/Containerlab, carpeta y requisitos |
| `containerlab_list`                        | Topologías `*.clab.yml` de la carpeta de laboratorios                     |
| `containerlab_inspect`                     | `containerlab inspect --format json` (estado, salud, IPv4)                |
| `containerlab_nodes_list`                  | Nodos desplegados con nombre corto y contenedor real                      |
| `containerlab_get_topology`                | YAML de una topología (lista las disponibles si no existe)                |
| `containerlab_save_topology`               | Valida y guarda `<lab>.clab.yml` (requiere `confirmation=save`)           |
| `containerlab_delete_topology`             | Borra el YAML, sin tocar contenedores (requiere `confirmation=delete`)    |
| `containerlab_validate_topology`           | Validación pura con errores y avisos por línea/columna                    |
| `containerlab_layout_topology`             | Añade `graph-posX/Y` deterministas conservando comentarios                |
| `containerlab_generate_topology`           | Plantillas `blank`, `frr-pair`, `linux-pair` y `spine-leaf`               |
| `containerlab_deploy`                      | `containerlab deploy -t <file>` (requiere `confirmation=deploy`)          |
| `containerlab_destroy`                     | `containerlab destroy -t <file>` con `--cleanup` opcional (requiere `confirmation=destroy`) |
| `containerlab_start` / `_stop` / `_restart`| Arranca, para o reinicia todos los contenedores del laboratorio           |
| `containerlab_node_start`                  | Arranca un nodo (`containerlab start -t <file> --node <nodo>`)            |
| `containerlab_node_stop` / `_restart`      | Para o reinicia un nodo; pueden perder configuración sin guardar          |
| `containerlab_node_pause` / `_unpause`     | Pausa o reanuda el contenedor del nodo con `docker pause/unpause`         |
| `containerlab_node_logs`                   | Últimas 1-1000 líneas de `docker logs`                                    |
| `containerlab_exec`                        | Comando dentro del contenedor con `docker exec ... sh -lc` (requiere `confirmation=exec`) |
| `containerlab_save_config`                 | `containerlab save -t <file> [--node-filter <nodo>]`                      |
| `containerlab_interfaces`                  | `containerlab inspect interfaces -f json`                                 |
| `containerlab_images`                      | Imágenes Docker reales (`docker images --format "{{json .}}"`)            |
| `containerlab_set_link_impairment`         | Aplica `tc qdisc ... netem` (delay, jitter, loss, corruption, rate)       |
| `containerlab_show_link_impairments`       | Muestra la qdisc actual de una interfaz                                   |
| `containerlab_reset_link_impairment`       | Elimina la qdisc netem de una interfaz                                    |

**Modos de ejecución**

- `local`: Linux/macOS con el CLI instalado. Es el modo por defecto fuera de
  Windows cuando el perfil no fija otro.
- `wsl`: Windows con **WSL2**. Los archivos de topología viven en el lado de
  Windows y solo se convierte la ruta que recibe el CLI mediante `wslpath`; la
  distribución se toma de `wslDistro` del perfil (respaldo:
  `MCP_CONTAINERLAB_WSL_DISTRO`) o, si está vacía, se detecta la primera que
  tenga `containerlab` **y** Docker dentro del WSL
  (`wsl -d <distro> --exec sh -lc "command -v containerlab && command -v docker"`,
  caché de 60 s) y, si ninguna los tiene, la primera disponible (`wsl -l -q`).
  Las distribuciones del sistema (`docker-desktop`, `docker-desktop-data`,
  `rancher-desktop`, `rancher-desktop-data`) se ignoran siempre: la distro real
  debe incluir el CLI de Containerlab y el daemon de Docker. Es el modo `auto`
  en Windows.
- `ssh`: cuando el perfil `CONTAINERLAB` tiene `host` (o `containerlabMode=ssh`,
  que exige `host`). El CLI se ejecuta en el servidor remoto con
  `username`/`password` o `privateKey` del perfil y el YAML se lee y escribe por
  **SFTP** en `labsRoot` (o `defaultTarget`, o `~/packet-tools/labs`, expandido
  con `realpath`). Nunca se devuelven contraseñas ni claves.

**Configuración en la BD: fuente de verdad (ejemplos de conversación)**

La BD manda: cada tool de `containerlab_*` resuelve el perfil
`SIMULATION`+`CONTAINERLAB` (por `connectionId`, el predeterminado o el más
reciente) y usa sus campos; `MCP_CONTAINERLAB_*` solo rellena lo que el perfil
no defina. `connections_test` valida ese mismo perfil (CLI, Docker y modo).

```
Usuario: guarda un perfil Containerlab para WSL usando la distro Ubuntu-24.04
Agente:  connections_save({ name: "clab-wsl", protocol: "SIMULATION",
          typeDevice: "CONTAINERLAB", containerlabMode: "wsl",
          wslDistro: "Ubuntu-24.04", labsRoot: "/home/clab/labs" })

Usuario: y otro por SSH al servidor 10.0.0.20 con el usuario clab
Agente:  connections_save({ name: "clab-ssh", protocol: "SIMULATION",
          typeDevice: "CONTAINERLAB", containerlabMode: "ssh",
          host: "10.0.0.20", port: 22, username: "clab",
          password: "••••", labsRoot: "/srv/clab", isDefault: true })
```

Con eso `containerlab_*` y `connections_test` usan el perfil real sin repetir
host ni credenciales; `containerlabMode=auto` no necesita `host` y resuelve a
WSL2 en Windows y local en el resto.

**Carpeta y seguridad**

- La carpeta por defecto es `labsRoot` del perfil y, si no está definida,
  `MCP_CONTAINERLAB_LABS_DIR` (`labs` dentro de `MCP_DATA_DIR`, es decir
  `~/.packet-tools/mcp/labs` con `npx`). Cada laboratorio es un único
  `<nombre>.clab.yml`; se rechazan rutas absolutas,
  separadores y cualquier `..`. En Windows también se rechazan los nombres
  reservados (`CON`, `NUL`, `PRN`, `AUX`, `COM1`-`COM9`, `LPT1`-`LPT9`).
- `containerlab_save_topology` exige que el `name` del YAML coincida con el
  nombre del archivo (`lab`); así `list`, `get_topology` e `inspect` usan
  siempre el mismo identificador.
- `containerlab_save_topology`, `delete_topology`, `deploy`, `destroy` y
  `exec` exigen un literal de confirmación (`save`, `delete`, `deploy`,
  `destroy`, `exec`) y están pensados para pedir aprobación explícita al
  usuario. `exec` bloquea comandos destructivos del host (borrar `/`, `mkfs`,
  `dd` sobre dispositivos, apagado, fork bombs).
- La contención de rutas es **léxica** (`resolveLabFile`): no se resuelven
  enlaces simbólicos con `realpath`, así que no crees symlinks dentro de la
  carpeta de laboratorios que apunten fuera de ella.
- `containerlab_node_start`/`stop`/`restart` usan el ciclo de vida de nodos de
  Containerlab y requieren **Containerlab >= 0.75**; `pause`/`unpause` usan
  Docker directamente.
- El despliegue usa `MCP_CONTAINERLAB_DEPLOY_TIMEOUT_MS`; el resto de comandos,
  `MCP_CONTAINERLAB_TIMEOUT_MS`.

### `@packet-tracer` — 45 herramientas

Topologías en Cisco Packet Tracer, a través del **bridge socket.io que aloja este
mismo servidor MCP**: la extensión de Packet Tracer se conecta al MCP, no al
backend. El puerto (`MCP_BRIDGE_PORT` o el ajuste guardado, 7532 por defecto) es
**preferido**: si está ocupado, el MCP prueba los siguientes puertos libres
(hasta un rango acotado, omitiendo el puerto HTTP cuando el transporte HTTP está
activo) y escucha en el primero libre. No hay `EADDRINUSE`: el resto de dominios
sigue funcionando y el puente sólo queda inactivo si está desactivado o no hay
puerto libre. El arranque avisa del puerto preferido ocupado y de la URL real;
esa URL está en `bridge.url` de `packet_tracer_connection_status` /
`connections_packet_tracer_status`, junto a `appliedConfig.boundPort`
(`appliedConfig.port` sigue siendo el preferido). Configura el endpoint MCP de
la extensión v1.1.0+ con esa URL real.

| Herramienta                                | Qué hace                                                                                      |
| ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `packet_tracer_connection_status`          | Estado del bridge, `bridge.url` real y puerto enlazado, extensión conectada y recuento de dispositivos/enlaces |
| `packet_tracer_list_device_models`         | Catálogo REAL de modelos que acepta el motor                                                  |
| `packet_tracer_get_network`                | Topología completa: dispositivos, interfaces y enlaces                                        |
| `packet_tracer_get_device_info`            | Ficha de un dispositivo y sus puertos                                                         |
| `packet_tracer_list_device_modules`        | Módulos de expansión que admite un equipo                                                     |
| `packet_tracer_get_device_config_snapshot` | running-config, startup-config y XML del equipo                                               |
| `packet_tracer_read_console`               | Últimas líneas de la consola                                                                  |
| `packet_tracer_get_command_log`            | Historial de comandos ejecutados                                                              |
| `packet_tracer_get_routing_table`          | Tabla de rutas (`show ip route`)                                                              |
| `packet_tracer_get_vlan_configuration`     | VLANs de un switch                                                                            |
| `packet_tracer_get_device_metrics`         | Estado de encendido e interfaces                                                              |
| `packet_tracer_validate_security_config`   | Auditoría: contraseñas, SSH, Telnet                                                           |
| `packet_tracer_validate_topology`          | Errores, avisos, huérfanos y bucles                                                           |
| `packet_tracer_generate_network_report`    | Informe legible de la red                                                                     |
| `packet_tracer_add_device`                 | Coloca un equipo (valida el modelo contra el catálogo real)                                   |
| `packet_tracer_add_module`                 | Instala un módulo en una ranura                                                               |
| `packet_tracer_add_link`                   | Cablea dos equipos                                                                            |
| `packet_tracer_remove_device`              | Elimina equipos (detalle por equipo)                                                          |
| `packet_tracer_remove_link`                | Retira cables                                                                                 |
| `packet_tracer_move_device`                | Mueve un equipo en el lienzo                                                                  |
| `packet_tracer_rename_device`              | Renombra un equipo                                                                            |
| `packet_tracer_set_power`                  | Enciende / apaga                                                                              |
| `packet_tracer_configure_pc_ip`            | Direcciona un equipo final (estático o DHCP)                                                  |
| `packet_tracer_run_device_commands`        | Comandos CLI síncronos                                                                        |
| `packet_tracer_configure_ios_device`       | **Lote IOS fiable con verificación contra el equipo**                                         |
| `packet_tracer_apply_device_config`        | Bloque de configuración (motor antiguo)                                                       |
| `packet_tracer_run_command_async`          | Lanza un lote en el motor de dos fases                                                        |
| `packet_tracer_poll_command_result`        | Sondea el resultado del lote anterior                                                         |
| `packet_tracer_get_simulation_status`      | Estado de la simulación                                                                       |
| `packet_tracer_set_simulation_mode`        | Tiempo real ↔ simulación                                                                      |
| `packet_tracer_step_simulation`            | Avanza (o reinicia) la simulación                                                             |
| `packet_tracer_send_pdu`                   | Inyecta un paquete entre dos equipos                                                          |
| `packet_tracer_get_pdu_results`            | Fotogramas capturados y su estado                                                             |
| `packet_tracer_ping`                       | Comprueba conectividad (PDU con respaldo CLI)                                                 |
| `packet_tracer_reachability_matrix`        | Un origen contra hasta 10 destinos                                                            |
| `packet_tracer_simulate_link_failure`      | Simula la caída de un enlace                                                                  |
| `packet_tracer_restore_link`               | Restaura el enlace caído                                                                      |
| `packet_tracer_clear_workspace`            | **Borra todo el lienzo (irreversible)**                                                       |
| `packet_tracer_export_workspace`           | Exporta a `.pkt`                                                                              |
| `packet_tracer_import_workspace`           | Carga un `.pkt` (reemplaza el lienzo)                                                         |

### `@gns3` — 35 herramientas

Proyectos, nodos, enlaces, capturas y plantillas del servidor GNS3.

`gns3_list_configured_servers`, `gns3_test_connection`, `gns3_list_projects`,
`gns3_find_project`, `gns3_get_project`, `gns3_create_project`,
`gns3_open_project`, `gns3_close_project`, `gns3_delete_project`,
`gns3_get_project_stats`, `gns3_get_server_resources`, `gns3_list_nodes`,
`gns3_get_templates`, `gns3_create_node`, `gns3_control_node_power`,
`gns3_list_node_files`, `gns3_read_node_log`, `gns3_list_links`,
`gns3_connect_nodes`, `gns3_start_link_capture`, `gns3_stop_link_capture`,
`gns3_get_link_capture`, `gns3_download_link_pcap`, `gns3_list_snapshots`,
`gns3_create_snapshot`, `gns3_restore_snapshot`, `gns3_delete_snapshot`,
`gns3_get_template`, `gns3_create_template`, `gns3_update_template`,
`gns3_delete_template`, `gns3_duplicate_template`, `gns3_export_project`,
`gns3_import_project`, `gns3_auto_layout_project`.

### `@serial` — 5 herramientas

Consola física (RS-232 / USB) con detección de fabricante.

| Herramienta            | Qué hace                                                    |
| ---------------------- | ----------------------------------------------------------- |
| `serial_list_ports`    | Enumera los puertos serie del sistema (`SerialPort.list()`) |
| `serial_detect_vendor` | Lee el banner/prompt e identifica el fabricante             |
| `serial_send_commands` | Envía comandos con la sintaxis del fabricante detectado     |
| `serial_read_console`  | Lee sin enviar nada (arranque, logs)                        |
| `serial_disconnect`    | Libera el puerto                                            |

### `@telnet` y `@ssh` — 3 herramientas cada uno

| Herramienta                                  | Qué hace                                     |
| -------------------------------------------- | -------------------------------------------- |
| `telnet_detect_vendor` / `ssh_detect_vendor` | Identifica el fabricante del equipo remoto   |
| `telnet_send_commands` / `ssh_send_commands` | Envía comandos con el motor multi-fabricante |
| `telnet_disconnect` / `ssh_disconnect`       | Cierra la sesión                             |

### `@plan` — 4 herramientas

`plan_task` (crea el plan), `plan_execute` (devuelve los pasos pendientes),
`plan_mark_step` (marca hecho/fallido) y `plan_list` (lista los planes).

### `@skills` — 5 herramientas

`skills_list`, `skills_read`, `skills_create`, `skills_delete` y
`skills_directory`.

### `@report` — 1 herramienta

`report_create_document` convierte un **Markdown completo** en un informe real
(**PDF** o **DOCX**) con el mismo motor que usa la aplicación web. Escribe el
documento entero en una sola llamada: encabezados, párrafos, listas, tablas con
barras y bloques de código se convierten en bloques del informe.

| Parámetro     | Para qué sirve                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `title`       | Título del informe (1-160 caracteres); también da nombre al archivo                                |
| `format`      | `pdf` (por defecto) o `docx`                                                                       |
| `markdown`    | Cuerpo completo del documento (máximo 200 000 caracteres)                                          |
| `returnMode`  | `auto` (por defecto), `base64` o `path`: cómo se entrega el archivo                                 |
| `outputPath`  | Ruta **relativa** dentro de la carpeta de informes; si se omite se usa el título en kebab-case      |
| `subtitle`    | Subtítulo opcional de la portada                                                                   |
| `author`      | Autor opcional                                                                                     |
| `organization`| Organización opcional                                                                              |

#### Modos de entrega

| `returnMode` | Qué devuelve                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------- |
| `base64`     | **Nada se escribe en disco**: el contenido llega como recurso binario MCP (`type: "resource"`, PDF/DOCX en base64) |
| `path`       | Escribe el archivo y devuelve un JSON con `filePath` absoluto, `format`, `mimeType` y `sizeBytes`                  |
| `auto`       | `base64` si el archivo no supera `MCP_REPORT_INLINE_MAX_BYTES`; si lo supera, `path` (lo escribe en disco)          |

> `auto` y `base64` **no devuelven texto**: la respuesta es un recurso binario.
> Los clientes MCP que no soportan `resources` debe forzar `returnMode=path`.

#### Carpeta y límites

- Los informes se guardan en `MCP_REPORTS_DIR` (`reports` dentro de `MCP_DATA_DIR`
  por defecto; con `npx`, en `~/.packet-tools/mcp/reports`).
- La escritura es **atómica** (archivo temporal + renombrado) y con `mkdir`
  recursivo, así que se pueden usar subcarpetas en `outputPath`.
- Contención estricta: se rechazan rutas absolutas, unidades de Windows y
  cualquier `..` que salga de la carpeta de informes.
- Si el nombre ya existe **no se sobrescribe**: se sufija `-1`, `-2`… (hasta 100).
- Límites: 200 000 caracteres de Markdown, 500 bloques y 50 MB de archivo final;
  los mensajes de error llegan en español con una sugerencia de qué hacer.

---

## 4. Detección de fabricante (motor multi-marca)

Es lo que permite configurar equipos reales sin saber de antemano con qué
sintaxis hablarles. Se resuelve en **tres niveles**:

1. **Declarado** — el `typeDevice` del dispositivo configurado en la BD del MCP.
   Solo es concluyente para `CISCO`, `HUAWEI`, `ARUBA`, `MIKROTIK` y `JUNOS`.
2. **Detectado por el prompt** — reglas ordenadas de más a menos específica:

   | Prompt                            | Fabricante        |
   | --------------------------------- | ----------------- |
   | `[admin@MikroTik] >`              | MikroTik RouterOS |
   | `[edit interfaces]`, `user@host>` | Juniper JunOS     |
   | `<R1>`, `[R1-GigabitEthernet0/0]` | Huawei VRP        |
   | `(host) (config) #`               | ArubaOS           |
   | `R1(config)#`                     | Cisco IOS         |

3. **Conservador** — sin datos concluyentes. Reconoce prompts y paginadores
   genéricos, pero **no inventa transiciones de modo**: es preferible no tocar la
   consola que teclear un comando que no existe.

El perfil decide qué preámbulo se envía (por ejemplo `terminal length 0` en Cisco
para que un `show run` no se quede en `--More--`), cómo se detecta un sub-modo y
qué comando sale de él (`exit` en Cisco, `quit` en Huawei, `..` en MikroTik).

**Nunca se envían comandos que cerrarían la consola** (`exit`, `quit`, `logout`,
`disconnect`, `close`): se descartan y se avisa en la respuesta.

---

## 5. `@plan` y `@execute`

`@plan` y `@execute`Se implementan como herramientas
que el modelo invoca cuando el usuario escribe esa mención en el chat.

### Flujo

```
Usuario:  @plan crea una topología con 2 routers y 3 PCs con OSPF
   │
   ├─ El modelo llama a plan_task(objective, steps, openQuestions, risks)
   │     └─ escribe plans/plan-2026-01-15T10-30-00-topologia-2-routers.md
   │        y lo devuelve para que el usuario lo revise
   │
Usuario:  @execute
   │
   ├─ El modelo llama a plan_execute()          → pasos PENDIENTES
   ├─ ejecuta cada paso llamando a la herramienta correspondiente
   └─ tras cada paso: plan_mark_step(step, success)
```

### Ejemplo de plan generado

```markdown
# Plan: crea una topología con 2 routers y 3 PCs con OSPF

- **Archivo**: `plan-2026-01-15T10-30-00-topologia-2-routers.md`
- **Pasos**: 8

## Riesgos detectados

> Estas acciones son destructivas o ambiguas. Confírmalas con el usuario.

- ⚠️ Se vaciará el lienzo actual con packet_tracer_clear_workspace

## Pasos

- [ ] 1. packet_tracer_clear_workspace()
- [ ] 2. packet_tracer_add_device(name="R1", model="2911", x=100, y=100)
- [ ] 3. packet_tracer_add_device(name="R2", model="2911", x=400, y=100)
- [ ] 4. packet_tracer_add_link(device1Name="R1", device1Interface="GigabitEthernet0/0", ...)
- [ ] 5. packet_tracer_configure_ios_device(deviceName="R1", commands=["hostname R1", ...])
     ...
```

Tras ejecutarlo, el mismo archivo queda como registro auditable:

```markdown
- [x] 1. packet_tracer_clear_workspace()
- [x] 2. packet_tracer_add_device(...) — nota: verificado
- [!] 4. packet_tracer_add_link(...) — error: el puerto GigabitEthernet0/1 ya está en uso
```

**Ante un fallo, el plan se detiene**: `plan_execute` devuelve los pasos fallidos
con su error y avisa de que hay que preguntar al usuario si reintentar, saltar o
abortar. No hay reintentos en bucle.

Los planes se pueden **editar a mano** antes de ejecutarlos: el parser lee el
checklist, así que añadir, quitar o reordenar pasos funciona mientras se respete
el formato `- [ ] <número>. <acción>`.

---

## 6. Skills del usuario

Instrucciones propias (convenciones de nombres, políticas de seguridad,
procedimientos) que el modelo debe respetar, sin tocar el código del MCP.

### Dónde se ponen

`packages/mcp/skills/*.md` — hay un ejemplo en
[ejemplo-convencion-nombres.md](./skills/ejemplo-convencion-nombres.md).
El agente también puede crearlas desde el chat con `skills_create`.

### Formato

```markdown
---
title: Convención de nombres
description: Cómo nombrar los dispositivos de la red
slug: convencion-nombres
---

# Convención de nombres

- Routers: R<n>
- Switches: SW<n>
```

El frontmatter es **opcional**: sin él, el título se toma del primer encabezado
`# ` y el slug del nombre del archivo.

### Cómo llegan al modelo: dos mecanismos a la vez

| Mecanismo                               | Ventaja                                                                                    | Limitación                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| **`resources`** MCP (`skill://<slug>`)  | Nativo del protocolo; el cliente puede listarlos y leerlos sin gastar una tool             | **No todos los clientes lo implementan** (LM Studio y clientes ligeros, por ejemplo) |
| **Tools** `skills_list` / `skills_read` | Funciona en **cualquier** cliente: las tools son la parte del protocolo que todos soportan | Consume una llamada a herramienta                                                    |

Se implementan **las dos** porque el objetivo es no depender de que el cliente
soporte `resources`. Ambas leen del mismo sitio, así que nunca se contradicen.

Las skills se leen **en cada llamada** (no al arrancar), así que una skill nueva
aparece sin reiniciar el servidor MCP — y sin obligar a reiniciar el cliente de IA.

> Nota sobre `skills-lock.json`: el del repositorio es el manifiesto de las skills
> de **los agentes de desarrollo** (`ai-sdk`, `impeccable`...), no de las de este
> servidor. Son cosas distintas y por eso el MCP no lo reutiliza.

---

## 7. Conexión remota por HTTP (`/mcp` y `/sse`)

Además de **stdio**, el servidor puede hablar **MCP por HTTP** en un servidor
`node:http` propio. Es lo que permite usarlo desde clientes que no lanzan
procesos locales, como **Gemini Apps** (Gemini Desktop), que exigen una **URL
pública HTTPS**.

### Modos de transporte

Se eligen con la variable `MCP_TRANSPORT` o con flags de línea de comandos; **los
flags mandan sobre la variable**:

| Modo    | Qué levanta                                                     |
| ------- | --------------------------------------------------------------- |
| `stdio` | Sólo stdio (el comportamiento de siempre; es el **default**)    |
| `http`  | Sólo el servidor HTTP (`/mcp`, `/health` y `/sse` si se activa) |
| `both`  | Los dos a la vez: agentes locales por stdio + clientes web      |

Con variables de entorno:

```powershell
# Windows PowerShell — modo http
$env:MCP_TRANSPORT="http"; npx -y --package=@packet-tools-ai/mcp packet-tools-mcp

# Windows PowerShell — modo both
$env:MCP_TRANSPORT="both"; npx -y --package=@packet-tools-ai/mcp packet-tools-mcp
```

```bash
# Linux / macOS / Git Bash — modo http
MCP_TRANSPORT=http npx -y --package=@packet-tools-ai/mcp packet-tools-mcp

# Linux / macOS / Git Bash — modo both
MCP_TRANSPORT=both npx -y --package=@packet-tools-ai/mcp packet-tools-mcp
```

Con flags (útiles si ya tienes el binario en el `PATH`):

```bash
packet-tools-mcp --transport=both --http-port=7533
packet-tools-mcp --domains packet_tracer,gns3,labs
packet-tools-mcp --full
```

`--full` activa el modo completo (equivalente a `MCP_MODE=full`/`native`);
`--compact` sigue aceptado pero es redundante porque el modo compacto es el
default. `--full`/`--compact` y `--domains` se combinan con cualquier transporte
(stdio, `/mcp` y `/sse`); los flags mandan sobre `MCP_MODE`/`MCP_DOMAINS` y, si
se repiten, gana el último. Detalle en
[§9](#9-modo-compacto-por-defecto-y-filtrado-de-dominios).

El servidor HTTP escucha en `http://127.0.0.1:7533` por defecto
(`MCP_HTTP_HOST` y `MCP_HTTP_PORT`); el modo `stdio` no abre ningún puerto. El
CORS está abierto por defecto y es configurable con `MCP_HTTP_CORS_ORIGIN`.

### Endpoints

| Endpoint    | Método   | Para qué sirve                                                                                                                    |
| ----------- | -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `/mcp`      | `POST`   | **Streamable HTTP** (protocolo MCP `2026-07-28`, con compatibilidad stateless para clientes `2025-*`): mensajes JSON-RPC           |
| `/mcp`      | `GET`    | Stream de eventos (SSE) cuando la petición lo requiere; en el modo legacy stateless responde `405`                                 |
| `/mcp`      | `DELETE` | Cierra una sesión Streamable HTTP; en el modo legacy stateless responde `405`                                                     |
| `/sse`      | `GET`    | **HTTP+SSE legacy** opcional: abre el stream de eventos (sólo con `MCP_LEGACY_SSE=true`)                                           |
| `/messages` | `POST`   | HTTP+SSE legacy: recibe los mensajes del cliente (`?sessionId=…`); sólo con `MCP_LEGACY_SSE=true`                                 |
| `/health`   | `GET`    | JSON de estado **sin autenticación**: comprueba que el servidor responde (diagnóstico de túneles)                                 |

`/mcp` es el transporte recomendado y se sirve por petición, sin sesiones en
memoria. El antiguo HTTP+SSE sigue disponible como puente temporal: actívalo
con `MCP_LEGACY_SSE=true` y retíralo cuando tus clientes ya usen `/mcp`.

### Conectarlo a Gemini Apps

1. Arranca el MCP en modo `http` o `both` y comprueba en local que responde:
   abre `http://127.0.0.1:7533/health`.
2. Abre un **túnel HTTPS** hacia el puerto local. El servidor valida la cabecera
   `Host`, así que reescribe el host hacia el local o autoriza el host público:
   - cloudflared: `cloudflared tunnel --url http://localhost:7533 --http-host-header localhost:7533`
   - ngrok: `ngrok http 7533 --host-header=rewrite`
   - alternativa: arranca el MCP con
     `MCP_HTTP_ALLOWED_HOSTS=algo.trycloudflare.com` (el host que imprima el túnel).
3. Copia la URL `https://…` que imprime el túnel.
4. En **Gemini Apps**: Ajustes → **Connected Apps** → **Add custom app**, y pega
   la URL del túnel **con el sufijo `/mcp`**:
   `https://algo.trycloudflare.com/mcp`.
5. Los requisitos los pone Google: URL pública HTTPS, cuenta **personal** (no
   corporativa), 18+, inglés y EE. UU. Su documentación recomienda revisar los
   riesgos de conectar apps antes de usarlas
   ([doc oficial](https://support.google.com/gemini/answer/17209137)); además,
   Gemini pide confirmación manual en las acciones de escritura.
6. Para forzar que Gemini use la app conectada (en lugar de buscar en la web o
   en otra herramienta), menciónala con `@` en el prompt:
   `@packet-tools lista los equipos`.
7. Si un cliente antiguo necesita `/sse`, arráncalo con `MCP_LEGACY_SSE=true`;
   para Gemini la URL recomendada sigue siendo la que termina en `/mcp`.

### Seguridad

> ⚠️ **Sin `MCP_HTTP_TOKEN` el endpoint queda abierto** a cualquiera que tenga la
> URL: podría listar e invocar las herramientas, incluidas las destructivas
> (por ejemplo, vaciar el lienzo de Packet Tracer). Úsalo con túneles
> **efímeros**: levántalos sólo mientras los necesites y ciérralos al terminar.
>
> Si quieres exigir un token, define `MCP_HTTP_TOKEN` con un valor largo. El
> cliente puede enviarlo como `Authorization: Bearer <token>` o incrustarlo en
> la URL: `https://…/mcp?token=<token>` (Gemini sólo acepta la URL, así que ahí
> se usa la variante `?token=`).
>
> El quick tunnel de cloudflared **cambia de URL en cada arranque**: si lo
> reinicias, tendrás que volver a agregar la app en Gemini.

### Sesiones

`/mcp` atiende cada petición con una instancia nueva y sin sesiones en memoria.
El puente legacy `/sse` + `/messages` mantiene sus sesiones **en memoria** del
proceso: al reiniciar el MCP, esos clientes deben reconectar.

---

## 8. Instalación en tu agente de código

El servidor se lanza **siempre igual**; lo único que cambia es dónde se declara.
La vía recomendada no requiere clonar ni compilar nada: se ejecuta directo desde
npm con `npx`.

```bash
npx -y @packet-tools-ai/mcp
# o de forma explícita, paquete + binario:
npx -y -p @packet-tools-ai/mcp packet-tools-mcp
```

`npx` descarga el paquete publicado, instala sus dependencias y deja el servidor
MCP escuchando en **stdio**. La primera ejecución tarda más (descarga); las
siguientes usan la caché de `npx`.

> 💡 **Sobre el `--package=`.** El paquete publica su binario como
> `packet-tools-mcp`, así que `npx -y @packet-tools-ai/mcp` resuelve solo. Si en
> tu cliente necesitas declarar paquete y binario por separado, usa
> `--package=@packet-tools-ai/mcp` **primero** y `packet-tools-mcp` después.
> Desde un clon sin compilar también sirve
> `npx -y --package=github:ph0Void/packet-tools-ai packet-tools-mcp`.

> ⚠️ **Compatibilidad con el plugin de Packet Tracer**
>
> La integración de Packet Tracer (el puente `packet_tracer_*`, puerto preferido
> `7532`, con respaldo automático al siguiente libre) necesita la **extensión de
> Packet Tracer v1.1.0 o superior**. Con una versión anterior el MCP arranca y el
> resto de dominios (GNS3, serial, SSH, Telnet, plan y skills) funcionan con
> normalidad, pero la extensión no se conectará al puente y
> `packet_tracer_connection_status` lo reportará como desconectado. Actualiza la
> extensión a `v1.1.0+` y apunta su endpoint MCP a la `bridge.url` real del status.

Durante el desarrollo (sin compilar) puede usarse
`npx tsx C:/.../packages/mcp/src/app.ts`.

### Claude Code / Claude Desktop

`claude_desktop_config.json` (o `.mcp.json` en la raíz del proyecto para Claude Code):

```json
{
  "mcpServers": {
    "packet-tools": {
      "command": "npx",
      "args": ["-y", "--package=@packet-tools-ai/mcp", "packet-tools-mcp"]
    }
  }
}
```

### OpenCode

`opencode.json`:

```json
{
  "mcp": {
    "packet-tools": {
      "type": "local",
      "command": ["npx", "-y", "--package=@packet-tools-ai/mcp", "packet-tools-mcp"],
      "enabled": true
    }
  }
}
```

### Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.packet-tools]
command = "npx"
args = ["-y", "--package=@packet-tools-ai/mcp", "packet-tools-mcp"]
```

### GitHub Copilot (VS Code)

`.vscode/mcp.json`:

```json
{
  "servers": {
    "packet-tools": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "--package=@packet-tools-ai/mcp", "packet-tools-mcp"]
    }
  }
}
```

### Cursor / Windsurf / otros clientes MCP

Mismo bloque `command` + `args`, en el archivo `mcp.json` del cliente:

```json
{
  "mcpServers": {
    "packet-tools": {
      "command": "npx",
      "args": ["-y", "--package=@packet-tools-ai/mcp", "packet-tools-mcp"]
    }
  }
}
```

### LM Studio

`mcp.json` en la carpeta de LM Studio (usa la variante con `command` + `args`):

```json
{
  "mcpServers": {
    "packet-tools": {
      "command": "npx",
      "args": ["-y", "--package=@packet-tools-ai/mcp", "packet-tools-mcp"]
    }
  }
}
```

### DeepSeek / agentes que sólo aceptan un comando

Algunos agentes (DeepSeek y clientes minimalistas) piden el lanzador como una
única línea. Equivale a lo anterior:

```bash
npx -y --package=@packet-tools-ai/mcp packet-tools-mcp
```

### Variables de entorno opcionales

Se pueden añadir a cualquier configuración de las anteriores. Todas tienen un
valor por defecto razonable; las de `MCP_CONTAINERLAB_*` son sólo respaldo del
perfil guardado con `connections_save`:

| Variable              | Para qué sirve                                                       | Default                   |
| --------------------- | -------------------------------------------------------------------- | ------------------------- |
| `MCP_BRIDGE_PORT`     | Puerto **preferido** del puente PT; si está ocupado toma el siguiente libre (rango acotado, sin el puerto HTTP activo); URL real en `bridge.url` | `7532` |
| `MCP_BRIDGE_ENABLED`  | `false` deja el MCP sin puente (sólo GNS3/serial/SSH/Telnet)          | `true`                    |
| `MCP_DATA_DIR`        | Carpeta de la BD, skills, planes e informes                           | `~/.packet-tools/mcp`     |
| `DATABASE_URL_MCP`    | Ruta del SQLite del MCP (relativa a `MCP_DATA_DIR`)                   | `file:.packet_tools_mcp.db` |
| `MCP_GNS3_URL`        | URL por defecto del API de GNS3 cuando no hay una configurada         | vacío                     |
| `MCP_CONTAINERLAB_ENABLED` | Activa el dominio `containerlab_*`                              | `true`                    |
| `MCP_CONTAINERLAB_BIN` | Respaldo del binario del CLI; el perfil (`containerlabBin`) manda     | `containerlab`            |
| `MCP_CONTAINERLAB_DOCKER_BIN` | Respaldo del binario de Docker; el perfil (`dockerBin`) manda  | `docker`                  |
| `MCP_CONTAINERLAB_MODE` | Respaldo del modo cuando el perfil no define `containerlabMode`: `auto` (WSL2 en Windows, local en el resto), `local` o `wsl` | `auto` |
| `MCP_CONTAINERLAB_WSL_DISTRO` | Respaldo de la distribución WSL2; el perfil (`wslDistro`) manda; debe incluir `containerlab` y Docker (vacío = la que los tenga; `docker-desktop` se ignora) | vacío |
| `MCP_CONTAINERLAB_LABS_DIR` | Respaldo de la carpeta de topologías `*.clab.yml` (relativa a `MCP_DATA_DIR`); el perfil (`labsRoot`) manda | `labs` |
| `MCP_CONTAINERLAB_TIMEOUT_MS` | Tiempo máximo de los comandos del CLI (1000-600000)            | `120000`                  |
| `MCP_CONTAINERLAB_DEPLOY_TIMEOUT_MS` | Tiempo máximo de `deploy`/`destroy`/`save` (10000-3600000) | `900000`             |
| `PT_EXTENSION_SECRET` | Secreto compartido con la extensión (vacío = identidad por user-agent)| vacío                     |
| `MCP_DEBUG`           | Logs de depuración por **stderr**                                     | `false`                   |
| `MCP_TRANSPORT`       | Transporte(s) del servidor: `stdio`, `http` o `both`                  | `stdio`                   |
| `MCP_HTTP_HOST`       | Interfaz donde escucha el servidor HTTP                               | `127.0.0.1`               |
| `MCP_HTTP_PORT`       | Puerto del servidor HTTP (`/mcp`, `/sse`, `/health`)                  | `7533`                    |
| `MCP_HTTP_TOKEN`      | Token estático opcional (`Authorization: Bearer` o `?token=`); vacío = abierto | vacío             |
| `MCP_HTTP_CORS_ORIGIN` | Origen(es) permitido(s) por CORS, separados por comas; se exige coincidencia exacta de esquema, host y puerto | `*` |
| `MCP_HTTP_ALLOWED_HOSTS` | Hosts extra permitidos en la cabecera `Host`, separados por comas (túneles y proxies); IPv6 entre corchetes (`[::1]`) | vacío |
| `MCP_LEGACY_SSE`      | Activa el puente temporal HTTP+SSE (`/sse` y `/messages`)            | `false`                   |
| `MCP_REPORTS_DIR`     | Carpeta de los informes PDF/DOCX (relativa a `MCP_DATA_DIR`)          | `reports`                 |
| `MCP_REPORT_INLINE_MAX_BYTES` | Tope del informe que se devuelve en base64 en `returnMode=auto` | `5242880` (5 MB)    |
| `MCP_MODE`            | Exposición de tools: `compact` (4 meta-tools, default), `full`/`native` (178); valor inválido avisa y cae a `compact` | `compact` |
| `MCP_DOMAINS`         | Filtro separado por comas/espacios de prefijos o ids de dominio; un nombre desconocido falla al arrancar | vacío (todos) |
| `MCP_OUTPUT_TRUNCATE_CHARS` | Umbral de caracteres para truncar salidas no binarias y guardar un artefacto | `8000` |
| `MCP_OUTPUT_HEAD_CHARS` | Caracteres del inicio devueltos con la salida truncada | `3000` |
| `MCP_OUTPUT_TAIL_CHARS` | Caracteres del final devueltos con la salida truncada | `1500` |
| `MCP_MAX_OUTPUT_CHARS`| Tope duro de caracteres del artefacto almacenado (y máximo legible con `read_output`) | `20000` |

> **Datos del MCP:** cuando se ejecuta con `npx` (caché inmutable), la base
> SQLite, las skills, los planes y los informes se guardan en
> `~/.packet-tools/mcp`, así que sobreviven a limpiezas de la caché de npm. Al
> ejecutar desde un clon se guardan dentro de `packages/mcp`.

> **Documentos sin servidor web:** `report_create_document` genera PDF y DOCX sin
> que la aplicación web esté instalada ni corriendo. El MCP incluye su propia copia
> del motor (Markdown → bloques → PDF/DOCX) y declara sus propias librerías de
> documentos (`pdfkit`, `docx` y `@resvg/resvg-js`), que `npx` instala con el
> paquete. No depende de ningún paquete publicado de Packet Tools para generar
> documentos.

> **Compatibilidad de `resources`:** si un cliente no soporta `resources` MCP (es
> el caso de los más ligeros, como LM Studio), las skills siguen siendo accesibles
> por las tools `skills_list` y `skills_read`. No se pierde funcionalidad.

---

## 9. Modo compacto (por defecto) y filtrado de dominios

El modo **compacto es el default**: sin env ni flags, `tools/list` expone solo 4
meta-tools (un payload de ~900 tokens frente a ~33k del modo completo) y el modelo
descarga los esquemas y ejecuta bajo demanda. Para exponer las 177 herramientas de
dominio más `read_output` (178 en total), usa `--full` o `MCP_MODE=full`/`native`
(`--compact` y `MCP_MODE=compact` siguen aceptados). Los flags mandan sobre el
entorno y, si se repiten, gana el último; un `MCP_MODE` desconocido avisa por
stderr y cae a `compact`. Al arrancar, el log por defecto termina en `(compact
mode: 4 meta-tools exposed)`; en modo `full` se omite ese sufijo. Las
`instructions` son estáticas y explican el flujo de los meta-tools.

| Meta-tool | Para qué sirve |
| --------- | -------------- |
| `list_tools({ domain?, query? })` | Sin argumentos, índice de dominios con sus recuentos; con `domain`/`query`, lista compacta de una línea por herramienta. |
| `get_tool_schema({ name?, names? })` | Un nombre devuelve su esquema; `names` admite hasta 5 y devuelve un mapa `nombre => esquema`. |
| `execute_tool({ name, args? })` | Valida los argumentos con el esquema zod y usa el mismo pipeline de ejecución, errores y salidas que la tool directa. |
| `read_output({ id, startLine?, lineCount?, startChar?, grep?, regex?, caseSensitive? })` | Lee los artefactos de salida; `startChar` desplaza el inicio dentro de la primera línea seleccionada (ver [§10](#10-truncado-de-salidas-artefactos-y-read_output)). |

Ejemplo de cliente con el modo compacto por defecto y el filtro de dominios:

```json
{
  "mcpServers": {
    "packet-tools": {
      "command": "npx",
      "args": ["-y", "--package=@packet-tools-ai/mcp", "packet-tools-mcp", "--domains", "packet_tracer,gns3,labs"]
    }
  }
}
```

Para exponer todas las tools, añade `--full` a `args` (o define `MCP_MODE=full` /
`MCP_MODE=native` en el entorno del cliente):

```json
{
  "mcpServers": {
    "packet-tools-full": {
      "command": "npx",
      "args": ["-y", "--package=@packet-tools-ai/mcp", "packet-tools-mcp", "--full"]
    }
  }
}
```

Equivalente por entorno para el filtro: `MCP_DOMAINS="packet_tracer,gns3,labs"`.
Un flujo típico encadenado es `list_tools({ domain: "gns3", query: "snapshot" })`
→ `get_tool_schema({ names: [...] })` → `execute_tool({ name, args })`.

El **filtro de dominios** (`--domains <csv>` o `MCP_DOMAINS`, separado por comas o
espacios) acepta los prefijos `packet_tracer`, `gns3`, `labs`, `containerlab`,
`serial`, `telnet`, `ssh`, `plan`, `report`, `skills`, `connections` (o los ids de
los módulos). Funciona en ambos modos y en stdio y HTTP (`/mcp`, `/sse`); un
nombre desconocido hace que el servidor falle al arrancar. Los recuentos por
dominio son: packet_tracer 45, gns3 35, labs 39, containerlab 28, serial 5,
telnet 3, ssh 3, plan 4, report 1, skills 5 y connections 9 (177 en total).

## 10. Truncado de salidas, artefactos y `read_output`

Las salidas **no binarias** que superan `MCP_OUTPUT_TRUNCATE_CHARS` (8000 por
defecto) se guardan en `os.tmpdir()/packet-tools-mcp/<id>.log` hasta
`MCP_MAX_OUTPUT_CHARS` caracteres (completas cuando no superan ese tope) y el
modelo recibe una cabecera con el total de caracteres y líneas, el id y la ruta
del artefacto, un fragmento inicial de `MCP_OUTPUT_HEAD_CHARS` (3000) y final de
`MCP_OUTPUT_TAIL_CHARS` (1500), e instrucciones para seguir leyendo con
`read_output`. El directorio se crea con permisos `0700` y los archivos `0600`
(POSIX), se conservan 24 h como máximo y hasta 50 archivos, y el id se valida
estrictamente contra path traversal. Al apagar con SIGINT/SIGTERM se limpian los
artefactos propios del proceso. `MCP_MAX_OUTPUT_CHARS` (20000) es el tope duro
del contenido **almacenado** en el artefacto y, por tanto, del máximo legible
con `read_output`.

`read_output({ id, startLine?, lineCount?, startChar?, grep?, regex?, caseSensitive? })`
está disponible en **ambos modos**: devuelve salida acotada y paginada, numerada
según las líneas originales; `grep` es literal y `regex` permite expresiones
regulares (con `caseSensitive` opcional). `startChar` es un desplazamiento en
caracteres (base 0) dentro de la primera línea seleccionada (0 por defecto), lo
que permite leer por completo artefactos de una sola línea muy largos (JSON
compacto); el aviso de continuación incluye `startChar` al seguir dentro de una
línea. Los resultados binarios (recursos PDF/DOCX de `report_create_document`)
no se truncan y conservan su contenido de recurso. Los recortes previos que había
en `commandEngine`, `containerlab` y `labs` se eliminaron: el middleware es el
único que trunca.

## 11. Determinismo y prompt caching

Para que clientes y proveedores puedan reutilizar el caché de prompt,
`tools/list` se emite en **orden alfabético por nombre** y las claves de los JSON
Schema se ordenan recursivamente. Los esquemas calculados se reutilizan entre
stdio y las instancias HTTP que se crean por petición. Las descripciones y
`instructions` son **estáticas** (ya no interpolan el puerto del bridge) y se
corrigieron los nombres obsoletos a `plan_execute`, `skills_list` y `skills_read`.
La salida JSON es compacta (sin indentación) para gastar menos tokens. El modo
compacto reduce además el payload de `tools/list` a 4 entradas.

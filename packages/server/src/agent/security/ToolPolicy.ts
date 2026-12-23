export type ToolAccess = "readonly" | "mutating" | "internal";

export type ToolKind =
  | "cli"
  | "topology"
  | "knowledge"
  | "simulation"
  | "mcp"
  | "internal";

export interface ToolPolicyEntry {
  access: ToolAccess;
  kind: ToolKind;
  label: string;

  commandsField?: "command" | "commands";

  autoApprove?: boolean;

  /**
   * Riesgo declarado de la tool. `dangerous` exige aprobación interactiva aunque no haya
   * comandos que clasificar (borrados internos) y nunca se auto-aprueba en modo autónomo.
   */
  risk?: "config" | "dangerous";
}

export const TOOL_POLICIES: Record<string, ToolPolicyEntry> = {

  listDeviceProviders: {
    access: "readonly",
    kind: "knowledge",
    label: "Listar dispositivos",
  },
  search_knowledge_base: {
    access: "readonly",
    kind: "knowledge",
    label: "Buscar en base de conocimiento",
  },
  search_web_tool: {
    access: "readonly",
    kind: "knowledge",
    label: "Buscar en internet",
  },
  fetch_web_page_tool: {
    access: "readonly",
    kind: "knowledge",
    label: "Leer página web",
  },

  listCronJobs: {
    access: "readonly",
    kind: "internal",
    label: "Listar tareas programadas",
  },
  listDeviceProvidersAdmin: {
    access: "readonly",
    kind: "internal",
    label: "Listar conexiones",
  },
  getSystemMetrics: {
    access: "readonly",
    kind: "internal",
    label: "Consultar métricas del sistema",
  },
  findDeviceByName: {
    access: "readonly",
    kind: "knowledge",
    label: "Buscar dispositivo por nombre",
  },
  listSkills: {
    access: "readonly",
    kind: "internal",
    label: "Listar skills",
  },

  read_skill: {
    access: "readonly",
    kind: "internal",
    label: "Cargar una skill",
  },

  load_tools: {
    access: "readonly",
    kind: "internal",
    label: "Cargar herramientas bajo demanda",
  },

  write_todos: {
    access: "readonly",
    kind: "internal",
    label: "Planificar los pasos del turno",
  },

  propose_options: {
    access: "readonly",
    kind: "internal",
    label: "Presentar opciones del plan",
  },

  task: {
    access: "readonly",
    kind: "internal",
    label: "Delegar a un especialista",
  },

  createCronJob: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Crear tarea programada",
  },
  updateCronJob: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Actualizar tarea programada",
  },
  toggleCronJob: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Activar/desactivar tarea programada",
  },
  deleteCronJob: {
    access: "mutating",
    kind: "internal",
    risk: "dangerous",
    label: "Eliminar tarea programada",
  },
  createDeviceProvider: {
    access: "mutating",
    kind: "internal",
    label: "Crear conexión",
  },
  updateDeviceProvider: {
    access: "mutating",
    kind: "internal",
    label: "Actualizar conexión",
  },
  deleteDeviceProvider: {
    access: "mutating",
    kind: "internal",
    risk: "dangerous",
    label: "Eliminar conexión",
  },
  testDeviceProviderConnection: {
    access: "readonly",
    kind: "internal",
    label: "Probar conexión",
  },
  updateGlobalSystemPrompt: {
    access: "mutating",
    kind: "internal",
    label: "Actualizar prompt global del sistema",
  },

  setAgentLogsEnabled: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Activar/desactivar traza del agente",
  },

  createSkill: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Crear skill",
  },
  updateSkill: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Actualizar skill",
  },
  deleteSkill: {
    access: "mutating",
    kind: "internal",
    risk: "dangerous",
    label: "Eliminar skill",
  },
  createKnowledgeDocument: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Crear documento de conocimiento",
  },

  listMcpServers: {
    access: "readonly",
    kind: "internal",
    label: "Listar servidores MCP",
  },
  createMcpServer: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Registrar servidor MCP",
  },
  updateMcpServer: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Actualizar servidor MCP",
  },
  deleteMcpServer: {
    access: "mutating",
    kind: "internal",
    risk: "dangerous",
    label: "Eliminar servidor MCP",
  },
  testMcpServer: {
    access: "readonly",
    kind: "internal",
    label: "Probar servidor MCP",
  },
  syncMcpServer: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Sincronizar herramientas MCP",
  },
  listModelProviders: {
    access: "readonly",
    kind: "internal",
    label: "Listar proveedores de modelos",
  },
  createModelProvider: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Agregar modelo",
  },
  updateModelProvider: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Actualizar modelo",
  },
  deleteModelProvider: {
    access: "mutating",
    kind: "internal",
    risk: "dangerous",
    label: "Eliminar modelo",
  },

  getNetwork: {
    access: "readonly",
    kind: "simulation",
    label: "Consultar topología",
  },
  getDeviceInfo: {
    access: "readonly",
    kind: "simulation",
    label: "Consultar dispositivo",
  },
  getDeviceApi: {
    access: "readonly",
    kind: "simulation",
    label: "Consultar API del dispositivo",
  },
  getIotState: {
    access: "readonly",
    kind: "simulation",
    label: "Consultar estado IoT",
  },
  getCloudInfo: {
    access: "readonly",
    kind: "simulation",
    label: "Consultar información de Cloud-PT",
  },
  mcuProject: {
    access: "mutating",
    kind: "simulation",
    label: "Proyecto MCU/IoT",
  },
  configureCloudConnection: {
    access: "mutating",
    kind: "topology",
    label: "Configurar conexión Cloud-PT",
  },
  getSimulationStatus: {
    access: "readonly",
    kind: "simulation",
    label: "Estado de simulación",
  },
  getPduResults: {
    access: "readonly",
    kind: "simulation",
    label: "Resultados de PDU",
  },
  getCommandLog: {
    access: "readonly",
    kind: "simulation",
    label: "Historial de comandos",
  },

  pingTopology: {
    access: "readonly",
    kind: "simulation",
    label: "Ping de topología",
  },
  reachMatrix: {
    access: "readonly",
    kind: "simulation",
    label: "Matriz de alcance",
  },
  runDeviceCommand: {
    access: "readonly",
    kind: "topology",
    label: "Comandos de solo lectura",
    commandsField: "command",
  },
  validateTopology: {
    access: "readonly",
    kind: "topology",
    label: "Validar topología",
  },
  listDeviceModels: {
    access: "readonly",
    kind: "topology",
    label: "Listar modelos de dispositivo",
  },
  listDeviceModules: {
    access: "readonly",
    kind: "topology",
    label: "Listar módulos del dispositivo",
  },
  subnetCalc: {
    access: "readonly",
    kind: "topology",
    label: "Calcular subredes",
  },
  getDeviceConfig: {
    access: "readonly",
    kind: "topology",
    label: "Leer configuración del dispositivo",
  },
  generateNetworkReport: {
    access: "readonly",
    kind: "topology",
    label: "Generar informe de red",
  },
  report_create_document: {
    access: "mutating",
    kind: "internal",
    autoApprove: true,
    label: "Crear informe descargable",
  },
  qaTopologySuite: {
    access: "readonly",
    kind: "topology",
    label: "Batería de comprobaciones QA",
  },

  readDeviceConsole: {
    access: "readonly",
    kind: "topology",
    label: "Leer consola del dispositivo",
  },
  getRoutingTable: {
    access: "readonly",
    kind: "topology",
    label: "Consultar tabla de rutas",
  },
  getVlanConfiguration: {
    access: "readonly",
    kind: "topology",
    label: "Consultar configuración de VLANs",
  },
  getDeviceMetrics: {
    access: "readonly",
    kind: "topology",
    label: "Métricas del dispositivo",
  },
  validateSecurityConfig: {
    access: "readonly",
    kind: "topology",
    label: "Validar configuración de seguridad",
  },
  listGns3Nodes: {
    access: "readonly",
    kind: "simulation",
    label: "Listar nodos GNS3",
  },
  listGns3Links: {
    access: "readonly",
    kind: "simulation",
    label: "Listar enlaces GNS3",
  },
  listGns3Projects: {
    access: "readonly",
    kind: "simulation",
    label: "Listar proyectos GNS3",
  },
  findGns3Project: {
    access: "readonly",
    kind: "simulation",
    label: "Buscar proyecto GNS3",
  },
  getGns3Project: {
    access: "readonly",
    kind: "simulation",
    label: "Consultar proyecto GNS3",
  },
  getGns3Templates: {
    access: "readonly",
    kind: "simulation",
    label: "Plantillas GNS3",
  },
  testGns3Connectivity: {
    access: "readonly",
    kind: "simulation",
    label: "Diagnóstico de conectividad GNS3",
  },
  listGns3Snapshots: {
    access: "readonly",
    kind: "simulation",
    label: "Listar snapshots GNS3",
  },
  getGns3ProjectStats: {
    access: "readonly",
    kind: "simulation",
    label: "Estadísticas de proyecto GNS3",
  },
  listGns3NodeFiles: {
    access: "readonly",
    kind: "simulation",
    label: "Archivos de nodo GNS3",
  },
  readGns3NodeLog: {
    access: "readonly",
    kind: "simulation",
    label: "Leer log de nodo GNS3",
  },
  getGns3ServerResources: {
    access: "readonly",
    kind: "simulation",
    label: "Recursos del servidor GNS3",
  },

  getGns3Template: {
    access: "readonly",
    kind: "simulation",
    label: "Consultar plantilla GNS3",
  },
  getGns3LinkCapture: {
    access: "readonly",
    kind: "simulation",
    label: "Estado de captura de enlace",
  },
  downloadGns3LinkPcap: {
    access: "readonly",
    kind: "simulation",
    label: "Descargar pcap GNS3",
  },
  exportGns3Project: {
    access: "readonly",
    kind: "simulation",
    label: "Exportar proyecto GNS3",
  },

  lab_connections_list: {
    access: "readonly",
    kind: "simulation",
    label: "Listar conexiones de laboratorio",
  },
  lab_health: {
    access: "readonly",
    kind: "simulation",
    label: "Diagnóstico de servidor de laboratorio",
  },
  lab_list: {
    access: "readonly",
    kind: "simulation",
    label: "Listar laboratorios EVE-NG/PNetLab",
  },
  lab_nodes_list: {
    access: "readonly",
    kind: "simulation",
    label: "Listar nodos del laboratorio",
  },
  lab_node_start: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Encender nodo del laboratorio",
  },
  lab_node_stop: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Apagar nodo del laboratorio",
  },
  lab_node_restart: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Reiniciar nodo del laboratorio",
  },
  lab_deploy: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Crear laboratorio EVE-NG/PNetLab",
  },
  lab_destroy: {
    access: "mutating",
    kind: "simulation",
    risk: "dangerous",
    label: "Eliminar laboratorio EVE-NG/PNetLab",
  },
  lab_console: {
    access: "readonly",
    kind: "simulation",
    label: "Abrir consola de nodo del laboratorio",
  },
  lab_console_commands: {
    access: "mutating",
    kind: "simulation",
    commandsField: "commands",
    label: "Comandos en consola de laboratorio",
  },
  lab_node_config_get: {
    access: "readonly",
    kind: "simulation",
    label: "Leer configuración de arranque del nodo",
  },
  lab_node_config_push: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Guardar configuración de arranque del nodo",
  },
  lab_node_config_export: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Exportar configuración en ejecución del nodo",
  },
  lab_node_wipe: {
    access: "mutating",
    kind: "simulation",
    risk: "dangerous",
    label: "Wipe de nodo de laboratorio",
  },
  lab_snapshots_list: {
    access: "readonly",
    kind: "simulation",
    label: "Listar snapshots del laboratorio",
  },
  lab_snapshot_create: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Crear snapshot de laboratorio",
  },
  lab_snapshot_restore: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Restaurar snapshot de laboratorio",
  },
  lab_snapshot_clone: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Clonar snapshot como plantilla",
  },
  lab_snapshot_delete: {
    access: "mutating",
    kind: "simulation",
    risk: "dangerous",
    label: "Eliminar snapshot de laboratorio",
  },
  lab_boot_configs_list: {
    access: "readonly",
    kind: "simulation",
    label: "Listar configuraciones de arranque",
  },
  lab_boot_config_select: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Seleccionar configuración de arranque",
  },
  lab_images_list: {
    access: "readonly",
    kind: "simulation",
    label: "Listar imágenes del laboratorio",
  },
  lab_template_options: {
    access: "readonly",
    kind: "simulation",
    label: "Opciones de plantilla de laboratorio",
  },
  lab_running_list: {
    access: "readonly",
    kind: "simulation",
    label: "Listar laboratorios en ejecución",
  },
  lab_node_add: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Añadir nodo al laboratorio",
  },
  lab_node_delete: {
    access: "mutating",
    kind: "simulation",
    risk: "dangerous",
    label: "Eliminar nodo del laboratorio",
  },
  lab_link_connect: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Conectar nodos del laboratorio",
  },
  lab_link_disconnect: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Desconectar enlace del laboratorio",
  },
  lab_folder_create: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Crear carpeta de laboratorio",
  },
  lab_folder_delete: {
    access: "mutating",
    kind: "simulation",
    risk: "dangerous",
    label: "Eliminar carpeta de laboratorio",
  },
  lab_clone: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Clonar laboratorio",
  },
  lab_move: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Mover laboratorio",
  },
  lab_rename: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Renombrar laboratorio",
  },
  lab_backup_download: {
    access: "readonly",
    kind: "simulation",
    label: "Descargar copia del laboratorio",
  },
  lab_backup_upload: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Importar copia del laboratorio",
  },
  lab_stop: {
    access: "mutating",
    kind: "simulation",
    risk: "dangerous",
    label: "Parar laboratorio en ejecución",
  },
  lab_console_send: {
    access: "mutating",
    kind: "simulation",
    commandsField: "commands",
    risk: "config",
    label: "Comandos en consola Guacamole",
  },
  lab_console_read: {
    access: "mutating",
    kind: "simulation",
    commandsField: "commands",
    risk: "config",
    label: "Capturar consola del laboratorio",
  },

  clab_capabilities: {
    access: "readonly",
    kind: "simulation",
    label: "Diagnóstico de Containerlab",
  },
  clab_list: {
    access: "readonly",
    kind: "simulation",
    label: "Listar laboratorios Containerlab",
  },
  clab_get: {
    access: "readonly",
    kind: "simulation",
    label: "Consultar laboratorio Containerlab",
  },
  clab_get_topology: {
    access: "readonly",
    kind: "simulation",
    label: "Leer topología Containerlab",
  },
  clab_validate: {
    access: "readonly",
    kind: "simulation",
    label: "Validar YAML de Containerlab",
  },
  clab_templates: {
    access: "readonly",
    kind: "simulation",
    label: "Plantillas y kinds de Containerlab",
  },
  clab_generate_topology: {
    access: "readonly",
    kind: "simulation",
    label: "Generar topología Containerlab",
  },
  clab_layout: {
    access: "readonly",
    kind: "simulation",
    label: "Auto-layout de Containerlab",
  },
  clab_design_topology: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Diseñar esquema Containerlab",
  },
  clab_edit_topology: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Editar esquema Containerlab",
  },
  clab_save_topology: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Guardar topología Containerlab",
  },
  clab_deploy: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Desplegar laboratorio Containerlab",
  },
  clab_destroy: {
    access: "mutating",
    kind: "simulation",
    risk: "dangerous",
    label: "Destruir laboratorio Containerlab",
  },
  clab_start: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Arrancar laboratorio Containerlab",
  },
  clab_stop: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Parar laboratorio Containerlab",
  },
  clab_restart: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Reiniciar laboratorio Containerlab",
  },
  clab_node_action: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Acción sobre nodo Containerlab",
  },
  clab_node_logs: {
    access: "readonly",
    kind: "simulation",
    label: "Logs de nodo Containerlab",
  },
  clab_exec: {
    access: "mutating",
    kind: "simulation",
    risk: "dangerous",
    label: "Comando dentro de nodo Containerlab",
  },
  clab_save_config: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Guardar configuración de Containerlab",
  },
  clab_impairment_set: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Aplicar netem en Containerlab",
  },
  clab_impairment_show: {
    access: "readonly",
    kind: "simulation",
    label: "Consultar netem de Containerlab",
  },
  clab_impairment_reset: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Restablecer netem de Containerlab",
  },
  clab_link_state: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Cambiar estado de enlace Containerlab",
  },
  clab_inventory_sync: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Sincronizar inventario Containerlab",
  },
  clab_generate_clos: {
    access: "mutating",
    kind: "simulation",
    autoApprove: true,
    label: "Generar fabric CLOS Containerlab",
  },
  clab_node_config_get: {
    access: "readonly",
    kind: "simulation",
    label: "Leer configuración del nodo Containerlab",
  },
  clab_apply_config: {
    access: "mutating",
    kind: "simulation",
    commandsField: "commands",
    risk: "dangerous",
    label: "Aplicar configuración al nodo Containerlab",
  },
  clab_set_startup_config: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Escribir startup-config del nodo Containerlab",
  },
  clab_wait_ready: {
    access: "readonly",
    kind: "simulation",
    label: "Esperar nodos listos de Containerlab",
  },
  clab_ping: {
    access: "readonly",
    kind: "simulation",
    label: "Ping desde nodo Containerlab",
  },
  clab_list_images: {
    access: "readonly",
    kind: "simulation",
    label: "Listar imágenes de Containerlab",
  },
  clab_pull_image: {
    access: "mutating",
    kind: "simulation",
    risk: "config",
    label: "Descargar imagen de Containerlab",
  },
  clab_node_interfaces: {
    access: "readonly",
    kind: "simulation",
    label: "Interfaces de nodo Containerlab",
  },

  open_terminal_console: {
    access: "readonly",
    kind: "simulation",
    label: "Abrir consola",
  },
  openGns3Console: {
    access: "readonly",
    kind: "simulation",
    label: "Abrir consola GNS3",
  },

  sendPdu: {
    access: "readonly",
    kind: "simulation",
    label: "Enviar PDU",
  },

  createTopology: {
    access: "mutating",
    kind: "topology",
    label: "Crear topología",
  },
  addDevice: {
    access: "mutating",
    kind: "topology",
    label: "Agregar dispositivo",
  },
  addModule: {
    access: "mutating",
    kind: "topology",
    label: "Agregar módulo",
  },
  addLink: {
    access: "mutating",
    kind: "topology",
    label: "Agregar enlace",
  },
  removeDevice: {
    access: "mutating",
    kind: "topology",
    risk: "dangerous",
    label: "Eliminar dispositivo",
  },
  removeLink: {
    access: "mutating",
    kind: "topology",
    risk: "dangerous",
    label: "Eliminar enlace",
  },
  configurePcIp: {
    access: "mutating",
    kind: "topology",
    label: "Configurar IP de PC",
  },
  configureIosDevice: {
    access: "mutating",
    kind: "topology",
    label: "Configuración IOS",
    commandsField: "commands",
  },
  renameDevice: {
    access: "mutating",
    kind: "topology",
    label: "Renombrar dispositivo",
  },
  setPower: {
    access: "mutating",
    kind: "topology",
    label: "Encender/apagar dispositivo",
  },

  setSimulationMode: {
    access: "mutating",
    kind: "simulation",
    label: "Modo de simulación",
  },
  stepSimulation: {
    access: "mutating",
    kind: "simulation",
    label: "Avanzar simulación",
  },
  moveDevice: {
    access: "mutating",
    kind: "topology",
    label: "Mover dispositivo",
  },

  saveDeviceConfig: {
    access: "mutating",
    kind: "topology",
    label: "Guardar snapshot de configuración",
  },
  restoreDeviceConfig: {
    access: "mutating",
    kind: "topology",
    risk: "dangerous",
    label: "Restaurar snapshot de configuración",
  },
  exportTopologyFile: {
    access: "mutating",
    kind: "topology",
    label: "Exportar topología a archivo",
  },
  importTopologyFile: {
    access: "mutating",
    kind: "topology",
    risk: "dangerous",
    label: "Importar topología desde archivo",
  },
  clearWorkspace: {
    access: "mutating",
    kind: "topology",
    risk: "dangerous",
    label: "Limpiar espacio de trabajo",
  },
  simulateLinkFailure: {
    access: "mutating",
    kind: "topology",
    label: "Simular caída de enlace",
  },
  restoreLink: {
    access: "mutating",
    kind: "topology",
    label: "Restaurar enlace",
  },
  createGns3Project: {
    access: "mutating",
    kind: "topology",
    label: "Crear proyecto GNS3",
  },

  openGns3Project: {
    access: "mutating",
    kind: "topology",
    label: "Abrir proyecto GNS3",
  },
  closeGns3Project: {
    access: "mutating",
    kind: "topology",
    label: "Cerrar proyecto GNS3",
  },

  deleteGns3Project: {
    access: "mutating",
    kind: "topology",
    risk: "dangerous",
    label: "Eliminar proyecto GNS3",
  },
  createGns3Node: {
    access: "mutating",
    kind: "topology",
    label: "Crear nodo GNS3",
  },
  connectGns3Nodes: {
    access: "mutating",
    kind: "topology",
    label: "Conectar nodos GNS3",
  },
  controlGns3NodePower: {
    access: "mutating",
    kind: "topology",
    label: "Controlar energía de nodo GNS3",
  },
  sendGns3ConsoleCommands: {
    access: "mutating",
    kind: "topology",
    label: "Comandos consola GNS3",
    commandsField: "commands",
  },
  createGns3Snapshot: {
    access: "mutating",
    kind: "topology",
    label: "Crear snapshot GNS3",
  },
  restoreGns3Snapshot: {
    access: "mutating",
    kind: "topology",
    risk: "dangerous",
    label: "Restaurar snapshot GNS3",
  },
  deleteGns3Snapshot: {
    access: "mutating",
    kind: "topology",
    risk: "dangerous",
    label: "Eliminar snapshot GNS3",
  },

  createGns3Template: {
    access: "mutating",
    kind: "topology",
    label: "Crear plantilla GNS3",
  },
  updateGns3Template: {
    access: "mutating",
    kind: "topology",
    label: "Editar plantilla GNS3",
  },
  deleteGns3Template: {
    access: "mutating",
    kind: "topology",
    risk: "dangerous",
    label: "Eliminar plantilla GNS3",
  },
  duplicateGns3Template: {
    access: "mutating",
    kind: "topology",
    label: "Duplicar plantilla GNS3",
  },
  startGns3LinkCapture: {
    access: "mutating",
    kind: "topology",
    label: "Iniciar captura de enlace",
  },
  stopGns3LinkCapture: {
    access: "mutating",
    kind: "topology",
    label: "Detener captura de enlace",
  },
  importGns3Project: {
    access: "mutating",
    kind: "topology",
    label: "Importar proyecto GNS3",
  },
  autoLayoutGns3Project: {
    access: "mutating",
    kind: "topology",
    label: "Auto-layout de proyecto GNS3",
  },

  ingest_document_to_chroma: {
    access: "mutating",
    kind: "knowledge",
    label: "Ingerir documento",
  },

  read_terminal: {
    access: "readonly",
    kind: "cli",
    label: "Lectura de terminal",
  },
  wait_for_prompt: {
    access: "readonly",
    kind: "cli",
    label: "Espera de prompt",
  },
  get_terminal_status: {
    access: "readonly",
    kind: "cli",
    label: "Estado de terminal",
  },
  send_command: {
    access: "mutating",
    kind: "cli",
    label: "Comando en consola",
    commandsField: "command",
  },

  configure_device: {
    access: "mutating",
    kind: "cli",
    label: "Configurar equipo por consola",
    commandsField: "commands",
  },
  executeSshCommands: {
    access: "mutating",
    kind: "cli",
    label: "Comandos SSH",
    commandsField: "commands",
  },
  executeTelnetCommands: {
    access: "mutating",
    kind: "cli",
    label: "Comandos Telnet",
    commandsField: "commands",
  },
  sendSerialCommand: {
    access: "mutating",
    kind: "cli",
    label: "Comando serial",
    commandsField: "command",
  },

  transfer_to_cisco_packet_tracer: {
    access: "internal",
    kind: "internal",
    label: "Transferir a Packet Tracer",
  },
  transfer_to_gns3: {
    access: "internal",
    kind: "internal",
    label: "Transferir a GNS3",
  },
  transfer_to_ssh: {
    access: "internal",
    kind: "internal",
    label: "Transferir a SSH",
  },
  transfer_to_telnet: {
    access: "internal",
    kind: "internal",
    label: "Transferir a Telnet",
  },
  transfer_to_serial: {
    access: "internal",
    kind: "internal",
    label: "Transferir a Puerto Serial",
  },
};

export function getToolPolicy(name: string): ToolPolicyEntry {
  return (
    TOOL_POLICIES[name] ?? {
      access: "mutating",
      kind: "topology",
      label: name,
    }
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Boxes,
  LayoutTemplate,
  Loader2,
  Network,
  PanelBottomClose,
  PanelBottomOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { notifyError } from "@/lib/notify";
import { useUiStore } from "@/store/uiStore";
import { useContainerlabStore } from "@/store/containerlabStore";
import { useContainerlabLayoutStore } from "@/store/containerlabLayoutStore";
import { openTerminal, useContainerlabSocket } from "@/hooks/useContainerlabSocket";
import { createLab, type TopologyNode } from "@/service/client/ContainerlabService";
import { kindStyle } from "./kindStyles";
import {
  CANVAS_MIN_WIDTH,
  EDITOR_MAX_WIDTH,
  EDITOR_MIN_WIDTH,
  clampEditorWidth,
  resetEditorWidth,
} from "./layout";
import PaneSplitter from "./PaneSplitter";
import { PLANTILLAS, type Plantilla } from "./templates";
import { estadoLab, parseTopology, type NodeActions } from "./topology";
import { normalizarCapabilities } from "./contract";
import ContainerlabToolbar from "./ContainerlabToolbar";
import YamlEditor from "./YamlEditor";
import TopologyCanvas from "./TopologyCanvas";
import NodeInspector from "./NodeInspector";
import LinkInspector from "./LinkInspector";
import DeployConsole from "./DeployConsole";
import LabsDialog from "./LabsDialog";
import DestroyLabDialog from "./DestroyLabDialog";
import CapabilitiesDialog from "./CapabilitiesDialog";
import AddNodeDialog from "./AddNodeDialog";
import AddLinkDialog from "./AddLinkDialog";

interface ContainerlabWorkspaceProps {
  canManage: boolean;
  initialLab?: string | null;
}

export default function ContainerlabWorkspace({
  canManage,
  initialLab,
}: ContainerlabWorkspaceProps) {
  const t = useT();
  const router = useRouter();
  const plantillas = t.containerlab.templates;
  const [vistaMovil, setVistaMovil] = useState<"editor" | "canvas">("canvas");
  const [labsOpen, setLabsOpen] = useState(false);
  const [labsTab, setLabsTab] = useState<"open" | "new" | "import">("open");
  const [labsKey, setLabsKey] = useState(0);
  const [destroyOpen, setDestroyOpen] = useState(false);
  const [capOpen, setCapOpen] = useState(false);
  const [addNodeOpen, setAddNodeOpen] = useState(false);
  const [addLinkOpen, setAddLinkOpen] = useState(false);
  const [pestanaConsola, setPestanaConsola] = useState<"salida" | "consola">("salida");
  const [consolaToken, setConsolaToken] = useState(0);
  const [logsToken, setLogsToken] = useState(0);
  const [mostrarLogs, setMostrarLogs] = useState(false);
  const [anchoContenedor, setAnchoContenedor] = useState(0);
  const [arrastrando, setArrastrando] = useState(false);
  const [focoToken, setFocoToken] = useState(0);
  const [modoEnfoque, setModoEnfoque] = useState(false);
  const contenedorRef = useRef<HTMLDivElement | null>(null);
  const layoutAnterior = useRef<{ editorCollapsed: boolean; consoleCollapsed: boolean } | null>(null);

  const activeLab = useContainerlabStore((s) => s.activeLab);
  const labs = useContainerlabStore((s) => s.labs);
  const capabilities = useContainerlabStore((s) => s.capabilities);
  const capabilitiesLoading = useContainerlabStore((s) => s.capabilitiesLoading);
  const refreshCapabilities = useContainerlabStore((s) => s.refreshCapabilities);
  const labsLoading = useContainerlabStore((s) => s.labsLoading);
  const topologia = useContainerlabStore((s) => s.lastValidTopology);
  const selectedNodeId = useContainerlabStore((s) => s.selectedNodeId);
  const selectedLinkId = useContainerlabStore((s) => s.selectedLinkId);
  const busy = useContainerlabStore((s) => s.busy);
  const error = useContainerlabStore((s) => s.error);
  const runtime = useContainerlabStore((s) => s.runtime);
  const socketStatus = useContainerlabStore((s) => s.socketStatus);
  const setSelectedNodeId = useContainerlabStore((s) => s.setSelectedNodeId);
  const setSelectedLinkId = useContainerlabStore((s) => s.setSelectedLinkId);
  const loadInitial = useContainerlabStore((s) => s.loadInitial);
  const save = useContainerlabStore((s) => s.save);
  const saveConfig = useContainerlabStore((s) => s.saveConfig);
  const openLab = useContainerlabStore((s) => s.openLab);
  const refreshLabs = useContainerlabStore((s) => s.refreshLabs);

  const anchoGuardado = useContainerlabLayoutStore((s) => s.editorWidth);
  const editorCollapsed = useContainerlabLayoutStore((s) => s.editorCollapsed);
  const canvasCollapsed = useContainerlabLayoutStore((s) => s.canvasCollapsed);
  const consoleCollapsed = useContainerlabLayoutStore((s) => s.consoleCollapsed);
  const setEditorWidth = useContainerlabLayoutStore((s) => s.setEditorWidth);
  const toggleEditor = useContainerlabLayoutStore((s) => s.toggleEditor);
  const toggleCanvas = useContainerlabLayoutStore((s) => s.toggleCanvas);
  const toggleConsole = useContainerlabLayoutStore((s) => s.toggleConsole);
  const setConsoleCollapsed = useContainerlabLayoutStore((s) => s.setConsoleCollapsed);
  const resetLayout = useContainerlabLayoutStore((s) => s.resetLayout);

  const labInicial = useRef(initialLab ?? null);
  useEffect(() => {
    void loadInitial(labInicial.current ?? undefined);
  }, [loadInitial]);

  const labNavegado = useRef(initialLab ?? null);
  useEffect(() => {
    const valor = initialLab ?? null;
    if (valor === labNavegado.current) return;
    labNavegado.current = valor;
    if (valor && valor !== useContainerlabStore.getState().activeLab) {
      void openLab(valor);
    }
  }, [initialLab, openLab]);

  const activeLabAnterior = useRef(activeLab);
  useEffect(() => {
    const anterior = activeLabAnterior.current;
    activeLabAnterior.current = activeLab;
    if (!activeLab || activeLab === initialLab) return;
    if (
      busy === "loading" ||
      useContainerlabStore.getState().busy === "loading"
    )
      return;
    if (anterior === activeLab) return;
    router.replace(
      `/dashboard/containerlab?lab=${encodeURIComponent(activeLab)}`,
      { scroll: false },
    );
  }, [activeLab, busy, initialLab, router]);

  useEffect(() => {
    const elemento = contenedorRef.current;
    if (!elemento) return;
    const medir = () => setAnchoContenedor(elemento.clientWidth);
    medir();
    const observador = new ResizeObserver(medir);
    observador.observe(elemento);
    return () => observador.disconnect();
  }, []);

  useContainerlabSocket(activeLab);

  useEffect(() => {
    const alPulsar = (evento: KeyboardEvent) => {
      if (!(evento.ctrlKey || evento.metaKey) || evento.key.toLowerCase() !== "s") return;
      evento.preventDefault();
      if (canManage && activeLab && busy === null) void save(t.containerlab.toasts.saved);
    };
    window.addEventListener("keydown", alPulsar);
    return () => window.removeEventListener("keydown", alPulsar);
  }, [activeLab, busy, canManage, save, t.containerlab.toasts.saved]);

  const abrirLabs = (pestana: "open" | "new" | "import") => {
    setLabsTab(pestana);
    setLabsKey((valor) => valor + 1);
    setLabsOpen(true);
  };

  const salirDeEnfoque = () => {
    if (!modoEnfoque && !layoutAnterior.current) return;
    setModoEnfoque(false);
    layoutAnterior.current = null;
  };

  const abrirYaml = () => {
    salirDeEnfoque();
    if (editorCollapsed) setFocoToken((valor) => valor + 1);
    toggleEditor();
  };

  const abrirConsola = () => {
    salirDeEnfoque();
    if (consoleCollapsed) {
      setPestanaConsola("salida");
      setConsolaToken((valor) => valor + 1);
    }
    toggleConsole();
  };

  const enfoqueDisponible = modoEnfoque || !editorCollapsed || !consoleCollapsed;
  const enfocarLienzo = () => {
    if (!enfoqueDisponible) return;
    if (modoEnfoque) {
      const anterior = layoutAnterior.current;
      setModoEnfoque(false);
      if (anterior) {
        if (anterior.editorCollapsed !== editorCollapsed) toggleEditor();
        if (anterior.consoleCollapsed !== consoleCollapsed) toggleConsole();
        layoutAnterior.current = null;
      }
      return;
    }
    layoutAnterior.current = { editorCollapsed, consoleCollapsed };
    setModoEnfoque(true);
    if (!editorCollapsed) toggleEditor();
    if (!consoleCollapsed) toggleConsole();
  };

  const nodoSeleccionado = topologia.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const enlaceSeleccionado = topologia.links.find((l) => l.id === selectedLinkId) ?? null;

  const consultarIa = (nodo: TopologyNode) => {
    const estado = useContainerlabStore.getState();
    const canvasNode = estado.nodes.find((n) => n.id === nodo.id);
    const texto = interp(t.containerlab.ai.prompt, {
      lab: estado.activeLab ?? topologia.name,
      node: nodo.name,
      kind: nodo.kind,
      ip: nodo.mgmtIpv4 ?? canvasNode?.data.runtime?.ipv4 ?? "—",
      status: t.containerlab.nodeStatus[canvasNode?.data.led ?? "undeployed"],
      yaml: estado.yaml.slice(0, 6000) || "(vacío)",
    });
    useUiStore.getState().setChatDraft(texto);
    useUiStore.getState().openChatPanel();
    toast.success(t.containerlab.toasts.aiDraft);
  };

  const copiarIp = (ip: string) => {
    if (ip === "—") return;
    void navigator.clipboard
      .writeText(ip)
      .then(() => toast.success(t.containerlab.toasts.copiedIp))
      .catch(() => toast.error(t.terminal.console.toasts.copyError));
  };

  const capsDisponibles = normalizarCapabilities(capabilities).disponible;
  const labActual = labs.find((l) => l.name === activeLab);
  const estadoActual = socketStatus ?? estadoLab(labActual, runtime);
  const labDesplegado = estadoActual !== "UNDEFINED" || runtime?.deployed === true;
  const motivoLink = !canManage
    ? t.containerlab.toolbar.readOnly
    : !capsDisponibles
      ? t.containerlab.toolbar.noCapabilities
      : !labDesplegado
        ? t.containerlab.toolbar.notDeployed
        : "";

  const acciones: NodeActions = {
    canManage,
    canOperate: canManage && capsDisponibles,
    onConsole: (nodo) => {
      if (!activeLab) return;
      setPestanaConsola("consola");
      setConsolaToken((valor) => valor + 1);
      setConsoleCollapsed(false);
      openTerminal({
        lab: activeLab,
        node: nodo.name,
        command: kindStyle(nodo.kind).consoleCommand,
      });
    },
    onLogs: (nodo) => {
      setSelectedNodeId(nodo.id);
      setMostrarLogs(true);
      setLogsToken((valor) => valor + 1);
      setPestanaConsola("salida");
      setConsolaToken((valor) => valor + 1);
      setConsoleCollapsed(false);
    },
    onSaveConfig: (nodo) => {
      void saveConfig(nodo.name, t.containerlab.toasts.configSaved);
    },
    onAskAi: consultarIa,
    onCopyIp: copiarIp,
  };

  const crearPlantilla = async (plantilla: Plantilla) => {
    const analizada = parseTopology(plantilla.yaml);
    try {
      await createLab({ name: analizada.name, yaml: plantilla.yaml });
      await refreshLabs();
      await openLab(analizada.name);
    } catch (error) {
      notifyError(error instanceof Error ? error.message : t.containerlab.toasts.loadError);
    }
  };

  const anchoEditor =
    anchoContenedor > 0 ? clampEditorWidth(anchoGuardado, anchoContenedor) : anchoGuardado;
  const maxEditor = Math.max(
    EDITOR_MIN_WIDTH,
    Math.min(EDITOR_MAX_WIDTH, anchoContenedor - CANVAS_MIN_WIDTH),
  );
  const layout = t.containerlab.layout;
  const sinLaboratorios = !labsLoading && labs.length === 0 && activeLab === null;

  const controles = [
    {
      activo: !editorCollapsed,
      etiqueta: editorCollapsed ? layout.expandEditor : layout.collapseEditor,
      Icono: editorCollapsed ? PanelLeftOpen : PanelLeftClose,
      accion: toggleEditor,
    },
    {
      activo: !canvasCollapsed,
      etiqueta: canvasCollapsed ? layout.expandCanvas : layout.collapseCanvas,
      Icono: canvasCollapsed ? PanelRightOpen : PanelRightClose,
      accion: toggleCanvas,
    },
    {
      activo: !consoleCollapsed,
      etiqueta: consoleCollapsed ? layout.expandConsole : layout.collapseConsole,
      Icono: consoleCollapsed ? PanelBottomOpen : PanelBottomClose,
      accion: toggleConsole,
    },
  ];

  return (
    <div className="-m-4 flex h-[calc(100%+2rem)] flex-col overflow-hidden border border-border/60 bg-background text-foreground md:-m-6 md:h-[calc(100%+3rem)]">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-card/60 px-3 md:px-4">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-primary/10 text-primary">
          <Network className="size-4" />
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold text-foreground">{t.containerlab.title}</h1>
          <p className="hidden truncate text-[10px] text-muted-foreground sm:block">
            {t.containerlab.subtitle}
          </p>
        </div>
        {runtime?.error && (
          <span className="ml-2 hidden min-w-0 truncate rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1 text-[10px] text-destructive lg:block">
            {runtime.error}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <div className="hidden items-center gap-0.5 rounded-lg border border-border/60 bg-background/50 p-0.5 md:flex">
            {controles.map(({ activo, etiqueta, Icono, accion }) => (
              <button
                key={etiqueta}
                type="button"
                onClick={accion}
                title={etiqueta}
                aria-label={etiqueta}
                aria-pressed={activo}
                className={cn(
                  "inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors",
                  activo
                    ? "text-foreground hover:bg-muted"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icono className="size-3.5" />
              </button>
            ))}
            <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border/70" />
            <button
              type="button"
              onClick={resetLayout}
              title={layout.resetLayout}
              aria-label={layout.resetLayout}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <RotateCcw className="size-3.5" />
            </button>
          </div>
          <div className="flex items-center gap-1 md:hidden">
            {(["editor", "canvas"] as const).map((vista) => (
              <button
                key={vista}
                type="button"
                onClick={() => setVistaMovil(vista)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
                  vistaMovil === vista ? "bg-primary/15 text-primary" : "text-muted-foreground",
                )}
              >
                {t.containerlab.views[vista]}
              </button>
            ))}
          </div>
        </div>
      </header>

      <ContainerlabToolbar
        canManage={canManage}
        onNew={() => abrirLabs("new")}
        onOpenLabs={() => abrirLabs("open")}
        onDestroy={() => setDestroyOpen(true)}
        onSettings={() => setCapOpen(true)}
        onCapabilities={() => setCapOpen(true)}
        onSave={() => void save(t.containerlab.toasts.saved)}
        onAddNode={() => setAddNodeOpen(true)}
        onAddLink={() => setAddLinkOpen(true)}
        editorOpen={!editorCollapsed}
        consoleOpen={!consoleCollapsed}
        focusActive={modoEnfoque}
        focusDisponible={enfoqueDisponible}
        onToggleYaml={abrirYaml}
        onToggleConsole={abrirConsola}
        onFocusCanvas={enfocarLienzo}
      />

      {!capabilitiesLoading && capabilities === null && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning md:px-4">
          <span className="min-w-0 truncate">{t.containerlab.capabilities.unavailable}</span>
          <button
            type="button"
            onClick={() => void refreshCapabilities()}
            className="shrink-0 cursor-pointer rounded-md border border-warning/40 px-2 py-1 font-medium hover:bg-warning/15"
          >
            {t.common.retry}
          </button>
        </div>
      )}

      {error && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive md:px-4">
          <span className="min-w-0 truncate">{interp(t.containerlab.errorBanner, { message: error })}</span>
          <button
            type="button"
            onClick={() => void loadInitial()}
            className="shrink-0 cursor-pointer rounded-md border border-destructive/40 px-2 py-1 font-medium hover:bg-destructive/15"
          >
            {t.common.retry}
          </button>
        </div>
      )}

      <div ref={contenedorRef} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {labsLoading && labs.length === 0 ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t.containerlab.inspector.loading}
          </div>
        ) : sinLaboratorios ? (
          <div className="flex flex-1 items-center justify-center p-4">
            <div className="w-full max-w-2xl rounded-xl border border-border bg-card/50 p-5">
              <div className="mb-4 flex items-center gap-2">
                <LayoutTemplate className="size-4 text-primary" />
                <p className="text-sm font-semibold text-foreground">
                  {t.containerlab.labsDialog.chooseTemplate}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                {PLANTILLAS.map((plantilla) => (
                  <button
                    key={plantilla.id}
                    type="button"
                    disabled={!canManage || busy !== null}
                    onClick={() => void crearPlantilla(plantilla)}
                    className="flex cursor-pointer flex-col gap-1 rounded-lg border border-border bg-background/50 p-3 text-left transition-colors hover:border-primary/50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="text-xs font-semibold text-foreground">{plantillas[plantilla.id].title}</span>
                    <span className="text-[10px] leading-snug text-muted-foreground">
                      {plantillas[plantilla.id].description}
                    </span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => abrirLabs("import")}
                className="mt-4 inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-primary hover:underline"
              >
                <Boxes className="size-3.5" />
                {t.containerlab.labsDialog.importTab}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex min-h-0 flex-1">
              {editorCollapsed && (
                <aside className="hidden w-11 shrink-0 flex-col items-center gap-3 border-r border-border/60 bg-card/40 py-3 md:flex">
                  <button
                    type="button"
                    onClick={abrirYaml}
                    title={layout.expandEditor}
                    aria-label={layout.expandEditor}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <PanelLeftOpen className="size-3.5" />
                  </button>
                  <span className="text-[9px] font-semibold uppercase tracking-[0.2em] text-muted-foreground [writing-mode:vertical-rl]">
                    {t.containerlab.views.editor}
                  </span>
                </aside>
              )}
              <section
                style={{
                  width: canvasCollapsed ? undefined : anchoEditor,
                  flexShrink: canvasCollapsed ? 1 : 0,
                }}
                className={cn(
                  "min-h-0 min-w-0 flex-col border-r border-border/60 max-md:w-full!",
                  vistaMovil === "editor" ? "flex" : "hidden",
                  "md:flex",
                  canvasCollapsed && "md:w-full! md:flex-1 md:border-r-0",
                  editorCollapsed && "md:hidden",
                  arrastrando && "transition-none",
                )}
              >
                <YamlEditor
                  readOnly={!canManage}
                  onCollapse={toggleEditor}
                  focusToken={focoToken}
                />
              </section>
              {!editorCollapsed && !canvasCollapsed && (
                <PaneSplitter
                  orientation="vertical"
                  label={layout.resizeEditor}
                  value={anchoEditor}
                  min={EDITOR_MIN_WIDTH}
                  max={maxEditor}
                  onValueChange={setEditorWidth}
                  onReset={() => setEditorWidth(resetEditorWidth(), anchoContenedor)}
                  onDragChange={setArrastrando}
                  className="hidden md:flex"
                />
              )}
              {canvasCollapsed && (
                <aside className="hidden w-11 shrink-0 flex-col items-center gap-3 border-l border-border/60 bg-card/40 py-3 md:flex">
                  <button
                    type="button"
                    onClick={toggleCanvas}
                    title={layout.expandCanvas}
                    aria-label={layout.expandCanvas}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <PanelRightOpen className="size-3.5" />
                  </button>
                  <span className="text-[9px] font-semibold uppercase tracking-[0.2em] text-muted-foreground [writing-mode:vertical-rl]">
                    {t.containerlab.views.canvas}
                  </span>
                </aside>
              )}
              {editorCollapsed && canvasCollapsed && (
                <div className="hidden flex-1 items-center justify-center p-4 md:flex">
                  <div className="rounded-xl border border-dashed border-border bg-card/50 px-6 py-5 text-center">
                    <LayoutTemplate className="mx-auto mb-2 size-5 text-muted-foreground" />
                    <p className="text-xs font-medium text-muted-foreground">{layout.panesHidden}</p>
                    <div className="mt-3 flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={abrirYaml}
                        className="cursor-pointer rounded-md border border-border px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
                      >
                        {layout.restoreEditor}
                      </button>
                      <button
                        type="button"
                        onClick={toggleCanvas}
                        className="cursor-pointer rounded-md border border-border px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
                      >
                        {layout.restoreCanvas}
                      </button>
                    </div>
                  </div>
                </div>
              )}
              <section
                className={cn(
                  "relative min-h-0 min-w-0",
                  vistaMovil === "canvas" ? "block w-full" : "hidden",
                  "md:block md:flex-1",
                  canvasCollapsed && "md:hidden",
                )}
              >
                <TopologyCanvas canManage={canManage} actions={acciones} />
                {nodoSeleccionado && (
                  <NodeInspector
                    key={`${nodoSeleccionado.id}-${logsToken}-${mostrarLogs}`}
                    nodo={nodoSeleccionado}
                    actions={acciones}
                    onClose={() => {
                      setSelectedNodeId(null);
                      setMostrarLogs(false);
                    }}
                    abrirLogs={mostrarLogs}
                  />
                )}
                {enlaceSeleccionado && (
                  <LinkInspector
                    key={enlaceSeleccionado.id}
                    enlace={enlaceSeleccionado}
                    canOperate={acciones.canOperate}
                    canEdit={canManage}
                    motivo={motivoLink}
                    onClose={() => setSelectedLinkId(null)}
                  />
                )}
                {vistaMovil === "canvas" && (
                  <button
                    type="button"
                    onClick={() => setVistaMovil("editor")}
                    className="absolute bottom-3 left-3 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card/90 px-2 py-1 text-[10px] text-muted-foreground shadow-sm md:hidden"
                  >
                    <Sparkles className="size-3" />
                    {t.containerlab.views.editor}
                  </button>
                )}
              </section>
            </div>

            <DeployConsole
              key={consolaToken}
              canManage={canManage}
              pestanaInicial={pestanaConsola}
            />
          </>
        )}
      </div>

      <LabsDialog
        key={labsKey}
        open={labsOpen}
        onOpenChange={setLabsOpen}
        canManage={canManage}
        tabInicial={labsTab}
      />
      <DestroyLabDialog open={destroyOpen} onOpenChange={setDestroyOpen} />
      <CapabilitiesDialog open={capOpen} onOpenChange={setCapOpen} />
      {addNodeOpen && (
        <AddNodeDialog
          open
          onOpenChange={(abierto) => {
            if (!abierto) setAddNodeOpen(false);
          }}
        />
      )}
      {addLinkOpen && (
        <AddLinkDialog
          open
          onOpenChange={(abierto) => {
            if (!abierto) setAddLinkOpen(false);
          }}
        />
      )}
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge as RFEdge,
  type Node as RFNode,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { LockKeyhole, Network } from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { notifyError } from "@/lib/notify";
import { useContainerlabStore } from "@/store/containerlabStore";
import ContainerlabNode from "./ContainerlabNode";
import ContainerlabEdge from "./ContainerlabEdge";
import NodeContextMenu, { type NodeMenuTarget } from "./NodeContextMenu";
import { familiaColor, kindStyle } from "./kindStyles";
import type { NodeLed, NodeActions } from "./topology";
import { mensajeResultadoEdicion } from "./edicion";

const nodeTypes = { containerlabNode: ContainerlabNode };
const edgeTypes = { containerlabEdge: ContainerlabEdge };

const LEYENDA: NodeLed[] = ["undeployed", "deploying", "running", "stopped", "error"];

const PUNTO_LED: Record<NodeLed, string> = {
  undeployed: "bg-muted-foreground/50 border border-dashed border-muted-foreground/70",
  deploying: "bg-warning animate-pulse",
  running: "bg-success",
  stopped: "bg-destructive/80",
  paused: "bg-warning",
  error: "bg-destructive",
};

function colorMinimapa(nodo: RFNode): string {
  const datos = nodo.data as unknown as { led?: NodeLed; info?: { kind?: string } };
  if (datos.led === "running") return "var(--success)";
  if (datos.led === "error") return "var(--destructive)";
  if (datos.led === "stopped") return "var(--warning)";
  if (datos.led === "deploying" || datos.led === "paused") return "color-mix(in oklch, var(--warning) 70%, var(--primary))";
  return familiaColor(kindStyle(datos.info?.kind).family);
}

interface TopologyCanvasProps {
  canManage: boolean;
  actions: NodeActions;
}

function CanvasInner({ canManage, actions }: TopologyCanvasProps) {
  const t = useT();
  const { fitView } = useReactFlow();
  const [menu, setMenu] = useState<NodeMenuTarget | null>(null);
  const nodes = useContainerlabStore((s) => s.nodes);
  const edges = useContainerlabStore((s) => s.edges);
  const selectedNodeId = useContainerlabStore((s) => s.selectedNodeId);
  const selectedLinkId = useContainerlabStore((s) => s.selectedLinkId);
  const activeLab = useContainerlabStore((s) => s.activeLab);
  const socketStatus = useContainerlabStore((s) => s.socketStatus);
  const setSelectedNodeId = useContainerlabStore((s) => s.setSelectedNodeId);
  const setSelectedLinkId = useContainerlabStore((s) => s.setSelectedLinkId);
  const updateNodePosition = useContainerlabStore((s) => s.updateNodePosition);
  const addLink = useContainerlabStore((s) => s.addLink);
  const busy = useContainerlabStore((s) => s.busy);

  useEffect(() => {
    if (nodes.length === 0) return;
    const id = requestAnimationFrame(() => void fitView({ padding: 0.18, duration: 250 }));
    return () => cancelAnimationFrame(id);
  }, [activeLab, fitView, nodes.length]);

  const nodosRF: RFNode[] = nodes.map((nodo) => ({
    id: nodo.id,
    type: nodo.type,
    position: nodo.position,
    selected: nodo.id === selectedNodeId,
    data: { ...nodo.data } as Record<string, unknown>,
  }));

  const aristasRF: RFEdge[] = edges.map((arista) => ({
    id: arista.id,
    type: arista.type,
    source: arista.source,
    target: arista.target,
    selected: arista.id === selectedLinkId,
    data: { ...arista.data } as Record<string, unknown>,
  }));

  const estado = socketStatus ?? "UNDEFINED";
  const etiquetaEstado =
    (t.containerlab.status as unknown as Record<string, string>)[estado] ?? estado;
  const estadoChip = cn(
    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold",
    estado === "RUNNING"
      ? "border-success/40 bg-success/10 text-success"
      : estado === "DEPLOYING" || estado === "DESTROYING"
        ? "border-warning/40 bg-warning/10 text-warning"
        : estado === "ERROR"
          ? "border-destructive/40 bg-destructive/10 text-destructive"
          : "border-border bg-muted/50 text-muted-foreground",
  );

  return (
    <div className="clab-canvas relative size-full">
      <ReactFlow
        nodes={nodosRF}
        edges={aristasRF}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={canManage}
        nodesConnectable={canManage}
        onConnect={(conexion) => {
          if (!canManage || busy !== null) return;
          if (!conexion.source || !conexion.target) return;
          const resultado = addLink(
            { from: conexion.source, to: conexion.target },
            t.containerlab.toasts.linkAdded,
          );
          if (!resultado.ok) {
            notifyError(
              mensajeResultadoEdicion(
                resultado,
                t.containerlab.errors as unknown as Record<string, string | undefined>,
                t.containerlab.toasts.editError,
              ),
            );
          }
        }}
        elementsSelectable
        onNodeClick={(_, nodo) => {
          setSelectedNodeId(nodo.id);
          setMenu(null);
        }}
        onNodeContextMenu={(evento, nodo) => {
          evento.preventDefault();
          const encontrado = nodes.find((n) => n.id === nodo.id);
          if (!encontrado) return;
          const info = encontrado.data.info;
          setMenu({
            lab: activeLab,
            x: evento.clientX,
            y: evento.clientY,
            nodo: info,
            ip: info.mgmtIpv4 ?? encontrado.data.runtime?.ipv4 ?? "—",
          });
        }}
        onNodeDoubleClick={(_, nodo) => {
          setMenu(null);
          if (!canManage || !actions.canOperate) return;
          const info = nodes.find((n) => n.id === nodo.id)?.data.info;
          if (info) actions.onConsole(info);
        }}
        onEdgeClick={(_, arista) => {
          setSelectedLinkId(arista.id);
          setMenu(null);
        }}
        onPaneClick={() => {
          setSelectedNodeId(null);
          setMenu(null);
        }}
        onNodeDragStop={(_, nodo) => {
          if (!canManage) return;
          updateNodePosition(
            nodo.id,
            nodo.position.x,
            nodo.position.y,
            t.containerlab.toasts.positions,
          );
        }}
        fitView
        fitViewOptions={{ padding: 0.18 }}
        minZoom={0.15}
        maxZoom={2.5}
        proOptions={{ hideAttribution: true }}
        className="size-full"
      >
        <Background
          variant={BackgroundVariant.Dots}
          color="var(--muted-foreground)"
          className="text-muted-foreground/30 opacity-40"
          gap={22}
          size={1.1}
        />
        <Controls position="bottom-left" showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          nodeColor={colorMinimapa}
          nodeStrokeColor={(nodo) => (nodo.selected ? "var(--primary)" : "var(--border)")}
          maskColor="color-mix(in oklch, var(--background) 72%, transparent)"
          ariaLabel={t.containerlab.canvas.minimap}
        />

        <Panel position="top-left" className="!m-3">
          <div className="pointer-events-none flex max-w-[min(280px,calc(100vw-2rem))] flex-col gap-2">
            <div className="rounded-xl border border-border/70 bg-card/90 px-3 py-2 shadow-lg backdrop-blur-md">
              <div className="flex items-center gap-2">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-primary/10 text-primary">
                  <Network className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-foreground">
                    {activeLab ?? t.containerlab.canvas.title}
                  </p>
                  <p className="truncate text-[10px] text-muted-foreground">
                    {interp(t.containerlab.layout.canvasNodes, { count: nodes.length })} ·{" "}
                    {interp(t.containerlab.layout.canvasLinks, { count: edges.length })}
                  </p>
                </div>
                {!canManage && (
                  <span
                    className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted/60 text-muted-foreground"
                    title={t.containerlab.toolbar.readOnly}
                  >
                    <LockKeyhole className="size-3" />
                  </span>
                )}
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/60 pt-1.5">
                <span className={estadoChip}>{etiquetaEstado}</span>
                <span className="text-[9px] uppercase tracking-wide text-muted-foreground/70">
                  {t.containerlab.canvas.title}
                </span>
              </div>
            </div>

            <div className="hidden rounded-xl border border-border/70 bg-card/90 px-3 py-2 shadow-lg backdrop-blur-md sm:block">
              <p className="mb-1.5 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t.containerlab.layout.legend}
              </p>
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {LEYENDA.map((led) => (
                  <span key={led} className="inline-flex items-center gap-1 text-[9.5px] text-muted-foreground">
                    <span className={cn("size-1.5 rounded-full", PUNTO_LED[led])} aria-hidden="true" />
                    {t.containerlab.nodeStatus[led]}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </Panel>
      </ReactFlow>

      {nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="rounded-lg border border-dashed border-border bg-card/80 px-4 py-3 text-sm text-muted-foreground">
            {t.containerlab.canvas.empty}
          </p>
        </div>
      )}

      {menu && menu.lab === activeLab && (
        <NodeContextMenu target={menu} actions={actions} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}

export default function TopologyCanvas(props: TopologyCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}

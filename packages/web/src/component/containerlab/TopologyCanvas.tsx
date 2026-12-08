"use client";

import { useEffect, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge as RFEdge,
  type Node as RFNode,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useT } from "@/hooks/useT";
import { notifyError } from "@/lib/notify";
import { useContainerlabStore } from "@/store/containerlabStore";
import ContainerlabNode from "./ContainerlabNode";
import ContainerlabEdge from "./ContainerlabEdge";
import ContainerlabBand from "./ContainerlabBand";
import { calcularBandas } from "./bandasTopologia";
import NodeContextMenu, { type NodeMenuTarget } from "./NodeContextMenu";
import type { NodeActions } from "./topology";
import { mensajeResultadoEdicion } from "./edicion";

const nodeTypes = {
  containerlabNode: ContainerlabNode,
  containerlabBand: ContainerlabBand,
};
const edgeTypes = { containerlabEdge: ContainerlabEdge };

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
  const topologia = useContainerlabStore((s) => s.lastValidTopology);
  const selectedNodeId = useContainerlabStore((s) => s.selectedNodeId);
  const selectedLinkId = useContainerlabStore((s) => s.selectedLinkId);
  const activeLab = useContainerlabStore((s) => s.activeLab);
  const setSelectedNodeId = useContainerlabStore((s) => s.setSelectedNodeId);
  const setSelectedLinkId = useContainerlabStore((s) => s.setSelectedLinkId);
  const updateNodePosition = useContainerlabStore((s) => s.updateNodePosition);
  const addLink = useContainerlabStore((s) => s.addLink);
  const busy = useContainerlabStore((s) => s.busy);

  const idsReales = nodes.map((nodo) => nodo.id).join(",");
  useEffect(() => {
    if (!idsReales) return;
    const objetivos = idsReales.split(",").map((id) => ({ id }));
    const id = requestAnimationFrame(() =>
      void fitView({ nodes: objetivos, padding: 0.24, duration: 250 }),
    );
    return () => cancelAnimationFrame(id);
  }, [activeLab, fitView, idsReales]);

  const bandas = calcularBandas(topologia, nodes);
  const bandasRF: RFNode[] = bandas.map((banda) => ({
    id: banda.id,
    type: "containerlabBand",
    position: { x: banda.x, y: banda.y },
    data: { banda } as Record<string, unknown>,
    selectable: false,
    draggable: false,
    focusable: false,
    zIndex: -1,
    style: { pointerEvents: "none" },
  }));

  const nodosRF: RFNode[] = [
    ...bandasRF,
    ...nodes.map((nodo) => ({
      id: nodo.id,
      type: nodo.type,
      position: nodo.position,
      selected: nodo.id === selectedNodeId,
      data: { ...nodo.data } as Record<string, unknown>,
    })),
  ];

  const aristasRF: RFEdge[] = edges.map((arista) => ({
    id: arista.id,
    type: arista.type,
    source: arista.source,
    target: arista.target,
    selected: arista.id === selectedLinkId,
    data: { ...arista.data } as Record<string, unknown>,
  }));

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
          if (nodo.type === "containerlabBand") return;
          setSelectedNodeId(nodo.id);
          setMenu(null);
        }}
        onNodeContextMenu={(evento, nodo) => {
          if (nodo.type === "containerlabBand") return;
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
          if (nodo.type === "containerlabBand") return;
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
          if (!canManage || nodo.type === "containerlabBand") return;
          updateNodePosition(
            nodo.id,
            nodo.position.x,
            nodo.position.y,
            t.containerlab.toasts.positions,
          );
        }}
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
      </ReactFlow>

      {nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="text-xs text-muted-foreground/70">{t.containerlab.canvas.empty}</p>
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

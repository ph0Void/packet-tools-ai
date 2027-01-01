"use client";

import React, { useMemo } from "react";
import { Handle, Position } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Device } from "@/types";
import {
  Cpu,
  Network as NetIcon,
  Laptop,
  Server as ServerIcon,
  Cloud,
  Wifi,
  Phone,
  ShieldAlert,
  Activity,
  HardDrive,
  HelpCircle
} from "lucide-react";

interface NodeProps {
  data: Device;
  selected?: boolean;
}

export default function CustomNetworkNode({ data, selected }: NodeProps) {
  const isOnline = data.power && data.status === "online";

  const Icon = useMemo(() => {
    switch (data.type) {
      case "router":
        return Cpu;
      case "switch":
        return NetIcon;
      case "pc":
        return Laptop;
      case "server":
        return ServerIcon;
      case "cloud_hub":
        return Cloud;
      case "wireless":
        return Wifi;
      case "voip":
        return Phone;
      case "security":
        return ShieldAlert;
      case "iot":
        return Activity;
      case "infrastructure":
        return HardDrive;
      default:
        return HelpCircle;
    }
  }, [data.type]);

  return (
    <div className={`px-4 py-3 rounded-xl border backdrop-blur-md flex items-center gap-3 shadow-lg relative min-w-[160px] select-none transition-colors duration-200 ${isOnline
      ? "bg-card border-border text-foreground hover:border-primary/60"
      : "bg-muted/60 border-border text-muted-foreground"
      } ${selected ? "border-primary ring-2 ring-primary/50" : ""}`}>
      <Handle type="target" position={Position.Top} className="!bg-muted-foreground !w-2.5 !h-2.5" />

      <div className={`size-9 rounded-lg flex items-center justify-center border shrink-0 ${isOnline
        ? "bg-primary/10 border-primary/20 text-primary"
        : "bg-muted border-border text-muted-foreground"
        }`}>
        <Icon className="size-5" />
      </div>

      <div className="text-left font-mono">
        <p className="text-xs font-bold truncate max-w-[100px]">{data.name}</p>
        <p className="text-[10px] text-muted-foreground mt-0.5">{data.model}</p>
      </div>

      <div className="absolute -top-1 -right-1 flex size-2.5">
        {isOnline && (
          <span className="animate-ping absolute inline-flex size-full rounded-full bg-success opacity-75" />
        )}
        <span className={`relative inline-flex rounded-full size-2.5 ${isOnline ? "bg-success" : "bg-destructive"
          }`} />
      </div>

      <Handle type="source" position={Position.Bottom} className="!bg-muted-foreground !w-2.5 !h-2.5" />
    </div>
  );
}

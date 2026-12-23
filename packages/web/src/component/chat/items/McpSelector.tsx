"use client";

import { useEffect, useState } from "react";
import { Plug } from "lucide-react";
import { useChatContext } from "@/context/ChatContext";
import {
  getMcpServidoresSelector,
  type McpServidorSelector,
} from "@/service/client/McpMentionService";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/useT";
import { cn } from "@/lib/utils";
import { DATA_EVENTS, subscribeDataEvent } from "@/lib/dataEvents";

/**
 * Selector de servidores MCP fijados a este chat. Sin servidores habilitados
 * no se pinta nada. Cada `Switch` persiste al instante con
 * `PATCH /api/chats/:id` (`mcpServerIds`, slugs) vía el contexto del chat.
 */
export function McpSelector({ className }: { className?: string }) {
  const t = useT();
  const { mcpServerIds, seleccionarServidoresMcp } = useChatContext();
  const [servers, setServers] = useState<McpServidorSelector[]>([]);

  useEffect(() => {
    let vigente = true;
    const cargar = () => {
      getMcpServidoresSelector().then((lista) => {
        if (vigente) setServers(lista.filter((s) => s.enabled));
      });
    };
    cargar();
    const desuscribir = subscribeDataEvent(DATA_EVENTS.mcp, cargar);
    return () => {
      vigente = false;
      desuscribir();
    };
  }, []);

  if (servers.length === 0) return null;

  const alternar = (slug: string, activo: boolean) => {
    const siguiente = activo
      ? [...new Set([...mcpServerIds, slug])]
      : mcpServerIds.filter((id) => id !== slug);
    seleccionarServidoresMcp(siguiente);
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={t.chat.mcp.selectorAria}
          title={t.chat.mcp.selectorAria}
          className={cn(
            "h-8 gap-1.5 px-2 text-[11px]",
            mcpServerIds.length > 0
              ? "border-primary/40 bg-primary/10 text-primary"
              : "text-muted-foreground",
            className,
          )}
        >
          <Plug className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">MCP</span>
          {mcpServerIds.length > 0 && (
            <span className="rounded-full bg-primary/15 px-1 font-mono text-[10px]">
              {mcpServerIds.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-72 p-3">
        <div className="space-y-1">
          <p className="text-xs font-medium">{t.chat.mcp.selectorTitle}</p>
          <p className="text-[11px] text-muted-foreground">
            {t.chat.mcp.selectorHint}
          </p>
        </div>
        <ul className="mt-2 space-y-1">
          {servers.map((server) => {
            const activo = mcpServerIds.includes(server.slug);
            const idSwitch = `mcp-selector-${server.slug}`;
            return (
              <li
                key={server.slug}
                className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-2.5 py-2"
              >
                <div className="min-w-0">
                  <label
                    htmlFor={idSwitch}
                    className="block cursor-pointer truncate text-xs font-medium"
                  >
                    {server.name}
                  </label>
                  <p className="truncate font-mono text-[10px] text-muted-foreground">
                    @mcp:{server.slug}
                    {server.description ? ` · ${server.description}` : ""}
                  </p>
                </div>
                <Switch
                  id={idSwitch}
                  checked={activo}
                  onCheckedChange={(checked) => alternar(server.slug, checked)}
                  aria-label={server.name}
                />
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export default McpSelector;

"use client";

import { useState } from "react";
import { ChevronDown, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { cn } from "@/lib/utils";
import type { McpTool } from "@/service/McpService";

interface McpToolsListProps {
  tools: McpTool[];
  canEdit: boolean;
  pendingToolId?: string | null;
  onToggleEnabled: (tool: McpTool, enabled: boolean) => void;
}

function ToolSchema({ schema }: { schema: unknown }) {
  const t = useT();
  const [open, setOpen] = useState(false);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
          aria-expanded={open}
        >
          <ChevronDown
            className={cn("size-3.5 transition-transform", open && "rotate-180")}
          />
          {open ? t.mcp.tools.hideSchema : t.mcp.tools.showSchema}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <pre className="mt-1 max-h-64 overflow-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-words">
          {JSON.stringify(schema, null, 2)}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  );
}

export default function McpToolsList({
  tools,
  canEdit,
  pendingToolId,
  onToggleEnabled,
}: McpToolsListProps) {
  const t = useT();

  if (tools.length === 0) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Wrench className="size-3.5 shrink-0" />
        {t.mcp.tools.empty}
      </p>
    );
  }

  return (
    <ul className="space-y-2">
      {tools.map((tool) => (
        <li
          key={tool.id}
          className="rounded-md border border-border/60 bg-muted/20 p-2.5"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate font-mono text-xs font-medium">
                  {tool.name}
                </span>
                <Badge variant="outline" className="font-mono text-[10px]">
                  {tool.alias}
                </Badge>
                {tool.readOnlyHint && (
                  <Badge
                    variant="outline"
                    className="border-success/30 bg-success/12 text-[10px] text-success"
                  >
                    {t.mcp.tools.readOnly}
                  </Badge>
                )}
                {tool.destructiveHint && (
                  <Badge
                    variant="outline"
                    className="border-critical/30 bg-critical/12 text-[10px] text-critical"
                  >
                    {t.mcp.tools.destructive}
                  </Badge>
                )}
              </div>
              {tool.description && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {tool.description}
                </p>
              )}
            </div>
            {canEdit && (
              <Switch
                checked={tool.enabled}
                disabled={pendingToolId === tool.id}
                onCheckedChange={(checked) => onToggleEnabled(tool, checked)}
                aria-label={interp(
                  tool.enabled
                    ? t.mcp.tools.disableAria
                    : t.mcp.tools.enableAria,
                  { name: tool.name },
                )}
              />
            )}
          </div>
          {tool.inputSchema != null && (
            <ToolSchema schema={tool.inputSchema} />
          )}
        </li>
      ))}
    </ul>
  );
}

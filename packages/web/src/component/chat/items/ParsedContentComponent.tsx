"use client";

import { MessageResponse } from "@/components/ai-elements/message";
import { Copy, Check } from "lucide-react";
import { useT } from "@/hooks/useT";

interface ParsedContentProps {
  text: string;
  msgId?: string;
  onCopy: (text: string) => void;
  copied: boolean;
}

export function ParsedContentComponent({
  text,
  onCopy,
  copied,
}: ParsedContentProps) {
  const t = useT();
  return (
    <div className="relative group/content">
      <button
        onClick={() => onCopy(text)}
        title={t.chat.main.copyAria}
        className="absolute top-1 right-1 opacity-0 group-hover/content:opacity-100 focus-visible:opacity-100 transition-all flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-muted/90 border border-border text-muted-foreground hover:bg-muted hover:text-foreground z-10 shadow-sm"
      >
        {copied ? (
          <>
            <Check className="size-3 text-success" />
            <span>{t.chat.main.copied}</span>
          </>
        ) : (
          <>
            <Copy className="size-3" />
            <span>{t.chat.main.copy}</span>
          </>
        )}
      </button>

      <div className="prose-cisco">
        <MessageResponse>{text}</MessageResponse>
      </div>
    </div>
  );
}

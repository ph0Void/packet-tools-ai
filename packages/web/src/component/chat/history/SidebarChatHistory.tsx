"use client";

import { useChatContext } from "@/context/ChatContext";
import type { ChatSession } from "@/hooks/useCiscoChat";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  MessageSquare,
  Plus,
  Trash2,
  Network,
  Search,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { interp } from "@/i18n/interp";
import { useT, useLocale } from "@/hooks/useT";
import { useState } from "react";

function formatRelativeTime(
  date: Date,
  t: ReturnType<typeof useT>,
  locale: string,
): string {
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (minutes < 1) return t.chat.history.relative.now;
  if (minutes < 60)
    return interp(t.chat.history.relative.minutes, { count: minutes });
  if (hours < 24)
    return interp(t.chat.history.relative.hours, { count: hours });
  if (days < 7)
    return interp(t.chat.history.relative.days, { count: days });
  return date.toLocaleDateString(locale === "en" ? "en-US" : "es-ES", {
    day: "2-digit",
    month: "short",
  });
}

function groupSessionsByDate(
  sessions: ChatSession[],
  t: ReturnType<typeof useT>,
) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const lastWeek = new Date(today);
  lastWeek.setDate(lastWeek.getDate() - 7);

  const groups: { label: string; sessions: ChatSession[] }[] = [
    { label: t.chat.history.groups.today, sessions: [] },
    { label: t.chat.history.groups.yesterday, sessions: [] },
    { label: t.chat.history.groups.lastSevenDays, sessions: [] },
    { label: t.chat.history.groups.older, sessions: [] },
  ];

  for (const s of sessions) {
    const date = new Date(s.updatedAt ?? s.createdAt);
    date.setHours(0, 0, 0, 0);
    if (date.getTime() === today.getTime()) {
      groups[0].sessions.push(s);
    } else if (date.getTime() === yesterday.getTime()) {
      groups[1].sessions.push(s);
    } else if (date >= lastWeek) {
      groups[2].sessions.push(s);
    } else {
      groups[3].sessions.push(s);
    }
  }

  return groups.filter((g) => g.sessions.length > 0);
}

interface SidebarChatHistoryProps {
  mostrarCabecera?: boolean;
  onNavegar?: () => void;
}

export default function SidebarChatHistory({
  mostrarCabecera = true,
  onNavegar,
}: SidebarChatHistoryProps) {
  const {
    chats,
    hayMasChats,
    cargarMasChats,
    activeChatId,
    selectChat,
    newChat,
    deleteChat,
    loadingChats,
    canDelete,
  } = useChatContext();

  const t = useT();
  const { locale } = useLocale();
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [cargandoMas, setCargandoMas] = useState(false);

  const filtered = chats.filter((c) =>
    (c.title ?? "").toLowerCase().includes(searchQuery.toLowerCase()),
  );
  const grouped = groupSessionsByDate(filtered, t);

  const pedirMas = async () => {
    setCargandoMas(true);
    try {
      await cargarMasChats();
    } finally {
      setCargandoMas(false);
    }
  };

  return (
    <TooltipProvider>
      <div className="flex h-full flex-col gap-2 py-2">
        {mostrarCabecera && (
          <div className="flex items-center gap-2 px-3 pr-10 pt-3">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t.chat.history.title}
            </span>
            <Badge
              variant="secondary"
              className="h-4 px-1.5 py-0 font-mono text-[9px]"
            >
              {hayMasChats ? `${chats.length}+` : chats.length}
            </Badge>
          </div>
        )}

        <div className="px-3">
          <Button
            id="btn-new-chat"
            className="h-9 w-full cursor-pointer justify-start gap-2 rounded-lg border border-primary/25 bg-primary/10 px-3 text-[13px] font-medium text-primary hover:bg-primary/15"
            variant="ghost"
            onClick={() => {
              newChat();
              onNavegar?.();
            }}
          >
            <Plus className="size-[1.125rem] shrink-0" />
            <span className="truncate">{t.chat.history.newChat}</span>
          </Button>
        </div>

        {chats.length > 3 && (
          <div className="px-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t.chat.history.searchPlaceholder}
                className="h-8 rounded-lg border-border/50 bg-muted/40 pl-8 pr-8 text-xs focus-visible:ring-1"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label={t.chat.history.clearSearch}
                  className="absolute right-1 top-1/2 flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {searchQuery && hayMasChats && (
          <p className="px-3 text-[10px] leading-snug text-muted-foreground/80">
            {interp(t.chat.history.searchOnly, { count: chats.length })}
          </p>
        )}

        <ScrollArea className="flex-1 min-h-0 px-1">
          {loadingChats && chats.length === 0 ? (
            <div className="space-y-1 py-1" role="status">
              <p className="sr-only">{t.chat.history.loading}</p>
              {[0, 1, 2].map((n) => (
                <div
                  key={n}
                  className="mx-2 h-12 animate-pulse rounded-lg bg-muted/60"
                />
              ))}
            </div>
          ) : chats.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 py-8 text-center px-3">
              <div className="rounded-full bg-muted/60 p-3">
                <Network className="size-5 text-muted-foreground" />
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium text-foreground">
                  {t.chat.history.emptyTitle}
                </p>
                <p className="text-muted-foreground leading-relaxed">
                  {t.chat.history.emptyBody}
                </p>
              </div>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-6 text-center">
              <p className="text-xs text-muted-foreground">
                {t.chat.history.noResults} &quot;{searchQuery}&quot;
              </p>
            </div>
          ) : (
            <div className="space-y-3 pb-2">
              {grouped.map((group) => (
                <div key={group.label}>
                  <div className="sticky top-0 z-10 flex items-center gap-2 bg-card/95 px-3 pb-1.5 pt-2.5 backdrop-blur-sm">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      {group.label}
                    </span>
                    <span className="h-px flex-1 bg-border/70" />
                  </div>
                  <div className="space-y-0.5 pb-2">
                    {group.sessions.map((session) => {
                      const isActive = session.id === activeChatId;
                      return (
                        <div
                          key={session.id}
                          className={cn(
                            "group relative mx-2 flex items-stretch rounded-lg transition-colors duration-150",
                            isActive
                              ? "bg-accent/70 text-accent-foreground"
                              : "hover:bg-muted/60",
                          )}
                        >
                          {isActive && (
                            <div className="absolute left-0 top-2 bottom-2 w-[3px] rounded-full bg-primary" />
                          )}

                          <button
                            type="button"
                            id={`chat-session-${session.id}`}
                            onClick={() => {
                              selectChat(session.id);
                              onNavegar?.();
                            }}
                            className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 rounded-lg py-2 pl-3 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <span
                              className={cn(
                                "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background/60 text-muted-foreground transition-colors",
                                isActive
                                  ? "border-primary/25 bg-primary/10 text-primary"
                                  : "border-border/60",
                              )}
                            >
                              <MessageSquare className="size-4" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span
                                title={session.title ?? t.chat.history.noTitle}
                                className={cn(
                                  "line-clamp-2 text-[12.5px] leading-snug",
                                  isActive
                                    ? "font-semibold text-foreground"
                                    : "font-medium text-foreground/85 group-hover:text-foreground",
                                )}
                              >
                                {session.title ?? t.chat.history.noTitle}
                              </span>
                              <span className="mt-1 block font-mono text-[10px] leading-none text-muted-foreground/80">
                                {formatRelativeTime(
                                  new Date(
                                    session.updatedAt ?? session.createdAt,
                                  ),
                                  t,
                                  locale,
                                )}
                              </span>
                            </span>
                          </button>

                          {canDelete && (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  id={`btn-delete-session-${session.id}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDeleteTarget(session.id);
                                  }}
                                  aria-label={t.chat.history.deleteAria}
                                  className="my-auto mr-1.5 flex size-8 shrink-0 cursor-pointer items-center justify-center self-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  <Trash2 className="size-4" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="right" className="text-xs">
                                {t.chat.history.deleteTitle}
                              </TooltipContent>
                            </Tooltip>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {hayMasChats && chats.length > 0 && (
            <div className="px-2 pb-2">
              <Button
                id="btn-load-more-chats"
                variant="outline"
                size="sm"
                disabled={cargandoMas}
                onClick={() => void pedirMas()}
                className="h-8 w-full cursor-pointer rounded-lg text-xs text-muted-foreground"
              >
                {cargandoMas
                  ? t.chat.history.loadingMore
                  : t.chat.history.loadMore}
              </Button>
            </div>
          )}
        </ScrollArea>
      </div>

      <Dialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <Trash2 className="size-4 text-destructive" />
              {t.chat.history.deleteTitle}
            </DialogTitle>
            <DialogDescription className="text-sm">
              {t.chat.history.deleteDescription}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs cursor-pointer"
              onClick={() => setDeleteTarget(null)}
            >
              {t.common.cancel}
            </Button>
            <Button
              id="btn-confirm-delete"
              size="sm"
              className="h-8 cursor-pointer text-xs bg-destructive hover:bg-destructive/90 text-destructive-foreground"
              onClick={() => {
                if (deleteTarget) {
                  void deleteChat(deleteTarget);
                  setDeleteTarget(null);
                }
              }}
            >
              {t.chat.history.deleteConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}

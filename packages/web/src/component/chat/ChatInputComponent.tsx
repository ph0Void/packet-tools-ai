"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import { useChatContext, type EnvioMensaje } from "@/context/ChatContext";
import type { ChatAttachment } from "@/hooks/useCiscoChat";
import { getConnectionDevices } from "@/service/TerminalSessionService";
import { getSkillsParaMencion } from "@/service/client/SkillMentionService";
import { getMcpParaMencion } from "@/service/client/McpMentionService";
import type { DeviceProvider } from "@/service/DeviceProviderService";
import { notifyError } from "@/lib/notify";
import { DATA_EVENTS, subscribeDataEvent } from "@/lib/dataEvents";
import { useUiStore } from "@/store/uiStore";
import { interp } from "@/i18n/interp";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";

import {
  PromptInput,
  PromptInputBody,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputHeader,
  PromptInputTools,
  usePromptInputAttachments,
  type PromptInputMessage,
} from "@/components/ai-elements/prompt-input";

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import { ArrowRight, Ban, Paperclip } from "lucide-react";

import AttachedImagePreviews from "./items/AttachedImagePreviews";
import {
  ACCEPT_ADJUNTOS,
  esAdjuntoAvif,
  mimeEfectivo,
  normalizarMime,
  tipoDeMime,
} from "./adjuntos";
import { convertirAdjuntoAWebp } from "./convertirAdjunto";
import { McpSelector } from "./items/McpSelector";
import {
  MentionList,
  insertarMencia,
  useClickOutside,
  useMentionAutocomplete,
  type MentionMcp,
  type MentionSkill,
} from "./items/MentionAutocomplete";

const MAX_ATTACHMENTS = 4;

const MAX_ADJUNTO_BYTES = 10 * 1024 * 1024;

const CLASE_KBD =
  "rounded border border-border bg-muted/40 px-1 py-px font-mono text-[10.5px] text-muted-foreground";

// Los AVIF se convierten a WebP en el navegador. Los demás archivos solo
// completan su mime desde la extensión cuando el navegador no informa uno
// útil (vacío o `application/octet-stream`): sin eso, un `.md` llegaría al
// servidor como `application/octet-stream` y sería rechazado. Un mime
// presente y no admitido nunca se sobrescribe: lo rechaza el accept.
async function transformarAdjunto(file: File): Promise<File> {
  if (esAdjuntoAvif(file)) {
    return convertirAdjuntoAWebp(file, MAX_ADJUNTO_BYTES);
  }
  const efectivo = mimeEfectivo(file);
  return efectivo === normalizarMime(file.type)
    ? file
    : new File([file], file.name, {
        lastModified: file.lastModified,
        type: efectivo,
      });
}

class EnvioNoRealizado extends Error {
  constructor(motivo: string) {
    super(`El envío no se realizó: ${motivo}`);
    this.name = "EnvioNoRealizado";
  }
}

function AttachButton() {
  const t = useT();
  const attachments = usePromptInputAttachments();

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={t.chat.input.attachAria}
          onClick={() => attachments.openFileDialog()}
          className="size-7 rounded-md cursor-pointer inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors duration-150"
        >
          <Paperclip className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">
        {interp(t.chat.input.attachTooltip, { max: MAX_ATTACHMENTS })}
      </TooltipContent>
    </Tooltip>
  );
}

interface ChatAgentSelectorProps {
  children?: React.ReactNode;
  compact?: boolean;
}

export function ChatInputComponent({
  children,
  compact = false,
}: ChatAgentSelectorProps) {
  const t = useT();
  const {
    sendMessage,
    stop,
    isStreaming,
    messages,
    continuationPending,
    continuarTarea,
    finalTurno,
  } = useChatContext();
  const [devices, setDevices] = useState<DeviceProvider[]>([]);
  const [skills, setSkills] = useState<MentionSkill[]>([]);
  const [mcpServers, setMcpServers] = useState<MentionMcp[]>([]);

  const [texto, setTexto] = useState("");
  const chatDraft = useUiStore((estado) => estado.chatDraft);

  const mostrarHints =
    texto.trim().length === 0 && messages.length === 0 && !isStreaming;
  const contenedorRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const {
    abierto,
    items,
    resaltado,
    inicio,
    cursor,
    itemResaltado,
    alCambiar,
    alPulsarTecla,
    cerrar,
  } = useMentionAutocomplete(devices, skills, mcpServers);

  useClickOutside(abierto, cerrar, contenedorRef);

  useEffect(() => {
    let vigente = true;
    getConnectionDevices()
      .then((lista) => {
        if (vigente) setDevices(Array.isArray(lista) ? lista : []);
      })
      .catch(() => {});

    getSkillsParaMencion().then((lista) => {
      if (vigente) setSkills(lista);
    });

    getMcpParaMencion().then((lista) => {
      if (vigente) setMcpServers(lista);
    });
    return () => {
      vigente = false;
    };
  }, []);

  useEffect(() => {
    let vigente = true;
    const desuscribir = subscribeDataEvent(DATA_EVENTS.mcp, () => {
      getMcpParaMencion().then((lista) => {
        if (vigente) setMcpServers(lista);
      });
    });
    return () => {
      vigente = false;
      desuscribir();
    };
  }, []);

  useEffect(() => {
    if (chatDraft === null) return;
    useUiStore.getState().consumeChatDraft();
    queueMicrotask(() => {
      setTexto(chatDraft);
      requestAnimationFrame(() => textareaRef.current?.focus());
    });
  }, [chatDraft]);

  const registrarTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    textareaRef.current = el;
  }, []);

  const insertarMencion = useCallback(
    (token: string) => {
      const { texto: nuevo, posicion } = insertarMencia(
        texto,
        inicio,
        cursor,
        token,
      );
      setTexto(nuevo);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(posicion, posicion);
      });
    },
    [texto, inicio, cursor],
  );

  const manejarCambio = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => {
      const valor = e.currentTarget.value;
      const posicion = e.currentTarget.selectionStart ?? valor.length;
      setTexto(valor);
      alCambiar(valor, posicion);
    },
    [alCambiar],
  );

  const manejarTecla = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (!abierto) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        alPulsarTecla(e);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        alPulsarTecla(e);
        if (itemResaltado) {
          e.preventDefault();
          insertarMencion(itemResaltado.token);
        }
        return;
      }
      if (e.key === "Escape") alPulsarTecla(e);
    },
    [abierto, alPulsarTecla, itemResaltado, insertarMencion],
  );

  const handleSubmit = useCallback(
    async (message: PromptInputMessage) => {
      if (isStreaming) throw new EnvioNoRealizado("ya hay un turno en curso");

      const text = message.text ?? "";
      const files = message.files ?? [];
      if (!text.trim() && files.length === 0) {
        throw new EnvioNoRealizado("no hay nada que enviar");
      }

      const attachments: ChatAttachment[] = files.map((f) => {
        return {
          fileName: f.filename || "archivo",
          fileType: tipoDeMime(f.mediaType) ?? "DOCUMENT",
          ...(f.mediaType ? { mimeType: f.mediaType } : {}),

          ...(f.url ? { fileUrl: f.url } : {}),
        };
      });

      let resultado: EnvioMensaje;
      try {
        resultado = await sendMessage(text, attachments);
      } catch {
        notifyError(t.chat.input.sendError, { duration: Infinity });
        throw new EnvioNoRealizado("fallo de red");
      }
      if (!resultado.enviado) {
        throw new EnvioNoRealizado(resultado.motivo ?? "rechazado");
      }

      setTexto("");
    },
    [isStreaming, sendMessage, t.chat.input.sendError],
  );

  return (
    <TooltipProvider>
      <div className="border-t border-border/40 bg-background/80 backdrop-blur-md">
        <div
          className={cn(
            "mx-auto w-full max-w-[52rem]",
            compact ? "px-3 py-3" : "px-4 py-3 sm:px-6 sm:py-4",
          )}
        >
        {continuationPending && !isStreaming && (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
            <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
              {t.chat.input.continueNotice}
            </p>
            <button
              type="button"
              id="btn-continue-task"
              onClick={() => void continuarTarea()}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary transition-colors duration-150 hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <ArrowRight className="size-3.5" />
              {t.chat.input.continueTask}
            </button>
          </div>
        )}

        {!isStreaming && finalTurno === "cancelado" && (
          <p className="mb-2 flex items-center gap-1.5 text-xs leading-relaxed text-muted-foreground">
            <Ban className="size-3.5 shrink-0" />
            <span className="min-w-0">
              {t.chat.input.cancelledNotice}
            </span>
          </p>
        )}

        <div ref={contenedorRef} className="relative">
          <PromptInput
            onSubmit={handleSubmit}
            multiple
            maxFiles={MAX_ATTACHMENTS}
            maxFileSize={MAX_ADJUNTO_BYTES}
            onError={(err) =>
              notifyError(
                err.code === "max_files"
                  ? interp(t.chat.input.maxFiles, { max: MAX_ATTACHMENTS })
                  : err.code === "max_file_size"
                    ? interp(t.chat.input.maxFileSize, {
                        size: Math.round(
                          MAX_ADJUNTO_BYTES / (1024 * 1024),
                        ),
                      })
                    : err.code === "transform"
                      ? t.chat.input.avifConversionFailed
                      : t.chat.input.unsupportedType,
              )
            }
            accept={ACCEPT_ADJUNTOS}
            transformFile={transformarAdjunto}
            className="rounded-lg border border-border bg-card shadow-sm transition-all duration-150 focus-within:border-primary/50 focus-within:ring-[3px] focus-within:ring-primary/14"
          >
            <PromptInputHeader>
              <AttachedImagePreviews />
            </PromptInputHeader>

            <PromptInputBody>
              <PromptInputTextarea
                ref={registrarTextarea}
                value={texto}
                placeholder={t.chat.input.placeholder}
                className="max-h-[180px] min-h-[52px] resize-none bg-transparent px-4 pt-[12px] text-[15px] leading-relaxed md:text-[15px] placeholder:text-muted-foreground"
                onChange={manejarCambio}
                onKeyDown={manejarTecla}
                onClick={(e) =>
                  alCambiar(
                    e.currentTarget.value,
                    e.currentTarget.selectionStart ?? 0,
                  )
                }
              />
            </PromptInputBody>

            <PromptInputFooter className="flex-wrap gap-x-2 gap-y-1.5 px-2 py-[7px]">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <McpSelector />
                {children}
              </div>

              <PromptInputTools className="ml-auto shrink-0 justify-end gap-1.5">
                <AttachButton />

                <PromptInputSubmit
                  id="btn-send-message"
                  status={isStreaming ? "streaming" : "ready"}
                  onStop={stop}
                  className="size-7 cursor-pointer rounded-md"
                />
              </PromptInputTools>
            </PromptInputFooter>
          </PromptInput>

          <MentionList
            abierto={abierto}
            items={items}
            resaltado={resaltado}
            onSelect={(item) => {
              cerrar();
              insertarMencion(item.token);
            }}
            className="bottom-full mb-2"
          />
        </div>

        {mostrarHints && (
          <p className="flex flex-wrap items-center gap-1.5 px-1 pt-2 text-[11.5px] text-muted-foreground">
            <span
              className={cn(
                "items-center gap-1.5",
                compact ? "hidden" : "hidden sm:inline-flex",
              )}
            >
              <kbd className={CLASE_KBD}>Enter</kbd>
              <span>{t.chat.input.hints.send}</span>
              <kbd className={CLASE_KBD}>Shift</kbd>
              <span>+</span>
              <kbd className={CLASE_KBD}>Enter</kbd>
              <span>{t.chat.input.hints.newline}</span>
              <kbd className={CLASE_KBD}>@</kbd>
              <span>{t.chat.input.hints.mentions}</span>
            </span>
            <span
              className={cn(
                "inline-flex flex-wrap items-center gap-1.5",
                compact ? "" : "sm:hidden",
              )}
            >
              <kbd className={CLASE_KBD}>Enter</kbd>
              <span>{t.chat.input.hints.send}</span>
              <kbd className={CLASE_KBD}>@</kbd>
              <span>{t.chat.input.hints.mentions}</span>
            </span>
          </p>
        )}
        </div>
      </div>
    </TooltipProvider>
  );
}

"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ListTodo,
  LoaderCircle,
} from "lucide-react";
import type { PlanTodo } from "@/hooks/useCiscoChat";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { planIncompleto, progresoPlan } from "../planProgreso";

export function PlanTodos({
  todos,
  className,
  defaultOpen = true,
  isStreaming = false,
}: {
  todos: PlanTodo[];
  className?: string;
  defaultOpen?: boolean;
  isStreaming?: boolean;
}) {
  const [abierto, setAbierto] = useState(defaultOpen);
  const t = useT();
  if (todos.length === 0) return null;

  const completados = todos.filter((todo) => todo.status === "completed").length;
  const progreso = progresoPlan(todos);
  const sinCompletar = completados < todos.length;
  const incompleto = planIncompleto(todos, isStreaming);

  return (
    <div
      className={cn(
        "w-full max-w-full overflow-hidden rounded-[10px] border border-border bg-card",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setAbierto((v) => !v)}
        className="flex min-h-9 w-full cursor-pointer items-center gap-3 px-4 py-2 text-left"
        aria-expanded={abierto}
      >
        <ListTodo className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.105em] text-muted-foreground">
          {t.chat.todos.title}
        </span>
        <span className="font-mono text-[10.5px] text-muted-foreground">
          {completados}/{todos.length}
        </span>
        <span className="h-[3px] w-full max-w-[120px] flex-1 overflow-hidden rounded-full bg-border">
          <span
            className={cn(
              "block h-full rounded-full transition-[width] duration-500",
              sinCompletar ? "bg-warning" : "bg-success",
            )}
            style={{ width: `${progreso}%` }}
          />
        </span>
        <span className="flex-1" />
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
            abierto && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>

      {abierto && (
        <>
          <ul className="border-t border-border px-0 pb-2">
            {todos.map((todo) => (
              <li
                key={todo.id}
                className={cn(
                  "flex items-start gap-3 px-4 py-[5px] text-[12.5px]",
                  todo.status === "completed" && "text-muted-foreground line-through decoration-border",
                  todo.status === "in_progress" && "font-medium text-foreground",
                  todo.status === "pending" && "text-muted-foreground",
                )}
              >
                {todo.status === "completed" ? (
                  <Check className="mt-[3px] size-3.5 shrink-0 text-success" aria-hidden="true" />
                ) : todo.status === "in_progress" && isStreaming ? (
                  <LoaderCircle className="mt-[3px] size-3.5 shrink-0 animate-spin text-warning" aria-hidden="true" />
                ) : todo.status === "in_progress" ? (
                  <AlertTriangle className="mt-[3px] size-3.5 shrink-0 text-warning" aria-hidden="true" />
                ) : (
                  <span
                    className="mt-[7px] size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
                    aria-hidden="true"
                  />
                )}
                <span className="min-w-0 break-words leading-relaxed">{todo.content}</span>
              </li>
            ))}
          </ul>

          {incompleto && (
            <div className="border-t border-border px-4 py-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-wide text-warning">
                <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                {t.chat.todos.incomplete}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default PlanTodos;

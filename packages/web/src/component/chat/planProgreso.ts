import type { PlanTodo } from "@/hooks/useCiscoChat";

/** Progreso del plan en porcentaje; un plan vacío no está en marcha. */
export function progresoPlan(todos: readonly PlanTodo[]): number {
  if (todos.length === 0) return 0;
  const completados = todos.filter((todo) => todo.status === "completed").length;
  return Math.round((completados / todos.length) * 100);
}

/**
 * Un plan solo se marca incompleto cuando la respuesta ya no está en streaming:
 * durante el stream los pasos pendientes son normales y no deben parecer un fallo.
 */
export function planIncompleto(
  todos: readonly PlanTodo[],
  isStreaming = false,
): boolean {
  return (
    !isStreaming &&
    todos.length > 0 &&
    todos.some((todo) => todo.status !== "completed")
  );
}

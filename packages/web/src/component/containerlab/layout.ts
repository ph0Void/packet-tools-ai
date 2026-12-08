export const EDITOR_MIN_WIDTH = 280;
export const CANVAS_MIN_WIDTH = 320;
export const EDITOR_MAX_WIDTH = 900;
export const EDITOR_DEFAULT_WIDTH = 440;

export const CONSOLE_MIN_HEIGHT = 110;
export const CONSOLE_DEFAULT_HEIGHT = 220;
export const CONSOLE_MAX_HEIGHT = 720;
export const CONSOLE_MAX_VH = 0.55;
export const CONSOLE_COLLAPSED_HEIGHT = 38;

export const LAYOUT_STEP = 16;
export const LAYOUT_STEP_LARGE = 64;

export const ANCHO_REFERENCIA = EDITOR_MAX_WIDTH + CANVAS_MIN_WIDTH;
export const ALTO_REFERENCIA = CONSOLE_MAX_HEIGHT / CONSOLE_MAX_VH;

export interface ContainerlabLayout {
  editorWidth: number;
  consoleHeight: number;
  editorCollapsed: boolean;
  canvasCollapsed: boolean;
  consoleCollapsed: boolean;
}

export type CollapseField = "editorCollapsed" | "canvasCollapsed" | "consoleCollapsed";

export const LAYOUT_DEFAULTS: Readonly<ContainerlabLayout> = Object.freeze({
  editorWidth: EDITOR_DEFAULT_WIDTH,
  consoleHeight: CONSOLE_DEFAULT_HEIGHT,
  editorCollapsed: true,
  canvasCollapsed: false,
  consoleCollapsed: true,
});

function numeroSeguro(valor: unknown, respaldo: number): number {
  return typeof valor === "number" && Number.isFinite(valor) ? valor : respaldo;
}

function booleanoSeguro(valor: unknown, respaldo: boolean): boolean {
  return typeof valor === "boolean" ? valor : respaldo;
}

export function clampEditorWidth(value: unknown, containerWidth: unknown): number {
  const deseado = numeroSeguro(value, EDITOR_DEFAULT_WIDTH);
  const contenedor = numeroSeguro(containerWidth, 0);
  const maximo = Math.max(
    EDITOR_MIN_WIDTH,
    Math.min(EDITOR_MAX_WIDTH, Math.floor(contenedor) - CANVAS_MIN_WIDTH),
  );
  return Math.round(Math.min(maximo, Math.max(EDITOR_MIN_WIDTH, deseado)));
}

export function clampConsoleHeight(value: unknown, viewportHeight: unknown): number {
  const deseado = numeroSeguro(value, CONSOLE_DEFAULT_HEIGHT);
  const viewport = numeroSeguro(viewportHeight, 0);
  const maximo =
    viewport > 0
      ? Math.max(
          CONSOLE_MIN_HEIGHT,
          Math.min(CONSOLE_MAX_HEIGHT, Math.round(viewport * CONSOLE_MAX_VH)),
        )
      : CONSOLE_DEFAULT_HEIGHT;
  return Math.round(Math.min(maximo, Math.max(CONSOLE_MIN_HEIGHT, deseado)));
}

export function normalizarLayout(raw: unknown): ContainerlabLayout {
  const datos = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    editorWidth: clampEditorWidth(datos.editorWidth, ANCHO_REFERENCIA),
    consoleHeight: clampConsoleHeight(datos.consoleHeight, ALTO_REFERENCIA),
    editorCollapsed: booleanoSeguro(datos.editorCollapsed, LAYOUT_DEFAULTS.editorCollapsed),
    canvasCollapsed: booleanoSeguro(datos.canvasCollapsed, LAYOUT_DEFAULTS.canvasCollapsed),
    consoleCollapsed: booleanoSeguro(datos.consoleCollapsed, LAYOUT_DEFAULTS.consoleCollapsed),
  };
}

export function migrarLayout(raw: unknown): ContainerlabLayout {
  return {
    ...normalizarLayout(raw),
    editorCollapsed: LAYOUT_DEFAULTS.editorCollapsed,
    consoleCollapsed: LAYOUT_DEFAULTS.consoleCollapsed,
  };
}

export function layoutInicial(): ContainerlabLayout {
  return { ...LAYOUT_DEFAULTS };
}

export function alternarColapso(
  layout: ContainerlabLayout,
  campo: CollapseField,
): ContainerlabLayout {
  return { ...layout, [campo]: !layout[campo] };
}

export function resetEditorWidth(): number {
  return EDITOR_DEFAULT_WIDTH;
}

export function resetConsoleHeight(): number {
  return CONSOLE_DEFAULT_HEIGHT;
}

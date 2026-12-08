import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  ALTO_REFERENCIA,
  ANCHO_REFERENCIA,
  alternarColapso,
  clampConsoleHeight,
  clampEditorWidth,
  layoutInicial,
  migrarLayout,
  normalizarLayout,
  type ContainerlabLayout,
} from "@/component/containerlab/layout";

interface ContainerlabLayoutState extends ContainerlabLayout {
  setEditorWidth: (valor: number, containerWidth?: number) => void;
  setConsoleHeight: (valor: number, viewportHeight?: number) => void;
  toggleEditor: () => void;
  toggleCanvas: () => void;
  toggleConsole: () => void;
  setConsoleCollapsed: (colapsado: boolean) => void;
  resetLayout: () => void;
}

export const useContainerlabLayoutStore = create<ContainerlabLayoutState>()(
  persist(
    (set) => ({
      ...layoutInicial(),

      setEditorWidth: (valor, containerWidth = ANCHO_REFERENCIA) =>
        set({ editorWidth: clampEditorWidth(valor, containerWidth) }),

      setConsoleHeight: (valor, viewportHeight = ALTO_REFERENCIA) =>
        set({ consoleHeight: clampConsoleHeight(valor, viewportHeight) }),

      toggleEditor: () => set((estado) => alternarColapso(estado, "editorCollapsed")),
      toggleCanvas: () => set((estado) => alternarColapso(estado, "canvasCollapsed")),
      toggleConsole: () => set((estado) => alternarColapso(estado, "consoleCollapsed")),
      setConsoleCollapsed: (colapsado) => set({ consoleCollapsed: colapsado }),

      resetLayout: () => set(layoutInicial()),
    }),
    {
      name: "containerlab-layout-storage",
      version: 2,
      migrate: (persistido) => migrarLayout(persistido),
      partialize: (estado) => ({
        editorWidth: estado.editorWidth,
        consoleHeight: estado.consoleHeight,
        editorCollapsed: estado.editorCollapsed,
        canvasCollapsed: estado.canvasCollapsed,
        consoleCollapsed: estado.consoleCollapsed,
      }),
      merge: (persistido, actual) => ({ ...actual, ...normalizarLayout(persistido) }),
    },
  ),
);

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { normalizeVersion, UPDATE_SNOOZE_MS } from "@/lib/appUpdate";
import {
  DEFAULT_FONT_SIZE,
  esFontSizeValido,
  type FontSizeKey,
} from "@/lib/fontSize";

export const CHAT_PANEL_MIN_WIDTH = 320;
export const CHAT_PANEL_MAX_WIDTH = 760;
export const CHAT_PANEL_DEFAULT_WIDTH = 420;

interface stateUIStore {
  theme: "light" | "dark";
  fontSize: FontSizeKey;
  isMenuOpen: boolean;

  isChatPanelOpen: boolean;

  chatPanelWidth: number;

  chatDraft: string | null;

  updateSnoozedVersion: string | null;
  updateSnoozedUntil: number | null;
  updateDismissedVersion: string | null;

  openMenu: () => void;
  closeMenu: () => void;
  toggleMenu: () => void;
  changeTheme: () => void;
  setFontSize: (fontSize: FontSizeKey) => void;
  openChatPanel: () => void;
  closeChatPanel: () => void;
  toggleChatPanel: () => void;
  setChatPanelWidth: (width: number) => void;
  setChatDraft: (text: string) => void;
  consumeChatDraft: () => string | null;
  snoozeUpdate: (version: string | null) => void;
  dismissUpdate: (version: string | null) => void;
}

export const useUiStore = create<stateUIStore>()(
  persist(
    (set, get) => ({

      theme: "dark",
      fontSize: DEFAULT_FONT_SIZE,
      isMenuOpen: false,
      isChatPanelOpen: false,
      chatPanelWidth: CHAT_PANEL_DEFAULT_WIDTH,
      chatDraft: null,
      updateSnoozedVersion: null,
      updateSnoozedUntil: null,
      updateDismissedVersion: null,

      openMenu: () => set({ isMenuOpen: true }),
      closeMenu: () => set({ isMenuOpen: false }),
      toggleMenu: () => set((s) => ({ isMenuOpen: !s.isMenuOpen })),
      changeTheme: () =>
        set((state) => ({
          theme: state.theme === "light" ? "dark" : "light",
        })),

      setFontSize: (fontSize) =>
        set({
          fontSize: esFontSizeValido(fontSize)
            ? fontSize
            : DEFAULT_FONT_SIZE,
        }),

      openChatPanel: () => set({ isChatPanelOpen: true }),
      closeChatPanel: () => set({ isChatPanelOpen: false }),
      toggleChatPanel: () =>
        set((state) => ({ isChatPanelOpen: !state.isChatPanelOpen })),

      setChatPanelWidth: (width) =>
        set({
          chatPanelWidth: Math.min(
            CHAT_PANEL_MAX_WIDTH,
            Math.max(CHAT_PANEL_MIN_WIDTH, Math.round(width)),
          ),
        }),

      setChatDraft: (text) => set({ chatDraft: text }),

      consumeChatDraft: () => {
        const actual = get().chatDraft;
        if (actual !== null) set({ chatDraft: null });
        return actual;
      },

      snoozeUpdate: (version) =>
        set({
          updateSnoozedVersion: normalizeVersion(version) || null,
          updateSnoozedUntil: Date.now() + UPDATE_SNOOZE_MS,
        }),

      dismissUpdate: (version) =>
        set({ updateDismissedVersion: normalizeVersion(version) || null }),
    }),
    {
      name: "ui-storage",

      partialize: (state) => ({
        theme: state.theme,
        fontSize: state.fontSize,
        chatPanelWidth: state.chatPanelWidth,
        updateSnoozedVersion: state.updateSnoozedVersion,
        updateSnoozedUntil: state.updateSnoozedUntil,
        updateDismissedVersion: state.updateDismissedVersion,
      }),

      merge: (persisted, current) => {
        const guardado =
          persisted !== null && typeof persisted === "object"
            ? (persisted as Partial<stateUIStore>)
            : {};
        return {
          ...current,
          ...guardado,
          fontSize: esFontSizeValido(guardado.fontSize)
            ? guardado.fontSize
            : current.fontSize,
        };
      },
    },
  ),
);

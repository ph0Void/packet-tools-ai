"use client";

import { useEffect } from "react";
import { DEFAULT_FONT_SIZE, esFontSizeValido } from "@/lib/fontSize";
import { useUiStore } from "@/store/uiStore";

export default function FontSizeSync() {
  const fontSize = useUiStore((s) => s.fontSize);

  useEffect(() => {
    document.documentElement.dataset.fontSize = esFontSizeValido(fontSize)
      ? fontSize
      : DEFAULT_FONT_SIZE;
  }, [fontSize]);

  return null;
}

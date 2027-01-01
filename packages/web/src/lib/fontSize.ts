export const FONT_SIZES = ["xs", "sm", "md", "lg", "xl"] as const;
export type FontSizeKey = (typeof FONT_SIZES)[number];
export const DEFAULT_FONT_SIZE: FontSizeKey = "md";
export const FONT_SIZE_SCALE: Record<FontSizeKey, number> = {
  xs: 0.875,
  sm: 0.9375,
  md: 1,
  lg: 1.125,
  xl: 1.25,
};

export function esFontSizeValido(valor: unknown): valor is FontSizeKey {
  return (
    typeof valor === "string" &&
    (FONT_SIZES as readonly string[]).includes(valor)
  );
}

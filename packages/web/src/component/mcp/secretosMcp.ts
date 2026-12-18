export interface MapaSecretosNormalizado {
  mapa: Record<string, string>;
  /** `true` cuando llegó un string (backend viejo): hay secretos guardados cuyas claves no se pueden listar. */
  secretosSinListar: boolean;
}

/**
 * Único punto de normalización defensiva de `env`/`headers`.
 * - Un mapa (`Record<string, string>`) pasa intacto (solo entradas string).
 * - Un string (p. ej. `"[configured]"` del backend anterior) NUNCA se itera
 *   carácter a carácter: se trata como `{}` y se marca `secretosSinListar`
 *   para que la UI avise en vez de pintar claves `0`…`n`.
 * - `null`/`undefined`/arrays/otros tipos → `{}` sin aviso.
 */
export function normalizarMapaSecretos(valor: unknown): MapaSecretosNormalizado {
  if (typeof valor === "string") {
    return { mapa: {}, secretosSinListar: valor.length > 0 };
  }
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) {
    return { mapa: {}, secretosSinListar: false };
  }
  const mapa: Record<string, string> = {};
  for (const [clave, valorEntrada] of Object.entries(valor)) {
    if (typeof valorEntrada === "string") {
      mapa[clave] = valorEntrada;
    }
  }
  return { mapa, secretosSinListar: false };
}

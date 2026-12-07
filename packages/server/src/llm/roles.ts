/** Permisos por defecto cuando el proveedor no declara `userPermission`. */
export const DEFAULT_MODEL_PERMISSIONS = "STAFF,ADMIN,CLIENT";

/**
 * Decide si un rol puede usar un proveedor.
 * - `undefined`/`null` usa `DEFAULT_MODEL_PERMISSIONS` (compatibilidad con filas antiguas).
 * - Cadena vacía o lista sin entradas válidas → `false` (fail closed).
 * - Acepta el rol exacto o `ALL`.
 */
export function providerAllowsRole(
  userPermission: string | null | undefined,
  role: string,
): boolean {
  const raw =
    userPermission === undefined || userPermission === null
      ? DEFAULT_MODEL_PERMISSIONS
      : userPermission;
  const permissions = raw
    .split(",")
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
  if (permissions.length === 0) return false;
  const target = (role ?? "").trim().toUpperCase();
  if (!target) return false;
  return permissions.includes(target) || permissions.includes("ALL");
}

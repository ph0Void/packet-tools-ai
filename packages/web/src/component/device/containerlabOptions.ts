/** Opciones compartidas por el formulario (cliente) y la acción de servidor. */
export const CONTAINERLAB_MODES = ["auto", "local", "wsl", "ssh"] as const;

export type ContainerlabMode = (typeof CONTAINERLAB_MODES)[number];

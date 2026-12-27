// Conversión AVIF → WebP en el navegador: el servidor y la API del modelo no
// admiten AVIF, pero Chromium sí lo decodifica. Solo se importa desde
// componentes cliente; `adjuntos.ts` (puro, verificado en Node) no lo conoce.

const LADO_MAXIMO_WEBP = 4096;

const PIXELES_MAXIMOS_WEBP = LADO_MAXIMO_WEBP * LADO_MAXIMO_WEBP;

// Mismo tope que `ATTACHMENT_MAX_BYTES` en el servidor (10 MB): un AVIF mayor
// ni siquiera llega al modelo, así que no merece decodificarse.
export const LIMITE_BYTES_CONVERSION_AVIF = 10 * 1024 * 1024;

export class ErrorConversionAvif extends Error {
  readonly codigo = "CONVERSION_AVIF_FALLIDA" as const;
  readonly causa: unknown;

  constructor(causa?: unknown) {
    super("No se pudo convertir la imagen AVIF a WebP.");
    this.name = "ErrorConversionAvif";
    this.causa = causa;
  }
}

function nombreConExtensionWebp(nombre: string): string {
  const limpio = nombre.trim();
  if (!limpio) return "archivo.webp";
  return /\.avif$/i.test(limpio)
    ? limpio.replace(/\.avif$/i, ".webp")
    : `${limpio}.webp`;
}

interface OrigenImagen {
  fuente: CanvasImageSource;
  ancho: number;
  alto: number;
  cerrar: () => void;
}

async function origenConCreateImageBitmap(file: File): Promise<OrigenImagen> {
  const bitmap = await createImageBitmap(file);
  return {
    fuente: bitmap,
    ancho: bitmap.width,
    alto: bitmap.height,
    cerrar: () => bitmap.close?.(),
  };
}

async function origenConImg(file: File): Promise<OrigenImagen> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    // oxlint-disable-next-line eslint-plugin-promise(avoid-new)
    await new Promise<void>((resolve, reject) => {
      img.addEventListener(
        "load",
        () => resolve(),
        { once: true },
      );
      img.addEventListener(
        "error",
        () => reject(new Error("No se pudo cargar la imagen AVIF.")),
        { once: true },
      );
      img.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) {
      throw new Error("La imagen AVIF no tiene dimensiones válidas.");
    }
    return {
      fuente: img,
      ancho: img.naturalWidth,
      alto: img.naturalHeight,
      cerrar: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function convertirAdjuntoAWebp(
  file: File,
  maxBytes: number = LIMITE_BYTES_CONVERSION_AVIF,
): Promise<File> {
  if (file.size > maxBytes) {
    throw new ErrorConversionAvif();
  }

  let origen: OrigenImagen;
  try {
    origen =
      typeof createImageBitmap === "function"
        ? await origenConCreateImageBitmap(file)
        : await origenConImg(file);
  } catch (errorBitmap) {
    try {
      origen = await origenConImg(file);
    } catch {
      throw new ErrorConversionAvif(errorBitmap);
    }
  }

  try {
    // Tope de píxeles antes de crear el canvas: un AVIF de 50000×50000 no
    // debe traducirse en un RGBA de gigabytes.
    if (
      !origen.ancho ||
      !origen.alto ||
      origen.ancho * origen.alto > PIXELES_MAXIMOS_WEBP
    ) {
      throw new ErrorConversionAvif();
    }
    const escala = Math.min(
      1,
      LADO_MAXIMO_WEBP / Math.max(origen.ancho, origen.alto),
    );
    const ancho = Math.max(1, Math.round(origen.ancho * escala));
    const alto = Math.max(1, Math.round(origen.alto * escala));

    const canvas = document.createElement("canvas");
    canvas.width = ancho;
    canvas.height = alto;
    const contexto = canvas.getContext("2d");
    if (!contexto) {
      throw new ErrorConversionAvif();
    }
    let blob: Blob | null = null;
    try {
      contexto.drawImage(origen.fuente, 0, 0, ancho, alto);

      // oxlint-disable-next-line eslint-plugin-promise(avoid-new)
      blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, "image/webp", 0.9);
      });
    } finally {
      // Soltar el RGBA del canvas en vez de esperar al GC.
      canvas.width = 0;
      canvas.height = 0;
    }
    if (!blob || (blob.type && blob.type.toLowerCase() !== "image/webp")) {
      throw new ErrorConversionAvif();
    }

    return new File([blob], nombreConExtensionWebp(file.name), {
      lastModified: file.lastModified,
      type: "image/webp",
    });
  } finally {
    origen.cerrar();
  }
}

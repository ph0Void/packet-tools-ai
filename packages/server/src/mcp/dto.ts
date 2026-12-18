const MARCA_SECRETO = "[configured]";

/** Un parámetro de query es secreto si su nombre lo delata, en cualquier capitalización. */
function esClaveSecreta(nombre: string): boolean {
  const clave = nombre.trim().toLowerCase();
  if (!clave) return false;
  if (clave === "key" || clave.endsWith("_key") || clave.endsWith("-key")) return true;
  return /token|secret|passw|apikey|credential/.test(clave);
}

/** Valores de la URL que nunca deben aparecer en un mensaje de error. */
function valoresSensiblesDeUrl(url: string): string[] {
  let parseada: URL;
  try {
    parseada = new URL(url);
  } catch {
    return [];
  }

  const valores = new Set<string>();
  const agregar = (valor: string | null | undefined) => {
    const limpio = String(valor ?? "").trim();
    if (limpio.length < 4) return;
    valores.add(limpio);
    try {
      valores.add(decodeURIComponent(limpio));
    } catch {
      /* un valor que no decodifica no cambia la redacción */
    }
  };

  agregar(parseada.username);
  agregar(parseada.password);
  if (parseada.username || parseada.password) {
    agregar(`${parseada.username}:${parseada.password}`);
  }
  for (const [clave, valor] of parseada.searchParams.entries()) {
    if (esClaveSecreta(clave)) agregar(valor);
  }
  return [...valores];
}

/**
 * Quita de un mensaje de error cualquier aparición de la URL real del servidor y de sus
 * partes sensibles: el texto se persiste en `lastError` y se devuelve por `test`/`sync`.
 */
export function redactarUrlEnTexto(texto: string, url?: string | null): string {
  if (!texto || !url) return texto;
  let salida = texto;
  if (url.length >= 8) salida = salida.split(url).join(MARCA_SECRETO);
  for (const valor of valoresSensiblesDeUrl(url)) {
    salida = salida.split(valor).join(MARCA_SECRETO);
  }
  return salida;
}

/**
 * Versión pública de una URL de servidor MCP: enmascara el `userinfo` y los parámetros de
 * query que parezcan secretos (`token`, `key`, `apikey`, `access_token`, `password`…), y
 * conserva el resto. La URL completa sigue guardándose y usándose para conectar: esto solo
 * decide lo que se expone por la API. Una URL que no parsea devuelve `null` (nunca la
 * original, que podría llevar credenciales).
 */
export function urlPublica(url: string | null): string | null {
  if (!url) return null;

  let parseada: URL;
  try {
    parseada = new URL(url);
  } catch {
    return null;
  }

  const conCredenciales = Boolean(parseada.username) || Boolean(parseada.password);
  const partes: string[] = [];
  for (const [clave, valor] of parseada.searchParams.entries()) {
    partes.push(
      `${encodeURIComponent(clave)}=${
        esClaveSecreta(clave) ? MARCA_SECRETO : encodeURIComponent(valor)
      }`,
    );
  }

  const busqueda = partes.length > 0 ? `?${partes.join("&")}` : "";
  return `${parseada.protocol}//${conCredenciales ? `${MARCA_SECRETO}@` : ""}${parseada.host}${parseada.pathname}${busqueda}${parseada.hash}`;
}

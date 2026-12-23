/**
 * Redacción de secretos en la entrada de las tools. El evento `tool_call_start` viaja al
 * frontend y se persiste en `Message.toolCalls`/`segments`; sin esto, una tool como
 * `createDeviceProvider` expondría la contraseña del equipo en el chat y en los logs.
 *
 * La ejecución real conserva el argumento original: solo se redacta la copia que se emite.
 *
 * Límite conocido: no se redactan secretos embebidos dentro de un string de `commands`
 * (por ejemplo `username x password y`). El usuario debe ver el comando exacto que se
 * aprobará; ocultarlo convertiría la tarjeta HITL en una aprobación a ciegas.
 */

const CLAVES_SECRETAS = new Set(
  [
    "password",
    "passwd",
    "passphrase",
    "apiKey",
    "api_key",
    "token",
    "accessToken",
    "refreshToken",
    "privateKey",
    "private_key",
    "enablePassword",
    "enable_password",
    "secret",
    "clientSecret",
    "authorization",
  ].map((clave) => clave.toLowerCase()),
);

const MARCA = "[redactado]";

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

export function redactarEntradaTool(input: unknown, profundidad = 0): Record<string, unknown> {
  if (!esObjeto(input) || profundidad > 6) return {};
  return redactarObjeto(input, profundidad);
}

function redactarObjeto(
  input: Record<string, unknown>,
  profundidad: number,
): Record<string, unknown> {
  const salida: Record<string, unknown> = {};
  for (const [clave, valor] of Object.entries(input)) {
    if (CLAVES_SECRETAS.has(clave.toLowerCase())) {
      salida[clave] = MARCA;
      continue;
    }
    salida[clave] = redactarValor(valor, profundidad + 1);
  }
  return salida;
}

function redactarValor(valor: unknown, profundidad: number): unknown {
  if (profundidad > 6) return valor;
  if (Array.isArray(valor)) {
    return valor.map((item) => redactarValor(item, profundidad + 1));
  }
  if (esObjeto(valor)) return redactarObjeto(valor, profundidad);
  return valor;
}

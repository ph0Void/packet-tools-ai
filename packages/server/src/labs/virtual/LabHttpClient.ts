import http from "node:http";
import https from "node:https";
import { URL } from "node:url";
import { LabError, errorDeRed } from "./errors";

export interface LabHttpOptions {
  baseUrl: string;
  timeoutMs: number;
  tlsVerify: boolean;
}

export interface LabMultipartFile {
  field: string;
  filename: string;
  contentType: string;
  data: Buffer;
}

export interface LabHttpRequestOptions {
  json?: unknown;
  form?: Record<string, string>;
  rawBody?: Buffer;
  multipart?: {
    fields?: Record<string, string>;
    files?: LabMultipartFile[];
  };
  headers?: Record<string, string>;
  timeoutMs?: number;
  followRedirects?: boolean;
}

export interface LabHttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  /** Cuerpo binario tal cual (zip de exportación, imágenes de consola, etc.). */
  raw: Buffer;
  json: unknown;
}

function construirMultipart(cuerpo: NonNullable<LabHttpRequestOptions["multipart"]>): {
  boundary: string;
  bytes: Buffer;
} {
  const boundary = `----PacketToolsLabs${Date.now().toString(16)}${Math.random()
    .toString(16)
    .slice(2, 10)}`;
  const partes: Buffer[] = [];
  for (const [name, value] of Object.entries(cuerpo.fields ?? {})) {
    partes.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        "utf8",
      ),
    );
  }
  for (const file of cuerpo.files ?? []) {
    const nombre = file.filename.replace(/["\r\n]/g, "_");
    partes.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${nombre}"\r\n` +
          `Content-Type: ${file.contentType}\r\n\r\n`,
        "utf8",
      ),
    );
    partes.push(file.data);
    partes.push(Buffer.from("\r\n", "utf8"));
  }
  partes.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return { boundary, bytes: Buffer.concat(partes) };
}

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

const HOSTS_PROHIBIDOS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata",
  "fd00:ec2::254",
]);

export function normalizarBaseUrl(valor: string): string {
  const crudo = String(valor ?? "").trim();
  if (!crudo) {
    throw new LabError("INVALID", "La URL del servidor de laboratorio es obligatoria.");
  }
  const conEsquema = /^[a-z][a-z0-9+.-]*:\/\//i.test(crudo)
    ? crudo
    : `http://${crudo}`;

  let url: URL;
  try {
    url = new URL(conEsquema);
  } catch {
    throw new LabError(
      "INVALID",
      `La URL '${crudo}' no es válida. Usa http://IP o https://host:puerto.`,
    );
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new LabError(
      "INVALID",
      "La URL del servidor de laboratorio solo puede usar http:// o https://.",
    );
  }
  if (url.username || url.password) {
    throw new LabError(
      "INVALID",
      "No incluyas usuario ni contraseña en la URL: se configuran en los campos del servidor.",
    );
  }
  if (url.search || url.hash) {
    throw new LabError(
      "INVALID",
      "La URL del servidor de laboratorio no puede llevar query string ni fragmento.",
    );
  }
  if (HOSTS_PROHIBIDOS.has(url.hostname.toLowerCase())) {
    throw new LabError(
      "INVALID",
      "La URL apunta a un servicio de metadatos del proveedor cloud y está bloqueada.",
    );
  }

  let ruta = url.pathname.replace(/\/+$/, "");
  if (/\/api$/i.test(ruta)) ruta = ruta.slice(0, -4);
  return `${url.protocol}//${url.host}${ruta}`;
}

export function codificarRutaLab(ruta: string): string {
  const limpia = String(ruta ?? "").trim();
  if (!limpia) return "";
  const segmentos = limpia.split("/").filter((segmento) => segmento.length > 0);
  for (const segmento of segmentos) {
    let decodificado = segmento;
    try {
      decodificado = decodeURIComponent(segmento);
    } catch {
      decodificado = segmento;
    }
    if (decodificado === "." || decodificado === "..") {
      throw new LabError("INVALID", `Ruta de laboratorio no válida: ${ruta}`);
    }
  }
  return "/" + segmentos.map((segmento) => encodeURIComponent(segmento)).join("/");
}

export function unirRuta(base: string, ruta: string): string {
  const izquierda = base.replace(/\/+$/, "");
  if (!ruta) return izquierda || "/";
  return ruta.startsWith("/") ? `${izquierda}${ruta}` : `${izquierda}/${ruta}`;
}

export class LabHttpClient {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly tlsVerify: boolean;

  private readonly cookies = new Map<string, string>();

  constructor(options: LabHttpOptions) {
    this.baseUrl = normalizarBaseUrl(options.baseUrl);
    this.timeoutMs = Math.max(1_000, Number(options.timeoutMs) || 30_000);
    this.tlsVerify = options.tlsVerify !== false;
  }

  get hostname(): string {
    return new URL(this.baseUrl).hostname;
  }

  get hostConPuerto(): string {
    return new URL(this.baseUrl).host;
  }

  get origen(): string {
    const url = new URL(this.baseUrl);
    return `${url.protocol}//${url.host}`;
  }

  get tieneCookies(): boolean {
    return this.cookies.size > 0;
  }

  cookieHeader(): string {
    return [...this.cookies.entries()].map(([clave, valor]) => `${clave}=${valor}`).join("; ");
  }

  tokenCsrf(): string | null {
    const crudo = this.cookies.get("XSRF-TOKEN");
    if (!crudo) return null;
    try {
      return decodeURIComponent(crudo);
    } catch {
      return crudo;
    }
  }

  limpiarCookies(): void {
    this.cookies.clear();
  }

  borrarCookie(nombre: string): void {
    this.cookies.delete(nombre);
  }

  private guardarCookies(respuesta: http.IncomingHttpHeaders): void {
    const crudas = respuesta["set-cookie"];
    if (!crudas) return;
    for (const cruda of crudas) {
      const partes = String(cruda).split(";").map((parte) => parte.trim());
      const primera = partes[0];
      if (!primera) continue;
      const indice = primera.indexOf("=");
      if (indice <= 0) continue;
      const nombre = primera.slice(0, indice).trim();
      const valor = primera.slice(indice + 1).trim();
      if (!nombre) continue;
      if (!valor || /(?:^|;)\s*max-age=0(?:;|$)/i.test(String(cruda))) {
        this.cookies.delete(nombre);
      } else {
        this.cookies.set(nombre, valor);
      }
    }
  }

  async request(
    metodo: string,
    ruta: string,
    options: LabHttpRequestOptions = {},
  ): Promise<LabHttpResponse> {
    return this.requestInterno(metodo, ruta, options, 0);
  }

  private async requestInterno(
    metodo: string,
    ruta: string,
    options: LabHttpRequestOptions,
    redirecciones: number,
  ): Promise<LabHttpResponse> {
    const url = new URL(unirRuta(this.baseUrl, ruta));
    const esHttps = url.protocol === "https:";
    const timeoutMs = Math.max(1_000, Number(options.timeoutMs) || this.timeoutMs);

    let cuerpo: Buffer | null = null;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "PacketToolsLabs/1.0",
      ...(options.headers ?? {}),
    };

    if (options.json !== undefined) {
      cuerpo = Buffer.from(JSON.stringify(options.json), "utf8");
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(cuerpo.length);
    } else if (options.form !== undefined) {
      cuerpo = Buffer.from(
        new URLSearchParams(options.form).toString(),
        "utf8",
      );
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      headers["Content-Length"] = String(cuerpo.length);
    } else if (options.multipart !== undefined) {
      const { boundary, bytes } = construirMultipart(options.multipart);
      cuerpo = bytes;
      headers["Content-Type"] = `multipart/form-data; boundary=${boundary}`;
      headers["Content-Length"] = String(cuerpo.length);
    } else if (options.rawBody) {
      cuerpo = options.rawBody;
      headers["Content-Length"] = String(cuerpo.length);
    }

    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;

    const respuesta = await new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      text: string;
      raw: Buffer;
    }>((resolve, reject) => {
      const transporte = esHttps ? https : http;
      const peticion = transporte.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (esHttps ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: metodo.toUpperCase(),
          headers,
          ...(esHttps ? { rejectUnauthorized: this.tlsVerify } : {}),
        },
        (respuesta) => {
          const trozos: Buffer[] = [];
          let total = 0;

          respuesta.on("data", (trozo: Buffer) => {
            total += trozo.length;
            if (total > MAX_BODY_BYTES) {
              respuesta.destroy();
              reject(
                new LabError(
                  "PROVIDER",
                  "El servidor de laboratorio devolvió una respuesta demasiado grande.",
                ),
              );
              return;
            }
            trozos.push(trozo);
          });

          respuesta.on("end", () => {
            this.guardarCookies(respuesta.headers);
            const raw = Buffer.concat(trozos);
            resolve({
              status: Number(respuesta.statusCode ?? 0),
              headers: respuesta.headers,
              text: raw.toString("utf8"),
              raw,
            });
          });

          respuesta.on("error", (error) => reject(errorDeRed(error.message)));
        },
      );

      peticion.setTimeout(timeoutMs, () => {
        peticion.destroy(
          new LabError(
            "TIMEOUT",
            `El servidor de laboratorio no respondió en ${timeoutMs} ms.`,
          ),
        );
      });

      peticion.on("error", (error) => {
        if (error instanceof LabError) {
          reject(error);
          return;
        }
        reject(errorDeRed((error as NodeJS.ErrnoException).code ?? error.message));
      });

      if (cuerpo) peticion.write(cuerpo);
      peticion.end();
    });

    if (
      options.followRedirects !== false &&
      REDIRECT_STATUS.has(respuesta.status) &&
      respuesta.headers.location &&
      redirecciones < MAX_REDIRECTS
    ) {
      const destino = String(respuesta.headers.location);
      const siguiente = new URL(destino, url);
      if (siguiente.origin !== url.origin) {
        throw new LabError(
          "PROVIDER",
          "El servidor de laboratorio redirigió a otro origen; no se siguen redirecciones externas.",
        );
      }
      return this.requestInterno(
        metodo,
        `${siguiente.pathname}${siguiente.search}`,
        options,
        redirecciones + 1,
      );
    }

    let json: unknown = null;
    if (respuesta.text.trim()) {
      try {
        json = JSON.parse(respuesta.text);
      } catch {
        json = null;
      }
    }

    return {
      status: respuesta.status,
      headers: respuesta.headers,
      text: respuesta.text,
      raw: respuesta.raw,
      json,
    };
  }
}

export function mensajeDeRespuesta(respuesta: LabHttpResponse): string {
  const cuerpo = respuesta.json as Record<string, unknown> | null;
  if (cuerpo && typeof cuerpo === "object") {
    const mensaje = cuerpo.message ?? cuerpo.error ?? cuerpo.msg;
    if (typeof mensaje === "string" && mensaje.trim()) return mensaje.trim();
  }
  const texto = String(respuesta.text ?? "").replace(/\s+/g, " ").trim();
  return texto.slice(0, 300) || `HTTP ${respuesta.status}`;
}

export function codigoDeRespuesta(respuesta: LabHttpResponse): number {
  const cuerpo = respuesta.json as Record<string, unknown> | null;
  const codigo = Number(cuerpo?.code);
  return Number.isFinite(codigo) && codigo > 0 ? codigo : respuesta.status;
}

export function respuestaEsCorrecta(respuesta: LabHttpResponse): boolean {
  const cuerpo = respuesta.json as Record<string, unknown> | null;
  const status = String(cuerpo?.status ?? "").toLowerCase();
  if (respuesta.status < 200 || respuesta.status >= 400) return false;
  if (status === "fail" || status === "error" || status === "unauthorized") return false;
  const codigo = Number(cuerpo?.code);
  if (Number.isFinite(codigo) && codigo >= 400) return false;
  return true;
}

export function datosDeRespuesta<T = unknown>(respuesta: LabHttpResponse): T {
  const cuerpo = respuesta.json as Record<string, unknown> | null;
  if (cuerpo && typeof cuerpo === "object") {
    // PNetLab moderno responde `{code, status, data}` o `{code, status, update}`;
    // `nodes/add` usa `update`, no `data`. Se prefiere `data` y luego `update`.
    for (const clave of ["data", "update"] as const) {
      const valor = cuerpo[clave];
      if (valor !== undefined && valor !== null && valor !== "") return valor as T;
    }
    return cuerpo as T;
  }
  return (cuerpo ?? respuesta.text) as T;
}

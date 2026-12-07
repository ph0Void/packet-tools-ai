
import { envConfig } from "@/config/EnvConfig";
import { Logger } from "@/utils/Logger";
import { configurationError, unavailableError, McpToolError } from "@/core/errors";
import {
  findDefaultConnection,
  getConnectionById,
} from "@/connections/ConnectionStore";


const DEFAULT_PORT = 3080;


const TIMEOUT_MS = 15_000;


function normalizeBaseUrl(host?: string | null, port?: number | null): string {
  const raw = (host ?? envConfig.MCP_GNS3_URL ?? "").trim();
  if (!raw) {
    return `http://localhost:${port ?? DEFAULT_PORT}/v2`;
  }

  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `http://${raw}`);
  } catch {
    throw configurationError(
      `The GNS3 address '${raw}' is not a valid URL.`,
      "Save the GNS3 connection with host='http://IP:PORT' (or host='IP', port=3080) and try again.",
    );
  }

  if (!url.port) {
    url.port = String(port ?? (url.protocol === "https:" ? 443 : DEFAULT_PORT));
  }

  const pathname = url.pathname.replace(/\/+$/, "");
  url.pathname = pathname.endsWith("/v2") ? pathname : `${pathname}/v2`;
  return url.toString().replace(/\/+$/, "");
}


interface Gns3Credentials {
  baseUrl: string;
  username: string | null;
  password: string | null;
}


export async function resolveGns3Credentials(
  providerId?: string | null,
): Promise<Gns3Credentials> {
  try {
    const row = providerId?.trim()
      ? await getConnectionById(providerId)
      : await findDefaultConnection("SIMULATION", "GNS3");

    if (providerId?.trim() && !row) {
      throw new McpToolError("NOT_FOUND", `There is no saved connection with id '${providerId}'.`, {
        suggestion: "Call connections_list (protocol=SIMULATION) or gns3_list_configured_servers to see the saved GNS3 servers.",
      });
    }

    if (row) {
      if (row.typeDevice !== "GNS3" || row.protocol !== "SIMULATION") {
        throw configurationError(
          `The device '${row.name}' is not a GNS3 server (it is ${row.typeDevice}/${row.protocol}).`,
          "Use the id of a saved GNS3 connection or call connections_list (protocol=SIMULATION) to see the configured ones.",
        );
      }
      return {
        baseUrl: normalizeBaseUrl(row.host, row.port),
        username: row.username ?? null,
        password: row.password ?? null,
      };
    }
  } catch (error) {
    if (error instanceof McpToolError) throw error;
    Logger.debug("Could not read the GNS3 credentials from the MCP database.", {
      error: String(error),
    });
  }

  return {
    baseUrl: normalizeBaseUrl(null),
    username: null,
    password: null,
  };
}


export class Gns3McpClient {
  private readonly baseUrl: string;
  private readonly authHeader: string | null;

  constructor(credentials: Gns3Credentials) {
    this.baseUrl = credentials.baseUrl;
    
    this.authHeader =
      credentials.username && credentials.password
        ? `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString("base64")}`
        : null;
  }

  
  get url(): string {
    return this.baseUrl;
  }

  
  async request(
    endpoint: string,
    options: RequestInit = {},
    parseAs: "json" | "text" | "buffer" = "json",
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${endpoint}`, {
        ...options,
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          ...(this.authHeader ? { Authorization: this.authHeader } : {}),
          ...((options.headers as Record<string, string>) ?? {}),
        },
      });
    } catch (error) {
      clearTimeout(timer);
      const message = error instanceof Error ? error.message : String(error);
      throw unavailableError(
        `Could not contact the GNS3 server at ${this.baseUrl}: ${message}`,
        "Check that the GNS3 server is running and that the URL is correct (by default http://localhost:3080/v2). " +
          "If your GNS3 is on another machine or port, configure the GNS3 device with that URL.",
      );
    }
    clearTimeout(timer);

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      const truncated = detail.slice(0, 300);
      if (response.status === 401 || response.status === 403) {
        throw configurationError(
          `GNS3 rejected authentication (HTTP ${response.status}).`,
          "Check the username and password of the GNS3 device in the MCP configuration.",
        );
      }
      throw new McpToolError(
        "OPERATION_FAILED",
        `GNS3 responded HTTP ${response.status} at ${endpoint}${truncated ? `: ${truncated}` : ""}`,
        {
          suggestion:
            "Check that the project and the identifiers exist (use the gns3_list_* tools to see the real ones) and that the GNS3 server is operational.",
        },
      );
    }

    if (response.status === 204) return null;

    try {
      if (parseAs === "text") return await response.text();
      if (parseAs === "buffer") return Buffer.from(await response.arrayBuffer());
      return await response.json();
    } catch {
      
      return null;
    }
  }

  
  async get(endpoint: string, parseAs: "json" | "text" | "buffer" = "json"): Promise<unknown> {
    return this.request(endpoint, { method: "GET" }, parseAs);
  }

  
  async post(endpoint: string, body?: unknown): Promise<unknown> {
    return this.request(endpoint, {
      method: "POST",
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  
  async put(endpoint: string, body?: unknown): Promise<unknown> {
    return this.request(endpoint, {
      method: "PUT",
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  
  async del(endpoint: string): Promise<unknown> {
    return this.request(endpoint, { method: "DELETE" });
  }
}


export async function createGns3Client(
  providerId?: string | null,
): Promise<Gns3McpClient> {
  const credentials = await resolveGns3Credentials(providerId);
  return new Gns3McpClient(credentials);
}

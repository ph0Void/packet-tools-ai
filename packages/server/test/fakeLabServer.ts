import http from "node:http";

export type FakeLoginMode = "normal" | "captcha" | "sinCookie";

export interface FakeLabRequest {
  method: string;
  path: string;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

export interface FakeLabServer {
  url: string;
  close: () => Promise<void>;
  setNodeStatus: (value: number) => void;
  getNodeStatus: () => number;
  setEve: (value: boolean) => void;
  setOfflineBootstrap: (value: boolean) => void;
  setLoginMode: (value: FakeLoginMode) => void;
  setEmptyAddNodes: (value: boolean) => void;
  setExpireNextAddOnce: (value: boolean) => void;
  setRejectFilterOnce: (value: boolean) => void;
  getLastLoginHeaders: () => Record<string, string | string[] | undefined>;
  getLastRequest: () => FakeLabRequest | null;
  getRequests: () => FakeLabRequest[];
}

function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  cookie?: string | string[],
) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  if (cookie) res.setHeader("Set-Cookie", cookie);
  res.end(JSON.stringify(body));
}

function binario(res: http.ServerResponse, status: number, bytes: Buffer) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/zip");
  res.end(bytes);
}

function html(res: http.ServerResponse, status: number, body: string) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(body);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

export async function startFakeLabServer(mode: "eve" | "pnet"): Promise<FakeLabServer> {
  let eveMode = mode === "eve";
  let nodeStatus = 0;
  let labDeleted = false;
  let offlineBootstrap = true;
  let loginMode: FakeLoginMode = "normal";
  let lastLoginHeaders: Record<string, string | string[] | undefined> = {};
  let emptyAddNodes = false;
  let expireNextAdd = false;
  let rejectFilterOnce = false;
  const peticiones: FakeLabRequest[] = [];
  const cookieName = "lab_session";

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = decodeURIComponent(url.pathname);
    const cookie = String(req.headers.cookie ?? "");
    const authed = cookie.includes(`${cookieName}=ok`);

    const registrar = async (): Promise<FakeLabRequest> => {
      const body = await readBody(req);
      const registro: FakeLabRequest = {
        method: req.method ?? "",
        path,
        body,
        headers: { ...req.headers },
      };
      peticiones.push(registro);
      return registro;
    };

    if (req.method === "POST" && path === "/api/auth/login") {
      await readBody(req);
      if (!eveMode) return json(res, 404, { code: 404, status: "fail", message: "no clásico" });
      return json(res, 200, { code: 200, status: "success", message: "User logged in" }, `${cookieName}=ok; Path=/`);
    }

    if (req.method === "GET" && path === "/store/public/auth/login/offline") {
      if (!offlineBootstrap) return json(res, 404, { result: false, message: "sin bootstrap" });
      return json(res, 200, { result: true }, [
        "XSRF-TOKEN=a%3Db; Path=/",
        `${cookieName}=ok; Path=/`,
      ]);
    }

    if (req.method === "POST" && path === "/store/public/auth/login/login") {
      await readBody(req);
      lastLoginHeaders = { ...req.headers };
      if (eveMode) return json(res, 404, { result: false, message: "no session" });
      if (loginMode === "captcha") {
        return json(res, 200, {
          result: false,
          message: "ERROR",
          data: { data: "Invalid captcha" },
        });
      }
      if (loginMode === "sinCookie") {
        return json(res, 200, { code: 200, status: "success" }, "XSRF-TOKEN=otro%3Dtoken; Path=/");
      }
      return json(res, 200, { result: true, status: "success" }, `${cookieName}=ok; Path=/`);
    }

    if (!authed) {
      return json(res, 401, { code: 401, status: "unauthorized", message: "not logged" });
    }

    if (req.method === "GET" && path === "/api/auth") {
      return json(res, 200, {
        code: 200,
        status: "success",
        data: { username: "admin", folder: "/", role: "admin", lab: null },
      });
    }

    if (req.method === "GET" && path === "/api/status") {
      return json(res, 200, { code: 200, status: "success", data: { version: "fake-5.4" } });
    }

    if (req.method === "GET" && (path === "/api/folders" || path === "/api/folders/")) {
      return json(res, 200, {
        code: 200,
        status: "success",
        data: {
          folders: [{ name: "User", path: "/User" }],
          labs: [{ file: "root.unl", path: "/root.unl", name: "root" }],
        },
      });
    }

    if (req.method === "GET" && path === "/api/folders/User") {
      return json(res, 200, {
        code: 200,
        status: "success",
        data: {
          folders: [],
          labs: labDeleted
            ? []
            : [{ file: "lab1.unl", path: "/User/lab1.unl", name: "lab1", mtime: 1700000000 }],
        },
      });
    }

    if (req.method === "GET" && path === "/api/labs/User/lab1.unl") {
      return json(res, 200, {
        code: 200,
        status: "success",
        data: { name: "lab1", description: "Laboratorio de prueba" },
      });
    }

    if (req.method === "GET" && path === "/api/labs/User/lab1.unl/nodes") {
      return json(res, 200, {
        code: 200,
        status: "success",
        data: {
          "1": {
            id: 1,
            name: "R1",
            type: "qemu",
            template: "vios",
            status: nodeStatus,
            console: "telnet",
            url: "telnet://127.0.0.1:32769",
            ethernets: { "0": { name: "GigabitEthernet0/0", network_id: 3 } },
          },
        },
      });
    }

    if (req.method === "GET" && path === "/api/labs/User/lab1.unl/nodes/1") {
      return json(res, 200, {
        code: 200,
        status: "success",
        data: {
          id: 1,
          name: "R1",
          type: "qemu",
          template: "vios",
          status: nodeStatus,
          console: "telnet",
          url: "telnet://127.0.0.1:32769",
        },
      });
    }

    if (req.method === "GET" && path === "/api/labs/User/lab1.unl/nodes/1/start") {
      nodeStatus = 2;
      return json(res, 200, { code: 200, status: "success", message: "Node started" });
    }

    if (req.method === "GET" && path === "/api/labs/User/lab1.unl/nodes/1/stop") {
      nodeStatus = 0;
      return json(res, 200, { code: 200, status: "success", message: "Node stopped" });
    }

    if (req.method === "GET" && path === "/api/labs/User/lab1.unl/nodes/1/wipe") {
      return json(res, 200, { code: 200, status: "success", message: "Node cleared" });
    }

    if (req.method === "GET" && path === "/api/labs/User/lab1.unl/nodes/1/export") {
      return json(res, 200, { code: 200, status: "success", message: "Node exported" });
    }

    if (req.method === "GET" && path === "/api/labs/User/lab1.unl/configs/1") {
      return json(res, 200, { code: 200, status: "success", data: "hostname R1\n!\nend" });
    }

    if (req.method === "POST" && path === "/api/labs/User/lab1.unl/configs/1") {
      await readBody(req);
      return json(res, 200, { code: 200, status: "success", message: "Config saved" });
    }

    if (req.method === "POST" && path === "/api/labs") {
      await registrar();
      return json(res, 200, { code: 200, status: "success", message: "Lab created" });
    }

    if (req.method === "DELETE" && path === "/api/labs/User/lab1.unl") {
      labDeleted = true;
      return json(res, 200, { code: 200, status: "success", message: "Lab deleted" });
    }

    if (req.method === "POST" && path === "/api/labs/session/factory/create") {
      await registrar();
      return json(res, 200, { code: 200, status: "success", data: {} });
    }

    if (req.method === "GET" && path === "/api/labs/session/topology") {
      return json(res, 200, {
        code: 200,
        status: "success",
        data: {
          labinfo: { name: "pnet-lab", id: "pnet-1" },
          nodes: {
            "1": {
              id: 1,
              name: "R1",
              type: "qemu",
              template: "vios",
              status: nodeStatus,
              console: "telnet",
              port: 30001,
              ethernets: { "0": { name: "Gi0/0", network_id: 3 } },
            },
          },
        },
      });
    }

    if (req.method === "POST" && path === "/api/labs/session/nodes/start") {
      nodeStatus = 2;
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/labs/session/nodes/stop") {
      nodeStatus = 0;
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/labs/session/nodes/wipe") {
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/labs/session/nodes/export") {
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "GET" && path === "/api/labs/session/configs") {
      return json(res, 200, { code: 200, status: "success", data: { data: "hostname R1" } });
    }

    if (req.method === "POST" && path === "/api/labs/session/configs/edit") {
      await readBody(req);
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "DELETE" && path === "/api/labs") {
      await readBody(req);
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "GET" && path === "/api/list/templates/") {
      return json(res, 200, {
        code: 200,
        status: "success",
        data: {
          vios: "vios",
          i86bi_linux_l3: "i86bi_linux_l3",
          i86bi_linux_l2: "i86bi_linux_l2",
          vpcs: "vpcs",
          roto: "roto.missing",
        },
      });
    }

    if (req.method === "GET" && path === "/api/list/templates/vios") {
      return json(res, 200, {
        code: 200,
        status: "success",
        data: {
          options: {
            ram: { value: 1024 },
            cpu: { value: 1 },
            ethernet: { value: 2 },
            image: { value: "vios.bin" },
            nvram: { value: 1024 },
          },
        },
      });
    }

    if (req.method === "POST" && path === "/api/labs/session/nodes/add") {
      const registro = await registrar();
      if (expireNextAdd) {
        expireNextAdd = false;
        return json(res, 412, {
          code: 90001,
          status: "fail",
          message: "session expired",
        });
      }
      const cuerpo = registro.body ? (JSON.parse(registro.body) as Record<string, unknown>) : {};
      const nodos: Record<string, unknown> = emptyAddNodes
        ? {}
        : {
            "1": { id: 1, name: "R1", type: "qemu", template: "vios", status: nodeStatus },
            "2": {
              id: 2,
              name: cuerpo.name ?? "NUEVO",
              type: cuerpo.type ?? "iol",
              template: cuerpo.template ?? "vios",
              status: 0,
              console: "telnet",
              port: 30002,
              ethernets: {
                "0": { name: "e0/0", network_id: 0 },
                "16": { name: "e0/1", network_id: 0 },
              },
            },
          };
      // PNetLab real responde `{code:201,status:"success",update:{nodes:{...}}}`.
      return json(res, 201, {
        code: 201,
        status: "success",
        update: {
          labinfo: { name: "pnet-lab", id: "pnet-1" },
          nodes: nodos,
        },
      });
    }

    if (req.method === "POST" && path === "/api/labs/session/nodes/delete") {
      await registrar();
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/labs/session/networks/p2p") {
      const registro = await registrar();
      return json(res, 200, {
        code: 200,
        status: "success",
        data: { message: "net created", body: registro.body },
      });
    }

    if (req.method === "POST" && path === "/api/labs/session/networks/delete") {
      await registrar();
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/store/public/admin/lab_sessions/filter") {
      await registrar();
      if (rejectFilterOnce) {
        rejectFilterOnce = false;
        return html(
          res,
          419,
          "<html><body><h1>Page Expired</h1><p>CSRF token mismatch</p></body></html>",
        );
      }
      if (String(req.headers["x-xsrf-token"] ?? "") !== "a=b") {
        return html(res, 419, "<html><body>Page Expired</body></html>");
      }
      return json(res, 200, {
        result: true,
        status: "202",
        message: "",
        data: {
          data_table: [
            {
              lab_session_id: "sess-1",
              lab_session_path: "/root.unl",
              lab_session_lid: "lid-1",
              lab_session_pod: "pod-1",
              lab_session_running: 2,
            },
            {
              lab_session_id: "sess-2",
              lab_session_path: "/User/lab1.unl",
              lab_session_lid: "lid-2",
              lab_session_pod: "pod-2",
              lab_session_running: 0,
            },
          ],
          page_number: 1,
          page_total: 0,
        },
      });
    }

    if (req.method === "POST" && path === "/api/labs/session/factory/stopNodes") {
      await registrar();
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/labs/session/factory/destroy") {
      await registrar();
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/folders/add") {
      await registrar();
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/folders/delete") {
      await registrar();
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/labs/move") {
      await registrar();
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/labs/edit") {
      await registrar();
      return json(res, 200, { code: 200, status: "success" });
    }

    if (req.method === "POST" && path === "/api/export") {
      await registrar();
      return json(res, 200, {
        code: 200,
        status: "success",
        data: "/Exports/lab_export.zip",
      });
    }

    if (req.method === "GET" && path === "/Exports/lab_export.zip") {
      return binario(res, 200, Buffer.from("PK\u0003\u0004copia-falsa"));
    }

    if (req.method === "POST" && path === "/api/import") {
      await registrar();
      return json(res, 200, { code: 200, status: "success", message: "UNetLab file imported" });
    }

    return json(res, 404, { code: 404, status: "fail", message: `sin ruta: ${req.method} ${path}` });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
    setNodeStatus: (value) => {
      nodeStatus = value;
    },
    getNodeStatus: () => nodeStatus,
    setEve: (value) => {
      eveMode = value;
    },
    setOfflineBootstrap: (value) => {
      offlineBootstrap = value;
    },
    setLoginMode: (value) => {
      loginMode = value;
    },
    setEmptyAddNodes: (value) => {
      emptyAddNodes = value;
    },
    setExpireNextAddOnce: (value) => {
      expireNextAdd = value;
    },
    setRejectFilterOnce: (value) => {
      rejectFilterOnce = value;
    },
    getLastLoginHeaders: () => ({ ...lastLoginHeaders }),
    getLastRequest: () => peticiones[peticiones.length - 1] ?? null,
    getRequests: () => [...peticiones],
  };
}

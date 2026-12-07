import http from "node:http";

export interface FakeLabServer {
  url: string;
  close: () => Promise<void>;
  setNodeStatus: (value: number) => void;
  getNodeStatus: () => number;
  setEve: (value: boolean) => void;
}

function json(res: http.ServerResponse, status: number, body: unknown, cookie?: string) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  if (cookie) res.setHeader("Set-Cookie", cookie);
  res.end(JSON.stringify(body));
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
  const cookieName = "lab_session";

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = decodeURIComponent(url.pathname);
    const cookie = String(req.headers.cookie ?? "");
    const authed = cookie.includes(`${cookieName}=ok`);

    if (req.method === "POST" && path === "/api/auth/login") {
      await readBody(req);
      if (!eveMode) return json(res, 404, { code: 404, status: "fail", message: "no clásico" });
      return json(res, 200, { code: 200, status: "success", message: "User logged in" }, `${cookieName}=ok; Path=/`);
    }

    if (req.method === "POST" && path === "/store/public/auth/login/login") {
      await readBody(req);
      if (eveMode) return json(res, 404, { result: false, message: "no session" });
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
      await readBody(req);
      return json(res, 200, { code: 200, status: "success", message: "Lab created" });
    }

    if (req.method === "DELETE" && path === "/api/labs/User/lab1.unl") {
      labDeleted = true;
      return json(res, 200, { code: 200, status: "success", message: "Lab deleted" });
    }

    if (req.method === "POST" && path === "/api/labs/session/factory/create") {
      await readBody(req);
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
              ethernets: { "0": { name: "Gi0/0", network_id: 0 } },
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
  };
}

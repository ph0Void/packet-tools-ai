import { afterEach, describe, expect, it, vi } from "vitest";
import { requestContext } from "@/utils/RequestContext";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { containerlabService } from "@/labs/containerlab/ContainerlabService";
import { simulationBridge } from "@/sockets/SimulationBridge";
import { Gns3Client } from "@/client/Gns3Client";
import { getToolPolicy } from "@/agent/security/ToolPolicy";
import {
  bloquearToolDeCron,
  bloquearToolPorAlcance,
} from "@/agent/security/TurnScope";
import { buildConnectionBlock } from "@/agent/deep/DeepSupervisor";
import { DEFAULT_TURN_CONTEXT } from "@/agent/deep/context";
import {
  CONNECTION_ADMIN_TOOLS,
  CONNECTION_ADMIN_TOOLS_STAFF,
} from "@/agent/connections/Tool";
import { CONNECTION_TOOLS } from "@/agent/tools/DeviceTools";
import { SYSTEM_ADMIN_TOOLS } from "@/agent/systemAdmin/Tool";
import { withApproval } from "@/agent/ai/approval";
import { redactarEntradaTool } from "@/agent/ai/redact";
import { approvalBroker } from "@/agent/approval/ApprovalBroker";

const sufijo = Date.now();
const prefijo = `vitest_conn_${sufijo}`;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function invocarComo<T>(
  role: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<T> {
  const tool = CONNECTION_ADMIN_TOOLS.find((t) => t.name === toolName);
  if (!tool) throw new Error(`Tool desconocida: ${toolName}`);
  return (await requestContext.run(
    {
      id: "vitest-conn-user",
      username: `test_${role.toLowerCase()}`,
      role,
      approvalChannel: { chatId: "chat-test", emit: () => {} },
    } as never,
    () => tool.invoke(args) as Promise<T>,
  )) as T;
}

afterEach(async () => {
  approvalBroker.clear();
  vi.restoreAllMocks();
  await prismaClient.deviceProviders.deleteMany({
    where: { name: { startsWith: prefijo } },
  });
});

describe("policy/HITL de las tools de conexión", () => {
  it("create y update son mutating SIN autoApprove (piden confirmación)", () => {
    for (const name of ["createDeviceProvider", "updateDeviceProvider"]) {
      const policy = getToolPolicy(name);
      expect(policy.access, name).toBe("mutating");
      expect(policy.autoApprove, name).toBeUndefined();
      expect(policy.risk, name).toBeUndefined();
    }
  });

  it("delete es mutating y dangerous; test es readonly", () => {
    const del = getToolPolicy("deleteDeviceProvider");
    expect(del.access).toBe("mutating");
    expect(del.risk).toBe("dangerous");

    const test = getToolPolicy("testDeviceProviderConnection");
    expect(test.access).toBe("readonly");
    expect(test.risk).toBeUndefined();
  });

  it("task delegado no requiere aprobación (readonly/internal)", () => {
    const policy = getToolPolicy("task");
    expect(policy.access).toBe("readonly");
    expect(policy.kind).toBe("internal");
    expect(policy.autoApprove).toBeUndefined();
  });

  it("los especialistas solo descubren/prueban; systemAdmin conserva el CRUD", () => {
    const nombres = CONNECTION_TOOLS.map((t) => t.name);
    const admin = SYSTEM_ADMIN_TOOLS.map((t) => t.name);
    for (const name of [
      "listDeviceProviders",
      "testDeviceProviderConnection",
    ]) {
      expect(nombres, name).toContain(name);
      expect(admin, name).toContain(name);
    }
    for (const name of [
      "createDeviceProvider",
      "updateDeviceProvider",
      "deleteDeviceProvider",
    ]) {
      expect(nombres, name).not.toContain(name);
      expect(admin, name).toContain(name);
    }
  });
});

describe("allowlist de las tools de conexión en cron", () => {
  const conAlcance = <T>(fn: () => Promise<T>) =>
    requestContext.run(
      {
        id: "u-scope",
        username: "u-scope",
        role: "ADMIN",
        origin: "cron",
        deviceAllowlist: ["provider-permitido"],
      } as never,
      fn,
    );

  it("bloquea crear, editar y borrar conexiones en un turno con alcance", async () => {
    for (const tool of [
      "createDeviceProvider",
      "updateDeviceProvider",
      "deleteDeviceProvider",
    ]) {
      const bloqueo = await conAlcance(() =>
        bloquearToolPorAlcance(tool, { id: "provider-permitido" }),
      );
      expect(bloqueo, tool).toContain("[ALLOWLIST]");
    }
  });

  it("bloquea gestionar conexiones desde cualquier cron, incluso sin allowlist", () => {
    for (const tool of [
      "createDeviceProvider",
      "updateDeviceProvider",
      "deleteDeviceProvider",
    ]) {
      const bloqueo = requestContext.run(
        {
          id: "u-cron",
          username: "u-cron",
          role: "ADMIN",
          origin: "cron",
          deviceAllowlist: null,
        } as never,
        () => bloquearToolDeCron(tool),
      );
      expect(bloqueo, tool).toContain("[CRON_BLOQUEADO]");
    }
  });

  it("solo permite probar conexiones incluidas en el alcance", async () => {
    const permitida = await conAlcance(() =>
      bloquearToolPorAlcance("testDeviceProviderConnection", {
        id: "provider-permitido",
      }),
    );
    const ajena = await conAlcance(() =>
      bloquearToolPorAlcance("testDeviceProviderConnection", {
        id: "provider-ajeno",
      }),
    );
    expect(permitida).toBeNull();
    expect(ajena).toContain("[ALLOWLIST]");
  });

  it("bloquea cualquier tool lab_* en un turno de cron", () => {
    for (const tool of [
      "lab_connections_list",
      "lab_list",
      "lab_node_start",
      "lab_node_stop",
      "lab_deploy",
      "lab_destroy",
      "lab_console",
    ]) {
      const bloqueo = requestContext.run(
        {
          id: "u-cron-lab",
          username: "u-cron-lab",
          role: "ADMIN",
          origin: "cron",
          deviceAllowlist: null,
        } as never,
        () => bloquearToolDeCron(tool),
      );
      expect(bloqueo, tool).toContain("[CRON_BLOQUEADO]");
    }
  });

  it("exige una conexión EVE-NG/PNetLab permitida para las tools lab_*", async () => {
    const proveedor = await prismaClient.deviceProviders.create({
      data: {
        name: `lab-scope-${sufijo}`,
        typeDevice: "EVE_NG",
        protocol: "SIMULATION",
        host: "http://127.0.0.1:1",
      },
    });
    try {
      const permitida = await requestContext.run(
        {
          id: "u-scope-lab",
          username: "u-scope-lab",
          role: "ADMIN",
          origin: "cron",
          deviceAllowlist: [proveedor.id],
        } as never,
        () => bloquearToolPorAlcance("lab_node_start", { providerId: proveedor.id }),
      );
      expect(permitida).toBeNull();

      const sinProvider = await conAlcance(() =>
        bloquearToolPorAlcance("lab_node_start", {}),
      );
      const ajena = await conAlcance(() =>
        bloquearToolPorAlcance("lab_node_start", { providerId: "ajeno" }),
      );
      expect(sinProvider).toContain("[ALLOWLIST]");
      expect(ajena).toContain("[ALLOWLIST]");
    } finally {
      await prismaClient.deviceProviders.deleteMany({ where: { id: proveedor.id } });
    }
  });
});

describe("withApproval usa el risk de la policy", () => {
  it("task se ejecuta directo, sin pedir aprobación", async () => {
    const emitidos: Array<{ event: string; data: unknown }> = [];
    const resultado = await requestContext.run(
      {
        id: "u1",
        username: "u1",
        role: "ADMIN",
        approvalChannel: {
          chatId: "chat-task",
          emit: (event: string, data: unknown) => emitidos.push({ event, data }),
        },
      } as never,
      () =>
        withApproval("task", { subagent_type: "ssh_specialist" }, "tc-task", async () =>
          "delegado",
        ),
    );
    expect(resultado).toBe("delegado");
    expect(emitidos.some((e) => e.event === "tool_approval_required")).toBe(false);
  });

  it("createDeviceProvider pide aprobación real y respeta la decisión", async () => {
    const emitidos: Array<{ event: string; data: unknown }> = [];
    const ejecucion = requestContext.run(
      {
        id: "u1",
        username: "u1",
        role: "ADMIN",
        approvalChannel: {
          chatId: "chat-create-conn",
          emit: (event: string, data: unknown) => emitidos.push({ event, data }),
        },
      } as never,
      () =>
        withApproval(
          "createDeviceProvider",
          { name: "R1-temp", protocol: "SSH" },
          "tc-create-conn",
          async () => "creado",
        ),
    );

    for (let i = 0; i < 50 && emitidos.length === 0; i++) await delay(5);
    const pendiente = emitidos.find((e) => e.event === "tool_approval_required");
    expect(pendiente).toBeDefined();
    const data = pendiente!.data as { approvalId: string; risk: string };
    expect(data.risk).toBe("config");

    approvalBroker.resolve(data.approvalId, "approved", { id: "u1" });
    await expect(ejecucion).resolves.toBe("creado");
  });

  it("una tool dangerous se bloquea sin canal de aprobación (cron)", async () => {
    const resultado = await requestContext.run(
      {
        id: "u1",
        username: "u1",
        role: "ADMIN",
        autonomous: true,
      } as never,
      () =>
        withApproval("deleteDeviceProvider", { id: "provider-x" }, "tc-del", async () =>
          "borrado",
        ),
    );
    expect(String(resultado)).toContain("[APROBACION_RECHAZADA]");
  });
});

describe("buildConnectionBlock", () => {
  const base = { ...DEFAULT_TURN_CONTEXT };

  it("sin conexión no inyecta nada", () => {
    expect(buildConnectionBlock(base)).toBe("");
  });

  it("sin consola viva permite ejecutar por conexión directa", () => {
    const block = buildConnectionBlock({
      ...base,
      connection: { name: "R1", protocol: "SSH", typeDevice: "CISCO", alive: false },
    });
    expect(block).toContain("executeSshCommands");
    expect(block).toContain("executeTelnetCommands");
    expect(block).toContain("sendSerialCommand");
    expect(block).toContain("connect on demand");
    expect(block).toContain("ONLY for interactive console work");
    expect(block).not.toContain("do NOT open direct connections");
  });

  it("siempre indica que crear/editar/probar la conexión es directo", () => {
    const block = buildConnectionBlock({
      ...base,
      connection: { name: "R1", protocol: "SSH", typeDevice: "CISCO", alive: true },
    });
    expect(block).toContain("createDeviceProvider");
    expect(block).toContain("updateDeviceProvider");
    expect(block).toContain("Do NOT delegate this");
    expect(block).toContain("operate ONLY on it");
  });

  it("en @plan no ordena ejecutar cambios de conexión", () => {
    const block = buildConnectionBlock({
      ...base,
      planRequired: true,
      connection: { name: "R1", protocol: "SSH", typeDevice: "CISCO", alive: false },
    });
    expect(block).toContain("Planning mode");
    expect(block).toContain("do NOT create, edit, delete or test");
    expect(block).toContain("propose_options");
  });

  it("una conexión de simulación no habla de consola", () => {
    const block = buildConnectionBlock({
      ...base,
      connection: {
        name: "GNS3",
        protocol: "SIMULATION",
        typeDevice: "GNS3",
        alive: false,
      },
    });
    expect(block).toContain("simulator");
    expect(block).not.toContain("executeSshCommands");
  });
});

describe("validación y secretos de las tools de conexión", () => {
  it("SSH/TELNET exigen host y puerto", async () => {
    const ssh = JSON.parse(
      await invocarComo<string>("ADMIN", "createDeviceProvider", {
        name: `${prefijo}_ssh_sin_puerto`,
        protocol: "SSH",
        host: "10.0.0.1",
      }),
    ) as { success: boolean; error: string };
    expect(ssh.success).toBe(false);
    expect(ssh.error).toContain("port");

    const telnet = JSON.parse(
      await invocarComo<string>("ADMIN", "createDeviceProvider", {
        name: `${prefijo}_telnet_sin_host`,
        protocol: "TELNET",
        port: 23,
      }),
    ) as { success: boolean; error: string };
    expect(telnet.success).toBe(false);
    expect(telnet.error).toContain("host");
  });

  it("SERIAL exige serialPort", async () => {
    const serial = JSON.parse(
      await invocarComo<string>("ADMIN", "createDeviceProvider", {
        name: `${prefijo}_serial_sin_puerto`,
        protocol: "SERIAL",
        serialBaudrate: 9600,
      }),
    ) as { success: boolean; error: string };
    expect(serial.success).toBe(false);
    expect(serial.error).toContain("serialPort");
  });

  it("crear es idempotente, devuelve hint y nunca expone la contraseña", async () => {
    const nombre = `${prefijo}_equipo`;
    const primero = JSON.parse(
      await invocarComo<string>("ADMIN", "createDeviceProvider", {
        name: nombre,
        protocol: "SSH",
        host: "10.0.0.10",
        port: 22,
        username: "admin",
        password: "super-secreta",
      }),
    ) as { success: boolean; created: boolean; provider: { id: string } };
    expect(primero.success).toBe(true);
    expect(primero.created).toBe(true);

    const segundoRaw = await invocarComo<string>("ADMIN", "createDeviceProvider", {
      name: nombre,
      protocol: "SSH",
      host: "10.0.0.99",
      port: 22,
    });
    const segundo = JSON.parse(segundoRaw) as {
      created: boolean;
      hint: string;
      provider: { id: string; host: string };
    };
    expect(segundo.created).toBe(false);
    expect(segundo.hint).toContain("updateDeviceProvider");
    expect(segundo.provider.id).toBe(primero.provider.id);

    expect(segundoRaw).not.toContain("super-secreta");
    expect(JSON.stringify(primero)).not.toContain("super-secreta");

    const listado = await invocarComo<string>("ADMIN", "listDeviceProviders", {});
    expect(listado).not.toContain("super-secreta");

    const enBd = await prismaClient.deviceProviders.count({ where: { name: nombre } });
    expect(enBd).toBe(1);
  });

  it("update valida el protocolo resultante y no expone la contraseña", async () => {
    const creado = JSON.parse(
      await invocarComo<string>("ADMIN", "createDeviceProvider", {
        name: `${prefijo}_update`,
        protocol: "SSH",
        host: "10.0.0.11",
        port: 22,
        password: "otra-secreta",
      }),
    ) as { provider: { id: string } };

    const invalido = JSON.parse(
      await invocarComo<string>("ADMIN", "updateDeviceProvider", {
        id: creado.provider.id,
        protocol: "SERIAL",
      }),
    ) as { success: boolean; error: string };
    expect(invalido.success).toBe(false);
    expect(invalido.error).toContain("serialPort");

    const validoRaw = await invocarComo<string>("ADMIN", "updateDeviceProvider", {
      id: creado.provider.id,
      host: "10.0.0.12",
    });
    const valido = JSON.parse(validoRaw) as {
      success: boolean;
      provider: { host: string };
    };
    expect(valido.success).toBe(true);
    expect(valido.provider.host).toBe("10.0.0.12");
    expect(validoRaw).not.toContain("otra-secreta");
  });

  it("redacta secretos de la entrada que viaja al chat y a los logs", () => {
    const entrada = redactarEntradaTool({
      name: "R1",
      protocol: "SSH",
      host: "10.0.0.1",
      port: 22,
      username: "admin",
      password: "super-secreta",
      nested: { token: "abc", safe: "visible" },
      commands: ["show version"],
    });

    expect(entrada.name).toBe("R1");
    expect(entrada.username).toBe("admin");
    expect(entrada.password).toBe("[redactado]");
    expect((entrada.nested as Record<string, unknown>).token).toBe("[redactado]");
    expect((entrada.nested as Record<string, unknown>).safe).toBe("visible");
    expect(entrada.commands).toEqual(["show version"]);
    expect(JSON.stringify(entrada)).not.toContain("super-secreta");
    expect(JSON.stringify(entrada)).not.toContain("abc");
  });

  it("STAFF no puede borrar conexiones (solo ADMIN)", async () => {
    const creado = JSON.parse(
      await invocarComo<string>("ADMIN", "createDeviceProvider", {
        name: `${prefijo}_borrar`,
        protocol: "SSH",
        host: "10.0.0.13",
        port: 22,
      }),
    ) as { provider: { id: string } };

    const denegado = JSON.parse(
      await invocarComo<string>("STAFF", "deleteDeviceProvider", {
        id: creado.provider.id,
      }),
    ) as { success: boolean; error: string };
    expect(denegado.success).toBe(false);
    expect(denegado.error).toContain("ADMIN");

    const nombresStaff = CONNECTION_ADMIN_TOOLS_STAFF.map((t) => t.name);
    expect(nombresStaff).not.toContain("deleteDeviceProvider");
  });

  it("CONTAINERLAB se crea sin host y se prueba con la capability mockeada", async () => {
    const creado = JSON.parse(
      await invocarComo<string>("STAFF", "createDeviceProvider", {
        name: `${prefijo}_clab`,
        protocol: "SIMULATION",
        typeDevice: "CONTAINERLAB",
        containerlabMode: "local",
        containerlabBin: "/opt/clab",
        dockerBin: "/opt/docker",
        labsRoot: "/srv/labs",
      }),
    ) as {
      success: boolean;
      provider: {
        id: string;
        protocol: string;
        containerlabMode: string;
        containerlabBin: string;
        dockerBin: string;
        labsRoot: string;
      };
    };
    expect(creado.success).toBe(true);
    expect(creado.provider.protocol).toBe("SIMULATION");
    expect(creado.provider).toMatchObject({
      containerlabMode: "local",
      containerlabBin: "/opt/clab",
      dockerBin: "/opt/docker",
      labsRoot: "/srv/labs",
    });

    const spy = vi.spyOn(containerlabService, "capabilitiesFor").mockResolvedValue({
      enabled: true,
      mode: "wsl",
      platform: "win32",
      wsl: { distros: ["docker-desktop", "Containerlab"], selected: "Containerlab" },
      docker: { available: true, version: "27.0.0", error: null },
      containerlab: { available: true, version: "0.57.0", path: "containerlab", error: null },
      labsRoot: { path: "/labs", exists: true, writable: true, error: null },
      requirements: [],
    });

    const prueba = JSON.parse(
      await invocarComo<string>("STAFF", "testDeviceProviderConnection", {
        id: creado.provider.id,
      }),
    ) as { success: boolean; protocol: string; typeDevice: string; status: string; mode: string };
    expect(prueba).toMatchObject({
      success: true,
      protocol: "SIMULATION",
      typeDevice: "CONTAINERLAB",
      status: "ONLINE",
      mode: "wsl",
    });
    expect(spy).toHaveBeenCalledWith(
      true,
      expect.objectContaining({
        mode: "local",
        containerlabBin: "/opt/clab",
        dockerBin: "/opt/docker",
        labsRoot: "/srv/labs",
      }),
    );
  });

  it("CONTAINERLAB valida el modo y exige host en SSH; update persiste el perfil", async () => {
    const sinHost = JSON.parse(
      await invocarComo<string>("ADMIN", "createDeviceProvider", {
        name: `${prefijo}_clab_ssh`,
        protocol: "SIMULATION",
        typeDevice: "CONTAINERLAB",
        containerlabMode: "ssh",
      }),
    ) as { success: boolean; error: string };
    expect(sinHost.success).toBe(false);
    expect(sinHost.error).toContain("host");

    const creado = JSON.parse(
      await invocarComo<string>("ADMIN", "createDeviceProvider", {
        name: `${prefijo}_clab_update`,
        protocol: "SIMULATION",
        typeDevice: "CONTAINERLAB",
        containerlabMode: "auto",
      }),
    ) as { success: boolean; provider: { id: string } };
    expect(creado.success).toBe(true);

    const actualizado = JSON.parse(
      await invocarComo<string>("ADMIN", "updateDeviceProvider", {
        id: creado.provider.id,
        containerlabMode: "wsl",
        wslDistro: "Ubuntu",
        isDefault: true,
      }),
    ) as {
      success: boolean;
      provider: { containerlabMode: string; wslDistro: string; isDefault: boolean };
    };
    expect(actualizado.success).toBe(true);
    expect(actualizado.provider).toMatchObject({
      containerlabMode: "wsl",
      wslDistro: "Ubuntu",
      isDefault: true,
    });

    const enBd = await prismaClient.deviceProviders.findUnique({
      where: { id: creado.provider.id },
    });
    expect(enBd).toMatchObject({
      containerlabMode: "wsl",
      wslDistro: "Ubuntu",
      isDefault: true,
    });
  });
});

describe("testDeviceProviderConnection según typeDevice (Packet Tracer / GNS3)", () => {
  async function crearProveedor(data: Record<string, unknown>) {
    const creado = JSON.parse(
      await invocarComo<string>("ADMIN", "createDeviceProvider", data),
    ) as { success: boolean; provider: { id: string } };
    expect(creado.success).toBe(true);
    return creado.provider;
  }

  it("PACKET_TRACER con la extensión conectada responde ONLINE sin consultar GNS3", async () => {
    const provider = await crearProveedor({
      name: `${prefijo}_pt_online`,
      protocol: "SIMULATION",
      typeDevice: "PACKET_TRACER",
    });
    const gns3Spy = vi.spyOn(Gns3Client, "forRequest");
    const getterSpy = vi
      .spyOn(simulationBridge, "isPacketTracerConnected", "get")
      .mockReturnValue(true);
    try {
      const raw = await invocarComo<string>("STAFF", "testDeviceProviderConnection", {
        id: provider.id,
      });
      const prueba = JSON.parse(raw) as Record<string, unknown>;
      expect(prueba).toMatchObject({
        success: true,
        protocol: "SIMULATION",
        typeDevice: "PACKET_TRACER",
        status: "ONLINE",
        detail: "Extensión de Packet Tracer conectada y lista.",
      });
      expect(raw).not.toContain("GNS3");
      expect(gns3Spy).not.toHaveBeenCalled();

      const enBd = await prismaClient.deviceProviders.findUnique({
        where: { id: provider.id },
      });
      expect(enBd?.status).toBe("ONLINE");
    } finally {
      getterSpy.mockRestore();
      gns3Spy.mockRestore();
    }
  });

  it("PACKET_TRACER sin extensión responde UNREACHABLE con el mensaje de extensión no conectada", async () => {
    const provider = await crearProveedor({
      name: `${prefijo}_pt_offline`,
      protocol: "SIMULATION",
      typeDevice: "PACKET_TRACER",
    });
    const gns3Spy = vi.spyOn(Gns3Client, "forRequest");
    const getterSpy = vi
      .spyOn(simulationBridge, "isPacketTracerConnected", "get")
      .mockReturnValue(false);
    try {
      const raw = await invocarComo<string>("STAFF", "testDeviceProviderConnection", {
        id: provider.id,
      });
      const prueba = JSON.parse(raw) as Record<string, unknown>;
      expect(prueba).toMatchObject({
        success: false,
        protocol: "SIMULATION",
        typeDevice: "PACKET_TRACER",
        status: "UNREACHABLE",
        detail:
          "No hay ninguna extensión Packet Tracer conectada al backend. Abre Packet Tracer con la extensión activa e inténtalo de nuevo.",
      });
      expect(raw).not.toContain("GNS3");
      expect(gns3Spy).not.toHaveBeenCalled();

      const enBd = await prismaClient.deviceProviders.findUnique({
        where: { id: provider.id },
      });
      expect(enBd?.status).toBe("UNREACHABLE");
    } finally {
      getterSpy.mockRestore();
      gns3Spy.mockRestore();
    }
  });

  it("GNS3 sigue usando Gns3Client.forRequest y devuelve el resultado de testConnection", async () => {
    const provider = await crearProveedor({
      name: `${prefijo}_gns3`,
      protocol: "SIMULATION",
      typeDevice: "GNS3",
      host: "http://127.0.0.1:1",
    });
    const resultado = { ok: true, status: 200, version: "2.2.50" };
    const testConnection = vi.fn().mockResolvedValue(resultado);
    const forRequestSpy = vi
      .spyOn(Gns3Client, "forRequest")
      .mockResolvedValue({ testConnection } as unknown as Gns3Client);
    try {
      const prueba = JSON.parse(
        await invocarComo<string>("STAFF", "testDeviceProviderConnection", {
          id: provider.id,
        }),
      ) as Record<string, unknown>;
      expect(forRequestSpy).toHaveBeenCalledWith(provider.id);
      expect(testConnection).toHaveBeenCalledTimes(1);
      expect(prueba).toMatchObject({
        success: true,
        protocol: "SIMULATION",
        typeDevice: "GNS3",
        detail: resultado,
      });
    } finally {
      forRequestSpy.mockRestore();
    }
  });
});

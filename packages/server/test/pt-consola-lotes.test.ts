import { afterEach, describe, expect, it, vi } from "vitest";
import { ciscoClient } from "@/client/PacketTracerClient";
import {
  ConsolaOcupadaError,
  conBloqueoConsola,
  ejecutarYEsperar,
  esperaAdaptativaEntreLotes,
  estadoDePrompt,
  MAX_COMANDOS_POR_LOTE,
  promptInteractivoEn,
  trocearComandos,
} from "@/client/PacketTracerConsola";

interface Llamada {
  tool: string;
  input: any;
  opciones: any;
}

type Script = any[] | ((input: any, invocacion: number) => any);

function bridge(scripts: Record<string, Script>) {
  const llamadas: Llamada[] = [];
  vi.spyOn(ciscoClient, "callTool").mockImplementation(
    async (tool: string, input: any, opciones?: any) => {
      const invocacion = llamadas.filter((llamada) => llamada.tool === tool).length;
      llamadas.push({ tool, input, opciones });
      const script = scripts[tool];
      if (!script) throw new Error(`Llamada inesperada a '${tool}'`);
      if (typeof script === "function") return script(input, invocacion);
      if (invocacion < script.length) return script[invocacion];
      return script[script.length - 1];
    },
  );
  return { llamadas, de: (tool: string) => llamadas.filter((llamada) => llamada.tool === tool) };
}

function lanzamiento(indice: number): any {
  return {
    success: true,
    pendienteId: `p-${indice}`,
    eventoRegistrado: true,
    t0: Date.now(),
  };
}

function terminado(filas: any[], extra: Record<string, unknown> = {}): any {
  return {
    success: true,
    pendienteId: "p",
    done: true,
    fuente: "commandEnded",
    pendienteMs: 120,
    results: filas,
    ...extra,
  };
}

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("estadoDePrompt / promptInteractivoEn", () => {
  it("reconoce el modo real de la consola por la última línea", () => {
    expect(estadoDePrompt("boot\nSwitch>")).toBe("user");
    expect(estadoDePrompt("Switch>enable\nSwitch#")).toBe("enable");
    expect(estadoDePrompt("Switch(config)#")).toBe("config");
    expect(estadoDePrompt("Switch(config-if)#")).toBe("config");
    expect(estadoDePrompt("Password:")).toBe("password");
    expect(estadoDePrompt("Destination filename [startup-config]?")).toBe("interactivo");
    expect(estadoDePrompt("Building configuration...")).toBe("desconocido");
    expect(estadoDePrompt("")).toBe("desconocido");
  });

  it("detecta prompts interactivos y no confunde la salida normal", () => {
    expect(promptInteractivoEn("x\nDestination filename [startup-config]?")).toBe(
      "Destination filename [startup-config]?",
    );
    expect(promptInteractivoEn("Proceed with reload? [confirm]")).toBe(
      "Proceed with reload? [confirm]",
    );
    expect(promptInteractivoEn("Switch#")).toBeNull();
    expect(promptInteractivoEn("show version")).toBeNull();
    expect(promptInteractivoEn("ip route 0.0.0.0 0.0.0.0 192.168.1.1")).toBeNull();
  });
});

describe("trocearComandos", () => {
  it("parte los lotes de solo lectura en trozos del tamaño máximo", () => {
    expect(trocearComandos(["a", "b", "c", "d", "e"], 2)).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e"],
    ]);
    expect(trocearComandos(["a", "b"], MAX_COMANDOS_POR_LOTE)).toEqual([["a", "b"]]);
  });

  it("no parte un bloque de configuración por la mitad", () => {
    const config = [
      "hostname SW1",
      "interface Gi0/1",
      "switchport mode access",
      "no shutdown",
      "exit",
      "interface Gi0/2",
      "switchport mode access",
      "no shutdown",
      "exit",
      "do write memory",
    ];
    const trozos = trocearComandos(config, 4, true);

    expect(trozos.every((trozo) => trozo.length <= 4)).toBe(true);
    expect(trozos.flat()).toEqual(config);
    const interfaces = trozos.filter((trozo) => trozo.includes("interface Gi0/1"));
    expect(interfaces).toHaveLength(1);
    expect(interfaces[0]).toContain("no shutdown");
  });

  it("reabre el bloque cuando por sí solo supera el máximo", () => {
    const bloque = ["interface Gi0/0", "ip address 10.0.0.1 255.255.255.0", "no shutdown"];
    expect(trocearComandos(bloque, 2, true)).toEqual([
      ["interface Gi0/0", "ip address 10.0.0.1 255.255.255.0"],
      ["interface Gi0/0", "no shutdown"],
    ]);
  });
});

describe("esperaAdaptativaEntreLotes", () => {
  it("crece con el coste medido sin pasarse del techo", () => {
    expect(esperaAdaptativaEntreLotes(0, 8, 250)).toBeGreaterThanOrEqual(250);
    expect(esperaAdaptativaEntreLotes(60_000, 8, 250)).toBeLessThanOrEqual(2_000);
    expect(esperaAdaptativaEntreLotes(4_000, 8, 250)).toBeGreaterThan(
      esperaAdaptativaEntreLotes(400, 8, 250),
    );
  });
});

describe("conBloqueoConsola", () => {
  it("serializa por equipo y libera la cola al terminar", async () => {
    const orden: string[] = [];
    const primero = conBloqueoConsola("R1", async () => {
      orden.push("a");
      await esperar(20);
      orden.push("b");
    });
    const segundo = conBloqueoConsola("R1", async () => {
      orden.push("c");
    });

    await Promise.all([primero, segundo]);
    expect(orden).toEqual(["a", "b", "c"]);
  });

  it("rechaza con un error claro cuando la espera se agota", async () => {
    let liberar: () => void = () => undefined;
    const bloqueado = conBloqueoConsola(
      "R1",
      () => new Promise<void>((resolve) => {
        liberar = resolve;
      }),
    );

    const rechazo = conBloqueoConsola("R1", async () => "nunca", 10);
    await expect(rechazo).rejects.toBeInstanceOf(ConsolaOcupadaError);
    await expect(rechazo).rejects.toThrow(/sigue ocupada/);

    liberar();
    await bloqueado;
    await expect(conBloqueoConsola("R1", async () => "siguiente")).resolves.toBe(
      "siguiente",
    );
  });
});

describe("ejecutarYEsperar: troceado transparente", () => {
  it("agrega los resultados de todos los trozos y cuenta los lotes", async () => {
    const bridgeFake = bridge({
      runCommandAsync: (_input, invocacion) => lanzamiento(invocacion),
      pollCommandResult: (input) =>
        terminado([{ command: "show clock", status: "ok", output: `salida-${input.pendienteId}` }]),
    });

    const comandos = Array.from({ length: 20 }, (_, i) => `show clock ${i}`);
    const ciclo = await ejecutarYEsperar("R1", comandos, { budgetMs: 1_000, pollMs: 1 });

    expect(bridgeFake.de("runCommandAsync")).toHaveLength(3);
    expect(ciclo.lotes).toBe(3);
    expect(ciclo.results).toHaveLength(3);
    expect(ciclo.resumen).toEqual({ total: 3, ok: 3, errors: 0 });
    expect(ciclo.timedOut).toBe(false);
    expect(ciclo.fallo).toBeUndefined();
  });

  it("un solo lote no cambia la forma de la salida", async () => {
    bridge({
      runCommandAsync: [_lanzamientoUnico()],
      pollCommandResult: [terminado([{ command: "show clock", status: "ok", output: "12:00" }])],
    });

    const ciclo = await ejecutarYEsperar("R1", ["show clock"], { budgetMs: 1_000, pollMs: 1 });
    expect(ciclo.lotes).toBe(1);
    expect(ciclo.results).toHaveLength(1);
    expect(ciclo.resumen).toEqual({ total: 1, ok: 1, errors: 0 });
  });
});

function _lanzamientoUnico(): any {
  return { success: true, pendienteId: "p-0", eventoRegistrado: true, t0: Date.now() };
}

describe("ejecutarYEsperar: modo confirmado en la consola", () => {
  it("transita de user a config y envía el lote después", async () => {
    const bridgeFake = bridge({
      readDeviceConsole: [
        { success: true, deviceName: "SW1", output: "Press RETURN\nSwitch>" },
        { success: true, deviceName: "SW1", output: "Switch>\nSwitch#" },
        { success: true, deviceName: "SW1", output: "Switch#configure terminal\nSwitch(config)#" },
        { success: true, deviceName: "SW1", output: "Switch(config)#" },
      ],
      runDeviceCommands: [{ success: true, deviceName: "SW1", results: [], summary: { total: 0, ok: 0, errors: 0 } }],
      runCommandAsync: [_lanzamientoUnico()],
      pollCommandResult: [terminado([{ command: "hostname SW1", status: "ok", output: "" }])],
    });

    const ciclo = await ejecutarYEsperar("SW1", ["hostname SW1"], {
      mode: "global",
      budgetMs: 1_000,
      pollMs: 1,
    });

    const transicion = bridgeFake.de("runDeviceCommands")[0];
    expect(transicion.input.commands).toEqual(["enable", "configure terminal"]);
    expect(bridgeFake.de("runCommandAsync")).toHaveLength(1);
    expect(ciclo.modo?.antes).toBe("user");
    expect(ciclo.modo?.despues).toBe("config");
    expect(ciclo.modo?.confirmado).toBe(true);
    expect(ciclo.fallo).toBeUndefined();
  });

  it("si el prompt no cambia, no envía nada y lo dice", async () => {
    const bridgeFake = bridge({
      readDeviceConsole: [{ success: true, deviceName: "SW1", output: "Switch>" }],
      runDeviceCommands: [{ success: true, deviceName: "SW1", results: [] }],
      runCommandAsync: [_lanzamientoUnico()],
      pollCommandResult: [terminado([{ command: "hostname SW1", status: "ok", output: "" }])],
    });

    const ciclo = await ejecutarYEsperar("SW1", ["hostname SW1"], {
      mode: "global",
      budgetMs: 1_000,
      pollMs: 1,
    });

    expect(bridgeFake.de("runCommandAsync")).toHaveLength(0);
    expect(ciclo.results).toEqual([]);
    expect(ciclo.lotes).toBe(0);
    expect(ciclo.modo?.avisos).toContain("modo_no_confirmado");
    expect(ciclo.fallo).toContain("no quedó en el modo de configuración");
  });

  it("no bloquea si la consola no se puede leer (extensión antigua)", async () => {
    const bridgeFake = bridge({
      readDeviceConsole: () => {
        throw new Error("herramienta no compatible: readDeviceConsole");
      },
      runCommandAsync: [_lanzamientoUnico()],
      pollCommandResult: [terminado([{ command: "hostname SW1", status: "ok", output: "" }])],
    });

    const ciclo = await ejecutarYEsperar("SW1", ["hostname SW1"], {
      mode: "global",
      budgetMs: 1_000,
      pollMs: 1,
    });

    expect(bridgeFake.de("runCommandAsync")).toHaveLength(1);
    expect(ciclo.modo?.avisos).toContain("prompt_no_legible");
    expect(ciclo.fallo).toBeUndefined();
  });
});

describe("ejecutarYEsperar: prompt interactivo entre trozos", () => {
  it("responde con Enter y sigue si el prompt desaparece", async () => {
    const bridgeFake = bridge({
      runCommandAsync: (_input, invocacion) => lanzamiento(invocacion),
      pollCommandResult: (_input, invocacion) =>
        invocacion === 0
          ? terminado([
              { command: "copy run start", status: "ok", output: "Destination filename [startup-config]?" },
            ])
          : terminado([{ command: "show clock", status: "ok", output: "12:00" }]),
      runDeviceCommands: [{ success: true, deviceName: "R1", results: [] }],
      readDeviceConsole: [
        { success: true, deviceName: "R1", output: "R1#" },
        { success: true, deviceName: "R1", output: "R1#show clock" },
      ],
    });

    const comandos = Array.from({ length: 10 }, (_, i) => `show clock ${i}`);
    const ciclo = await ejecutarYEsperar("R1", comandos, { budgetMs: 1_000, pollMs: 1 });

    expect(bridgeFake.de("runDeviceCommands")[0].input.commands).toEqual([]);
    expect(bridgeFake.de("runCommandAsync")).toHaveLength(2);
    expect(ciclo.lotes).toBe(2);
    expect(ciclo.promptPendiente).toBeUndefined();
    expect(ciclo.fallo).toBeUndefined();
  });

  it("si el prompt sigue ahí, no envía el trozo siguiente y lo explica", async () => {
    const bridgeFake = bridge({
      runCommandAsync: (_input, invocacion) => lanzamiento(invocacion),
      pollCommandResult: () =>
        terminado([
          { command: "copy run start", status: "ok", output: "Destination filename [startup-config]?" },
        ]),
      runDeviceCommands: [{ success: true, deviceName: "R1", results: [] }],
      readDeviceConsole: [
        { success: true, deviceName: "R1", output: "Destination filename [startup-config]?" },
      ],
    });

    const comandos = Array.from({ length: 10 }, (_, i) => `show clock ${i}`);
    const ciclo = await ejecutarYEsperar("R1", comandos, { budgetMs: 1_000, pollMs: 1 });

    expect(bridgeFake.de("runCommandAsync")).toHaveLength(1);
    expect(ciclo.promptPendiente).toBe("Destination filename [startup-config]?");
    expect(ciclo.fallo).toContain("no se pudo contestar con Enter");
  });
});

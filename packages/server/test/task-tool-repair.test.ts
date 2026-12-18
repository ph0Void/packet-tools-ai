import { describe, expect, it } from "vitest";
import { ToolLoopAgent, isStepCount, simulateReadableStream } from "ai";
import {
  createTaskTool,
  createTaskToolCallRepair,
  resolverEspecialista,
} from "@/agent/ai/delegation";
import { toAiSdkTools } from "@/agent/tools/defineTool";
import type { SpecialistAgent } from "@/agent/ai/specialists";

interface LlamadaEspecialista {
  prompt: string;
}

function especialistaFalso(
  nombre: string,
  llamadas: LlamadaEspecialista[],
): SpecialistAgent {
  return {
    definition: {
      name: nombre,
      description: `Especialista ${nombre}`,
      instructions: "",
      tools: [],
    },
    agent: {
      generate: async (options: { prompt: string }) => {
        llamadas.push({ prompt: options.prompt });
        return { text: `resultado:${nombre}` };
      },
    },
    runtime: { seen: new Map(), activated: new Set() },
  } as unknown as SpecialistAgent;
}

const NOMBRES = [
  "packet_tracer_specialist",
  "gns3_specialist",
  "lab_specialist",
  "ssh_specialist",
  "telnet_specialist",
  "serial_specialist",
  "knowledge_specialist",
  "system_admin_specialist",
  "report_specialist",
];

function equipo(llamadas: LlamadaEspecialista[] = []): SpecialistAgent[] {
  return NOMBRES.map((nombre) => especialistaFalso(nombre, llamadas));
}

async function reparar(
  input: string,
  opciones: {
    toolName?: string;
    messages?: unknown[];
    specialists?: SpecialistAgent[];
    conTask?: boolean;
  } = {},
): Promise<{ toolName: string; input: string } | null> {
  const repair = createTaskToolCallRepair(
    opciones.specialists ?? equipo(),
  );
  const toolCall = {
    type: "tool-call",
    toolCallId: "tc-repair",
    toolName: opciones.toolName ?? "task",
    input,
  };
  const resultado = await repair({
    toolCall,
    messages: opciones.messages ?? [],
    tools: opciones.conTask === false ? {} : { task: {} },
    instructions: undefined,
    system: undefined,
    inputSchema: async () => ({}) as never,
    error: new Error("invalid tool input"),
  } as never);
  if (!resultado) return null;
  return { toolName: resultado.toolName, input: resultado.input };
}

function inputReparado(resultado: { input: string } | null): {
  subagent_type: string;
  description: string;
} {
  expect(resultado).not.toBeNull();
  return JSON.parse(resultado!.input);
}

describe("resolución de alias de especialistas", () => {
  it("resuelve nombres canónicos y alias comunes sin importar formato", () => {
    const specialists = equipo();
    const casos: Array<[string, string]> = [
      ["packet_tracer_specialist", "packet_tracer_specialist"],
      ["packet_tracer", "packet_tracer_specialist"],
      ["Packet Tracer", "packet_tracer_specialist"],
      ["packettracer", "packet_tracer_specialist"],
      ["cisco-packet-tracer", "packet_tracer_specialist"],
      ["pt", "packet_tracer_specialist"],
      ["gns3", "gns3_specialist"],
      ["GNs3", "gns3_specialist"],
      ["labs", "lab_specialist"],
      ["EVE-NG", "lab_specialist"],
      ["containerlab", "lab_specialist"],
      ["pnetlab", "lab_specialist"],
      ["SSH", "ssh_specialist"],
      ["telnet", "telnet_specialist"],
      ["serial port", "serial_specialist"],
      ["serial", "serial_specialist"],
      ["RAG", "knowledge_specialist"],
      ["knowledge_base", "knowledge_specialist"],
      ["sysadmin", "system_admin_specialist"],
      ["systemadmin", "system_admin_specialist"],
      ["admin", "system_admin_specialist"],
      ["reportes", "report_specialist"],
      ["informes", "report_specialist"],
      ["report", "report_specialist"],
    ];
    for (const [entrada, esperado] of casos) {
      expect(resolverEspecialista(specialists, entrada)?.definition.name).toBe(
        esperado,
      );
    }
    expect(resolverEspecialista(specialists, "network_guru")).toBeUndefined();
    expect(resolverEspecialista(specialists, "")).toBeUndefined();
  });
});

describe("createTaskTool tolerante", () => {
  it("acepta alias de especialista y briefs cortos", async () => {
    const llamadas: LlamadaEspecialista[] = [];
    const tarea = createTaskTool(equipo(llamadas));

    const casos: Array<[string, string, string]> = [
      ["packet_tracer", "PT", "packet_tracer_specialist"],
      ["Packet Tracer", "ok", "packet_tracer_specialist"],
      ["gns3", "lab", "gns3_specialist"],
      ["reportes", "pdf", "report_specialist"],
      ["eve-ng", "nodos", "lab_specialist"],
    ];
    for (const [alias, brief, canonico] of casos) {
      const resultado = await tarea.execute(
        { subagent_type: alias, description: brief },
        undefined as never,
      );
      expect(resultado).toBe(`resultado:${canonico}`);
    }
    expect(llamadas).toHaveLength(casos.length);
    expect(llamadas[1].prompt).toBe("ok");
  });

  it("devuelve el catálogo para un especialista desconocido", async () => {
    const llamadas: LlamadaEspecialista[] = [];
    const tarea = createTaskTool(equipo(llamadas));
    const resultado = String(
      await tarea.execute(
        { subagent_type: "network_guru", description: "Revisa la red" },
        undefined as never,
      ),
    );
    expect(resultado).toContain("network_guru");
    expect(resultado).toContain("packet_tracer_specialist");
    expect(resultado).toContain("ssh_specialist");
    expect(llamadas).toHaveLength(0);
  });

  it("el esquema ya no rechaza nombres desconocidos ni briefs de 1 carácter", () => {
    const tarea = createTaskTool(equipo());
    const schema = tarea.schema as {
      safeParse: (v: unknown) => { success: boolean };
    };
    expect(
      schema.safeParse({ subagent_type: "packet_tracer", description: "x" })
        .success,
    ).toBe(true);
  });
});

describe("createTaskToolCallRepair", () => {
  it("trata texto plano como descripción e infiere el especialista", async () => {
    const resultado = await reparar(
      "Diseña una topología en Packet Tracer con 2 routers",
    );
    const datos = inputReparado(resultado);
    expect(resultado?.toolName).toBe("task");
    expect(datos.subagent_type).toBe("packet_tracer_specialist");
    expect(datos.description).toContain("Diseña una topología");
  });

  it("desenvuelve un envoltorio {args:{...}}", async () => {
    const resultado = await reparar(
      JSON.stringify({
        args: { subagent_type: "ssh_specialist", description: "Reinicia R1" },
      }),
    );
    expect(inputReparado(resultado)).toEqual({
      subagent_type: "ssh_specialist",
      description: "Reinicia R1",
    });
  });

  it("mapea alias de campos (agent/prompt) y de especialista", async () => {
    const resultado = await reparar(
      JSON.stringify({
        agent: "packet_tracer",
        prompt: "Configura OSPF en R1",
      }),
    );
    expect(inputReparado(resultado)).toEqual({
      subagent_type: "packet_tracer_specialist",
      description: "Configura OSPF en R1",
    });
  });

  it("tolera JSON con fences markdown y coma final", async () => {
    const resultado = await reparar(
      '```json\n{\n  "subagent_type": "gns3_specialist",\n  "description": "Crea un lab GNS3",\n}\n```',
    );
    expect(inputReparado(resultado)).toEqual({
      subagent_type: "gns3_specialist",
      description: "Crea un lab GNS3",
    });
  });

  it("desenvuelve JSON doblemente codificado", async () => {
    const anidado = JSON.stringify(
      JSON.stringify({
        subagent_type: "telnet_specialist",
        description: "Prueba login por Telnet",
      }),
    );
    const resultado = await reparar(anidado);
    expect(inputReparado(resultado)).toEqual({
      subagent_type: "telnet_specialist",
      description: "Prueba login por Telnet",
    });
  });

  it("sin descripción usa el último mensaje del usuario", async () => {
    const resultado = await reparar(
      JSON.stringify({ subagent_type: "ssh_specialist" }),
      {
        messages: [
          { role: "user", content: "Hola" },
          {
            role: "assistant",
            content: "¿Qué hago?",
          },
          {
            role: "user",
            content: [{ type: "text", text: "Revisa Router0 por SSH" }],
          },
        ],
      },
    );
    expect(inputReparado(resultado)).toEqual({
      subagent_type: "ssh_specialist",
      description: "Revisa Router0 por SSH",
    });
  });

  it("corrige el nombre de herramienta Task → task", async () => {
    const resultado = await reparar(
      JSON.stringify({
        subagent_type: "gns3_specialist",
        description: "Lab GNS3",
      }),
      { toolName: "Task" },
    );
    expect(resultado?.toolName).toBe("task");
    expect(inputReparado(resultado).subagent_type).toBe("gns3_specialist");
  });

  it("conserva nombres canónicos", async () => {
    const resultado = await reparar(
      JSON.stringify({
        subagent_type: "knowledge_specialist",
        description: "Investiga OSPF en la base",
      }),
    );
    expect(inputReparado(resultado)).toEqual({
      subagent_type: "knowledge_specialist",
      description: "Investiga OSPF en la base",
    });
  });

  it("infiere por palabras clave cuando el especialista es desconocido", async () => {
    const resultado = await reparar(
      JSON.stringify({
        subagent_type: "network_guru",
        description: "Genera un informe PDF de la red",
      }),
    );
    expect(inputReparado(resultado).subagent_type).toBe("report_specialist");

    const sinPistas = await reparar("ayúdame con esto");
    expect(inputReparado(sinPistas).subagent_type).toBe(
      "knowledge_specialist",
    );
  });

  it("reconoce nombres canónicos con guion bajo en texto plano", async () => {
    const packet = await reparar(
      "Usa packet_tracer_specialist para diseñar la topología",
    );
    expect(inputReparado(packet).subagent_type).toBe(
      "packet_tracer_specialist",
    );

    const gns3 = await reparar("gns3_specialist: crea el lab");
    expect(inputReparado(gns3).subagent_type).toBe("gns3_specialist");
  });

  it("prefiere el valor que resuelve cuando hay varias claves candidatas", async () => {
    const resultado = await reparar(
      JSON.stringify({
        agent: "network_guru",
        subagent_type: "ssh_specialist",
        description: "Reinicia R1",
      }),
    );
    expect(inputReparado(resultado)).toEqual({
      subagent_type: "ssh_specialist",
      description: "Reinicia R1",
    });
  });

  it("ignora llamadas que no son task o cuando task no existe", async () => {
    expect(await reparar("texto", { toolName: "send_command" })).toBeNull();
    expect(
      await reparar(JSON.stringify({ subagent_type: "ssh_specialist" }), {
        conTask: false,
      }),
    ).toBeNull();
  });
});

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function respuestaToolCall(toolName: string, input: string) {
  return {
    content: [{ type: "tool-call", toolCallId: "tc-1", toolName, input }],
    finishReason: { unified: "tool-calls" },
  };
}

function respuestaTexto(texto: string) {
  return {
    content: [{ type: "text", text: texto }],
    finishReason: { unified: "stop" },
  };
}

function modeloFalso(
  respuestas: Array<
    () => { content: unknown[]; finishReason: { unified: string } }
  >,
) {
  let llamada = 0;
  return {
    specificationVersion: "v4",
    provider: "fake",
    modelId: "fake-model",
    supportedUrls: {},
    doGenerate: async () => {
      const guion = respuestas[Math.min(llamada, respuestas.length - 1)];
      llamada += 1;
      const respuesta = guion();
      return {
        content: respuesta.content,
        finishReason: respuesta.finishReason,
        usage: USAGE,
        warnings: [],
      };
    },
    doStream: async () => {
      throw new Error("doStream no usado");
    },
  };
}

describe("ToolLoopAgent con repairToolCall", () => {
  it("repara una delegación inválida y ejecuta el especialista", async () => {
    const llamadas: LlamadaEspecialista[] = [];
    const specialists = equipo(llamadas);
    const model = modeloFalso([
      () =>
        respuestaToolCall(
          "task",
          JSON.stringify({
            agent: "packet_tracer",
            prompt: "Diseña una topología en Packet Tracer con 2 routers",
          }),
        ),
      () => respuestaTexto("Topología creada."),
    ]);

    const agent = new ToolLoopAgent({
      model: model as never,
      instructions: "supervisor",
      tools: toAiSdkTools([createTaskTool(specialists)]),
      stopWhen: isStepCount(4),
      repairToolCall: createTaskToolCallRepair(specialists),
    });

    const result = await agent.generate({
      prompt: "Diseña una topología en Packet Tracer con 2 routers",
    });

    expect(result.text).toBe("Topología creada.");
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0].prompt).toContain("Diseña una topología");
    const partes = (result.steps[0]?.content ?? []) as Array<{
      type: string;
    }>;
    expect(partes.some((parte) => parte.type === "tool-error")).toBe(false);
    expect(partes.some((parte) => parte.type === "tool-result")).toBe(true);
  });

  it("repara entrada en texto plano", async () => {
    const llamadas: LlamadaEspecialista[] = [];
    const specialists = equipo(llamadas);
    const model = modeloFalso([
      () =>
        respuestaToolCall(
          "task",
          "Configura OSPF en R1 por SSH para revisar vecinos",
        ),
      () => respuestaTexto("Hecho."),
    ]);

    const agent = new ToolLoopAgent({
      model: model as never,
      instructions: "supervisor",
      tools: toAiSdkTools([createTaskTool(specialists)]),
      stopWhen: isStepCount(4),
      repairToolCall: createTaskToolCallRepair(specialists),
    });

    const result = await agent.generate({
      prompt: "Configura OSPF en R1 por SSH para revisar vecinos",
    });

    expect(result.text).toBe("Hecho.");
    expect(llamadas).toHaveLength(1);
    const partes = (result.steps[0]?.content ?? []) as Array<{
      type: string;
    }>;
    expect(partes.some((parte) => parte.type === "tool-error")).toBe(false);
  });

  it("repara la delegación en agent.stream() y no emite tool-error", async () => {
    const llamadas: LlamadaEspecialista[] = [];
    const specialists = equipo(llamadas);
    const guiones = [
      () => [
        { type: "stream-start", warnings: [] },
        {
          type: "tool-call",
          toolCallId: "tc-1",
          toolName: "task",
          input: JSON.stringify({
            agent: "packet_tracer",
            prompt: "Diseña una topología en Packet Tracer con 2 routers",
          }),
        },
        {
          type: "finish",
          finishReason: { unified: "tool-calls", raw: undefined },
          usage: USAGE,
        },
      ],
      () => [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Topología creada." },
        { type: "text-end", id: "t1" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: undefined },
          usage: USAGE,
        },
      ],
    ];
    let llamada = 0;
    const model = {
      specificationVersion: "v4",
      provider: "fake",
      modelId: "fake-model",
      supportedUrls: {},
      doGenerate: async () => {
        throw new Error("doGenerate no usado");
      },
      doStream: async () => {
        const guion = guiones[Math.min(llamada, guiones.length - 1)];
        llamada += 1;
        return {
          stream: simulateReadableStream({
            chunks: guion() as never[],
          }),
        };
      },
    };

    const agent = new ToolLoopAgent({
      model: model as never,
      instructions: "supervisor",
      tools: toAiSdkTools([createTaskTool(specialists)]),
      stopWhen: isStepCount(4),
      repairToolCall: createTaskToolCallRepair(specialists),
    });

    const result = await agent.stream({
      prompt: "Diseña una topología en Packet Tracer con 2 routers",
    });
    const tipos: string[] = [];
    for await (const parte of result.fullStream) {
      tipos.push(String((parte as { type?: unknown }).type ?? ""));
    }
    const texto = await result.text;

    expect(texto).toBe("Topología creada.");
    expect(tipos).not.toContain("tool-error");
    expect(tipos).toContain("tool-result");
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0].prompt).toContain("Diseña una topología");
  });
});

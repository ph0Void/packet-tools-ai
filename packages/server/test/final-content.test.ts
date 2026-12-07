import { describe, expect, it } from "vitest";
import {
  CIERRE_DELEGACION_FIN_TURNO,
  CONTENIDO_FINAL_FALLBACK,
  cerrarSegmentosPendientes,
  elegirContenidoFinal,
  esContenidoInterno,
  resumenDeOpciones,
  resumenDePlan,
  resumenDeHerramientas,
  type SegmentoStream,
  type ToolExecution,
} from "@/api/router/turnoStream";
import type { PasoPlan, SegmentoOpciones } from "@/api/router/continuation";

describe("elegirContenidoFinal", () => {
  it("la respuesta directa gana a todo lo demás", () => {
    expect(
      elegirContenidoFinal({
        answer: "Configuración aplicada.",
        textoSegmentos: "texto duplicado",
        resultadoTarea: "resultado del especialista",
      }),
    ).toBe("Configuración aplicada.");
  });

  it("usa el texto de los segmentos si no hay respuesta directa", () => {
    expect(
      elegirContenidoFinal({
        answer: "  ",
        textoSegmentos: "texto de los segmentos",
        resultadoTarea: "resultado del especialista",
      }),
    ).toBe("texto de los segmentos");
  });

  it("cae en el resultado real de la delegación", () => {
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "",
        resultadoTarea: "Se agregaron 4 routers a la topología.",
      }),
    ).toBe("Se agregaron 4 routers a la topología.");
  });

  it("compacta el resultado de la delegación al límite configurado", () => {
    const resultado = "x".repeat(500);
    const contenido = elegirContenidoFinal({
      answer: "",
      textoSegmentos: "",
      resultadoTarea: resultado,
      maxChars: 100,
    });
    expect(contenido).toContain("delegation result");
    expect(contenido.length).toBeLessThan(resultado.length);
  });

  it("ignora el stub de cierre de delegación", () => {
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "",
        resultadoTarea: CIERRE_DELEGACION_FIN_TURNO,
      }),
    ).toBe(CONTENIDO_FINAL_FALLBACK);
  });

  it("nunca devuelve vacío: usa el aviso genérico", () => {
    expect(
      elegirContenidoFinal({ answer: "", textoSegmentos: "", resultadoTarea: "" }),
    ).toBe(CONTENIDO_FINAL_FALLBACK);
    expect(
      elegirContenidoFinal({ answer: "", textoSegmentos: "", fallback: "respaldo" }),
    ).toBe("respaldo");
  });

  it("sin texto ni delegación usa el resumen de opciones antes que el del plan", () => {
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "",
        resultadoTarea: "",
        resumenOpciones: "Resumen de opciones.",
        resumenPlan: "Plan preparado con 2 pasos; 1 completado.",
      }),
    ).toBe("Resumen de opciones.");
  });

  it("con plan y sin opciones usa el resumen del plan", () => {
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "",
        resumenOpciones: "   ",
        resumenPlan: "Plan preparado con 3 pasos; 2 completados. Quedan 1 paso pendiente.",
      }),
    ).toBe("Plan preparado con 3 pasos; 2 completados. Quedan 1 paso pendiente.");
  });

  it("el resultado real de la delegación sigue ganando a los resúmenes", () => {
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "",
        resultadoTarea: "Se aplicó el cambio en Router0.",
        resumenOpciones: "Resumen de opciones.",
      }),
    ).toBe("Se aplicó el cambio en Router0.");
  });

  it("la respuesta directa y los segmentos siguen ganando a los resúmenes", () => {
    expect(
      elegirContenidoFinal({
        answer: "Listo.",
        textoSegmentos: "",
        resumenPlan: "Plan preparado con 1 paso; 1 completado.",
      }),
    ).toBe("Listo.");
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "texto de los segmentos",
        resumenOpciones: "Resumen de opciones.",
      }),
    ).toBe("texto de los segmentos");
  });

  it("ignora marcadores internos y pasa a la siguiente fuente", () => {
    expect(
      elegirContenidoFinal({
        answer: "[HERRAMIENTA_FALLIDA] No es un error del turno",
        textoSegmentos: "estado real del router",
      }),
    ).toBe("estado real del router");

    expect(
      elegirContenidoFinal({
        answer: "[SUBAGENTE_FALLIDO] packet_tracer_specialist: timeout",
        textoSegmentos: "",
        resultadoTarea: "Se crearon 4 switches.",
      }),
    ).toBe("Se crearon 4 switches.");
  });

  it.each([
    "[SUBAGENTE_FALLIDO] x",
    "[HERRAMIENTA_FALLIDA] x",
    "[LLAMADA_DUPLICADA] x",
    "[APROBACION_RECHAZADA] x",
    "[APROBACION_EXPIRADA] x",
    "[APROBACION_CANCELADA] x",
    "texto …[tool output truncated: 900 chars omitted]… cola",
  ])("detecta contenido interno: %s", (texto) => {
    expect(esContenidoInterno(texto)).toBe(true);
  });

  it("no marca texto normal como interno", () => {
    expect(esContenidoInterno("Se aplicó la configuración en Router0.")).toBe(false);
  });
});

describe("cerrarSegmentosPendientes con resultado capturado", () => {
  it("no sobrescribe el resultado real de una delegación con el stub", () => {
    const segments: SegmentoStream[] = [
      { kind: "tool", id: "task-1", name: "task", input: {}, status: "running" },
    ];
    const events: Array<{ event: string; data: any }> = [];
    const ejecuciones: never[] = [];
    const capturados = new Map([["task-1", "Topología creada con 4 equipos."]]);

    cerrarSegmentosPendientes(
      segments,
      (event, data) => events.push({ event, data }),
      ejecuciones,
      "fin_turno",
      capturados,
    );

    expect(events).toHaveLength(1);
    expect(events[0].data).toMatchObject({
      id: "task-1",
      status: "completed",
      output: "Topología creada con 4 equipos.",
    });
  });

  it("mantiene el stub cuando el resultado nunca llegó", () => {
    const segments: SegmentoStream[] = [
      { kind: "tool", id: "task-2", name: "task", input: {}, status: "running" },
    ];
    const events: Array<{ event: string; data: any }> = [];

    cerrarSegmentosPendientes(
      segments,
      (event, data) => events.push({ event, data }),
      [],
      "fin_turno",
      new Map(),
    );

    expect(events[0].data).toMatchObject({
      id: "task-2",
      status: "completed",
      output: CIERRE_DELEGACION_FIN_TURNO,
    });
  });
});

describe("resúmenes de respaldo (plan y opciones)", () => {
  const opciones = (planTitle: string, planSummary: string): SegmentoOpciones => ({
    kind: "opciones",
    planTitle,
    planSummary,
    recommendedId: "a",
    options: [
      { id: "a", title: "Opción A", description: "", risk: "safe" },
      { id: "b", title: "Opción B", description: "", risk: "config" },
    ],
  });

  it("las opciones usan el resumen del plan y una indicación breve", () => {
    const resumen = resumenDeOpciones(opciones("Título", "Resumen del plan propuesto."));
    expect(resumen).toContain("Resumen del plan propuesto.");
    expect(resumen).toContain("Elige una opción o escribe tu propia respuesta.");
    expect(resumen).not.toContain("Opción A");
  });

  it("sin planSummary cae en el planTitle", () => {
    const resumen = resumenDeOpciones(opciones("Título del plan", ""));
    expect(resumen).toContain("Título del plan");
    expect(resumen).toContain("Elige una opción o escribe tu propia respuesta.");
  });

  it("el plan informa el total, los completados y lo que queda pendiente", () => {
    const plan: PasoPlan[] = [
      { id: "1", content: "Paso uno", status: "completed" },
      { id: "2", content: "Paso dos", status: "in_progress" },
      { id: "3", content: "Paso tres", status: "pending" },
    ];
    const resumen = resumenDePlan(plan);
    expect(resumen).toContain("Plan preparado con 3 pasos; 1 completado.");
    expect(resumen).toContain("Quedan 2 pasos pendientes.");
  });

  it("un plan completo no anuncia pendientes", () => {
    const plan: PasoPlan[] = [{ id: "1", content: "Único", status: "completed" }];
    expect(resumenDePlan(plan)).toBe("Plan preparado con 1 paso; 1 completado.");
  });
});

describe("resumen de herramientas (turnos solo-tools)", () => {
  const ejecucion = (
    name: string,
    output: string,
    status: ToolExecution["status"] = "completed",
  ): ToolExecution => ({ id: `t-${name}-${output.length}`, name, input: {}, output, status });

  it("nunca publica la salida cruda: resume con etiquetas legibles", () => {
    const resumen = resumenDeHerramientas([
      ejecucion("search_knowledge_base", '{"documents":[]}'),
      ejecucion("search_web_tool", "OSPF es un protocolo de estado de enlace."),
      ejecucion("search_web_tool", "Error de red", "error"),
    ]);
    expect(resumen).toBe(
      "Se completaron 2 acciones: consulta a la base de conocimiento, búsqueda web. Revisa los detalles técnicos para el resultado.",
    );
    expect(resumen).not.toContain("OSPF");
  });

  it("las salidas con secretos o JSON no llegan al contenido final", () => {
    const resumen = resumenDeHerramientas([
      ejecucion(
        "search_web_tool",
        "Login del equipo: password=Hunter2 token=abc123 community=private api_key=k-999",
      ),
      ejecucion("search_knowledge_base", "[1,2,3]"),
    ]);
    expect(resumen).toBe(
      "Se completaron 2 acciones: búsqueda web, consulta a la base de conocimiento. Revisa los detalles técnicos para el resultado.",
    );
    for (const secreto of ["password=", "token=", "community=", "api_key="]) {
      expect(resumen).not.toContain(secreto);
    }
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "",
        resultadoTarea: "",
        resumenHerramientas: resumen,
      }),
    ).toBe(resumen);
  });

  it("cuenta solo herramientas realmente completadas", () => {
    const resumen = resumenDeHerramientas([
      ejecucion("search_web_tool", "resultado", "rejected"),
      ejecucion("search_knowledge_base", "[APROBACION_RECHAZADA] El usuario rechazó la acción."),
      ejecucion("read_skill", "[BLOQUEADO_ROL] La herramienta está reservada."),
      ejecucion("task", "[SESION_PROTEGIDA] El lote cerraría la consola."),
      ejecucion("read_file", "[TOOL_NO_CARGADA] La herramienta no está cargada."),
      ejecucion("read_file", "contenido leído"),
    ]);
    expect(resumen).toBe(
      "Se completó 1 acción: lectura de archivo. Revisa los detalles técnicos para el resultado.",
    );
  });

  it("un rechazo o un marcador interno nunca se cuentan como acción completada", () => {
    expect(
      resumenDeHerramientas([
        ejecucion("search_web_tool", "resultado", "rejected"),
        ejecucion("task", "[SUBAGENTE_FALLIDO] timeout"),
      ]),
    ).toBeNull();
    expect(
      resumenDeHerramientas([ejecucion("read_skill", "[TOOL_NO_CARGADA] sin cargar")]),
    ).toBeNull();
  });

  it("las herramientas desconocidas se resumen como acción", () => {
    expect(resumenDeHerramientas([ejecucion("algo_nuevo", "x")])).toBe(
      "Se completó 1 acción: acción. Revisa los detalles técnicos para el resultado.",
    );
  });

  it("sin herramientas completadas devuelve null", () => {
    expect(resumenDeHerramientas([])).toBeNull();
    expect(resumenDeHerramientas([ejecucion("bad", "x", "error")])).toBeNull();
  });

  it("sin herramientas, opciones, plan ni tarea el contenido sigue siendo el genérico", () => {
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "",
        resultadoTarea: "",
        resumenHerramientas: resumenDeHerramientas([]),
      }),
    ).toBe(CONTENIDO_FINAL_FALLBACK);
  });

  it("las opciones y el plan siguen ganando al resumen de herramientas", () => {
    const herramientas =
      "Se completó 1 acción: búsqueda web. Revisa los detalles técnicos para el resultado.";
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "",
        resumenHerramientas: herramientas,
        resumenOpciones: "Resumen de opciones.",
      }),
    ).toBe("Resumen de opciones.");
    expect(
      elegirContenidoFinal({
        answer: "",
        textoSegmentos: "",
        resumenHerramientas: herramientas,
        resumenPlan: "Plan preparado con 1 paso; 1 completado.",
      }),
    ).toBe("Plan preparado con 1 paso; 1 completado.");
  });
});

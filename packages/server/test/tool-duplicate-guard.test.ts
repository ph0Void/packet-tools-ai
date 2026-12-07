import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildTools, type ToolBuildOptions } from "@/agent/ai/tools";
import { tool } from "@/agent/tools/defineTool";

function tareaFalsa(ejecutadas: unknown[]) {
  return tool(
    async (input: { subagent_type: string; description: string }) => {
      ejecutadas.push(input);
      return `ok:${input.subagent_type}`;
    },
    {
      name: "task",
      description: "delegar",
      schema: z.object({
        subagent_type: z.string(),
        description: z.string(),
      }),
    },
  );
}

function opciones(overrides: Partial<ToolBuildOptions> = {}): ToolBuildOptions {
  return { role: "ADMIN", withApproval: false, ...overrides };
}

async function ejecutar(
  built: ReturnType<typeof buildTools>,
  input: { subagent_type: string; description: string },
): Promise<unknown> {
  const execute = built.tools.task.execute as (
    input: unknown,
    options: unknown,
  ) => Promise<unknown>;
  return execute(input, { toolCallId: `tc-${Math.random().toString(36).slice(2, 8)}` });
}

describe("guard de duplicados", () => {
  it("con guard activo bloquea la tercera delegación idéntica (límite 2)", async () => {
    const ejecutadas: unknown[] = [];
    const built = buildTools([tareaFalsa(ejecutadas)], opciones({ duplicateGuard: true }));
    const brief = { subagent_type: "ssh_specialist", description: "Revisa Router0" };

    await expect(ejecutar(built, brief)).resolves.toBe("ok:ssh_specialist");
    await expect(ejecutar(built, brief)).resolves.toBe("ok:ssh_specialist");
    const tercera = await ejecutar(built, brief);
    expect(String(tercera)).toContain("[LLAMADA_DUPLICADA]");
    expect(ejecutadas).toHaveLength(2);
  });

  it("normaliza el brief: espacios y mayúsculas cuentan como la misma delegación", async () => {
    const ejecutadas: unknown[] = [];
    const built = buildTools([tareaFalsa(ejecutadas)], opciones({ duplicateGuard: true }));

    await ejecutar(built, { subagent_type: "ssh_specialist", description: "Revisa Router0" });
    await ejecutar(built, {
      subagent_type: "ssh_specialist",
      description: "  revisa   Router0  ",
    });
    const tercera = await ejecutar(built, {
      subagent_type: "ssh_specialist",
      description: "REVISA router0",
    });
    expect(String(tercera)).toContain("[LLAMADA_DUPLICADA]");
    expect(ejecutadas).toHaveLength(2);
  });

  it("un brief distinto o otro especialista no se bloquea", async () => {
    const ejecutadas: unknown[] = [];
    const built = buildTools([tareaFalsa(ejecutadas)], opciones({ duplicateGuard: true }));

    await ejecutar(built, { subagent_type: "ssh_specialist", description: "Revisa Router0" });
    await ejecutar(built, { subagent_type: "ssh_specialist", description: "Revisa Router1" });
    await ejecutar(built, { subagent_type: "telnet_specialist", description: "Revisa Router0" });
    expect(ejecutadas).toHaveLength(3);
  });

  it("con guard desactivado no bloquea repeticiones", async () => {
    const ejecutadas: unknown[] = [];
    const built = buildTools([tareaFalsa(ejecutadas)], opciones({ duplicateGuard: false }));
    const brief = { subagent_type: "ssh_specialist", description: "Revisa Router0" };

    for (let i = 0; i < 4; i += 1) {
      await expect(ejecutar(built, brief)).resolves.toBe("ok:ssh_specialist");
    }
    expect(ejecutadas).toHaveLength(4);
  });
});

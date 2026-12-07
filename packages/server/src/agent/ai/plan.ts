import { z } from "zod";
import { tool } from "@/agent/tools/defineTool";

export const writeTodosTool = tool(
  async ({ todos }) => JSON.stringify({ todos }),
  {
    name: "write_todos",
    description:
      "Update the visible task plan for this turn. Use it to break multi-step work into explicit pending/in_progress/completed items. Keep it short and update it as work advances.",
    schema: z.object({
      todos: z
        .array(
          z.object({
            content: z.string().min(1).max(300),
            status: z.enum(["pending", "in_progress", "completed"]).default("pending"),
          }),
        )
        .min(1)
        .max(20),
    }),
  },
);

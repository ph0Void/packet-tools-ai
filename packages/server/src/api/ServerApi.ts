import { Router } from "express";
import authRouter from "./router/AuthRouter";
import usersRouter from "./router/UsersRouter";
import chatsRouter from "./router/ChatsRouter";
import alertsRouter from "./router/AlertsRouter";
import devicesRouter from "./router/DevicesRouter";
import providersRouter from "./router/ProvidersRouter";
import topologiesRouter from "./router/TopologiesRouter";
import dataRouter from "./router/DataRouter";
import skillsRouter from "./router/SkillsRouter";
import mcpRouter from "./router/McpRouter";
import configRouter from "./router/ConfigRouter";
import aiProvidersRouter from "./router/AiProvidersRouter";
import jobsRouter from "./router/JobsRouter";
import logsRouter from "./router/LogsRouter";
import terminalRouter from "./router/TerminalRouter";
import gns3Router from "./router/Gns3Router";
import reportsRouter from "./router/ReportsRouter";
import containerlabRouter from "./router/ContainerlabRouter";
import updateRouter from "./router/UpdateRouter";
import { getCurrentVersion } from "@/utils/AppVersion";
import { getRuntime } from "@/service/UpdateService";

export function createServerApi() {
  const api = Router();
  api.use("/auth", authRouter);
  api.use("/users", usersRouter);
  api.use("/chats", chatsRouter);
  api.use("/alerts", alertsRouter);
  api.use("/devices", devicesRouter);
  api.use("/providers", providersRouter);
  api.use("/topologies", topologiesRouter);
  api.use("/data", dataRouter);
  api.use("/skills", skillsRouter);
  api.use("/mcp", mcpRouter);
  api.use("/config", configRouter);
  api.use("/ai-providers", aiProvidersRouter);
  api.use("/jobs", jobsRouter);
  api.use("/logs", logsRouter);
  api.use("/terminal", terminalRouter);
  api.use("/gns3", gns3Router);
  api.use("/reports", reportsRouter);
  api.use("/containerlab", containerlabRouter);
  api.use("/update", updateRouter);
  api.get("/health", (_req, res) =>
    res.json({
      success: true,
      message: "Sistema funcionando correctamente",
      data: {
        name: process.env.NAME || "Packet Tools AI",
        version: getCurrentVersion(),
        runtime: getRuntime(),
      },
    }),
  );
  return api;
}

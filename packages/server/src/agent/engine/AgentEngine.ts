import type { ModelMessage } from "ai";

export interface TurnConnection {
  name?: string | null;
  protocol?: string | null;
  typeDevice?: string | null;
  alive: boolean;
}

export type TurnEventType =
  | "user_message"
  | "text_delta"
  | "reasoning"
  | "tool_call_start"
  | "tool_call_result"
  | "tool_approval_required"
  | "tool_approval_resolved"
  | "terminal_command"
  | "handoff"
  | "error"
  | "complete"
  | "plan_update"
  | "options_requested"
  | "report_ready"
  | "rag_retrieved"
  | "skill_loading"
  | "skill_loaded"
  | "skill_created"
  | "subagent_started"
  | "subagent_completed"
  | "admin_action"
  | "agent_progress"
  | "finish";

export interface TurnEvent {
  type: TurnEventType;
  data: unknown;
}

export type TurnEmitter = (event: string, data: unknown) => void;

export interface TurnInput {
  messages: ModelMessage[];
  chatId: string;
  messageId: string;
  role: string;
  modelProviderId?: string;
  provider?: string;
  connectionType?: string;
  connection?: TurnConnection | null;
  ragPrefetched: boolean;
  webRequired: boolean;
  planRequired?: boolean;
  skillRequested?: string | null;
  origin: string;
  signal?: AbortSignal;
  turnTimeoutMs?: number | null;
  deviceAllowlist?: string[] | null;
  emit?: TurnEmitter;
}

export interface AgentEngine {
  readonly id: "ai-sdk";
  streamTurn(input: TurnInput): Promise<AsyncIterable<TurnEvent>>;
}

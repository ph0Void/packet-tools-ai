import { isStepCount, streamText, type LanguageModel, type Tool } from "ai";
import type { AgentEngine, TurnEvent, TurnInput } from "../AgentEngine";
import { mapFullStream } from "./EventMapper";

export interface AiSdkEngineDependencies {
  resolveModel(input: TurnInput): Promise<LanguageModel>;
  buildSystemPrompt?(input: TurnInput): Promise<string | undefined> | string | undefined;
  toolsFor?(
    input: TurnInput,
  ): Promise<Record<string, Tool<unknown, string>>> | Record<string, Tool<unknown, string>>;
  maxSteps?: number;
}

const DEFAULT_MAX_STEPS = 8;

export class AiSdkEngine implements AgentEngine {
  readonly id = "ai-sdk" as const;

  constructor(private readonly dependencies: AiSdkEngineDependencies) {}

  async streamTurn(input: TurnInput): Promise<AsyncIterable<TurnEvent>> {
    const model = await this.dependencies.resolveModel(input);
    const tools = (await this.dependencies.toolsFor?.(input)) ?? {};
    const system = await this.dependencies.buildSystemPrompt?.(input);
    const maxSteps = this.dependencies.maxSteps ?? DEFAULT_MAX_STEPS;

    const result = streamText({
      model,
      instructions: system || undefined,
      messages: input.messages,
      tools,
      abortSignal: input.signal,
      stopWhen: isStepCount(maxSteps),
    });

    return mapFullStream(result.stream);
  }
}

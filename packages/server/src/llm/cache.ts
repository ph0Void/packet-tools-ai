import type { Instructions } from "ai";
import { envConfig } from "@/config/EnvConfig";
import type { ModelRef } from "./types";

type CacheRef = Pick<ModelRef, "brand" | "protocol" | "capabilities">;

export function shouldUseAnthropicCache(ref: CacheRef): boolean {
  if (!envConfig.AGENT_PROMPT_CACHING) return false;
  if (ref.protocol !== "anthropic" && ref.brand !== "ANTHROPIC") return false;
  return ref.capabilities?.promptCaching !== false;
}

export function anthropicCachedInstructions(instructions: string): Instructions {
  return {
    role: "system",
    content: instructions,
    providerOptions: {
      anthropic: { cacheControl: { type: "ephemeral" } },
    },
  };
}

export function instructionsForModel(
  ref: CacheRef,
  instructions: string,
): Instructions {
  return shouldUseAnthropicCache(ref)
    ? anthropicCachedInstructions(instructions)
    : instructions;
}

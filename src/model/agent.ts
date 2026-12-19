import { runAgent } from "@future-agi/omega-core";

export class ModelUnavailableError extends Error {
  constructor(cause: string) {
    super(cause);
    this.name = "ModelUnavailableError";
  }
}

export interface AskModelOptions {
  name?: string;
  modelId: string;
  instructions: string;
  input: string;
  maxTokens: number;
  providers?: NonNullable<Parameters<typeof runAgent>[2]>["providers"];
}

export interface ModelAnswer {
  text: string;
  tokens: number;
}

interface Usage {
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export function tokensOf(usage: Usage | undefined): number {
  if (!usage) return 0;
  return usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
}

function contentText(content: unknown): string {
  return (typeof content === "string" ? content : JSON.stringify(content ?? "")).trim();
}

/** One Omega agent call with a token cap. Any failure becomes ModelUnavailableError so callers can fall back. */
export async function askModel(opts: AskModelOptions): Promise<ModelAnswer> {
  try {
    const out = await runAgent(
      { name: opts.name ?? "Agent", instructions: opts.instructions, model: opts.modelId },
      opts.input,
      { spendBudget: { maxRunTokens: opts.maxTokens }, ...(opts.providers ? { providers: opts.providers } : {}) },
    );
    return { text: contentText(out.content), tokens: tokensOf(out.usage) };
  } catch (err) {
    throw new ModelUnavailableError(err instanceof Error ? err.message : String(err));
  }
}

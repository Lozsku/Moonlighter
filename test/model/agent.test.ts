import { scriptedModel } from "@future-agi/omega-core/testing";
import { describe, expect, it } from "vitest";
import { ModelUnavailableError, askModel, tokensOf } from "../../src/model/agent.js";

describe("askModel", () => {
  it("returns the text and token count", async () => {
    const model = scriptedModel({ honorsMaxOutputTokens: true, hardBudget: { estimateInputTokens: () => 1000 }, turns: ["Removed the unused import."] });
    const out = await askModel({ modelId: model.id, instructions: "one line", input: "why", maxTokens: 5000, providers: [model] });
    expect(out.text).toBe("Removed the unused import.");
    expect(out.tokens).toBeGreaterThanOrEqual(0);
  });

  it("wraps provider failures in ModelUnavailableError", async () => {
    const model = scriptedModel({ honorsMaxOutputTokens: true, hardBudget: { estimateInputTokens: () => 1000 }, turns: [new Error("no key")] });
    const err = await askModel({ modelId: model.id, instructions: "x", input: "y", maxTokens: 5000, providers: [model] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelUnavailableError);
  });

  it("wraps a missing model in ModelUnavailableError", async () => {
    await expect(askModel({ modelId: "bogus:none", instructions: "x", input: "y", maxTokens: 10 })).rejects.toBeInstanceOf(ModelUnavailableError);
  });
});

describe("tokensOf", () => {
  it("prefers the total, else sums input and output", () => {
    expect(tokensOf({ totalTokens: 7, inputTokens: 1 })).toBe(7);
    expect(tokensOf({ inputTokens: 3, outputTokens: 4 })).toBe(7);
    expect(tokensOf(undefined)).toBe(0);
  });
});

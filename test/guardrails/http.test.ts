import { describe, expect, it } from "vitest";
import { fetchOk } from "../../src/guardrails/http.js";
import { HttpError } from "../../src/guardrails/retry.js";

describe("fetchOk", () => {
  it("retries 5xx honouring Retry-After and never leaks the query or headers in errors", async () => {
    const delays: number[] = [];
    let n = 0;
    const fake = (async () => new Response("", { status: ++n < 2 ? 503 : 401, headers: { "Retry-After": "2" } })) as typeof fetch;
    const err = await fetchOk(
      { fetch: fake, retry: { sleep: async (ms) => void delays.push(ms) } },
      { label: "X", base: "https://h.test", path: "/p", query: new URLSearchParams({ q: "SECRET" }), init: { headers: { Authorization: "Bearer SECRET" } } },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(JSON.stringify([(err as Error).message, (err as HttpError).url])).not.toContain("SECRET");
    expect((err as Error).message).toBe("X request failed: HTTP 401 for /p");
    expect(delays[0]).toBeGreaterThanOrEqual(2000);
    expect(n).toBe(2);
  });
});

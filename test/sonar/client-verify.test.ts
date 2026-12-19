import { describe, expect, it } from "vitest";
import { SonarClient } from "../../src/sonar/client.js";

function setup(body: unknown) {
  const calls: URL[] = [];
  const fake = (async (input: string | URL | Request) => {
    calls.push(new URL(String(input)));
    return new Response(JSON.stringify(body));
  }) as typeof fetch;
  return { calls, client: new SonarClient({ host: "https://s.test", token: "t", organization: "org", fetch: fake }) };
}

describe("SonarClient verifier calls", () => {
  it("ceTask maps the response", async () => {
    const { client, calls } = setup({ task: { status: "SUCCESS", analysisId: "an", errorMessage: "e" } });
    expect(await client.ceTask("T1")).toEqual({ status: "SUCCESS", analysisId: "an", errorMessage: "e" });
    expect(calls[0]?.pathname).toBe("/api/ce/task");
    expect(calls[0]?.searchParams.get("id")).toBe("T1");
    expect(await setup({}).client.ceTask("x")).toEqual({ status: "UNKNOWN" });
  });

  it("searchIssuesByKeys uses the issues parameter and the organization", async () => {
    const issue = { key: "k1", rule: "r", component: "p:a.py", project: "p", message: "m", hash: "h", impacts: [] };
    const { client, calls } = setup({ paging: { total: 1 }, issues: [issue] });
    expect((await client.searchIssuesByKeys(["k1", "k2"]))[0]?.hash).toBe("h");
    expect(calls[0]?.searchParams.get("issues")).toBe("k1,k2");
    expect(calls[0]?.searchParams.get("organization")).toBe("org");
    expect(await client.searchIssuesByKeys([])).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

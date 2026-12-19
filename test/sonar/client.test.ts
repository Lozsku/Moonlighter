import { describe, expect, it } from "vitest";
import { HttpError } from "../../src/guardrails/retry.js";
import { SonarClient, htmlToText, parseHotspot } from "../../src/sonar/client.js";

type Handler = (url: URL, n: number) => Response;

function setup(handler: Handler) {
  const calls: { url: URL; init: RequestInit | undefined }[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return handler(url, calls.length);
  }) as typeof fetch;
  const delays: number[] = [];
  const client = new SonarClient({
    host: "https://sonar.test/",
    token: "SECRET-TOKEN",
    organization: "org",
    fetch: fakeFetch,
    retry: { sleep: async (ms) => void delays.push(ms), retries: 2 },
  });
  return { client, calls, delays };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const issue = (key: string, over: Record<string, unknown> = {}) => ({
  key, rule: "ts:S1", component: "p:src/a.ts", project: "p", message: "m",
  impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "HIGH" }], ...over,
});

describe("SonarClient", () => {
  it("sends auth header and exact issue query", async () => {
    const { client, calls } = setup(() => json({ paging: { total: 1 }, issues: [issue("a", { line: 4, effort: "5min", tags: ["x", 1] })] }));
    const issues = await client.searchOpenIssues("p", { branch: "dev" });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 4, effort: "5min", tags: ["x"] });
    const call = calls[0]!;
    expect(call.url.pathname).toBe("/api/issues/search");
    expect(Object.fromEntries(call.url.searchParams)).toEqual({
      componentKeys: "p", organization: "org", issueStatuses: "OPEN,CONFIRMED", resolved: "false", ps: "500", p: "1", branch: "dev",
    });
    expect((call.init?.headers as Record<string, string>).Authorization).toBe("Bearer SECRET-TOKEN");
    expect(call.init?.method).toBe("GET");
  });

  it("paginates over 3 pages", async () => {
    const { client, calls } = setup((url) => {
      const p = Number(url.searchParams.get("p"));
      return json({ paging: { pageIndex: p, pageSize: 500, total: 1100 }, issues: [issue(`k${p}`)] });
    });
    const issues = await client.searchOpenIssues("p");
    expect(issues.map((i) => i.key)).toEqual(["k1", "k2", "k3"]);
    expect(calls).toHaveLength(3);
  });

  it("stops on an empty page and at the 20-page cap", async () => {
    const empty = setup(() => json({ paging: { total: 9999 }, issues: [] }));
    expect(await empty.client.searchOpenIssues("p")).toEqual([]);
    expect(empty.calls).toHaveLength(1);
    const capped = setup(() => json({ paging: { total: 10_000_000 }, issues: [issue("x")] }));
    await capped.client.searchOpenIssues("p");
    expect(capped.calls).toHaveLength(20);
  });

  it("retries a 429 honouring Retry-After", async () => {
    const { client, calls, delays } = setup((_u, n) =>
      n === 1 ? json({}, 429, { "Retry-After": "2" }) : json({ paging: { total: 0 }, issues: [] }));
    await client.searchOpenIssues("p");
    expect(calls).toHaveLength(2);
    expect(delays[0]).toBeGreaterThanOrEqual(2000);
  });

  it("throws HttpError on 401 without leaking the token", async () => {
    const { client, calls } = setup(() => json({}, 401));
    const err = await client.searchOpenIssues("p").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(401);
    expect((err as Error).message).not.toContain("SECRET-TOKEN");
    expect((err as HttpError).url).not.toContain("SECRET-TOKEN");
    expect(calls).toHaveLength(1);
  });

  it("skips malformed issues", async () => {
    const { client } = setup(() => json({
      paging: { total: 5 },
      issues: [issue("ok"), null, "x", { key: "nokeys" }, issue("badimpact", { impacts: [{ severity: 1 }] }), issue("noimpacts", { impacts: "x" })],
    }));
    expect((await client.searchOpenIssues("p")).map((i) => i.key)).toEqual(["ok"]);
  });

  it("fetches hotspots", async () => {
    const hs = { key: "h", component: "p:a.ts", message: "m", ruleKey: "r", vulnerabilityProbability: "HIGH", status: "TO_REVIEW", line: 2 };
    const { client, calls } = setup(() => json({ paging: { total: 2 }, hotspots: [hs, { key: "bad" }] }));
    const out = await client.searchHotspotsToReview("p");
    expect(out).toEqual([hs]);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ projectKey: "p", status: "TO_REVIEW", ps: "100", p: "1" });
    expect(parseHotspot(null)).toBeNull();
    expect(parseHotspot({ ...hs, line: undefined })).not.toHaveProperty("line");
  });

  it("maps quality gate statuses and 404 to NONE", async () => {
    const ok = setup(() => json({ projectStatus: { status: "ERROR" } }));
    expect(await ok.client.qualityGateStatus("p", { branch: "b" })).toBe("ERROR");
    expect(ok.calls[0]!.url.searchParams.get("branch")).toBe("b");
    expect(await setup(() => json({ projectStatus: { status: "WEIRD" } })).client.qualityGateStatus("p")).toBe("NONE");
    expect(await setup(() => json({})).client.qualityGateStatus("p")).toBe("NONE");
    expect(await setup(() => json({}, 404)).client.qualityGateStatus("p")).toBe("NONE");
    await expect(setup(() => json({}, 403)).client.qualityGateStatus("p")).rejects.toBeInstanceOf(HttpError);
  });

  it("rejects a non-object body", async () => {
    await expect(setup(() => json([1])).client.qualityGateStatus("p")).rejects.toThrow("Unexpected response");
  });

  it("showRule strips HTML, decodes entities and caches", async () => {
    const { client, calls } = setup(() =>
      json({ rule: { key: "ts:S1", name: "Rule", mdDesc: "<p>Use &quot;x&quot; &amp;lt; &lt;y&gt; &amp; z</p>" } }));
    const first = await client.showRule("ts:S1");
    const second = await client.showRule("ts:S1");
    expect(first.description).toBe('Use "x" &lt; <y> & z');
    expect(second).toBe(first);
    expect(calls).toHaveLength(1);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ key: "ts:S1", organization: "org" });
  });

  it("showRule falls back to htmlDesc and defaults", async () => {
    const { client } = setup(() => json({ rule: { htmlDesc: "<b>hi</b>" } }));
    expect(await client.showRule("r:1")).toEqual({ key: "r:1", name: "r:1", description: "hi" });
    expect((await setup(() => json({})).client.showRule("r:2")).description).toBe("");
  });

  it("htmlToText decodes apostrophes", () => {
    expect(htmlToText("it&#39;s &apos;ok&apos; &unknown;")).toBe("it's 'ok' &unknown;");
  });
});

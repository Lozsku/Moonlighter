import { fetchOk } from "../guardrails/http.js";
import type { HttpOptions } from "../guardrails/http.js";

export interface PrRef {
  url: string;
  number: number;
}

export interface NewPr {
  title: string;
  head: string;
  base: string;
  body: string;
}

export interface GithubClientOptions extends HttpOptions {
  token: string;
  apiBase?: string;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);

function toPrRef(raw: unknown): PrRef | null {
  if (!isObject(raw)) return null;
  const { html_url: url, number } = raw;
  return typeof url === "string" && typeof number === "number" ? { url, number } : null;
}

export class GithubClient {
  private readonly token: string;
  private readonly apiBase: string;
  private readonly http: HttpOptions;

  constructor(opts: GithubClientOptions) {
    this.token = opts.token;
    this.apiBase = (opts.apiBase ?? "https://api.github.com").replace(/\/+$/, "");
    this.http = {
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...(opts.retry ? { retry: opts.retry } : {}),
      ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
    };
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  private async call(path: string, init: RequestInit, query?: URLSearchParams): Promise<unknown> {
    const res = await fetchOk(this.http, {
      label: "GitHub",
      base: this.apiBase,
      path,
      ...(query ? { query } : {}),
      init: { ...init, headers: { ...this.headers(), ...(init.body ? { "Content-Type": "application/json" } : {}) } },
    });
    return res.json();
  }

  /** Finds a PR (open, closed or merged) whose head is `branch` in the same repo. */
  async findPr(repo: string, branch: string): Promise<PrRef | null> {
    const owner = repo.split("/")[0] ?? "";
    const query = new URLSearchParams({ head: `${owner}:${branch}`, state: "all" });
    const body = await this.call(`/repos/${repo}/pulls`, { method: "GET" }, query);
    if (!Array.isArray(body)) throw new Error("Unexpected response shape from GitHub pulls list");
    for (const item of body) {
      const ref = toPrRef(item);
      if (ref) return ref;
    }
    return null;
  }

  async createPr(repo: string, pr: NewPr): Promise<PrRef> {
    const payload = { title: pr.title, head: pr.head, base: pr.base, body: pr.body, draft: false };
    const body = await this.call(`/repos/${repo}/pulls`, { method: "POST", body: JSON.stringify(payload) });
    const ref = toPrRef(body);
    if (!ref) throw new Error("Unexpected response shape from GitHub pull request creation");
    return ref;
  }
}

import { HttpError, isTransient, withRetry } from "../guardrails/retry.js";
import type { RetryOptions } from "../guardrails/retry.js";
import type { GateStatus, SonarHotspot, SonarImpact, SonarIssue, SonarRule } from "./types.js";

export interface SonarClientOptions {
  host: string;
  token: string;
  organization: string;
  fetch?: typeof fetch;
  retry?: Partial<RetryOptions>;
  timeoutMs?: number;
}

type Json = Record<string, unknown>;

const MAX_PAGES = 20;
const GATE_STATUSES: readonly string[] = ["OK", "WARN", "ERROR", "NONE"];

const isObject = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function parseImpacts(raw: unknown): SonarImpact[] | null {
  if (!Array.isArray(raw)) return null;
  const impacts: SonarImpact[] = [];
  for (const item of raw) {
    if (!isObject(item)) return null;
    const softwareQuality = str(item.softwareQuality);
    const severity = str(item.severity);
    if (!softwareQuality || !severity) return null;
    impacts.push({ softwareQuality, severity });
  }
  return impacts;
}

function optionalFields(raw: Json): Partial<SonarIssue> {
  const out: Partial<SonarIssue> = {};
  const line = num(raw.line);
  if (line !== undefined) out.line = line;
  for (const key of ["hash", "effort", "issueStatus"] as const) {
    const value = str(raw[key]);
    if (value !== undefined) out[key] = value;
  }
  if (Array.isArray(raw.tags)) out.tags = raw.tags.filter((t): t is string => typeof t === "string");
  return out;
}

export function parseIssue(raw: unknown): SonarIssue | null {
  if (!isObject(raw)) return null;
  const { key, rule, component, project, message } = {
    key: str(raw.key),
    rule: str(raw.rule),
    component: str(raw.component),
    project: str(raw.project),
    message: str(raw.message),
  };
  const impacts = parseImpacts(raw.impacts ?? []);
  if (!key || !rule || !component || !project || message === undefined || !impacts) return null;
  return { key, rule, component, project, message, impacts, ...optionalFields(raw) };
}

export function parseHotspot(raw: unknown): SonarHotspot | null {
  if (!isObject(raw)) return null;
  const key = str(raw.key);
  const component = str(raw.component);
  const message = str(raw.message);
  const ruleKey = str(raw.ruleKey);
  const vulnerabilityProbability = str(raw.vulnerabilityProbability);
  const status = str(raw.status);
  if (!key || !component || message === undefined || !ruleKey || !vulnerabilityProbability || !status) return null;
  const line = num(raw.line);
  return { key, component, message, ruleKey, vulnerabilityProbability, status, ...(line === undefined ? {} : { line }) };
}

const ENTITIES: Record<string, string> = { "&quot;": '"', "&lt;": "<", "&gt;": ">", "&amp;": "&", "&#39;": "'", "&apos;": "'" };

/** Strips HTML tags, then decodes entities (&amp; last so "&amp;lt;" becomes "&lt;", not "<"). */
export function htmlToText(html: string): string {
  const noTags = html.replace(/<[^>]*>/g, "");
  return noTags.replace(/&(quot|lt|gt|apos|#39|amp);/g, (m) => ENTITIES[m] ?? m).trim();
}

function retryAfterMs(res: Response): number | undefined {
  const seconds = Number(res.headers.get("Retry-After"));
  return Number.isFinite(seconds) && res.headers.get("Retry-After") !== null ? seconds * 1000 : undefined;
}

export class SonarClient {
  private readonly host: string;
  private readonly token: string;
  private readonly organization: string;
  private readonly fetchFn: typeof fetch;
  private readonly retry: Partial<RetryOptions>;
  private readonly timeoutMs: number;
  private readonly ruleCache = new Map<string, SonarRule>();

  constructor(opts: SonarClientOptions) {
    this.host = opts.host.replace(/\/+$/, "");
    this.token = opts.token;
    this.organization = opts.organization;
    this.fetchFn = opts.fetch ?? fetch;
    this.retry = opts.retry ?? {};
    this.timeoutMs = opts.timeoutMs ?? 30000;
  }

  private retryOptions(): RetryOptions {
    return { retries: 3, baseDelayMs: 500, maxDelayMs: 10000, isRetryable: isTransient, ...this.retry };
  }

  private async requestOnce(path: string, params: URLSearchParams): Promise<Response> {
    const url = `${this.host}${path}?${params.toString()}`;
    const res = await this.fetchFn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.ok) return res;
    const retryMs = retryAfterMs(res);
    throw new HttpError(`Sonar request failed: HTTP ${res.status} for ${path}`, {
      status: res.status,
      url: `${this.host}${path}`,
      ...(retryMs === undefined ? {} : { retryAfterMs: retryMs }),
    });
  }

  private async get(path: string, params: Record<string, string>): Promise<Json> {
    const query = new URLSearchParams(params);
    const res = await withRetry(() => this.requestOnce(path, query), this.retryOptions());
    const body: unknown = await res.json();
    if (!isObject(body)) throw new Error(`Unexpected response shape from ${path}`);
    return body;
  }

  private async getAllPages<T>(
    path: string,
    params: Record<string, string>,
    pageSize: number,
    listKey: string,
    parse: (raw: unknown) => T | null,
  ): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await this.get(path, { ...params, ps: String(pageSize), p: String(page) });
      const list = Array.isArray(body[listKey]) ? (body[listKey] as unknown[]) : [];
      for (const raw of list) {
        const parsed = parse(raw);
        if (parsed) items.push(parsed);
      }
      const total = isObject(body.paging) ? (num(body.paging.total) ?? 0) : 0;
      if (page * pageSize >= total || list.length === 0) break;
    }
    return items;
  }

  searchOpenIssues(projectKey: string, opts: { branch?: string } = {}): Promise<SonarIssue[]> {
    const params: Record<string, string> = {
      componentKeys: projectKey,
      organization: this.organization,
      issueStatuses: "OPEN,CONFIRMED",
      resolved: "false",
    };
    if (opts.branch) params.branch = opts.branch;
    return this.getAllPages("/api/issues/search", params, 500, "issues", parseIssue);
  }

  searchHotspotsToReview(projectKey: string): Promise<SonarHotspot[]> {
    return this.getAllPages("/api/hotspots/search", { projectKey, status: "TO_REVIEW" }, 100, "hotspots", parseHotspot);
  }

  async qualityGateStatus(projectKey: string, opts: { branch?: string } = {}): Promise<GateStatus> {
    const params: Record<string, string> = { projectKey };
    if (opts.branch) params.branch = opts.branch;
    try {
      const body = await this.get("/api/qualitygates/project_status", params);
      const status = isObject(body.projectStatus) ? str(body.projectStatus.status) : undefined;
      return status && GATE_STATUSES.includes(status) ? (status as GateStatus) : "NONE";
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return "NONE";
      throw err;
    }
  }

  async showRule(ruleKey: string): Promise<SonarRule> {
    const cached = this.ruleCache.get(ruleKey);
    if (cached) return cached;
    const body = await this.get("/api/rules/show", { key: ruleKey, organization: this.organization });
    const rule = isObject(body.rule) ? body.rule : {};
    const html = str(rule.mdDesc) ?? str(rule.htmlDesc) ?? "";
    const result: SonarRule = { key: str(rule.key) ?? ruleKey, name: str(rule.name) ?? ruleKey, description: htmlToText(html) };
    this.ruleCache.set(ruleKey, result);
    return result;
  }
}

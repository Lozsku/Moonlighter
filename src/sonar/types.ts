export interface SonarImpact {
  softwareQuality: string;
  severity: string;
}

export interface SonarIssue {
  key: string;
  rule: string;
  component: string;
  project: string;
  line?: number;
  hash?: string;
  message: string;
  effort?: string;
  issueStatus?: string;
  impacts: SonarImpact[];
  tags?: string[];
}

export interface SonarHotspot {
  key: string;
  component: string;
  line?: number;
  message: string;
  ruleKey: string;
  vulnerabilityProbability: string;
  status: string;
}

export type GateStatus = "OK" | "WARN" | "ERROR" | "NONE";

export interface SonarRule {
  key: string;
  name: string;
  description: string;
}

export interface CeTask {
  status: string;
  analysisId?: string;
  errorMessage?: string;
}

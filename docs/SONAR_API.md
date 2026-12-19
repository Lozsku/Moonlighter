# SonarQube Cloud Web API: the facts Moonlighter relies on

Checked on 2026-12-20 against Sonar's official OpenAPI file, `https://api-docs.sonarsource.com/_bundle/content/cloud/v1/openapi.json` (OpenAPI 3.1, "SonarQube Cloud Web API v1"). The spec defines responses only by **example**: there is no formal response schema. So the client should validate the fields it reads and tolerate extra ones.

- **Base URL:** `https://sonarcloud.io` (EU). US is `https://sonarqube.us`.
- **Auth:** `Authorization: Bearer <SONAR_TOKEN>`.
- **Rate limit:** HTTP `429` means rate limited. Back off and retry.

## `GET /api/issues/search`

**Parameters we use:**
- `componentKeys`: the project key. A comma-separated list of components (project, directory or file).
- `organization`
- `branch`
- `issueStatuses`: `OPEN,CONFIRMED`. The full enum is `OPEN, CONFIRMED, FALSE_POSITIVE, ACCEPTED, FIXED, DEFERRED`.
- `resolved=false`
- `impactSeverities`: enum `INFO, LOW, MEDIUM, HIGH, BLOCKER`
- `types`: enum `CODE_SMELL, BUG, VULNERABILITY`. **Deprecated, so don't rely on it.** Use `impacts[].softwareQuality` instead.
- `additionalFields=rules`
- `p`: page, starting at 1.
- `ps`: page size, at most 500, default 50.

`statuses` and `severities` are the deprecated forms. Don't use them.

**Response:** `{ paging: { pageIndex, pageSize, total }, issues: [...], components: [...], rules: [...] }`

**Issue fields** (from the spec's example):

| Field | Example | Notes |
| --- | --- | --- |
| `key` | `01fc972e-…` | Stable issue id |
| `rule` | `python:S1481` | `<repo>:<rule>` |
| `component` | `org_proj:src/app.py` | `<projectKey>:<path>`. The path is everything after the first `:`. |
| `project` | `org_proj` | |
| `line` | `81` | Can be missing for file-level issues |
| `textRange` | `{ startLine, endLine, startOffset, endOffset }` | |
| `hash` | `a227e508…` | Hash of the line's content. Use it to match the same issue across analyses where line numbers shift. |
| `message` | `'3' is a magic number.` | |
| `effort` | `2h1min` | **A string**, not a number: `5min`, `1h`, `2h1min`, and possibly `1d`. We convert it to minutes. |
| `issueStatus` | `OPEN` | The new status field. `status` (`RESOLVED`, …) is the old one. |
| `severity` | `MINOR` | Old severity |
| `impacts` | `[{ softwareQuality: "MAINTAINABILITY", severity: "HIGH" }]` | The new taxonomy. Use this for ranking. |
| `type` | `RELIABILITY` (example) | Deprecated. Don't use it. |
| `cleanCodeAttribute`, `cleanCodeAttributeCategory` | `CLEAR`, `INTENTIONAL` | |
| `tags` | `["bug"]` | |

## `GET /api/hotspots/search`

- **Parameters:** `projectKey`, `status` (`TO_REVIEW` or `REVIEWED`), `resolution`, `files`, `p`, `ps` (default 100).
- **Response:** `{ paging, hotspots, components }`.
- Marked deprecated, with no replacement named in the spec.
- **Hotspot fields** (from the spec's example): `key`, `component` (`<projectKey>:<path>`), `project`, `securityCategory`, `vulnerabilityProbability` (`LOW`, `MEDIUM` or `HIGH`), `status`, `line`, `message`, `textRange`, `ruleKey`.
- The Scout never fixes hotspots. It records them as skipped ("needs human review").

## `GET /api/qualitygates/project_status`

- **Parameters:** `projectKey`, `branch`, `pullRequest`, `analysisId`, `projectId`.
- **Response:** `{ projectStatus: { status, ignoredConditions, conditions[], periods[] } }`.
  - `status` is one of `OK`, `WARN`, `ERROR` or `NONE`.
  - Each item in `conditions` has `{ status, metricKey, comparator, errorThreshold, actualValue }`.

## `GET /api/ce/task`

- **Parameters:** `id` (required), `additionalFields`.
- **Response:** `{ task: { id, type, componentKey, analysisId, status, submittedAt, startedAt, executedAt, executionTimeMs, errorMessage } }`.
- The example shows `status: "FAILED"`. The full list of status values isn't in the spec; it's commonly `PENDING`, `IN_PROGRESS`, `SUCCESS`, `FAILED` or `CANCELED`. **That list isn't verified**, so treat anything other than `SUCCESS` or `FAILED` as "still running".

## `GET /api/rules/show`

- **Parameters:** `key` (required), `organization` (required).
- **Response:** `rule.{ key, repo, name, htmlDesc, mdDesc, descriptionSections, impacts, params[] }`. This is what the Fixer gives Tirion to explain the rule.
- `mdDesc` contains HTML in the example, despite its name, so strip the tags before putting it in a prompt.
- `params[]` holds thresholds such as `{ key: "Threshold", defaultValue: "10" }`.

## Analysis constraints (from docs.sonarsource.com)

- **Branches:** the Free plan analyzes only the **main branch**, and PRs only when they target main. Automatic Analysis can't do branches, coverage or external reports, and it **must be turned off** when CI-based analysis is used.
- **Scratch projects:** the Verifier scans each fix into a scratch project, `<projectKey>-moonlighter-verify`, as that project's main branch.
- **Scanner settings:** `sonar.organization`, `sonar.projectKey`, `SONAR_TOKEN`, `sonar.qualitygate.wait=true` (with `sonar.qualitygate.timeout`) and `sonar.python.coverage.reportPaths`.
- **Java:** the scanner needs a Java runtime, and this Mac has none. To check in phase 4: does the npm scanner (`@sonar/scan`) provide its own JRE, or do we need Docker or a JDK?

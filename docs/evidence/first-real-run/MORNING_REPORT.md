# 🌙 Moonlighter morning report

_Sunday, 20 December 2026 · run `run-20261219T225800212Z`_

**Fixed 10 of 30 issues while you slept.**

> Good morning, we fixed 10 of 30 issues overnight and queued 17, skipping 3 due to deny list rules and effort limits before reaching max jobs.

## At a glance

| | |
|---|---|
| Window | Sun 20 Dec 04:28 → 04:38 (10m 03s) |
| Restarts survived | 0 |
| Quality gate | ✅ OK → ✅ OK |
| Issues | 30 found · 10 fixed · 0 needs human · 0 failed · 3 skipped · 17 left in queue |
| Tokens and cost | 755,293 tokens · ≈ $0.46 |

## ✅ Fixed (10)

- [PR #8](https://github.com/Lozsku/moonlighter-demo-target/pull/8): Split the composite assertion checking table contents into two separate assert statements. · `python:S9073` at `tests/test_pricing.py:106`
- [PR #1](https://github.com/Lozsku/moonlighter-demo-target/pull/1): Replaces bare except with ValueError to avoid catching system exceptions like SystemExit when parsing quantity. · `python:S5754` at `tidepool/cli.py:36`
- [PR #9](https://github.com/Lozsku/moonlighter-demo-target/pull/9): Combine nested if statements into a single condition using the and operator. · `python:S1066` at `tidepool/customers.py:31`
- [PR #10](https://github.com/Lozsku/moonlighter-demo-target/pull/10): Remove the unused year parameter from the loyalty_points function definition. · `python:S1172` at `tidepool/customers.py:36`
- [PR #6](https://github.com/Lozsku/moonlighter-demo-target/pull/6): Extract nested tier upgrade logic into a helper function to reduce cognitive complexity. · `python:S3776` at `tidepool/customers.py:47`
- [PR #3](https://github.com/Lozsku/moonlighter-demo-target/pull/3): Extract the duplicated error message string into a new UNKNOWN_SKU_MESSAGE constant. · `python:S1192` at `tidepool/inventory.py:9`
- [PR #2](https://github.com/Lozsku/moonlighter-demo-target/pull/2): Replace bare except with except KeyError to avoid catching system exceptions like SystemExit. · `python:S5754` at `tidepool/invoices.py:41`
- [PR #4](https://github.com/Lozsku/moonlighter-demo-target/pull/4): Define a QTY_POSITIVE_MSG constant to replace duplicated quantity validation error strings. · `python:S1192` at `tidepool/pricing.py:14`
- [PR #7](https://github.com/Lozsku/moonlighter-demo-target/pull/7): Extract tier and coupon discount logic into helper functions to reduce cognitive complexity of apply_discount_rules. · `python:S3776` at `tidepool/pricing.py:35`
- [PR #5](https://github.com/Lozsku/moonlighter-demo-target/pull/5): Define UNKNOWN_PRODUCT constant and replace repeated unknown product string literals with it. · `python:S1192` at `tidepool/reports.py:36`

## ⏭️ Skipped on purpose (3)

- rule on deny list: python:S1135 ×2
- estimated effort 32min is over the 30min limit for unattended fixes

## 🌙 How the night went

- Stopped early: max jobs reached
- 5 heartbeats logged.
- Longest silent gap: 1m 18s.

---
_Log: [runs/run-20261219T225800212Z.jsonl](runs/run-20261219T225800212Z.jsonl) · [SonarQube project](https://sonarcloud.io/project/issues?id=Lozsku_moonlighter-demo-target)_

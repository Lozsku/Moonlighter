# 🌙 Moonlighter morning report

_Sunday, 20 December 2026 · run `run-20261220T054951200Z`_

**Fixed 17 of 30 issues while you slept.**

> Good morning, 17 of 30 issues were fixed while you slept before the deadline was reached.

## At a glance

| | |
|---|---|
| Window | Sun 20 Dec 11:19 → 17:49 (6h 29m) |
| Restarts survived | 0 |
| Quality gate | ✅ OK → ✅ OK |
| Issues | 30 found · 17 fixed · 0 needs human · 0 failed · 0 skipped · 0 left in queue |
| Tokens and cost | 1,237,640 tokens · ≈ $0.71 |

## ✅ Fixed (17)

- [PR #24](https://github.com/Lozsku/moonlighter-demo-target/pull/24): Remove the unused verbose_flag local variable from the _cmd_invoice function. · `python:S1481` at `tidepool/cli.py:13`
- [PR #21](https://github.com/Lozsku/moonlighter-demo-target/pull/21): Exclude dots from the domain part of the email regex to prevent non-linear backtracking. · `python:S8786` at `tidepool/customers.py:9`
- [PR #18](https://github.com/Lozsku/moonlighter-demo-target/pull/18): Combine identical conditional branches in evaluate_tier_upgrade into a single logical OR condition. · `python:S1871` at `tidepool/customers.py:56`
- [PR #11](https://github.com/Lozsku/moonlighter-demo-target/pull/11): Combine nested if statement into the enclosing elif condition using the and operator. · `python:S1066` at `tidepool/customers.py:60`
- [PR #19](https://github.com/Lozsku/moonlighter-demo-target/pull/19): Merge identical conditional branches returning gold into a single branch using a logical OR operator. · `python:S1871` at `tidepool/customers.py:68`
- [PR #25](https://github.com/Lozsku/moonlighter-demo-target/pull/25): Remove the unused original variable from the reserve function. · `python:S1481` at `tidepool/inventory.py:7`
- [PR #12](https://github.com/Lozsku/moonlighter-demo-target/pull/12): Fixed Sections of code should not be commented out (python:S125) in tidepool/inventory.py:20. · `python:S125` at `tidepool/inventory.py:20`
- [PR #13](https://github.com/Lozsku/moonlighter-demo-target/pull/13): Fixed Mergeable "if" statements should be combined (python:S1066) in tidepool/inventory.py:30. · `python:S1066` at `tidepool/inventory.py:30`
- [PR #14](https://github.com/Lozsku/moonlighter-demo-target/pull/14): Fixed Unused function parameters should be removed (python:S1172) in tidepool/invoices.py:33. · `python:S1172` at `tidepool/invoices.py:33`
- [PR #26](https://github.com/Lozsku/moonlighter-demo-target/pull/26): Remove the unused generated_at local variable and date import from render_invoice. · `python:S1481` at `tidepool/invoices.py:34`
- [PR #22](https://github.com/Lozsku/moonlighter-demo-target/pull/22): Rename local variable lineTotal to snake_case line_amount to comply with Python naming conventions. · `python:S117` at `tidepool/invoices.py:43`
- [PR #23](https://github.com/Lozsku/moonlighter-demo-target/pull/23): Replace consecutive out.append calls with a single out.extend call containing the formatted invoice elements. · `python:S9454` at `tidepool/invoices.py:51`
- [PR #15](https://github.com/Lozsku/moonlighter-demo-target/pull/15): Fixed Sections of code should not be commented out (python:S125) in tidepool/pricing.py:30. · `python:S125` at `tidepool/pricing.py:30`
- [PR #16](https://github.com/Lozsku/moonlighter-demo-target/pull/16): Combine the nested coupon check into the bronze tier elif condition using an and operator. · `python:S1066` at `tidepool/pricing.py:59`
- [PR #27](https://github.com/Lozsku/moonlighter-demo-target/pull/27): Remove the unused local variable unused_total from summarize_orders. · `python:S1481` at `tidepool/reports.py:30`
- [PR #17](https://github.com/Lozsku/moonlighter-demo-target/pull/17): Fixed All code should be reachable (python:S1763) in tidepool/reports.py:80. · `python:S1763` at `tidepool/reports.py:80`
- [PR #20](https://github.com/Lozsku/moonlighter-demo-target/pull/20): Rename function getTopSkus to get_top_skus to comply with the snake_case naming convention. · `python:S1542` at `tidepool/reports.py:83`

## 🌙 How the night went

- Stopped early: deadline reached
- Paced: at least 20 min between fixes
- 194 heartbeats logged.
- Longest silent gap: 2m 00s.

---
_Log: [runs/run-20261220T054951200Z.jsonl](runs/run-20261220T054951200Z.jsonl) · [SonarQube project](https://sonarcloud.io/project/issues?id=Lozsku_moonlighter-demo-target)_

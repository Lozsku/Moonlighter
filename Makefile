SHELL := /bin/bash
UNTIL ?= 07:00

.DEFAULT_GOAL := help
.PHONY: help setup test scout run night watch report plug plug-real clean-state

help: ## Show this help
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-12s %s\n", $$1, $$2}'

setup: ## Check Node, install, build, and create config and .env from the examples if missing
	@node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)' \
	  || { echo "Node >= 22.18 is required (found $$(node -v)). Install it from https://nodejs.org and retry."; exit 1; }
	npm ci
	npm run build
	@cp -n moonlighter.config.example.json moonlighter.config.json 2>/dev/null || true
	@cp -n .env.example .env 2>/dev/null || true
	@echo "Setup done. Edit moonlighter.config.json and .env, then try: make scout"

test: ## Run the tests with coverage
	npx vitest run --coverage

scout: ## Fetch SonarQube issues and fill the queue
	node dist/cli.js scout

run: ## One dry-run fix (no PRs)
	node dist/cli.js run --dry-run --max-fixes 1

night: ## The overnight run until $(UNTIL) (default 07:00), real PRs, machine kept awake
	caffeinate -dimsu node dist/cli.js run --no-dry-run --until $(UNTIL)

watch: ## Live view of the newest run log
	bash scripts/watch_log.sh

report: ## Rewrite MORNING_REPORT.md from saved state
	node dist/cli.js report

plug: ## Pull-the-plug test in simulation (fast, no credentials)
	bash scripts/pull_the_plug.sh

plug-real: ## Pull-the-plug test against the configured target (dry run, 2 fixes)
	bash scripts/pull_the_plug.sh --real

clean-state: ## Delete saved state and run logs (asks first)
	@read -r -p "Delete state/ and runs/ ? [y/N] " answer; \
	  if [ "$$answer" = y ] || [ "$$answer" = Y ]; then rm -rf state runs; echo "cleared"; else echo "kept"; fi

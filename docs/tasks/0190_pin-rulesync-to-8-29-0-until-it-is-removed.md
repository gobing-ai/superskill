---
schema_version: 1
name: Pin rulesync to 8.29.0 until it is removed
status: done
template: feature-impl
created_at: 2026-12-29T23:13:28.442Z
updated_at: "2026-12-30T04:36:24.583Z"
feature_id: G7
priority: P1
tags:
  - rulesync
  - dependencies
estimate_hours: 1

done_forced: "false"
done_reason: unforced close
---

## 0190. Pin rulesync to 8.29.0 until it is removed

### Background

ADR-048 retires `rulesync` in stages. Until the last call is gone, the version must not move.

- `packages/core/package.json:28` and `apps/cli/package.json:51` declare `^8.28.1`, so a published CLI install can resolve any later 8.x release.
- `packages/core/src/rulesync.ts` predicts the paths rulesync writes. Its own comment records that 8.32.0 moved the Antigravity IDE MCP file.
- The lockfile already resolves 8.29.0, but it does not protect users who install the published package.

### Requirements

- [x] R1. Declare `rulesync` as exactly `8.29.0` in `packages/core/package.json` and `apps/cli/package.json`, with `bun.lock` in agreement.

**Out of scope:** any source change, any other dependency, and `vendors/rulesync`.

### Acceptance Criteria

- [x] AC1 — Keep installs reproducible until rulesync is removed (req: R1)
  - Given a clean checkout
  - When `bun install --frozen-lockfile` runs
  - Then it succeeds, both manifests read `8.29.0`, and the installed package reports 8.29.0
  - Verify: `bun install --frozen-lockfile`, then `bun pm ls --all | grep rulesync`; the project gate passes

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:42.275Z

- **Upgrade instead?** Closed by ADR-048: 58.0.0 still deletes other owners' MCP and hook entries.

### Design

**What.** Replace the caret range with an exact version in two manifests.

**Why.** The path planner is only correct for the version it was checked against.

**Rejected.** An `overrides` entry protects this workspace but not users of the published CLI.

**Approval.** This changes an existing dependency range and adds none. ADR-048 covers it.

### Plan

- [x] 1. (R1) Set `"rulesync": "8.29.0"` in both manifests and run `bun install`.
- [x] 2. (R1) Confirm that the `bun.lock` diff touches only the two range strings.
- [x] 3. (R1) Run `bun run lint`, `bun run test` and `bun run build`.

### Solution

Goal: declare `rulesync` as exactly `8.29.0` in both workspace manifests with `bun.lock` in agreement, so a published CLI install cannot resolve a later 8.x release while the path planner is only verified for 8.29.0. Non-goals: any source change, any other dependency, `vendors/rulesync`. Addresses R1 (AC1).

| File | Change |
| --- | --- |
| `packages/core/package.json:28` | `"rulesync": "^8.28.1"` → `"rulesync": "8.29.0"` |
| `apps/cli/package.json:51` | `"rulesync": "^8.28.1"` → `"rulesync": "8.29.0"` |
| `bun.lock:28,43` | Lockfile range strings for `apps/cli` and `packages/core` now read `8.29.0`; the resolved package was already 8.29.0, so no other lock entry changed |

Checks run (narrow, inside the execution tree):
- `bun install` → "Checked 278 installs across 310 packages (no changes)"; `git diff --stat bun.lock` shows only the two range lines.
- `bun install --frozen-lockfile` → exit 0.
- `bun pm ls --all | grep rulesync` → `rulesync@8.29.0`.
- Project gate (`bun run lint`, `bun run test`, `bun run build`) runs in the pipeline's `gate` state, not inside implement.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

<!-- spur:record-review -->

**SECU findings** (pipeline verify step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|----------|
| P4 | — | — | No findings (verify verdict PASS) |

### References

- Feature: [G7](../features/G7_own-target-output-and-retire-rulesync.md)
- Decision: [ADR-048](../00_ADR.md)
- `packages/core/src/rulesync.ts` — `ANTIGRAVITY_TARGETS` comment

### History

- 2026-12-30T04:35:21.102Z todo → wip (system)
- 2026-12-30T04:36:23.435Z wip → testing (system)
- 2026-12-30T04:36:24.576Z testing → done (system)


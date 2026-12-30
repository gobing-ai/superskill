---
schema_version: 1
name: Verify consent and tool discovery with redacted target receipts
status: done
template: standard
created_at: 2026-12-29T20:18:16.031Z
updated_at: "2026-12-30T04:11:54.132Z"
feature_id: G6
priority: P0

dependencies: ["0185", "0186"]
estimate_hours: 12
done_forced: "false"
done_reason: unforced close
---

## 0187. Verify consent and tool discovery with redacted target receipts

### Background

SS-MCP-004 · Feature G6 R6, R7. Install-only targets differ from execution targets. Use Spur G95 1750 and 1751 only for live endpoint verification. See packages/core/src/targets.ts:28 and docs/design/mcp-configuration-portability.md:106.

**Refine corrections (2026-12-29)**

- "Depends on 0185" → incomplete. The `installed` stage needs 0186's read-back → dependency on 0186 added.
- "Use Spur G95 1750 and 1751 only for live endpoint verification" → confirmed; both are `todo` in the sibling repo → they are not prerequisites. Acceptance uses a loopback fixture, and a live run is optional later evidence.
- Implied: the MCP SDK is available → only transitively through rulesync → the probe uses `fetch` for the three requests it needs; no new dependency.
- Implied: Superskill can probe a target's OAuth session → false. Tokens live in each client → those stages come from operator observation and are labelled as such.

### Requirements

- [x] R1. Distinguish installation from verified connectivity. Each receipt records probe origin, timestamp and the highest proven stage. Current readiness expires after 24 hours and ends at once when a probe reports failed or revoked authentication; history remains. An empty permitted `bot_list` counts as success. No secret marker appears in receipts or output.
- [x] R2. Limit remote verification to trusted actions. Network access happens only with `--probe`. Cross-origin redirects are refused before credentials are sent, only operator-named tools are called, and time and response size are bounded. Failures are recorded and exit non-zero.

**Out of scope:** probing stdio servers (this would launch a process; reports `stdio-probe-unsupported`), running OAuth flows, reading client token stores, calling tools with arguments, and server-side access control, which Spur enforces.

**Seam:** `packages/core/src/mcp/{probe,receipt}.ts`, `apps/cli/src/commands/mcp.ts`.

### Acceptance Criteria

- [x] AC1 — Distinguish installation from verified connectivity (req: R1)
  - Given a loopback fixture that returns pending consent, then discovery, then an empty `bot_list`, using a synthetic secret
  - When the operator runs `mcp verify --probe` in each state and then revokes access
  - Then receipts show origin, timestamp and highest proven stage, readiness ends on revocation and after the expiry time, history remains and the secret appears nowhere
  - Verify: `apps/cli/tests/commands/mcp-verify.test.ts` with `Bun.serve` and an injected clock
- [x] AC2 — Limit remote verification to trusted actions (req: R2)
  - Given one endpoint that redirects to a second origin and one whose tool description asks for another tool to be run
  - When a bounded probe starts
  - Then the second origin receives no request, only operator-named tools are called and the failure is visible in the receipt and exit code
  - Verify: `apps/cli/tests/commands/mcp-verify.test.ts`, asserting both servers' request logs

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T22:40:30.689Z

- **Where are receipts stored?** Closed: `<scopeRoot>/.superskill/mcp/receipts/<target>/<server>.json`, beside the ownership file and outside the plugin manifest.
- **How long is readiness valid?** Closed: 24 hours, one constant. Make it configurable only when someone needs it.
- **Who authorizes a tool call?** Closed: the operator, with `--call-tool`. Server annotations and descriptions grant nothing.
- **Use client diagnostics such as `grok mcp doctor` or `pi mcp list --json`?** Deferred, owner Robin: useful target-side evidence, but their output was not checked for stability.
- **Live Spur check?** Deferred until Spur 1750 and 1751 are done; not needed for acceptance.

### Design

**What.** `mcp verify` reads config back, optionally probes an HTTP endpoint and stores a redacted receipt.

**Why.** A written config proves nothing about sign-in or tools, and a probe from Superskill proves nothing about the target client.

**Frozen names.**

- CLI: `superskill mcp verify <source> --targets <list> [--no-global] [--probe] [--bearer-env <NAME>] [--expect-tool <name>...] [--call-tool <name>...] [--observed <stage>] [--json]`.
- `McpStage`: `generated | installed | authenticated | discovered | action-verified`.
- `McpReceiptV1`: `{ schemaVersion: 1, server, source, target, scope, mode, current, history }`. `current` and each history item hold `{ stage, origin, at, expiresAt, reason?, tools? }`. `origin` is `config-readback | superskill-probe | operator-observed`. `history` keeps the latest 20.
- Reason codes: `auth-required`, `auth-failed`, `cross-origin-redirect`, `timeout`, `response-too-large`, `missing-tool`, `protocol-error`, `stdio-probe-unsupported`, `not-installed`.

**Probe.** `initialize` → `notifications/initialized` → `tools/list` → each `--call-tool` with `{}`. Accept JSON and `text/event-stream` replies, and forward the returned session ID. Follow pagination within the limits. Use `redirect: 'manual'` and treat any cross-origin `Location` as failure. Limits: 10 s total, 1 MiB per response. HTTPS is required except on loopback.

**Stage rules.**

- Without `--probe`, the highest possible stage is `installed`, from 0186's read-back.
- 401 or 403 → `auth-required` when no credential was sent, else `auth-failed`; `current` drops to `installed`.
- A credential is read only from the variable named by `--bearer-env`, sent only to the definition's origin, and never stored.
- A superskill probe never claims that the target client is connected; output says so.
- `--observed` records what the operator saw in the client, with origin `operator-observed`.
- A missing `--expect-tool` is `missing-tool`. An empty result from a called tool is success.

**Redaction.** Store tool names only: no descriptions, payloads, headers or raw error bodies. Strip control characters from tool names before printing.

**Anti-patterns.** No retries that hide a failure. No probe from `plan`, `install` or `list`. No tool chosen because the server suggested it.

**Dependencies and handoff.** Assumes 0185's definitions and 0186's read-back; recheck both when done. 0188 reuses the receipt for Grok Bot and hosted setups. 0189 does not change receipts.

### Plan

- [x] 1. (R1, R2) Build the loopback fixture: consent, revocation, discovery, empty `bot_list`, redirect, slow and oversized replies.
- [x] 2. (R2) Write failing safety tests with request-log assertions, then implement `probe.ts`.
- [x] 3. (R1) Write failing stage, expiry and redaction tests, then implement `receipt.ts`.
- [x] 4. (R1, R2) Add `mcp verify`, and show verification age in `mcp list`.
- [x] 5. (R1) Run the consent → discovery → revocation sequence through the CLI; search all output and receipts for the secret marker and keep the receipts as evidence.
- [x] 6. Update `docs/04_DESIGN.md`, then run `bun run spur-check` and `bun run build`.

### Solution

Goal: distinguish installation from verified connectivity through redacted receipts, and limit remote verification to trusted, bounded actions. Non-goals: probing stdio servers (`stdio-probe-unsupported`), running OAuth flows, reading client token stores, calling tools with arguments, server-side access control. Addresses R1, R2 (AC1, AC2).

| File | Change |
| --- | --- |
| `packages/core/src/mcp/probe.ts:27-40` | Fixed limits (`MCP_PROBE_LIMITS`): 10 s total, 1 MiB per response, 10 pages, 20 history entries, 24 h readiness TTL |
| `packages/core/src/mcp/probe.ts:84-87` | `sanitizeToolName` strips control characters from untrusted tool names |
| `packages/core/src/mcp/probe.ts:176-330` | `probeMcpServer`: initialize → notifications/initialized → tools/list (paginated) → each operator-named call with `{}`; `redirect: 'manual'` with cross-origin `Location` refused before any credential is sent; 401/403 mapped to `auth-required`/`auth-failed`; JSON and SSE replies; HTTPS except loopback; names only in the result |
| `packages/core/src/mcp/receipt.ts:48-136` | Receipt path, 24 h expiry, redaction (names only, control chars stripped), atomic read/write under `<scopeRoot>/.superskill/mcp/receipts/<target>/<server>.json` |
| `packages/core/src/mcp/receipt.ts:141-215` | `recordMcpObservation` (highest proven stage, auth failure drops current to `installed`, any failure recorded on current, history capped at 20) and `mcpReceiptReadiness` (`ready`/`failed`/`auth-failed`/`expired`/`none`) |
| `packages/core/src/mcp/definition.ts:38-70` | `McpReasonCode` gains the probe/verify codes (`auth-required`, `auth-failed`, `cross-origin-redirect`, `timeout`, `response-too-large`, `missing-tool`, `protocol-error`, `stdio-probe-unsupported`, `not-installed`, `unsupported-transport`) |
| `packages/core/src/index.ts:25-31` | Re-export `mcp/probe` and `mcp/receipt` from the core barrel |
| `apps/cli/src/commands/mcp.ts:303-320` | `mcp list` shows receipt readiness, stage and age per owned server |
| `apps/cli/src/commands/mcp.ts:384-520` | `runMcpVerifyAction`: read-back stage (`installed`/`not-installed`), optional `--probe`, `--bearer-env` credential read through the env gateway, `--observed` operator stages, receipt write, exit 2 on failure |
| `apps/cli/src/commands/mcp.ts:577-625` | `verify <source>` subcommand with `--targets`, `--no-global`, `--probe`, `--bearer-env`, `--expect-tool`, `--call-tool`, `--observed`, `--json` |
| `packages/core/tests/mcp/probe.test.ts:1-181` | Scripted-fetch probe tests: protocol order, session id forwarding, bearer only to the definition origin, cross-origin redirect refusal, 401/403 mapping, response cap, timeout, SSE, plain-HTTP refusal, name sanitizing |
| `packages/core/tests/mcp/receipt.test.ts:1-156` | Stage ranking, 24 h expiry, auth-failure drop with history retained, 20-entry cap, operator origin, redaction and storage under the scope root |
| `apps/cli/tests/commands/mcp-verify.test.ts:1-375` | AC1 loopback `Bun.serve` fixture with injected clock: pending consent → discovery → empty `bot_list` → revocation, expiry, secret marker absent from all files; AC2 redirect origin receives no request and only operator-named tools are called |
| `docs/04_DESIGN.md:396,415-416` | Document `mcp verify` flags and the `McpReceiptV1` contract |

Checks run (narrow, inside the execution tree):
- `(cd packages/core && bun test tests/mcp)` → 51 pass, 0 fail.
- `(cd apps/cli && bun test tests/commands/mcp-verify.test.ts)` → 5 pass, 0 fail.
- `bun run --filter '@gobing-ai/superskill-core' typecheck` and `--filter '@gobing-ai/superskill' typecheck` → exit 0.
- CLI probe against a loopback fixture (`mcp verify --probe --expect-tool bot_list --call-tool bot_list`): exits `[2, 0, 0, 2]` across pending/discovered/action-verified/revoked, only `bot_list` called, `secretMarkerLeaks: 0`, `markerInOutput: false`; artifact `.spur/run/0187-mcp-verify-evidence.json`.

Plan item 6: the full `bun run spur-check` and `bun run build` run in the pipeline's `gate` state, not inside implement.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS) |
| R2 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| AC2 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/install-transaction.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

<!-- spur:record-review -->

**SECU findings** (pipeline verify step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|----------|
| P4 | — | — | No findings (verify verdict PASS) |

### References

- Feature: [G6](../features/G6_portable-mcp-configuration-and-verified-connector-lifecycle.md)
- Decision: `docs/00_ADR.md`, ADR-047
- Design: [MCP configuration portability](../design/mcp-configuration-portability.md)
- Plan: [Implementation plan](../plans/2026-12-29-mcp-configuration-portability.md)

### History

- 2026-12-29T21:54:18.845Z feature_id J → G6 (system)
- 2026-12-30T04:10:03.194Z todo → wip (system)
- 2026-12-30T04:11:53.465Z wip → testing (system)
- 2026-12-30T04:11:54.128Z testing → done (system)

